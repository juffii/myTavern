/**
 * The permission mechanism (core/agent/permissions.ts), as an operating system's: while an AI tool call
 * runs, what it asks of the app is counted to the app the tool belongs to (st/apps.ts) and checked at the
 * app's entry points (api.ts `checkAccess`, every fetch to the server from the page or a script's frame,
 * the files, shell and preview APIs). What the app is always allowed is kept in the settings
 * (`appPermissions`); anything else is put to the user in a panel above the message box: allow for this
 * reply, always allow the app (this one, or all of its kind), or deny with a reason the model reads.
 * Outside tool calls nothing is asked.
 *
 * An app may add its own policy (`permissions.setPolicy`): asked first about each access of its tools, it
 * allows or denies, or asks the user its own question in the same panel. It cannot reach past what the
 * user allows the app: allowed by the policy but not by the user, the access is still asked about.
 *
 * The chat's folders (st/files.ts) are the user's to give: opened for the chat, its tools may read and
 * change them without the app being allowed more. A change shown to the user (a write's change list,
 * core/agent/review.ts) may be applied in part.
 */
import type { AgentToolCall, PermissionAccess, PermissionTarget } from '@core/st/types';
import type { ChatSession } from '@core/session';
import { accessOfRequest, addGrant, deniedMessage, describeAccess, FULL_ACCESS, isGranted, KIND_NAMES, partialMessage, unaskedMessage, type AppPermissions, type Grant } from '@core/agent/permissions';
import { describeItems, diffStats, lineDiff, type ChangeItem } from '@core/agent/review';
import { tavern_events } from '@core/events';
import { guardAccess, isAppRequest } from '../api';
import { eventSource } from './bus';
import { t } from '../i18n';
import { st } from './state';
import { escapeHtml } from './util';
import { installFrameGuard } from './frame-guard';
import { TAB } from './tab-page';
import { appName, appOfFunction, PAGE_APP, type App } from './apps';
import type { FileReview } from './workbench';

export type { App, Grant };

let reviewSeq = 0;

// ---- apps and what they are allowed ------------------------------------------------------------

let ownerOf: (tool: string) => App | undefined = () => undefined;
/** How the app of a tool is found (the tool registry's owners: st/context.ts). */
export function setToolOwners(fn: (tool: string) => App | undefined): void {
  ownerOf = fn;
}

/** The tool call asking now: a subagent's call asks as itself, of the app of its own tool. */
const callOf = (session: ChatSession) => session.innerToolCall ?? session.activeToolCall;

/** The app of the tool call running in the open chat (or `session`'s); null outside tool calls. */
export function runningApp(session: ChatSession | null | undefined = st.session): App | null {
  const call = session && callOf(session);
  return call ? ownerOf(call.name) ?? PAGE_APP : null;
}

/** Every app the user has allowed something, by id. */
export const appPermissions = (): Record<string, AppPermissions> => st.settings?.appPermissions ?? {};

/** What `app` is always allowed. */
export const appGrants = (appId: string): Grant[] => appPermissions()[appId]?.grants ?? [];

async function saveApp(app: App, grants: Grant[]): Promise<void> {
  const { saveSettings } = await import('../store');
  const all = { ...appPermissions() };
  if (grants.length) all[app.id] = { name: app.name, grants };
  else delete all[app.id];
  await saveSettings({ appPermissions: all });
}

/** Always allow `app` `access` to `target` (name '*': all of its kind). */
export const grantApp = (app: App, target: Pick<Grant, 'kind' | 'name'>, access: PermissionAccess) =>
  saveApp(app, addGrant(appGrants(app.id), target, access));

/** Take back one of an app's grants. */
export const revokeGrant = (app: App, grant: Grant) =>
  saveApp(app, appGrants(app.id).filter(g => !(g.kind === grant.kind && g.name === grant.name && g.access === grant.access)));

/** Give an app everything without asking, or take that back. */
export const setFullAccess = (app: App, on: boolean) =>
  saveApp(app, on ? [FULL_ACCESS] : appGrants(app.id).filter(g => !(g.kind === '*' && g.name === '*' && g.access === '*')));

/** Take back everything an app was allowed. */
export const forgetApp = (app: App) => saveApp(app, []);

const KIND_LABELS = { world: 'Lorebook', preset: 'Preset', character: 'Character card' } as const;

