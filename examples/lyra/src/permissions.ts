/**
 * Lyra's permissions, as Claude Code's: myTavern allows apps what the user allows them (its Agent panel)
 * and asks about the rest; on top of that, Lyra's policy (`permissions.setPolicy`) decides what her tools
 * ask before doing:
 *
 * - the mode: default (changes are shown and asked about), acceptEdits (changes to cards, books, presets
 *   and the chat's folders are made at once; commands still ask), plan (tools only read until the user
 *   approves a plan given with ExitPlanMode), bypassPermissions (nothing is asked beyond what myTavern
 *   asks). Shown in the input bar left of the send button; switched by clicking it, Shift+Tab in the
 *   input box, or /mode;
 * - rules (rules.ts), the user's and each folder's, in her home's settings.json: an allow rule is not
 *   asked about, a deny rule is refused in every mode;
 * - what the user allowed for the rest of the chat ("don't ask again in this chat"), in its metadata.
 *
 * /permissions shows and edits them.
 */
import { ctx, type AccessRequest, type AppChoice, type PermissionAccess, type PermissionTarget, type Verdict } from './env';
import { parseRule, suggestRules, verdict, type RuleSet, type Rules } from './rules';
import { addGrant, isGranted, isWithinFolder, type Grant } from '@core/agent/permissions';
import { home, workingDirectory } from './disk';
import { ToolError } from './store';
import { escapeHtml, t } from './ui';

export type Mode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
const MODES: Mode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
const MODE_LABELS: Record<Mode, string> = { default: 'Ask before edits', acceptEdits: 'Accept edits', plan: 'Plan mode', bypassPermissions: 'Bypass permissions' };
const MODE_ICONS: Record<Mode, string> = { default: 'fa-pen-to-square', acceptEdits: 'fa-forward', plan: 'fa-pause', bypassPermissions: 'fa-bolt' };
const MODE_COLORS: Record<Mode, string> = { default: '', acceptEdits: '#a78bfa', plan: '#2dd4bf', bypassPermissions: '#f87171' };

/** Lyra's settings.json, in her home */
interface Settings {
  mode?: Mode;
  /** the user's rules, for every chat */
  permissions?: RuleSet;
  /** each folder's rules, for the chats whose working directory is in it */
  folders?: Record<string, RuleSet>;
}

let settings: Settings = {};
const settingsPath = async () => `${await home()}/settings.json`;

/** Read settings.json (none, or not JSON: the defaults). */
export async function loadSettings(): Promise<void> {
  const f = ctx().files;
  if (!f) return;
  try {
    const text = await f.read(await settingsPath());
    const parsed = text ? JSON.parse(text) : {};
    settings = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    settings = {};
  }
  if (!MODES.includes(settings.mode as Mode)) delete settings.mode;
  showMode();
}

async function saveSettings(): Promise<void> {
  const f = ctx().files;
  if (f) await f.write(await settingsPath(), `${JSON.stringify(settings, null, 2)}\n`);
}

export const mode = (): Mode => settings.mode ?? 'default';

const listeners = new Set<(m: Mode) => void>();
/** Hear the mode change. */
export const onModeChange = (fn: (m: Mode) => void) => listeners.add(fn);

export async function setMode(m: Mode): Promise<void> {
  if (m === 'default') delete settings.mode;
  else settings.mode = m;
  showMode();
  for (const fn of listeners) fn(m);
  await saveSettings();
}

const cycle = () => void setMode(MODES[(MODES.indexOf(mode()) + 1) % MODES.length]);

// ---- rules and what the chat allows ---------------------------------------------------------------

/** The rules in effect in the open chat: its folders' first, then the user's. */
function activeRules(): Rules[] {
  const cwd = workingDirectory();
  const out: Rules[] = [];
  if (cwd) for (const [dir, set] of Object.entries(settings.folders ?? {})) if (isWithinFolder(cwd, dir)) out.push({ set, base: dir });
  if (settings.permissions) out.push({ set: settings.permissions, base: cwd });
  return out;
}

/** Keep `rules` as `which` in `folder`, or everywhere without one. */
async function keepRules(rules: string[], folder: string | null, which: 'allow' | 'deny' = 'allow'): Promise<void> {
  const add = (set: RuleSet = {}): RuleSet => ({ ...set, [which]: [...new Set([...(set[which] ?? []), ...rules])] });
  if (folder) settings.folders = { ...(settings.folders ?? {}), [folder]: add(settings.folders?.[folder]) };
  else settings.permissions = add(settings.permissions);
  await saveSettings();
}

