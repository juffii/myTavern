/**
 * Asking before an AI tool call does what its chat does not allow yet (core/agent/permissions.ts):
 * reading or changing a world book, preset or character card, running a slash command, changing or
 * deleting the chat's messages. While a tool call runs, the app's own entry points (api.ts
 * `checkAccess`) and every fetch to its server, from the page or a script's frame, are checked;
 * the user answers in a panel above the message box: allow (for this reply), always allow in this
 * chat, or deny with a reason the model reads. Outside tool calls nothing is asked.
 * A change to a world book, preset or card shows its change list (core/agent/review.ts) every time it
 * is written, and the user may apply only some of its parts.
 */
import type { AgentToolCall, PermissionAccess, PermissionTarget } from '@core/st/types';
import type { ChatSession } from '@core/session';
import { accessOfRequest, addGrant, allowedByMode, deniedMessage, GRANTS_KEY, includes, isGranted, partialMessage, pendingMessage, type Grant } from '@core/agent/permissions';
import { describeItems, diffStats, lineDiff, type ChangeItem } from '@core/agent/review';
import { tavern_events } from '@core/events';
import { guardAccess, isAppRequest } from '../api';
import { eventSource } from './bus';
import { t } from '../i18n';
import { st } from './state';
import { escapeHtml } from './util';
import { installFrameGuard } from './frame-guard';

interface Answer { allow: boolean; always?: boolean; reason?: string }
interface Asked { answer: Promise<Answer>; settled?: Answer }

/** The answers of a reply (by its generation's signal): what was allowed or denied once is not asked again in it. */
const replies = new WeakMap<AbortSignal, Map<string, Asked>>();
const keyOf = (target: PermissionTarget, access: PermissionAccess) => `${access}\u0000${target.kind}\u0000${target.name}`;

/** What the open chat (or `session`'s) always allows. */
export function chatGrants(session: ChatSession | null | undefined = st.session): Grant[] {
  const grants = session?.header.chat_metadata[GRANTS_KEY];
  return Array.isArray(grants) ? grants as Grant[] : [];
}

export function setChatGrants(grants: Grant[], session: ChatSession | null | undefined = st.session): void {
  if (!session) return;
  if (grants.length) session.header.chat_metadata[GRANTS_KEY] = grants;
  else delete session.header.chat_metadata[GRANTS_KEY];
  session.touch();
}

const KIND_LABELS = { world: 'Lorebook', preset: 'Preset', character: 'Character card' } as const;

/** What the access is, for the user: "change Lorebook "Dragons"". */
export function accessLabel(target: PermissionTarget, access: PermissionAccess): string {
  if (target.kind === 'messages') return access === 'delete' ? t('delete messages of this chat') : t('change messages of this chat');
  if (target.kind === 'command') return t`run the slash command ${`/${target.name}`}`;
  if (target.kind === 'shell') return t('run commands on this computer');
  if (target.kind === 'plugin') return t`call the server plugin "${target.name}"`;
  if (target.kind === 'web') return target.name ? t`read pages from ${target.name}` : t('search the web');
  if (target.kind === 'character' && !target.name) return t('create character cards');
  const name = target.kind === 'character' ? st.characters.find(c => c.avatar === target.name)?.name ?? target.name.replace(/\.png$/i, '') : target.name;
  const label = t`${t(KIND_LABELS[target.kind])} "${name}"`;
  if (access === 'run') return t`play ${label} in a tab (run its scripts, send its prompts to the AI, save its chats)`;
  return access === 'read' ? t`read ${label}` : t`change ${label}`;
}

/** The tool call asking, when it has to ask: one runs in the open chat, and neither the settings nor the chat allow it already. */
function asking(target: PermissionTarget, access: PermissionAccess) {
  const session = st.session;
  const call = session?.activeToolCall;
  const signal = session?.generationSignal;
  if (!session || !call || !signal || allowedByMode(st.settings?.permissionMode, target)) return undefined;
  if (isGranted(chatGrants(session), target, access)) return undefined;
  let asked = replies.get(signal);
  if (!asked) replies.set(signal, (asked = new Map()));
  return { session, call, signal, asked };
}
type Asking = NonNullable<ReturnType<typeof asking>>;

/** Allowed in this reply by an answer to an access that includes it (changing a book: reading it). */
const coveredInReply = (asked: Map<string, Asked>, target: PermissionTarget, access: PermissionAccess) =>
  (['write'] as const).some(wider => wider !== access && includes(wider, access) && asked.get(keyOf(target, wider))?.settled?.allow);