/** What the access is, for the user: "change Lorebook "Dragons"". */
export function accessLabel(target: PermissionTarget, access: PermissionAccess): string {
  if (target.kind === 'messages') return access === 'delete' ? t('delete messages of this chat') : t('change messages of this chat');
  if (target.kind === 'command') return t`run the slash command ${`/${target.name}`}`;
  if (target.kind === 'shell') return t('run commands on this computer');
  if (target.kind === 'plugin') return t`call the server plugin "${target.name}"`;
  if (target.kind === 'web') return target.name ? t`read pages from ${target.name}` : t('search the web');
  if (target.kind === 'files') return access === 'read' ? t`read files in ${target.name}` : t`change files in ${target.name}`;
  if (target.kind === 'character' && !target.name) return t('create character cards');
  const name = target.kind === 'character' ? st.characters.find(c => c.avatar === target.name)?.name ?? target.name.replace(/\.png$/i, '') : target.name;
  const label = t`${t(KIND_LABELS[target.kind])} "${name}"`;
  if (access === 'run') return t`play ${label} in a tab (run its scripts, send its prompts to the AI, save its chats)`;
  return access === 'read' ? t`read ${label}` : t`change ${label}`;
}

/** What the access is to every one of its kind, for the user: "change all lorebooks"; null when the kind has one. */
export function allOfKindLabel(target: PermissionTarget, access: PermissionAccess): string | null {
  const verb = access === 'read' ? 'read' : 'change';
  switch (target.kind) {
    case 'world': return verb === 'read' ? t('read all lorebooks') : t('change all lorebooks');
    case 'preset': return verb === 'read' ? t('read all presets') : t('change all presets');
    case 'character':
      if (access === 'run') return t('play any character card in a tab');
      return target.name ? (verb === 'read' ? t('read all character cards') : t('change all character cards')) : null;
    case 'files': return verb === 'read' ? t('read files anywhere on this computer') : t('change files anywhere on this computer');
    case 'web': return target.name ? t('read pages from any website') : null;
    case 'command': return t('run any slash command');
    case 'plugin': return t('call any server plugin');
    default: return null;
  }
}

/** What a grant allows, for the user (the agent panel). */
export function grantLabel(g: Grant): string {
  if (g.kind === '*') return t('Everything, without asking');
  const access = g.access === '*' ? 'write' : g.access;
  if (g.name === '*') return allOfKindLabel({ kind: g.kind, name: '*' }, access) ?? `${KIND_NAMES[g.kind]}: *`;
  return accessLabel({ kind: g.kind, name: g.name }, access);
}

// ---- policies -----------------------------------------------------------------------------------

/** A choice an app offers in its question (besides deny, which the panel always has). */
export interface AppChoice {
  id: string;
  label: string;
  /** shown on hover */
  hint?: string;
}

/** What the user answered: the choice (null: denied), what they said, and the parts of a change list applied. */
export interface AppAnswer {
  choice: string | null;
  reason?: string;
  approved: string[];
}

/** An access of an app's tool, put to its policy. */
export interface AccessRequest {
  app: App;
  /** the tool call making it */
  tool: { name: string; args: unknown };
  target: PermissionTarget;
  access: PermissionAccess;
  /** the command, or the file's path */
  detail?: string;
  /** the change list of a write, when it is shown */
  changes?: { items: ChangeItem[]; whole: boolean };
  /** whether the user allows the app this (always, or in this reply, or it is in the chat's folders) */
  granted: boolean;
  /** what the access is, for the model */
  description: string;
  /**
   * Ask the user in the panel, with the app's choices (and deny). When the user has not allowed the app
   * this yet, the same panel asks that too, its own choices first: any choice but deny allows it once.
   * With a change list, the answer has the parts the user checked; they are the ones applied.
   */
  ask(choices: AppChoice[]): Promise<AppAnswer>;
  /** the verdict denying it, with what the user said (for the model) */
  deny(reason?: string): Verdict;
}

/** A policy's verdict: allowed (with the parts of a change list to apply), or denied with a message for the model. */
export type Verdict = { allow: true; approved?: string[] } | { allow: false; message: string };
export type Policy = (request: AccessRequest) => Verdict | Promise<Verdict>;

const policies = new Map<string, Policy>();