async function dropRule(rule: string, folder: string | null, which: 'allow' | 'deny'): Promise<void> {
  const without = (set: RuleSet = {}): RuleSet => ({ ...set, [which]: (set[which] ?? []).filter(r => r !== rule) });
  if (folder) settings.folders = { ...(settings.folders ?? {}), [folder]: without(settings.folders?.[folder]) };
  else settings.permissions = without(settings.permissions);
  await saveSettings();
}

const CHAT_KEY = 'lyra_permissions';
/** What the open chat allows without asking again. */
const chatGrants = (): Grant[] => {
  const v = ctx().chatMetadata?.[CHAT_KEY];
  return Array.isArray(v) ? v : [];
};
async function setChatGrants(grants: Grant[]): Promise<void> {
  const meta = ctx().chatMetadata;
  if (!meta) return;
  if (grants.length) meta[CHAT_KEY] = grants;
  else delete meta[CHAT_KEY];
  await ctx().saveMetadata();
}

// ---- the policy ---------------------------------------------------------------------------------

/** What a tool's change fails with in plan mode, for the model. */
export const PLAN_REFUSED = 'Plan mode is on: until the user approves a plan, tools may only read. Nothing was changed. Present your plan with ExitPlanMode.';

const ruleDenied = (rule: string, req: AccessRequest) =>
  `The user's permission rule ${rule} does not allow this tool to ${req.description}${req.target.kind === 'shell' ? ' (this command)' : ''}. Do not try to reach the same another way.`;

const describeUser = (target: PermissionTarget, access: PermissionAccess) => ctx().permissions?.describe(target, access).user ?? `${access} ${target.kind} ${target.name}`;

/** Ask the user, offering to remember the answer: as rules (for the folder, or everywhere) or for the chat. */
async function askUser(req: AccessRequest): Promise<Verdict> {
  const { target, access, detail, changes } = req;
  const cwd = workingDirectory();
  const paths = target.kind === 'files' && changes ? changes.items.map(i => i.label) : [];
  const rules = suggestRules({ target, access, detail }, cwd, paths);
  const shown = rules.join(', ');
  const choices: AppChoice[] = [
    { id: 'yes', label: t('Yes') },
    ...(rules.length ? [{
      id: 'rule',
      label: cwd ? t`Yes, and don't ask again for ${shown} in this folder` : t`Yes, and don't ask again for ${shown}`,
      hint: cwd ? t('Kept as Lyra\'s rules for this folder; see /permissions') : t('Kept as Lyra\'s rules; see /permissions'),
    }] : []),
    { id: 'chat', label: t`Yes, and don't ask again in this chat to ${describeUser(target, access)}`, hint: t('Kept with this chat; see /permissions') },
  ];
  const a = await req.ask(choices);
  if (a.choice === null) return req.deny(a.reason);
  if (a.choice === 'chat') await setChatGrants(addGrant(chatGrants(), target, access));
  if (a.choice === 'rule') await keepRules(rules, cwd);
  return { allow: true, ...(changes ? { approved: a.approved } : {}) };
}

/** Lyra's policy for each access of her tools (myTavern asks about what it does not allow her besides). */
export async function policy(req: AccessRequest): Promise<Verdict> {
  const { target, access, detail, changes } = req;
  if (mode() === 'plan' && access !== 'read') return { allow: false, message: PLAN_REFUSED };
  // the rules first, a deny holding in every mode; a change list of files by each file's path
  const all = activeRules();
  const verdicts = (target.kind === 'files' && changes ? changes.items.map(i => i.label) : [detail]).map(d => verdict(all, { target, access, detail: d }));
  const denied = verdicts.find(v => v && !v.allow);
  if (denied) return { allow: false, message: ruleDenied(denied.rule, req) };
  if (verdicts.every(v => v?.allow)) return { allow: true };
  if (isGranted(chatGrants(), target, access)) return { allow: true };
  const m = mode();
  // reading is not asked about by Lyra (myTavern asks what it does not allow her)
  if (m === 'bypassPermissions' || access === 'read') return { allow: true };
  // accepting edits: cards, books, presets, messages and the chat's folders; not commands, plugins, other folders
  if (m === 'acceptEdits' && target.kind !== 'shell' && target.kind !== 'plugin' && (target.kind !== 'files' || req.granted)) return { allow: true };
  return askUser(req);
}