let queue: Promise<unknown> = Promise.resolve();

/** Ask the user, one question at a time; the answer is kept for the reply and on the call. */
function request(p: Asking, target: PermissionTarget, access: PermissionAccess, detail?: string): Asked {
  const entry = {} as Asked;
  const run = async (): Promise<Answer> => {
    // answered meanwhile by an earlier question
    if (isGranted(chatGrants(p.session), target, access) || coveredInReply(p.asked, target, access)) return { allow: true };
    if (p.signal.aborted) return { allow: false };
    // a subagent's call asks as itself; what it is allowed is recorded on the call that runs the subagent
    const a = await ask(p.session.innerToolCall ?? p.call, p.signal, target, access, detail);
    // read-only calls running together: which of them asked cannot be told, so each records it
    const calls = p.session.runningToolCalls.length > 1 ? p.session.runningToolCalls : [p.call];
    for (const c of calls) (c.access ??= []).push({ resource: { kind: target.kind, name: target.name }, access, allowed: a.allow });
    if (a.allow && a.always) setChatGrants(addGrant(chatGrants(p.session), target, access), p.session);
    return a;
  };
  entry.answer = queue.then(run).then(a => (entry.settled = a));
  queue = entry.answer.catch(() => {});
  p.asked.set(keyOf(target, access), entry);
  return entry;
}

/** The answer for it in this reply, asking if there is none yet; undefined when allowed without asking. */
function answerFor(p: Asking, target: PermissionTarget, access: PermissionAccess, detail?: string): Asked | undefined {
  const asked = p.asked.get(keyOf(target, access));
  if (asked) return asked;
  return coveredInReply(p.asked, target, access) ? undefined : request(p, target, access, detail);
}

async function check(target: PermissionTarget, access: PermissionAccess, detail?: string): Promise<void> {
  const p = asking(target, access);
  const entry = p && answerFor(p, target, access, detail);
  if (!entry) return;
  const a = await entry.answer;
  if (!a.allow) throw new Error(deniedMessage(target, access, a.reason));
}

/** A synchronous read cannot wait: it fails until the user has answered, and the model is told to try again. */
function checkSync(target: PermissionTarget, access: PermissionAccess): void {
  const p = asking(target, access);
  const entry = p && answerFor(p, target, access);
  if (!entry || entry.settled?.allow) return;
  throw new Error(entry.settled ? deniedMessage(target, access, entry.settled.reason) : pendingMessage(target, access));
}

// ---- change lists ---------------------------------------------------------------------------------

/** A tool call's write to `target` is reviewed when it would be asked about: each write shows its changes. */
const reviews = (target: PermissionTarget) => !!asking(target, 'write');

/**
 * The change list of one write (api.ts): the user applies all of it, the parts they keep checked, or
 * none (a denial the model reads). Every write is shown, unless the chat always allows changing
 * `target`; an applied write lets the rest of the reply read it.
 */
async function review(target: PermissionTarget, items: ChangeItem[], whole: boolean): Promise<string[]> {
  const all = items.map(i => i.id);
  const p = asking(target, 'write');
  if (!p) return all;
  const run = async (): Promise<ChangeAnswer> => {
    if (isGranted(chatGrants(p.session), target, 'write')) return { allow: true, approved: all };
    if (p.signal.aborted) return { allow: false, approved: [] };
    const caller = p.session.innerToolCall ?? p.call;
    const a = await askChanges(caller, p.signal, target, items, whole);
    (p.call.access ??= []).push({ resource: { kind: target.kind, name: target.name }, access: 'write', allowed: a.allow });
    if (a.allow && a.always) setChatGrants(addGrant(chatGrants(p.session), target, 'write'), p.session);
    if (a.allow && a.approved.length < all.length) {
      const left = items.filter(i => !a.approved.includes(i.id));
      (caller.notes ??= []).push(partialMessage(target, describeItems(left), a.reason));
    }
    return a;
  };
  const answer = queue.then(run);
  queue = answer.catch(() => {});
  const a = await answer;
  if (a.allow) {
    // reads in the rest of the reply are covered, as by an allowed write
    const settled = { allow: true };
    p.asked.set(keyOf(target, 'read'), { answer: Promise.resolve(settled), settled });
    return a.approved;
  }
  throw new Error(deniedMessage(target, 'write', a.reason));
}

guardAccess({ check, checkSync, reviews, review });

