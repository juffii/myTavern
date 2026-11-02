/**
 * Context compression, made ahead and applied later.
 *
 * A summary covers every message up to the last one it names (by myTavern id). It is written by the
 * chat's own model from the chat's next request with a summarizing instruction appended (see the
 * context manager), so that request reads the prompt cache of the last reply. The summary then waits
 * as pending while the chat goes on unchanged; once enough followed it, it is applied and the prompt
 * carries it in place of the messages it covers. Nothing is deleted from the chat: summaries live in
 * the chat header (`chat_metadata.mytavern_context`). A pending summary whose messages were edited,
 * swiped or deleted since is outdated and never applied.
 */
import type { ChatMessage } from '../st/types';
import { depthUnits, isActiveMessage, isDepthMessage, isPendingUnit } from '../st/history';
import type { LLMMessage } from '../llm/types';
import { hashString } from './cache';
import type { PromptEntry, Threshold, ThresholdUnit } from './settings';

export const STATE_KEY = 'mytavern_context';
/** id of the synthetic message that carries the summary in the prompt */
export const SUMMARY_MESSAGE_ID = 'mytavern-context-summary';

/** What the provider reported for the summarizing request. */
export interface CompactionUsage {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  /** ms */
  duration: number;
}

export interface Summary {
  id: string;
  text: string;
  /** the last message it covers; it stands for every message up to this one */
  toId: string;
  /** the first message it adds to the summary before it (its fingerprint starts here) */
  fromId?: string;
  /** index of the last message when it was made (display only) */
  toIndex: number;
  /** messages it covers */
  messages: number;
  /** prompt tokens of what it replaces (the summary before it and the messages it adds) */
  sourceTokens: number;
  tokens: number;
  createdAt: number;
  appliedAt?: number;
  model?: string;
  /** connection profile name */
  profile?: string;
  auto?: boolean;
  /** focus instructions of this run */
  instructions?: string;
  /** the messages it adds, as they were summarized */
  fingerprint?: string;
  usage?: CompactionUsage;
}

export interface ChatContextState {
  version: 2;
  /** every applied summary, oldest first: the newest one whose last message is in the chat is in effect, the others are fallbacks and undo steps */
  summaries: Summary[];
  /** made, not applied yet */
  pending?: Summary;
  /** compression is off for this chat */
  disabled?: boolean;
}

const idOf = (m: ChatMessage | undefined) => m?.extra?.mytavern?.id;

/** The first version kept per-range summaries (rolling or segments): their text becomes one applied summary. */
function migrate(old: Record<string, any>): ChatContextState {
  const records = (Array.isArray(old.summaries) ? old.summaries : []).filter((r: any) => r && !r.disabled && typeof r.text === 'string' && typeof r.toId === 'string');
  const state: ChatContextState = { version: 2, summaries: [], ...(old.disabled ? { disabled: true } : {}) };
  if (records.length) {
    const last = records.at(-1);
    const sum = (key: string) => records.reduce((n: number, r: any) => n + (Number(r[key]) || 0), 0);
    state.summaries.push({
      id: String(last.id ?? 'migrated'), text: records.map((r: any) => r.text.trim()).join('\n\n'), toId: last.toId, toIndex: Number(last.toIndex) || 0,
      messages: sum('messages'), sourceTokens: sum('sourceTokens'), tokens: sum('tokens'), createdAt: Number(last.createdAt) || 0, appliedAt: Number(last.createdAt) || 0,
      ...(typeof last.model === 'string' ? { model: last.model } : {}),
    });
  }
  return state;
}

/** The chat's context state, created (or migrated) on first use. */
export function chatState(metadata: Record<string, any>): ChatContextState {
  const s = metadata[STATE_KEY];
  if (!s || typeof s !== 'object' || s.version !== 2) metadata[STATE_KEY] = s && typeof s === 'object' ? migrate(s) : { version: 2, summaries: [] };
  const state = metadata[STATE_KEY] as ChatContextState;
  if (!Array.isArray(state.summaries)) state.summaries = [];
  return state;
}

/** The chat's context state without creating or migrating it in place. */
export function peekState(metadata: Record<string, any> | undefined): ChatContextState {
  const s = metadata?.[STATE_KEY];
  if (!s || typeof s !== 'object') return { version: 2, summaries: [] };
  if (s.version !== 2) return migrate(s);
  return { ...s, summaries: Array.isArray(s.summaries) ? s.summaries : [] };
}