// ---- plan mode ----------------------------------------------------------------------------------

const PLAN_PROMPT = 'lyra_plan_mode';
const PLAN_REMINDER = [
  'Plan mode is on: the user wants a plan before anything changes.',
  'Use only tools that read (reading and searching files, the web). Do not write, edit, delete or move files, run commands or play-test: those calls are refused.',
  'When you know enough, call ExitPlanMode with your plan: what you will change, file by file or step by step, and how you will check it. The user approves it or tells you what to change. Ask the user instead when something only they can decide is unclear.',
].join('\n');

/** The reminder in the prompt while plan mode is on (at the end, so the cached part before it stays). */
export function syncPlanPrompt(): void {
  ctx().setExtensionPrompt(PLAN_PROMPT, mode() === 'plan' ? PLAN_REMINDER : '', 1, 0, false, 0);
}

async function exitPlanMode({ plan }: { plan?: string }): Promise<string> {
  const text = String(plan ?? '').trim();
  if (!text) throw new ToolError('plan is missing: write the whole plan');
  if (mode() !== 'plan') return 'Plan mode is not on; go on with the task.';
  const c = ctx();
  const AUTO = c.POPUP_RESULT.CUSTOM1, ASK = c.POPUP_RESULT.CUSTOM2, MORE = c.POPUP_RESULT.CUSTOM3;
  const popup = new c.Popup(`<h3>${escapeHtml(t('Lyra\'s plan'))}</h3><pre class="mt-plan justifyLeft">${escapeHtml(text)}</pre>`, c.POPUP_TYPE.TEXT, '', {
    okButton: false, cancelButton: false, wide: true, large: true, leftAlign: true, allowVerticalScrolling: true,
    customButtons: [
      { text: t('Approve, accept edits automatically'), result: AUTO },
      { text: t('Approve, ask before edits'), result: ASK },
      { text: t('Keep planning'), result: MORE },
    ],
    customInputs: [{ id: 'feedback', label: t('What to change in the plan (optional)'), type: 'textarea', rows: 2, defaultState: '' }],
  });
  const result = await popup.show();
  const feedback = String(popup.inputResults?.get('feedback') ?? '').trim();
  if (result === AUTO || result === ASK) {
    await setMode(result === AUTO ? 'acceptEdits' : 'default');
    syncPlanPrompt();
    const how = result === AUTO ? 'changes to the chat\'s folders and to cards, books and presets are now made without asking' : 'changes are now asked about as usual';
    return `The user approved your plan; plan mode is off and ${how}. Carry the plan out now.${feedback ? ` They added: ${feedback}` : ''}`;
  }
  return `The user did not approve the plan yet${feedback ? `. They said: ${feedback}` : ''}. Plan mode stays on: revise the plan and call ExitPlanMode again, or ask what you need to know.`;
}

export const PLAN_TOOLS = [
  {
    name: 'ExitPlanMode', run: exitPlanMode,
    format: () => 'ExitPlanMode',
    shouldRegister: () => mode() === 'plan',
    description: [
      'In plan mode, presents your plan to the user for approval. Only offered while plan mode is on.',
      '',
      '- Call it when you have read enough to plan, with the whole plan: what you will change (files, entries, settings), in what order, and how you will check the result. Markdown is fine.',
      '- The user approves it (and plan mode ends, so you can carry it out) or tells you what to change.',
      '- Not for questions: ask the user in your reply instead.',
    ].join('\n'),
    parameters: { type: 'object', properties: { plan: { type: 'string', description: 'The plan, for the user to approve' } }, required: ['plan'] },
  },
];

// ---- the mode above the input box, /mode and /permissions ----------------------------------------

const page = () => window.parent.document;
let chip: HTMLElement | null = null;

/** how the mode looks in the input bar: a pill left of the send button, its label hidden on narrow screens */
const MODE_STYLE = `
#lyra-mode { order: 0; align-self: center; display: inline-flex; align-items: center; gap: 5px; margin-right: 4px; padding: 2px 9px;
  border-radius: 999px; font-size: calc(var(--mainFontSize) * .8); line-height: 1.6; cursor: pointer; user-select: none; white-space: nowrap;
  transition: background-color var(--animation-duration-2x, .2s); }
#lyra-mode:hover { background-color: color-mix(in srgb, currentColor 14%, transparent); }
@media (max-width: 1000px) { #lyra-mode .lyra-mode-label { display: none; } #lyra-mode { padding: 2px 6px; } }
`;