// ---- requests to the server ---------------------------------------------------------------------

/** Check a request about to be sent (a script's own fetch); none for other servers or other paths. */
function guardRequest(method: string, url: string, body?: unknown): Promise<void> {
  let u: URL;
  try { u = new URL(url, location.href); } catch { return Promise.resolve(); }
  if (u.origin !== location.origin) return Promise.resolve();
  const a = accessOfRequest(method, u.pathname, typeof body === 'string' ? body : formText(body));
  return a ? check(a.target, a.access, a.target.kind === 'shell' ? commandOf(body) : undefined) : Promise.resolve();
}

/** A form's text fields as JSON (ST's character form names the card in it); a frame's FormData is of its own realm. */
function formText(body: unknown): string | undefined {
  const form = body as FormData | undefined;
  if (!form || typeof form !== 'object' || typeof form.entries !== 'function' || typeof form.append !== 'function') return undefined;
  return JSON.stringify(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string')));
}

const commandOf = (body: unknown) => { try { return String(JSON.parse(String(body)).command ?? ''); } catch { return undefined; } };

/** A request that runs a command on this computer: only a tool call may (st/shell.ts asks for the app's own). */
function isShellRequest(url: string): boolean {
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin && /^\/api\/shell\/?$/.test(u.pathname);
  } catch { return false; }
}
const refused = () => Promise.reject(new Error('Commands on this computer run only from an AI tool call, after the user allows it'));

const pageFetch = window.fetch;
window.fetch = function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // The app's own requests are not a tool's: hooks outside this guard have already seen them. The
  // x-mytavern-app header is not enough, any script can send it (see isAppRequest in api.ts).
  if (isAppRequest(init)) return pageFetch.call(window, input, init);
  const url = input instanceof Request ? input.url : String(input);
  if (!st.session?.activeToolCall) return isShellRequest(url) ? refused() : pageFetch.call(window, input, init);
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  return guardRequest(method, url, init?.body).then(() => pageFetch.call(window, input, init));
};
// script frames guard their own fetch with it (the prelude of st/frame-guard.ts); a message's frame
// (Tavern Helper's `TH-message--…` frontends) is the chat rendering, not a tool
installFrameGuard();
(window as any).__mtGuardRequest = (method: string, url: string, body?: unknown, frame?: string) => {
  const tool = st.session?.activeToolCall && !frame?.startsWith('TH-message--');
  if (tool) return guardRequest(method, url, body);
  return isShellRequest(url) ? refused() : Promise.resolve();
};

// ---- the panel ----------------------------------------------------------------------------------