/** Messages `from`..`to` (chat indices) hashed: edits, swipes, hiding and deletions change it. */
export function fingerprint(chat: ChatMessage[], from: number, to: number): string {
  const parts: string[] = [];
  for (let i = Math.max(0, from); i <= to && i < chat.length; i++) {
    const m = chat[i];
    parts.push(`${idOf(m) ?? ''}\u0001${m.is_system ? 1 : 0}\u0001${m.mes ?? ''}`);
  }
  return hashString(parts.join('\u0002'));
}

export type Outdated = 'changed' | 'gone' | 'covered';

export interface PendingCoverage {
  summary: Summary;
  /** its last message; -1 when that is gone */
  to: number;
  /** why it can no longer be applied */
  outdated?: Outdated;
}

export interface Coverage {
  /** the applied summary in effect */
  summary: Summary | null;
  /** the last message it covers; -1 = nothing compressed */
  boundary: number;
  pending: PendingCoverage | null;
}

export function coverage(chat: ChatMessage[], state: ChatContextState): Coverage {
  const index = new Map<string, number>();
  const shown = new Set<string>();
  chat.forEach((m, i) => {
    const id = idOf(m);
    if (!id) return;
    index.set(id, i);
    if (isActiveMessage(m, chat)) shown.add(id);
  });
  // a summary ends at a message of the history shown: one ending in the steps of a reply's other swipe is not in effect
  const lastOf = (id: string) => (shown.has(id) ? index.get(id) : undefined);
  let summary: Summary | null = null;
  let boundary = -1;
  for (let k = state.summaries.length - 1; k >= 0; k--) {
    const at = lastOf(state.summaries[k].toId);
    if (at !== undefined) { summary = state.summaries[k]; boundary = at; break; }
  }
  let pending: PendingCoverage | null = null;
  if (state.pending) {
    const p = state.pending;
    const to = lastOf(p.toId) ?? -1;
    const from = p.fromId ? index.get(p.fromId) : 0;
    const outdated: Outdated | undefined = to < 0 || from === undefined || from > to ? 'gone'
      : to <= boundary ? 'covered'
      : p.fingerprint && fingerprint(chat, from, to) !== p.fingerprint ? 'changed' : undefined;
    pending = { summary: p, to, ...(outdated ? { outdated } : {}) };
  }
  return { summary, boundary, pending };
}

/** Fill `{{key}}` placeholders (case-insensitive); unknown macros are left for the ST macro engine. */
export function fillTemplate(template: string, vars: Record<string, string | number>): string {
  const lower = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, key: string) => lower[key.toLowerCase()] ?? m);
}

export interface ApplyOptions {
  /** 'history': the summary takes the place of the covered messages; otherwise it is injected elsewhere */
  inHistory: boolean;
  role: 'system' | 'user' | 'assistant';
  template: string;
  userName: string;
  charName: string;
}

export interface ApplyResult {
  chat: ChatMessage[];
  /** messages left out */
  removed: number;
  summary: Summary | null;
}

/**
 * The prompt's chat with the summary in effect: the messages it covers are left out and, in history
 * mode, one summary message takes their place. Kept messages are not copied or changed.
 */
export function applySummary(chat: ChatMessage[], state: ChatContextState, opts: ApplyOptions): ApplyResult {
  const cov = coverage(chat, state);
  const text = cov.summary?.text.trim();
  if (state.disabled || !cov.summary || !text) return { chat, removed: 0, summary: null };
  const rest = chat.slice(cov.boundary + 1);
  const removed = cov.boundary + 1;
  if (!opts.inHistory) return { chat: rest, removed, summary: cov.summary };
  const message = summaryMessage(fillTemplate(opts.template, { summary: text, last_index: cov.boundary, message_count: removed }), opts);
  return { chat: [message, ...rest], removed, summary: cov.summary };
}

function summaryMessage(text: string, opts: ApplyOptions): ChatMessage {
  return {
    name: opts.role === 'user' ? opts.userName : opts.role === 'assistant' ? opts.charName : 'System',
    is_user: opts.role === 'user',
    is_system: false,
    send_date: '',
    mes: text,
    extra: { ...(opts.role === 'system' ? { type: 'narrator' } : {}), mytavern: { schemaVersion: 1, id: SUMMARY_MESSAGE_ID } },
  };
}

export interface ToolClearingOptions {
  keep: number;
  /** the cleared part grows this many records at a time */
  batch: number;
  minChars: number;
  placeholder: string;
  /** also string arguments of at least `minChars` (a file written in full) */
  params?: boolean;
}