/** The mode, in the input bar left of the send button: click (or Shift+Tab in the box) for the next one. */
function showMode(): void {
  const doc = page();
  const bar = doc.querySelector('#rightSendForm');
  if (!bar) return;
  if (!doc.querySelector('#lyra-mode-style')) {
    const style = doc.createElement('style');
    style.id = 'lyra-mode-style';
    style.textContent = MODE_STYLE;
    doc.head.append(style);
  }
  if (!chip || !chip.isConnected) {
    // a span: the bar's own buttons are square divs
    chip = doc.createElement('span');
    chip.id = 'lyra-mode';
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    chip.addEventListener('click', cycle);
    chip.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cycle(); } });
    bar.prepend(chip);
  }
  const m = mode();
  const label = t(MODE_LABELS[m]);
  chip.innerHTML = `<i class="fa-solid ${MODE_ICONS[m]}"></i><span class="lyra-mode-label">${escapeHtml(label)}</span>`;
  chip.style.color = MODE_COLORS[m];
  chip.style.opacity = m === 'default' ? '.6' : '1';
  chip.title = t`Lyra's permission mode: ${label}. Click or Shift+Tab to switch`;
  chip.dataset.mode = m;
}

function ruleList(rules: string[], folder: string | null, which: 'allow' | 'deny'): string {
  return rules.map(r => `<span class="mt-agent-badge${which === 'deny' ? ' mt-rule-deny' : ''}"><i class="fa-solid ${which === 'deny' ? 'fa-ban' : 'fa-check'}"></i><code>${escapeHtml(r)}</code>`
    + `<i class="fa-solid fa-xmark interactable" role="button" tabindex="0" title="${escapeHtml(t('Remove'))}" data-drop="${escapeHtml(JSON.stringify([r, folder, which]))}"></i></span>`).join('');
}

/** /permissions: the mode, the rules and what the chat allows, each removable, and a field to add a rule. */
function permissionsHTML(): string {
  const cwd = workingDirectory();
  const mine = cwd ? settings.folders?.[cwd] ?? {} : {};
  const user = settings.permissions ?? {};
  const none = `<small class="mt-faint">${escapeHtml(t('None'))}</small>`;
  const grants = chatGrants();
  return `<h3>${escapeHtml(t('Lyra\'s permissions'))}</h3>
    <div class="flex-container flexFlowColumn justifyLeft">
      <label class="flex-container flexFlowColumn flexNoGap"><small>${escapeHtml(t('Mode'))}</small>
        <select class="text_pole" data-mode>${MODES.map(m => `<option value="${m}"${m === mode() ? ' selected' : ''}>${escapeHtml(t(MODE_LABELS[m]))}</option>`).join('')}</select></label>
      <small>${escapeHtml(t('Rules'))}</small>
      ${cwd ? `<div class="mt-agent-list"><small title="${escapeHtml(cwd)}">${escapeHtml(t('This folder'))}:</small>${ruleList(mine.deny ?? [], cwd, 'deny')}${ruleList(mine.allow ?? [], cwd, 'allow')}${mine.allow?.length || mine.deny?.length ? '' : none}</div>` : ''}
      <div class="mt-agent-list"><small>${escapeHtml(t('Everywhere'))}:</small>${ruleList(user.deny ?? [], null, 'deny')}${ruleList(user.allow ?? [], null, 'allow')}${user.allow?.length || user.deny?.length ? '' : none}</div>
      <div class="flex-container alignItemsCenter flexNoWrap">
        <input class="text_pole flex1" data-rule placeholder="Bash(npm run test:*)" />
        <select class="text_pole" data-scope style="width:auto">
          ${cwd ? `<option value="folder-allow">${escapeHtml(t('Allow in this folder'))}</option><option value="folder-deny">${escapeHtml(t('Deny in this folder'))}</option>` : ''}
          <option value="user-allow">${escapeHtml(t('Allow everywhere'))}</option><option value="user-deny">${escapeHtml(t('Deny everywhere'))}</option>
        </select>
        <div class="menu_button" role="button" tabindex="0" data-add>${escapeHtml(t('Add'))}</div>
      </div>
      <small>${escapeHtml(t('Allowed in this chat'))}</small>
      <div class="mt-agent-list">${grants.length ? grants.map((g, i) => `<span class="mt-agent-badge">${escapeHtml(describeUser(g as PermissionTarget, g.access as PermissionAccess))}<i class="fa-solid fa-xmark interactable" role="button" tabindex="0" title="${escapeHtml(t('Remove'))}" data-grant="${i}"></i></span>`).join('') : none}</div>
      <small class="mt-hint">${escapeHtml(t('Rules work like Claude Code\'s: an allow rule is not asked about, a deny rule is refused in every mode. Bash(npm run test:*) by prefix; Read(…) and Edit(…) by path, relative to the folder; WebFetch(domain:…), WebSearch, SlashCommand(/…), Lorebook(…), Preset(…), Character(…), PlayTest(…), Plugin(…), Messages; a name may hold *. What myTavern allows Lyra is in the Agent panel.'))}</small>
    </div>`;
}

