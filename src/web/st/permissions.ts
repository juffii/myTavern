/**
 * Asking before an AI tool call does what its chat does not allow yet (core/agent/permissions.ts):
 * reading or changing a world book, preset or character card, running a slash command, changing or
 * deleting the chat's messages. While a tool call runs, the app's own entry points (api.ts
 * `checkAccess`) and every fetch to its server, from the page or a script's frame, are checked;
 * the user answers in a panel above the message box: allow (for this reply), always allow in this
 * chat, or deny with a reason the model reads. Outside tool calls nothing is asked.
 */
import type { AgentToolCall, PermissionAccess, PermissionTarget } from '@core/st/types';
import type { ChatSession } from '@core/session';
import { accessOfRequest, addGrant, allowedByMode, deniedMessage, GRANTS_KEY, includes, isGranted, pendingMessage, type Grant } from '@core/agent/permissions';
import { tavern_events } from '@core/events';
import { guardAccess, setUnguardedFetch } from '../api';
import { eventSource } from './bus';
import { t } from '../i18n';
import { st } from './state';
import { escapeHtml } from './util';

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
  if (target.kind === 'character' && !target.name) return t('create character cards');
  const name = target.kind === 'character' ? st.characters.find(c => c.avatar === target.name)?.name ?? target.name.replace(/\.png$/i, '') : target.name;
  const label = t`${t(KIND_LABELS[target.kind])} "${name}"`;
  if (access === 'run') return t`play-test ${label}`;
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
    const a = await ask(p.call, p.signal, target, access, detail);
    (p.call.access ??= []).push({ resource: { kind: target.kind, name: target.name }, access, allowed: a.allow });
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

guardAccess({ check, checkSync });

// ---- requests to the server ---------------------------------------------------------------------

/** Check a request about to be sent (a script's own fetch); none for other servers or other paths. */
function guardRequest(method: string, url: string, body?: unknown): Promise<void> {
  let u: URL;
  try { u = new URL(url, location.href); } catch { return Promise.resolve(); }
  if (u.origin !== location.origin) return Promise.resolve();
  const a = accessOfRequest(method, u.pathname, typeof body === 'string' ? body : undefined);
  return a ? check(a.target, a.access, a.target.kind === 'shell' ? commandOf(body) : undefined) : Promise.resolve();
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
setUnguardedFetch(pageFetch);
window.fetch = function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (!st.session?.activeToolCall) return isShellRequest(url) ? refused() : pageFetch.call(window, input, init);
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  return guardRequest(method, url, init?.body).then(() => pageFetch.call(window, input, init));
};
// script frames guard their own fetch with it (public/th/predefine.js); a message's frame is the chat
// rendering, not a tool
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

/**
 * Show the panel until the user answers, or the generation stops or ends (a denial): one asked for
 * a synchronous read is not waited for, and the reply may be over before the user answers.
 */
function ask(call: AgentToolCall, signal: AbortSignal, target: PermissionTarget, access: PermissionAccess, detail?: string): Promise<Answer> {
  return new Promise(resolve => {
    const args = argsHTML(call);
    const root = document.createElement('div');
    root.id = 'mt-approval';
    root.className = 'mt-approval';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', t('Permission request'));
    root.innerHTML = `
      <div class="mt-approval-head"><b>${escapeHtml(t`Allow the AI to ${accessLabel(target, access)}?`)}</b></div>
      <small class="mt-faint">${t`Requested by the tool ${`<code>${escapeHtml(call.name)}</code>`}`}</small>
      ${detail ? `<div class="mt-approval-args"><pre>${escapeHtml(detail)}</pre></div>` : args ? `<div class="mt-approval-args">${args}</div>` : ''}
      <div class="mt-approval-options" role="listbox">
        ${CHOICES.map(([id, label, tip], i) => `<div class="mt-approval-option" role="option" tabindex="-1" data-choice="${id}"${tip() ? ` title="${escapeHtml(tip())}"` : ''}><span class="mt-approval-key">${i + 1}</span>${escapeHtml(label())}</div>`).join('')}
        <input type="text" class="text_pole mt-approval-reason" placeholder="${escapeHtml(t('Deny and tell the AI what to do instead'))}" />
      </div>
      <small class="mt-faint">${t('Esc to deny')}</small>`;
    const options = [...root.querySelectorAll<HTMLElement>('.mt-approval-option')];
    const reason = root.querySelector<HTMLInputElement>('.mt-approval-reason')!;
    let selected = 0;
    const select = (i: number, focus = true) => {
      selected = (i + options.length) % options.length;
      options.forEach((o, k) => o.setAttribute('aria-selected', String(k === selected)));
      if (focus) options[selected].focus();
    };
    const done = (choice: Choice) => {
      signal.removeEventListener('abort', stopped);
      offEnded();
      const focused = root.contains(document.activeElement);
      root.remove();
      if (focused) document.querySelector<HTMLElement>('#send_textarea')?.focus({ preventScroll: true });
      resolve(choice === 'deny' ? { allow: false, reason: reason.value.trim() || undefined } : { allow: true, always: choice === 'always' });
    };
    const stopped = () => done('deny');
    signal.addEventListener('abort', stopped, { once: true });
    const offEnded = eventSource.on(tavern_events.GENERATION_ENDED, () => { if (st.session?.generationSignal !== signal) stopped(); });

    options.forEach((o, i) => {
      o.addEventListener('click', () => done(CHOICES[i][0]));
      o.addEventListener('mouseenter', () => select(i, false));
    });
    root.addEventListener('keydown', e => {
      const typing = e.target === reason;
      let handled = true;
      if (e.key === 'Escape') done('deny');
      else if (e.key === 'Enter' && !e.isComposing) done(typing ? 'deny' : CHOICES[selected][0]);
      else if (!typing && e.key === 'ArrowDown') selected === options.length - 1 ? reason.focus() : select(selected + 1);
      else if (e.key === 'ArrowUp') typing ? select(options.length - 1) : select(selected - 1);
      else if (!typing && /^[1-3]$/.test(e.key)) done(CHOICES[Number(e.key) - 1][0]);
      else handled = false;
      // keep the chat's own keys (swipes, editing the last message) out of it
      if (handled) { e.preventDefault(); e.stopPropagation(); }
      else if (typing) e.stopPropagation();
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