/** The arguments in the order the tool's schema declares them; text shown as is, the rest as JSON. */
function argsHTML(call: AgentToolCall): string {
  const args = call.args;
  const text = (v: unknown) => escapeHtml(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return `<pre>${text(args)}</pre>`;
  const entries = Object.entries(args);
  if (!entries.length) return '';
  return entries.map(([k, v]) => `<div class="mt-approval-arg"><small>${escapeHtml(k)}</small><pre>${text(v)}</pre></div>`).join('');
}

const CHOICES = [
  ['allow', () => t('Allow'), () => t('For the rest of this reply')],
  ['always', () => t('Always allow in this chat'), () => t('Kept with the chat; can be withdrawn in the Agent panel')],
  ['deny', () => t('Deny'), () => ''],
] as const;
type Choice = (typeof CHOICES)[number][0];

interface ChangeAnswer extends Answer { approved: string[] }

const CHANGE_LABELS = { add: 'Added', edit: 'Changed', remove: 'Removed' } as const;
/** unchanged lines kept around a change; longer runs fold */
const CONTEXT = 3;
const MAX_DIFF_LINES = 400;
const MAX_LINE = 1000;

/** A part's changes, line by line, with long unchanged runs folded. */
function diffHTML(item: ChangeItem): string {
  const lines = lineDiff(item.before, item.after);
  const out: string[] = [];
  const row = (cls: string, mark: string, text: string) => {
    const shown = text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}… (+${text.length - MAX_LINE})` : text;
    out.push(`<div class="mt-diff-line ${cls}"><span class="mt-diff-mark">${mark}</span>${escapeHtml(shown) || ' '}</div>`);
  };
  let i = 0;
  let shown = 0;
  while (i < lines.length && shown < MAX_DIFF_LINES) {
    if (lines[i].op !== ' ') {
      row(lines[i].op === '+' ? 'add' : 'del', lines[i].op, lines[i].text);
      i++; shown++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].op === ' ') j++;
    const head = i === 0 ? 0 : CONTEXT, tail = j === lines.length ? 0 : CONTEXT;
    if (j - i > head + tail + 1) {
      for (let k = i; k < i + head; k++) row('', ' ', lines[k].text);
      out.push(`<div class="mt-diff-fold">${escapeHtml(t`${j - i - head - tail} unchanged lines`)}</div>`);
      for (let k = j - tail; k < j; k++) row('', ' ', lines[k].text);
      shown += head + tail;
    } else {
      for (let k = i; k < j; k++) row('', ' ', lines[k].text);
      shown += j - i;
    }
    i = j;
  }
  if (i < lines.length) out.push(`<div class="mt-diff-fold">${escapeHtml(t`${lines.length - i} more lines`)}</div>`);
  return out.join('');
}

function changeListHTML(items: ChangeItem[], whole: boolean): string {
  const open = items.length <= 3;
  return `<div class="mt-changes">${items.map(item => {
    const { added, removed } = diffStats(item);
    const group = item.group ? `<span class="mt-change-group">${escapeHtml(t(item.group))}</span>` : '';
    return `<div class="mt-change${open ? ' open' : ''}" data-id="${escapeHtml(item.id)}">
      <div class="mt-change-head">
        ${whole ? '' : `<input type="checkbox" class="mt-change-pick" checked aria-label="${escapeHtml(t('Apply this change'))}" />`}
        <span class="mt-change-kind ${item.change}">${escapeHtml(t(CHANGE_LABELS[item.change]))}</span>
        ${group}<span class="mt-change-label">${escapeHtml(item.label)}</span>
        <span class="mt-change-stats"><span class="add">+${added}</span> <span class="del">−${removed}</span></span>
        <i class="fa-solid fa-chevron-down mt-change-fold"></i>
      </div>
      <div class="mt-change-diff">${diffHTML(item)}</div>
    </div>`;
  }).join('')}</div>`;
}

/** Shows a write's change list; the answer has the parts to apply. */
const askChanges = (call: AgentToolCall, signal: AbortSignal, target: PermissionTarget, items: ChangeItem[], whole: boolean): Promise<ChangeAnswer> =>
  ask(call, signal, target, 'write', undefined, { items, whole }) as Promise<ChangeAnswer>;

/**
 * Show the panel until the user answers, or the generation stops or ends (a denial): one asked for
 * a synchronous read is not waited for, and the reply may be over before the user answers. With
 * `changes`, it lists them: the user applies the checked ones (all of them when `whole`).
 */
function ask(call: AgentToolCall, signal: AbortSignal, target: PermissionTarget, access: PermissionAccess, detail?: string, changes?: { items: ChangeItem[]; whole: boolean }): Promise<Answer | ChangeAnswer> {
  return new Promise(resolve => {
    // read-only calls running together (of the chat, not of a subagent): any of them may be the one asking
    const running = st.session?.runningToolCalls ?? [];
    const together = !changes && running.length > 1 && running.includes(call) ? running : [call];
    const args = changes ? '' : together.map(c => (together.length > 1 ? `<small><code>${escapeHtml(c.name)}</code></small>` : '') + argsHTML(c)).join('');
    const root = document.createElement('div');
    root.id = 'mt-approval';
    root.className = `mt-approval${changes ? ' mt-approval-changes' : ''}`;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', t('Permission request'));
    const count = changes && !changes.whole ? ` · ${escapeHtml(t`${changes.items.length} changes`)}` : '';
    root.innerHTML = `
      <div class="mt-approval-head"><b>${escapeHtml(t`Allow the AI to ${accessLabel(target, access)}?`)}</b></div>
      <small class="mt-faint">${together.length > 1 ? t`Requested by one of ${together.length} tool calls running together` : t`Requested by the tool ${`<code>${escapeHtml(call.name)}</code>`}`}${count}</small>
      ${changes ? changeListHTML(changes.items, changes.whole) : detail ? `<div class="mt-approval-args"><pre>${escapeHtml(detail)}</pre></div>` : args ? `<div class="mt-approval-args">${args}</div>` : ''}
      <div class="mt-approval-options" role="listbox">
        ${CHOICES.map(([id, label, tip], i) => `<div class="mt-approval-option" role="option" tabindex="-1" data-choice="${id}"${tip() && !(changes && id === 'allow') ? ` title="${escapeHtml(tip())}"` : ''}><span class="mt-approval-key">${i + 1}</span><span class="mt-approval-label">${escapeHtml(label())}</span></div>`).join('')}
        <input type="text" class="text_pole mt-approval-reason" placeholder="${escapeHtml(changes && !changes.whole ? t('Tell the AI why (for what is not applied)') : t('Deny and tell the AI what to do instead'))}" />
      </div>
      <small class="mt-faint">${t('Esc to deny')}</small>`;
    const options = [...root.querySelectorAll<HTMLElement>('.mt-approval-option')];
    const reason = root.querySelector<HTMLInputElement>('.mt-approval-reason')!;
    const picks = [...root.querySelectorAll<HTMLInputElement>('.mt-change-pick')];
    const approved = () => changes ? (changes.whole ? changes.items.map(i => i.id) : picks.filter(p => p.checked).map(p => p.closest<HTMLElement>('.mt-change')!.dataset.id!)) : [];
    /** with a change list, the first two options apply the checked changes */
    const relabel = () => {
      if (!changes) return;
      const n = approved().length;
      const label = options[0].querySelector('.mt-approval-label')!;
      label.textContent = changes.whole ? t('Allow') : n === changes.items.length ? t('Apply all changes') : t`Apply the ${n} checked of ${changes.items.length}`;
      for (const o of options.slice(0, 2)) o.classList.toggle('disabled', n === 0);
    };
    relabel();
    let selected = 0;
    const select = (i: number, focus = true) => {
      selected = (i + options.length) % options.length;
      options.forEach((o, k) => o.setAttribute('aria-selected', String(k === selected)));
      if (focus) options[selected].focus();
    };
    const done = (choice: Choice) => {
      const ids = approved();
      if (changes && choice !== 'deny' && !ids.length) return;
      signal.removeEventListener('abort', stopped);
      offEnded();
      const focused = root.contains(document.activeElement);
      root.remove();
      if (focused) document.querySelector<HTMLElement>('#send_textarea')?.focus({ preventScroll: true });
      const why = reason.value.trim() || undefined;
      if (choice === 'deny') resolve({ allow: false, reason: why, approved: [] });
      else resolve({ allow: true, always: choice === 'always', approved: ids, ...(changes && ids.length < changes.items.length ? { reason: why } : {}) });
    };
    const stopped = () => done('deny');
    signal.addEventListener('abort', stopped, { once: true });
    const offEnded = eventSource.on(tavern_events.GENERATION_ENDED, () => { if (st.session?.generationSignal !== signal) stopped(); });

    options.forEach((o, i) => {
      o.addEventListener('click', () => done(CHOICES[i][0]));
      o.addEventListener('mouseenter', () => select(i, false));
    });
    for (const head of root.querySelectorAll<HTMLElement>('.mt-change-head')) {
      head.addEventListener('click', e => {
        if ((e.target as HTMLElement).classList.contains('mt-change-pick')) return;
        head.parentElement!.classList.toggle('open');
      });
    }
    for (const pick of picks) pick.addEventListener('change', relabel);
    root.addEventListener('keydown', e => {
      const typing = e.target === reason;
      const onPick = (e.target as HTMLElement).classList?.contains('mt-change-pick');
      let handled = true;
      if (e.key === 'Escape') done('deny');
      else if (e.key === 'Enter' && !e.isComposing) done(typing ? (changes && !changes.whole && approved().length ? 'allow' : 'deny') : CHOICES[selected][0]);
      else if (onPick && e.key === ' ') handled = false;
      else if (!typing && e.key === 'ArrowDown') selected === options.length - 1 ? reason.focus() : select(selected + 1);
      else if (e.key === 'ArrowUp') typing ? select(options.length - 1) : select(selected - 1);
      else if (!typing && /^[1-3]$/.test(e.key)) done(CHOICES[Number(e.key) - 1][0]);
      else handled = false;
      // keep the chat's own keys (swipes, editing the last message) out of it
      if (handled) { e.preventDefault(); e.stopPropagation(); }
      else if (typing || onPick) e.stopPropagation();
    });

    const form = document.querySelector('#send_form');
    if (form?.parentElement) form.parentElement.insertBefore(root, form);
    else document.body.append(root);
    // keys go to the panel, unless the user is in the middle of typing something (an Enter would answer it)
    const active = document.activeElement as HTMLElement | null;
    const typingElsewhere = !!active && (active.isContentEditable || ('value' in active && !!(active as HTMLInputElement).value));
    select(0, !typingElsewhere);
  });
}