/** An app's policy, the app known by where `policy` was made. Returns the app. */
export function setPolicy(policy: Policy | null, app?: App): App {
  const owner = app ?? appOfFunction(policy);
  if (policy) policies.set(owner.id, policy);
  else policies.delete(owner.id);
  return owner;
}

// ---- deciding -----------------------------------------------------------------------------------

/** What was allowed once in each reply (by its generation's signal), and the questions waiting, by key. */
const replies = new WeakMap<AbortSignal, { once: Set<string>; consents: Map<string, Promise<boolean>> }>();
const keyOf = (app: App, target: PermissionTarget, access: PermissionAccess) => `${app.id}\u0000${access}\u0000${target.kind}\u0000${target.name}`;

function replyOf(signal: AbortSignal) {
  let r = replies.get(signal);
  if (!r) replies.set(signal, (r = { once: new Set(), consents: new Map() }));
  return r;
}

/** Allowed in this reply: by an answer for it, or for an access that includes it (changing a book: reading it). */
const allowedOnce = (once: Set<string>, app: App, target: PermissionTarget, access: PermissionAccess) =>
  once.has(keyOf(app, target, access)) || (access === 'read' && once.has(keyOf(app, target, 'write')));

/** the choices of the panel when it asks for the user's permission */
const ALLOW = 'mytavern:allow', ALWAYS = 'mytavern:always', ALWAYS_ALL = 'mytavern:always-all';

function consentChoices(app: App, target: PermissionTarget, access: PermissionAccess, changes: boolean): AppChoice[] {
  const name = appName(app);
  const all = allOfKindLabel(target, access);
  return [
    // a change list's allow is for this change: the next write is shown too
    { id: ALLOW, label: t('Allow'), hint: changes ? t('This change only') : t('For the rest of this reply') },
    { id: ALWAYS, label: t`Always allow ${name}`, hint: t`Kept for ${name}; can be withdrawn in the Agent panel` },
    ...(all ? [{ id: ALWAYS_ALL, label: t`Always allow ${name} to ${all}`, hint: t`Kept for ${name}; can be withdrawn in the Agent panel` }] : []),
  ];
}

let queue: Promise<unknown> = Promise.resolve();

interface Deciding {
  session: ChatSession;
  call: AgentToolCall;
  signal: AbortSignal;
  app: App;
  target: PermissionTarget;
  access: PermissionAccess;
  detail?: string;
  changes?: { items: ChangeItem[]; whole: boolean };
}

/** An answer, and whether it gave the user's permission (myTavern's) for the access. */
type Answered = AppAnswer & { consented: boolean };

/**
 * Put a question to the user, one at a time. With `consent`, it asks for the user's permission too: an
 * answer other than deny allows the access in this reply (a change list: this change, and reading it in
 * this reply), or always for the app.
 */
function question(d: Deciding, wantsConsent: boolean, choices: AppChoice[]): Promise<Answered> {
  const run = async (): Promise<Answered> => {
    const reply = replyOf(d.signal);
    // allowed meanwhile by an earlier question
    const consent = wantsConsent && !isGranted(appGrants(d.app.id), d.target, d.access) && !allowedOnce(reply.once, d.app, d.target, d.access);
    if (!consent && !choices.length) return { choice: ALLOW, approved: d.changes?.items.map(i => i.id) ?? [], consented: true };
    if (d.signal.aborted) return { choice: null, approved: [], consented: false };
    const all = [...(consent ? consentChoices(d.app, d.target, d.access, !!d.changes) : []), ...choices];
    const a = await ask(d, all, consent);
    // read-only calls running together: which of them asked cannot be told, so each records it
    const calls = !d.changes && d.session.runningToolCalls.length > 1 ? d.session.runningToolCalls : [d.call];
    for (const c of calls) (c.access ??= []).push({ resource: { kind: d.target.kind, name: d.target.name }, access: d.access, allowed: a.choice !== null });
    if (consent && a.choice !== null) {
      reply.once.add(keyOf(d.app, d.target, d.changes ? 'read' : d.access));
      if (a.choice === ALWAYS) await grantApp(d.app, d.target, d.access);
      if (a.choice === ALWAYS_ALL) await grantApp(d.app, { kind: d.target.kind, name: '*' }, d.access);
    }
    return { ...a, consented: !consent || a.choice !== null };
  };
  const answer = queue.then(run);
  queue = answer.catch(() => {});
  return answer;
}