async function openPermissions(): Promise<void> {
  const c = ctx();
  const bind = (root: HTMLElement) => {
    const redraw = () => { root.innerHTML = permissionsHTML(); bind(root); };
    root.querySelector<HTMLSelectElement>('[data-mode]')?.addEventListener('change', e => void setMode((e.target as HTMLSelectElement).value as Mode).then(redraw));
    for (const x of root.querySelectorAll<HTMLElement>('[data-drop]')) {
      x.addEventListener('click', () => {
        const [rule, folder, which] = JSON.parse(x.dataset.drop!) as [string, string | null, 'allow' | 'deny'];
        void dropRule(rule, folder, which).then(redraw);
      });
    }
    for (const x of root.querySelectorAll<HTMLElement>('[data-grant]')) {
      x.addEventListener('click', () => void setChatGrants(chatGrants().filter((_, i) => i !== Number(x.dataset.grant))).then(redraw));
    }
    const input = root.querySelector<HTMLInputElement>('[data-rule]')!;
    const add = () => {
      const rule = input.value.trim();
      if (!rule) return;
      if (!parseRule(rule)) { (window.parent as any).toastr?.error(t`Not a rule: ${rule}`); return; }
      const [where, which] = root.querySelector<HTMLSelectElement>('[data-scope]')!.value.split('-') as ['folder' | 'user', 'allow' | 'deny'];
      void keepRules([rule], where === 'folder' ? workingDirectory() : null, which).then(redraw);
    };
    root.querySelector('[data-add]')?.addEventListener('click', add);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  };
  const popup = new c.Popup(`<div data-lyra-permissions>${permissionsHTML()}</div>`, c.POPUP_TYPE.TEXT, '', {
    okButton: true, wide: true, leftAlign: true, allowVerticalScrolling: true,
  });
  bind(popup.content.querySelector<HTMLElement>('[data-lyra-permissions]')!);
  await popup.show();
}

/** The policy, the mode in the input bar and its keys, /mode and /permissions. */
export function installPermissions(): void {
  const c = ctx();
  const registered = c.permissions?.setPolicy(policy);
  void loadSettings().then(syncPlanPrompt);
  const doc = page();
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLElement | null)?.id !== 'send_textarea') return;
    e.preventDefault();
    e.stopPropagation();
    cycle();
  };
  doc.addEventListener('keydown', onKey, true);
  window.addEventListener('pagehide', () => {
    doc.removeEventListener('keydown', onKey, true);
    chip?.remove();
    doc.querySelector('#lyra-mode-style')?.remove();
    registered?.remove();
    c.setExtensionPrompt(PLAN_PROMPT, '', 1, 0, false, 0);
  });
  onModeChange(syncPlanPrompt);
  if (c.registerSlashCommand) {
    c.registerSlashCommand('mode', (_named, unnamed) => {
      const wanted = String(unnamed ?? '').trim().toLowerCase();
      const m = MODES.find(x => x.toLowerCase() === wanted || x.toLowerCase().startsWith(wanted) || MODE_LABELS[x].toLowerCase() === wanted);
      if (wanted && !m) throw new Error(`/mode takes one of ${MODES.join(', ')}`);
      if (m) void setMode(m);
      else cycle();
      return '';
    });
    c.registerSlashCommand('permissions', () => { void openPermissions(); return ''; });
  }
}