/** A call's arguments with long string values replaced; null when nothing is long (or they are not a JSON object). */
function clearParams(parameters: string, minChars: number): string | null {
  let args: unknown;
  try { args = JSON.parse(parameters); } catch { return null; }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  let changed = false;
  const out = Object.fromEntries(Object.entries(args).map(([k, v]) => {
    if (typeof v !== 'string' || v.length < minChars) return [k, v];
    changed = true;
    return [k, `[较早的调用参数已清理，原有 ${v.length} 字]`];
  }));
  return changed ? JSON.stringify(out) : null;
}

/**
 * Anthropic-style tool result clearing: the results of all but the newest `keep` tool records are
 * replaced with a placeholder (only results of at least `minChars`; with `params`, long arguments
 * too). The cleared part grows `batch` records at a time, so the prompt (and its cache) changes once
 * per batch rather than with every tool call. Changed messages are copies.
 */
export function clearToolResults(chat: ChatMessage[], opts: ToolClearingOptions): { chat: ChatMessage[]; cleared: number } {
  // the records sent: a reply's other swipes do not count toward the newest ones
  const records = chat.flatMap((m, i) => (m.extra?.tool_invocations?.length && isDepthMessage(m, chat) ? [i] : []));
  const batch = Math.max(1, opts.batch);
  const old = new Set(records.slice(0, Math.floor(Math.max(0, records.length - opts.keep) / batch) * batch));
  if (!old.size) return { chat, cleared: 0 };
  let cleared = 0;
  const out = chat.map((m, i) => {
    if (!old.has(i)) return m;
    let changed = false;
    const invocations = m.extra!.tool_invocations!.map(inv => {
      // a picture weighs more than its short text: a result with pictures is cleared whatever its length
      const result = (inv.result ?? '').length >= opts.minChars || inv.images?.length ? fillTemplate(opts.placeholder, { name: inv.name }) : null;
      const parameters = opts.params && typeof inv.parameters === 'string' ? clearParams(inv.parameters, opts.minChars) : null;
      if (result === null && parameters === null) return inv;
      changed = true;
      cleared++;
      // a cleared result takes its pictures along
      const next = { ...inv, ...(result !== null ? { result } : {}), ...(parameters !== null ? { parameters } : {}) };
      if (result !== null) delete next.images;
      return next;
    });
    return changed ? { ...m, extra: { ...m.extra, tool_invocations: invocations } } : m;
  });
  return { chat: out, cleared };
}

// ---- thresholds ----------------------------------------------------------------------------------

/** The last message a summary made now may cover: the end of the chat, before a response still being generated. */
export function lastSettled(chat: ChatMessage[]): number {
  const depth = chat.flatMap((m, i) => (isDepthMessage(m, chat) ? [i] : []));
  const units = depthUnits(depth, i => chat[i]);
  const last = units.at(-1);
  const settled = last && isPendingUnit(last.map(i => chat[i])) ? units.at(-2) : last;
  return settled?.at(-1) ?? -1;
}

/**
 * The last message a summary made between two tool steps covers: the last one before the step's
 * latest tool record (`recordId`) that reaches prompts; an earlier swipe's records may sit in between.
 */
export function settledBefore(chat: ChatMessage[], recordId: string | undefined): number {
  const at = recordId ? chat.findIndex(m => idOf(m) === recordId) : -1;
  return chat.findLastIndex((m, i) => i < at && isDepthMessage(m, chat));
}

/**
 * The last message a summary made before sending `request` (the chat a generation is about to send,
 * a copy of `chat`) covers: everything before the request's own turn (its input, or the reply it
 * continues); between two tool steps, everything before the step's latest tool record.
 */
export function requestBoundary(chat: ChatMessage[], request: ChatMessage[]): number {
  const last = request.findLast(m => isDepthMessage(m, request));
  if (last?.extra?.tool_invocations?.length) return settledBefore(chat, idOf(last));
  const depth = request.flatMap((m, i) => (isDepthMessage(m, request) ? [i] : []));
  const turn = depthUnits(depth, i => request[i]).at(-1)?.[0];
  return turn === undefined ? -1 : settledBefore(chat, idOf(request[turn]));
}

/** Model replies after chat index `after` (a response with tool steps counts once). */
export function roundsAfter(chat: ChatMessage[], after: number): number {
  const depth = chat.flatMap((m, i) => (i > after && isDepthMessage(m, chat) ? [i] : []));
  return depthUnits(depth, i => chat[i]).filter(u => u.every(i => !chat[i].is_user)).length;
}