/**
 * Whether the tool call running may make this access, asking what has to be asked; the parts of a change
 * list to apply (all of them outside tool calls). Throws a message for the model when it may not.
 */
async function decide(target: PermissionTarget, access: PermissionAccess, opts: { detail?: string; changes?: { items: ChangeItem[]; whole: boolean }; granted?: boolean } = {}): Promise<string[]> {
  const all = opts.changes?.items.map(i => i.id) ?? [];
  const session = st.session;
  const call = session && callOf(session);
  const signal = session?.generationSignal;
  if (!session || !call || !signal) return all;
  const app = ownerOf(call.name) ?? PAGE_APP;
  const d: Deciding = { session, call, signal, app, target, access, detail: opts.detail, changes: opts.changes };
  const reply = replyOf(signal);
  const granted = () => !!opts.granted || isGranted(appGrants(app.id), target, access) || allowedOnce(reply.once, app, target, access);
  // a tool's own tab has nobody to ask: what playing a card needs is allowed, the rest only when granted
  if (TAB) {
    if (granted() || (target.kind !== 'shell' && target.kind !== 'plugin' && target.kind !== 'files')) return all;
    throw new Error(unaskedMessage(target, access));
  }

  let approved = all;
  /** what the user said in the last answer */
  let said: string | undefined;
  /** the user gave their permission for this access in a question asked for it */
  let consented = false;
  const answered = (a: Answered) => {
    said = a.reason;
    if (a.choice !== null && a.consented) consented = true;
    // the parts the user checked are the ones applied
    if (opts.changes && a.choice !== null) approved = approved.filter(id => a.approved.includes(id));
    return a;
  };
  const policy = policies.get(app.id);
  if (policy) {
    const verdict = await policy({
      app, tool: { name: call.name, args: call.args }, target, access, detail: opts.detail, changes: opts.changes,
      granted: granted(), description: describeAccess(target, access),
      ask: async choices => {
        const { consented: _, ...a } = answered(await question(d, true, choices));
        return a;
      },
      deny: reason => ({ allow: false, message: deniedMessage(target, access, reason) }),
    });
    if (!verdict.allow) throw new Error(verdict.message);
    if (verdict.approved) approved = approved.filter(id => verdict.approved!.includes(id));
  }
  if (!consented && !granted()) {
    // several calls running together asking the same: one question
    const key = keyOf(app, target, access);
    let pending = reply.consents.get(key);
    if (!pending) {
      pending = question(d, true, []).then(a => answered(a).choice !== null);
      reply.consents.set(key, pending);
      void pending.finally(() => reply.consents.delete(key));
    }
    if (!(await pending)) throw new Error(deniedMessage(target, access, said));
  }
  if (opts.changes && approved.length < all.length) {
    if (!approved.length) throw new Error(deniedMessage(target, access, said));
    const left = opts.changes.items.filter(i => !approved.includes(i.id));
    (call.notes ??= []).push(partialMessage(target, describeItems(left), said));
  }
  return approved;
}

/** Whether the running tool call's app is allowed `access` to `target` without asking (for apps). */
export function hasPermission(target: PermissionTarget, access: PermissionAccess): boolean {
  const app = runningApp();
  const signal = st.session?.generationSignal;
  if (!app) return true;
  return isGranted(appGrants(app.id), target, access) || (!!signal && allowedOnce(replyOf(signal).once, app, target, access));
}

/** A write to `target` is shown as a change list when its app has a policy or the user has to allow it. */
function reviews(target: PermissionTarget): boolean {
  const app = runningApp();
  return !!app && !TAB && (policies.has(app.id) || !hasPermission(target, 'write'));
}

guardAccess({
  check: (target, access, detail, opts) => decide(target, access, { detail, granted: opts?.granted }).then(() => {}),
  reviews,
  review: (target, items, whole, opts) => decide(target, 'write', { changes: { items, whole }, granted: opts?.granted }),
});