export interface Progress {
  unit: ThresholdUnit;
  /** tokens or replies so far */
  current: number;
  /** where it triggers */
  target: number;
  due: boolean;
}

/** How far a threshold is: `tokens` count toward percent (of the context window) and token thresholds, `rounds` toward reply ones. */
export function measure(t: Threshold, at: { tokens: number; rounds: number; window: number }): Progress {
  const target = t.unit === 'percent' ? Math.round((t.value / 100) * at.window) : t.value;
  const current = t.unit === 'rounds' ? at.rounds : at.tokens;
  return { unit: t.unit, current, target, due: current >= target };
}

// ---- the summarizing request ---------------------------------------------------------------------

export interface PromptInput {
  /** standing and per-run focus instructions */
  instructions: string;
  targetLength: number;
  /** the request carries tools (the chat's), which must not be called */
  tools?: boolean;
  /** ST macro substitution ({{char}}, {{user}} …) */
  substitute?: (text: string) => string;
}

/**
 * A prompt message's text. Our placeholders are swapped for sentinels while ST macros run, so
 * instructions typed by the user are never macro-evaluated.
 */
export function renderPrompt(text: string, input: PromptInput): string {
  const focus = input.instructions.trim();
  const vars: Record<string, string> = {
    instructions: focus ? `- 额外要求：${focus}` : '',
    target_length: String(input.targetLength),
    words: String(input.targetLength),
  };
  const sentinel = (k: string) => `\u0000ctx:${k}\u0000`;
  let out = text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, key: string) => (key.toLowerCase() in vars ? sentinel(key.toLowerCase()) : m));
  if (input.substitute) out = input.substitute(out);
  return out.replace(/\u0000ctx:([a-z_]+)\u0000/g, (_m, key: string) => vars[key] ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

export const NO_TOOLS_NOTE = '（直接用文字回答，不要调用任何工具。）';

export interface CompactionMessages {
  messages: LLMMessage[];
  /** a trailing assistant message (prefill): the reply continues it */
  prefill: string;
  /** messages placed before the chat's request (they change its cached prefix) */
  before: number;
}

/**
 * The summarizing request's messages: the prompt's enabled messages around the chat's request,
 * which goes where the context marker is. Messages that render empty are left out.
 */
export function compactionMessages(entries: PromptEntry[], context: LLMMessage[], input: PromptInput): CompactionMessages {
  const at = entries.findIndex(e => e.marker);
  const render = (list: PromptEntry[]) => list.filter(e => e.enabled && !e.marker)
    .map(e => ({ role: e.role, content: renderPrompt(e.content, input) } as LLMMessage)).filter(m => m.content);
  const before = render(at < 0 ? [] : entries.slice(0, at));
  const after = render(at < 0 ? entries : entries.slice(at + 1));
  if (input.tools) {
    const last = after.findLast(m => m.role !== 'assistant');
    if (last) last.content += `\n\n${NO_TOOLS_NOTE}`;
  }
  const prefill = after.at(-1)?.role === 'assistant' ? after.at(-1)!.content : '';
  return { messages: [...before, ...context, ...after], prefill, before: before.length };
}

/** The summary from a model reply: reasoning and analysis removed, the `<summary>` block if there is one. */
export function cleanSummary(text: string): string {
  let out = text.replace(/<(think|thinking|reasoning|analysis)>[\s\S]*?<\/\1>/gi, '').trim();
  const blocks = [...out.matchAll(/<summary>([\s\S]*?)(?:<\/summary>|$)/gi)];
  if (blocks.length) out = blocks.at(-1)![1];
  out = out.replace(/^```[a-z]*\n?|\n?```$/g, '');
  return out.trim();
}

// ---- storing -------------------------------------------------------------------------------------

/** Apply the pending summary: it is in effect from now on. */
export function applyPending(state: ChatContextState, now = Date.now()): Summary | null {
  const p = state.pending;
  if (!p) return null;
  delete state.pending;
  p.appliedAt = now;
  state.summaries = [...state.summaries, p];
  return p;
}

/** Undo the summary in effect: the one before it (if still in the chat) takes over, or the full history. */
export function undoApplied(state: ChatContextState, chat: ChatMessage[]): Summary | null {
  const current = coverage(chat, state).summary;
  if (!current) return null;
  state.summaries = state.summaries.filter(s => s !== current);
  return current;
}