/** What apps use (`SillyTavern.getContext().permissions`). */
export const permissions = {
  /** Set the calling app's policy (the app known by where `policy` was made); returns the app, and how to take it away. */
  setPolicy: (policy: Policy) => {
    const app = setPolicy(policy);
    return { ...app, remove: () => { if (policies.get(app.id) === policy) policies.delete(app.id); } };
  },
  /** whether the app of the tool call running is allowed this without asking */
  has: hasPermission,
  /** the app of the tool call running, if any */
  app: () => runningApp(),
  /** what an access is, for the model and for the user */
  describe: (target: PermissionTarget, access: PermissionAccess) => ({ model: describeAccess(target, access), user: accessLabel(target, access) }),
};

// ---- requests to the server ---------------------------------------------------------------------

/** Check a request about to be sent (a script's own fetch); none for other servers or other paths. */
function guardRequest(method: string, url: string, body?: unknown): Promise<void> {
  let u: URL;
  try { u = new URL(url, location.href); } catch { return Promise.resolve(); }
  if (u.origin !== location.origin) return Promise.resolve();
  const a = accessOfRequest(method, u.pathname + u.search, typeof body === 'string' ? body : formText(body));
  return a ? decide(a.target, a.access, { detail: a.target.kind === 'shell' ? commandOf(body) : undefined }).then(() => {}) : Promise.resolve();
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

/** A question for the user: what `showAsk` shows. */
export interface AskRequest {
  call: AgentToolCall;
  /** read-only calls running together, any of which may be the one asking; else [call] */
  together: AgentToolCall[];
  /** the app the tool belongs to, by name */
  app: string;
  target: PermissionTarget;
  access: PermissionAccess;
  detail?: string;
  changes?: { items: ChangeItem[]; whole: boolean };
  /** the choices, in order (deny is always there) */
  choices: AppChoice[];
  /** whether it asks for the user's permission (myTavern's), not only the app's question */
  consent: boolean;
}

/** Ask until the user answers, or the generation stops or ends (a denial). */
function ask(d: Deciding, choices: AppChoice[], consent: boolean): Promise<AppAnswer> {
  // read-only calls running together (of the chat, not of a subagent): any of them may be the one asking
  const running = d.session.runningToolCalls;
  const together = !d.changes && running.length > 1 && running.includes(d.call) ? running : [d.call];
  const request: AskRequest = { call: d.call, together, app: appName(d.app), target: d.target, access: d.access, detail: d.detail, changes: d.changes, choices, consent };
  const ended = new AbortController();
  const stop = () => ended.abort();
  if (d.signal.aborted) stop();
  d.signal.addEventListener('abort', stop, { once: true });
  const offEnded = eventSource.on(tavern_events.GENERATION_ENDED, () => { if (st.session?.generationSignal !== d.signal) stop(); });
  return showAsk(request, ended.signal).finally(() => {
    d.signal.removeEventListener('abort', stop);
    offEnded();
  });
}

/**
 * Show the panel until the user answers or `signal` aborts (a denial). With `changes`, it lists them:
 * the user applies the checked ones (all of them when `whole`).
 */
export function showAsk({ call, together, app, target, access, detail, changes, choices, consent }: AskRequest, signal: AbortSignal): Promise<AppAnswer> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve({ choice: null, approved: [] });
    const args = changes ? '' : together.map(c => (together.length > 1 ? `<small><code>${escapeHtml(c.name)}</code></small>` : '') + argsHTML(c)).join('');
    const all = [...choices, { id: '', label: t('Deny'), hint: '' }];
    const root = document.createElement('div');
    root.id = 'mt-approval';
    root.className = `mt-approval${changes ? ' mt-approval-changes' : ''}`;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', t('Permission request'));
    const count = changes && !changes.whole ? ` · ${escapeHtml(changes.items.length === 1 ? t`1 change` : t`${changes.items.length} changes`)}` : '';
    const by = together.length > 1 ? t`Requested by one of ${together.length} tool calls running together` : t`Requested by the tool ${`<code>${escapeHtml(call.name)}</code>`}`;
    root.innerHTML = `
      <div class="mt-approval-head">${consent ? '<i class="fa-solid fa-shield-halved mt-approval-shield"></i> ' : ''}<b>${escapeHtml(t`Allow ${app} to ${accessLabel(target, access)}?`)}</b></div>
      <small class="mt-faint">${by}${count}</small>
      ${changes ? changeListHTML(changes.items, changes.whole) : detail ? `<div class="mt-approval-args"><pre>${escapeHtml(detail)}</pre></div>` : args ? `<div class="mt-approval-args">${args}</div>` : ''}
      <div class="mt-approval-options" role="listbox">
        ${all.map((c, i) => `<div class="mt-approval-option" role="option" tabindex="-1" data-choice="${escapeHtml(c.id)}"${c.hint ? ` title="${escapeHtml(c.hint)}"` : ''}><span class="mt-approval-key">${i + 1}</span><span class="mt-approval-label">${escapeHtml(c.label)}</span></div>`).join('')}
        <input type="text" class="text_pole mt-approval-reason" placeholder="${escapeHtml(changes && !changes.whole ? t('Tell the AI why (for what is not applied)') : t('Deny and tell the AI what to do instead'))}" />
      </div>
      <small class="mt-faint">${t('Esc to deny')}</small>`;
    const options = [...root.querySelectorAll<HTMLElement>('.mt-approval-option')];
    const reason = root.querySelector<HTMLInputElement>('.mt-approval-reason')!;
    const picks = [...root.querySelectorAll<HTMLInputElement>('.mt-change-pick')];
    const approved = () => changes ? (changes.whole ? changes.items.map(i => i.id) : picks.filter(p => p.checked).map(p => p.closest<HTMLElement>('.mt-change')!.dataset.id!)) : [];
    /** with a change list, the choices that allow apply the checked changes */
    const relabel = () => {
      if (!changes) return;
      const n = approved().length;
      if (!changes.whole) {
        const label = options[0].querySelector('.mt-approval-label')!;
        label.textContent = n === changes.items.length ? all[0].label : `${all[0].label} · ${t`Apply the ${n} checked of ${changes.items.length}`}`;
      }
      for (const o of options.slice(0, -1)) o.classList.toggle('disabled', n === 0);
    };
    relabel();
    let selected = 0;
    const select = (i: number, focus = true) => {
      selected = (i + options.length) % options.length;
      options.forEach((o, k) => o.setAttribute('aria-selected', String(k === selected)));
      if (focus) options[selected].focus();
    };
    let reviewed: (() => void) | null = null;
    /** `i`: the choice picked (the last one denies) */
    const done = (i: number) => {
      const deny = i >= all.length - 1;
      const ids = approved();
      if (changes && !deny && !ids.length) return;
      reviewed?.();
      signal.removeEventListener('abort', stopped);
      const focused = root.contains(document.activeElement);
      root.remove();
      if (focused) document.querySelector<HTMLElement>('#send_textarea')?.focus({ preventScroll: true });
      const why = reason.value.trim() || undefined;
      if (deny) resolve({ choice: null, reason: why, approved: [] });
      else resolve({ choice: all[i].id, approved: ids, ...(changes && ids.length < changes.items.length ? { reason: why } : {}) });
    };
    const stopped = () => done(all.length - 1);
    signal.addEventListener('abort', stopped, { once: true });
    // changes to files on disk: each also gets a diff in the workbench, answered there or here
    if (changes && target.kind === 'files') {
      const pickOf = (id: string) => picks.find(p => p.closest<HTMLElement>('.mt-change')?.dataset.id === id);
      const review: FileReview = {
        id: String(++reviewSeq),
        items: changes.items,
        whole: changes.whole,
        picked: id => changes.whole || !!pickOf(id)?.checked,
        pick: (id, on) => {
          const p = pickOf(id);
          if (p) { p.checked = on; relabel(); }
        },
        answer: (allow, why) => {
          if (why !== undefined) reason.value = why;
          done(allow ? 0 : all.length - 1);
        },
      };
      const finished = new Promise<void>(resolve => { reviewed = resolve; });
      void import('./workbench').then(m => m.showFileReview(review, finished));
    }

    options.forEach((o, i) => {
      o.addEventListener('click', () => done(i));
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
      if (e.key === 'Escape') done(all.length - 1);
      else if (e.key === 'Enter' && !e.isComposing) done(typing ? (changes && !changes.whole && approved().length ? 0 : all.length - 1) : selected);
      else if (onPick && e.key === ' ') handled = false;
      else if (!typing && e.key === 'ArrowDown') selected === options.length - 1 ? reason.focus() : select(selected + 1);
      else if (e.key === 'ArrowUp') typing ? select(options.length - 1) : select(selected - 1);
      else if (!typing && /^[1-9]$/.test(e.key) && Number(e.key) <= all.length) done(Number(e.key) - 1);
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
