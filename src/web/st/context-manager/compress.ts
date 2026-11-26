/**
 * Compression, in two steps that both keep the prompt cache: once the context reaches the first
 * threshold, the chat's next request (a dry run) gets a summarizing instruction appended and goes to
 * the chat's own model, reading the cached prefix of the last reply; the summary waits until the
 * second threshold of new messages followed it, then replaces every message it covers (generation
 * interceptor). A reply that runs many tool steps can pass the first threshold on its own: then it
 * is summarized between two steps and the summary replaces at once (Claude Code's auto-compact).
 * A request that would not fit in the context window is compressed the same way before it is sent,
 * rather than sent with its oldest messages left out. Nothing is deleted from the chat file.
 */
import { api } from '../../api';
import { eventSource, event_types } from '../bus';
import { st } from '../state';
import type { ChatSession } from '@core/session';
import type { ChatMessage } from '@core/st/types';
import type { LLMRequest } from '@core/llm/types';
import type { GenerationType } from '@core/prompt/plan';
import { depthUnits, isDepthMessage, messageContext } from '@core/st/history';
import { countMessagesTokens, countsAreRough, countTokens, getTokenizerModel, isEstimating, peekTokenCount, roughTokens as estimateText } from '@core/tokens';
import { countSoon, estimating, settle } from '../token-counts';
import { postProcess, type PostProcessing } from '@core/prompt/postprocess';
import { sourceOf, type InlineConnection } from '@core/llm/connections';
import type { Threshold } from '@core/context/settings';
import {
  applyPending, applySummary, chatState, cleanSummary, clearToolResults, compactionMessages, coverage, fillTemplate, fingerprint, lastSettled, measure, peekState, requestBoundary,
  roundsAfter, undoApplied, type CompactionUsage, type Coverage, type Progress, type Summary,
} from '@core/context/compress';
import { changed, cmSettings, live, toast } from './core';
import { scheduleMark } from './marks';
import { previewBehind, promptTokens, refreshPreview, schedulePreview } from './preview';
import { t } from '../../i18n';

/** extension prompt key of the summary when it is injected outside the history */
export const INJECTION_KEY = 'mytavern_context_summary';

export interface CompressionJob {
  chat: string;
  startedAt: number;
  auto: boolean;
  /** apply as soon as it is made (`/compact`) */
  apply: boolean;
  /** last message covered, and how many messages that is */
  to: number;
  messages: number;
  target: CompactionTarget;
  /** prompt tokens of the summarizing request */
  promptTokens: number;
  chars: number;
  usage: Omit<CompactionUsage, 'duration'>;
  controller: AbortController;
}

// ---- compression: where things stand ---------------------------------------------------------------------

const tokenizerOf = (session: ChatSession) => session.config.tokenizerModel ?? getTokenizerModel(session.config.model, session.config.api);
const tokenMemo = new WeakMap<ChatMessage, { text: string; model: string; n: number }>();

/**
 * Tokens of a chat message. `display`: for a view, which must not block: a count the worker has not made
 * yet is an estimate for now, and the view is told to update when it has (token-counts.ts).
 */
function messageTokens(session: ChatSession, display = false): (m: ChatMessage) => number {
  const model = tokenizerOf(session);
  return m => {
    const text = m.extra?.tool_invocations?.length ? m.extra.tool_invocations.map(i => `${i.name} ${i.parameters} ${i.result}`).join('\n') : m.mes ?? '';
    const memo = tokenMemo.get(m);
    if (memo && memo.text === text && memo.model === model) return memo.n;
    const first = m.extra?.tool_invocations?.[0];
    // a signed thinking replay costs the thinking the provider reported (see countMessageTokens)
    const thinking = first?.signature && first.reasoningTokens ? first.reasoningTokens : 0;
    const exact = display ? countSoon(text, model, changed) : isEstimating() ? peekTokenCount(text, model) : countTokens(text, model);
    if (exact === undefined) return (isEstimating() ? countTokens(text, model) : estimateText(text)) + thinking;
    if (!countsAreRough(model)) tokenMemo.set(m, { text, model, n: exact + thinking });
    return exact + thinking;
  };
}

/** A stretch of the chat: its messages that reach prompts, and their tokens. */
export interface ChatRegion { from: number; to: number; messages: number; tokens: number }

function region(session: ChatSession, from: number, to: number, chat = session.messages, display = false): ChatRegion | null {
  const tokens = messageTokens(session, display);
  let n = 0, messages = 0;
  for (let i = Math.max(0, from); i <= to && i < chat.length; i++) {
    if (!isDepthMessage(chat[i], chat)) continue;
    n += tokens(chat[i]);
    messages++;
  }
  return messages ? { from, to, messages, tokens: n } : null;
}

/** Tokens of the messages of `chat` that reach prompts. */
function historyTokens(session: ChatSession, chat: ChatMessage[]): number {
  const tokens = messageTokens(session);
  return chat.reduce((n, m) => (isDepthMessage(m, chat) ? n + tokens(m) : n), 0);
}

/** The connection a summarizing request goes to. */
export interface CompactionTarget {
  /** a connection profile id (the chat's), or our own connection */
  connection: string | InlineConnection;
  name: string;
  model: string;
  /** the chat's own connection and model: the request reads the chat's prompt cache */
  same: boolean;
}

export function compactionTarget(): CompactionTarget {
  const api = cmSettings().compression.api;
  if (api.mode === 'custom') {
    const conn = api.connection;
    return { connection: conn, name: conn.name || sourceOf({ source: conn.source, provider: 'openai', baseUrl: conn.baseUrl }).label, model: conn.model, same: false };
  }
  const s = st.settings;
  const active = s?.profiles.find(p => p.id === s.activeProfile) ?? s?.profiles[0];
  const session = st.session;
  return { connection: active?.id ?? '', name: active?.name ?? '', model: (session ? session.config.request.model || session.config.model : active?.model) ?? '', same: true };
}

export type CompressionPhase = 'off' | 'collecting' | 'waiting' | 'running';

export interface CompressionStatus {
  phase: CompressionPhase;
  /** compression on in the settings and for this chat */
  active: boolean;
  auto: boolean;
  cov: Coverage;
  /** the pending summary when it can still be applied */
  pending: Summary | null;
  window: number;
  budget: number;
  /** tokens of the next prompt; null until the preview is ready */
  promptTokens: number | null;
  /** toward making a summary (no usable pending one) */
  prepare: Progress | null;
  /** toward applying the pending one */
  apply: Progress | null;
  /** the next prompt no longer fits (a pending summary is applied before it is sent, regardless of its threshold) */
  overflow: boolean;
  regions: { compressed: ChatRegion | null; pending: ChatRegion | null; recent: ChatRegion | null };
  /** the last message a summary made now would cover; -1 = nothing new to summarize */
  next: number;
}

/**
 * Where compression stands in `session`. `display`: for a view: counts not made yet are estimates
 * while the worker makes them, then the views update; the decisions (when to summarize, apply) use exact ones.
 */
export function compressionStatus(session: ChatSession | null = st.session, display = false): CompressionStatus | null {
  if (!session) return null;
  const c = cmSettings().compression;
  const state = peekState(session.header.chat_metadata);
  const chat = session.messages;
  const cov = coverage(chat, state);
  const pending = cov.pending && !cov.pending.outdated ? cov.pending.summary : null;
  const pendingTo = pending ? cov.pending!.to : -1;
  const p = live.preview?.chat === session.file ? live.preview : null;
  const window = session.config.maxContext;
  const budget = Math.max(1, window - session.config.maxTokens);
  const regions = {
    compressed: cov.boundary >= 0 ? region(session, 0, cov.boundary, chat, display) : null,
    pending: pending ? region(session, cov.boundary + 1, pendingTo, chat, display) : null,
    recent: region(session, Math.max(cov.boundary, pendingTo) + 1, chat.length - 1, chat, display),
  };
  const active = c.enabled && !state.disabled;
  const end = lastSettled(chat);
  return {
    phase: live.job?.chat === session.file ? 'running' : !active ? 'off' : pending ? 'waiting' : 'collecting',
    active, auto: c.auto, cov, pending, window, budget,
    promptTokens: p?.tokens ?? null,
    prepare: !pending && p ? measure(c.preset.prepareAt, { tokens: p.tokens, rounds: roundsAfter(chat, cov.boundary), window }) : null,
    apply: pending ? measure(c.preset.applyAfter, { tokens: regions.recent?.tokens ?? 0, rounds: roundsAfter(chat, pendingTo), window }) : null,
    overflow: !!p && (p.omittedHistory > 0 || p.tokens > budget),
    regions,
    next: end > cov.boundary ? end : -1,
  };
}

/**
 * A threshold in words: when a summary is made (“上下文达到 60%（76.8K tokens）”, “积累 3 轮回复”) and
 * how much follows it before it replaces (“再新增 8K tokens”, “再过 2 轮回复”, “无需等待”).
 */
export function thresholdPhrase(kind: 'prepare' | 'apply', th: Threshold, window: number, fmt: (n: number) => string): string {
  const size = th.unit === 'percent' ? (window ? `${th.value}% (${fmt(Math.round((th.value / 100) * window))} tokens)` : `${th.value}%`) : `${fmt(th.value)} tokens`;
  if (kind === 'prepare') return th.unit === 'rounds' ? t`after ${th.value} replies` : t`when the context reaches ${size}`;
  if (!th.value) return t('right away');
  return th.unit === 'rounds' ? t`after ${th.value} more replies` : t`after ${size} more`;
}

const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}K` : String(n));

// ---- compression: making a summary -------------------------------------------------------------------------

/**
 * The summarizing request: the prompt's messages around the chat's next request as it would be sent
 * now. On the chat's connection everything else is the chat request's too (prompt, tools and
 * parameters), so it reads the prefix the last reply cached; our own connection has its own model
 * and parameters. `omitted`: tokens of the messages the request leaves out to fit the context budget.
 */
async function buildCompaction(session: ChatSession, target: CompactionTarget, focus: string, chat: ChatMessage[]): Promise<{ request: LLMRequest; promptTokens: number; prefill: string; omitted: number }> {
  const c = cmSettings().compression;
  const applied = applyCompression(session, chat).chat;
  const { snapshot, request } = await session.dryRunRequest(applied);
  const tokens = messageTokens(session);
  const omitted = snapshot.result.omittedHistory.reduce((n, i) => n + tokens(applied[i]), 0);
  const context = [...request.messages];
  // a reply prefix (prefill) ends the chat's request; the summary prompt follows the conversation instead
  const prefix = session.substitute(session.config.replyPrefix ?? '');
  if (prefix && context.at(-1)?.role === 'assistant' && context.at(-1)!.content === prefix && !context.at(-1)!.sourceId) context.pop();
  const built = compactionMessages(c.preset.entries, context, {
    instructions: [c.preset.instructions, focus].map(x => x.trim()).filter(Boolean).join('; '), targetLength: c.preset.targetLength,
    tools: target.same && !!snapshot.availableTools?.length, substitute: text => session.substitute(text),
  });
  const names = { charName: session.charName, userName: session.config.userName };
  let out: LLMRequest;
  if (target.same) {
    out = { ...request, messages: postProcess(built.messages, session.config.postProcessing, names, true), max_tokens: c.api.maxTokens, stream: c.api.stream };
    delete out.stop;
    delete out.json_schema;
    delete out.response_format;
  } else {
    const a = c.api;
    out = {
      messages: postProcess(built.messages, a.connection.postProcessing as PostProcessing, names, false), model: a.connection.model || undefined, max_tokens: a.maxTokens, stream: a.stream,
      ...(a.temperature !== null ? { temperature: a.temperature } : {}), ...(a.topP !== null ? { top_p: a.topP } : {}), ...(a.topK !== null ? { top_k: a.topK } : {}),
      ...(a.frequencyPenalty !== null ? { frequency_penalty: a.frequencyPenalty } : {}), ...(a.presencePenalty !== null ? { presence_penalty: a.presencePenalty } : {}),
      ...(a.reasoningEffort ? { reasoning_effort: a.reasoningEffort } : {}),
    };
  }
  return { request: out, promptTokens: countMessagesTokens(out.messages, tokenizerOf(session)), prefill: built.prefill, omitted };
}

/** The least room a summarizing request leaves for the summary (its max tokens are lowered to the room, not below this). */
const SUMMARY_ROOM = 1024;

/**
 * The summarizing request for the messages `from`..`end` of `chat` (`source`: the chat whose request
 * it extends). It sees every message it covers: when the request would leave the oldest out (the
 * context window is full), it covers fewer, from the oldest up to `to`, where it fits.
 */
async function compactionRequest(session: ChatSession, target: CompactionTarget, focus: string, chat: ChatMessage[], source: ChatMessage[], from: number, end: number): Promise<{ request: LLMRequest; promptTokens: number; prefill: string; to: number }> {
  const tokens = messageTokens(session);
  const fail = () => new Error(t('The messages to summarize do not fit in the context window'));
  /** `source` up to chat message `i` */
  const upTo = (i: number) => {
    const id = i >= 0 ? chat[i].extra?.mytavern?.id : undefined;
    const at = id ? source.findIndex(m => m.extra?.mytavern?.id === id) : -1;
    if (at < 0) throw fail();
    return source.slice(0, at + 1);
  };
  // first the chat's request as it is (it reads the cache of the last reply), then without the
  // request's own turn, then without the newest of what it would cover
  let to = end, input = source;
  for (let tries = 0; ; tries++) {
    const built = await buildCompaction(session, target, focus, input);
    const room = session.config.maxContext - built.promptTokens;
    const missing = built.omitted + Math.max(0, Math.min(built.request.max_tokens ?? SUMMARY_ROOM, SUMMARY_ROOM) - room);
    if (!missing) {
      // keep the reply inside the chat's context window
      if (target.same && room < built.request.max_tokens!) built.request.max_tokens = room;
      return { request: built.request, promptTokens: built.promptTokens, prefill: built.prefill, to };
    }
    if (tries >= 4) throw fail();
    const turn = input === source ? upTo(end) : input;
    if (turn.length < input.length) { input = turn; continue; }
    // as many tokens of replies and inputs as are missing, and a tenth more
    const units = depthUnits(chat.flatMap((m, i) => (i >= from && i <= to && isDepthMessage(m, chat) ? [i] : [])), i => chat[i]);
    for (let cut = 0; units.length && cut < missing * 1.1;) cut += units.pop()!.reduce((n, i) => n + tokens(chat[i]), 0);
    to = units.at(-1)?.at(-1) ?? -1;
    if (to < from) throw fail();
    input = upTo(to);
  }
}

async function summarize(session: ChatSession, job: CompressionJob, request: LLMRequest): Promise<{ text: string; model: string; toolCalls: boolean; truncated: boolean }> {
  const c = cmSettings().compression;
  const timeoutError = () => new Error(t`The summary request did not finish within ${c.api.timeout} seconds`);
  let failure: unknown;
  for (let attempt = 0; attempt <= c.api.retries; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 1500 * attempt));
    job.controller.signal.throwIfAborted();
    const timeout = AbortSignal.timeout(c.api.timeout * 1000);
    const both = AbortSignal.any([job.controller.signal, timeout]);
    let text = '', model = '', finish = '', toolCalls = false;
    job.chars = 0;
    job.usage = {};
    try {
      for await (const ev of api.stream(job.target.connection, request, both, false, { source: 'compress', chat: session.file || undefined, character: session.charName })) {
        if (ev.type === 'text') { text += ev.delta; job.chars = text.length; changed(); }
        else if (ev.type === 'usage') {
          if (ev.input !== undefined) job.usage.input = ev.input;
          if (ev.cached !== undefined) job.usage.cacheRead = ev.cached;
          if (ev.cacheWrite !== undefined) job.usage.cacheWrite = ev.cacheWrite;
          if (ev.output !== undefined) job.usage.output = ev.output;
          if (ev.model) model = ev.model;
          changed();
        } else if (ev.type === 'tool_call') toolCalls = true;
        else if (ev.type === 'done') finish = ev.finishReason ?? '';
        else if (ev.type === 'error') throw new Error(ev.message);
      }
      if (timeout.aborted) throw timeoutError();
      job.controller.signal.throwIfAborted();
      return { text, model, toolCalls, truncated: finish === 'length' || finish === 'max_tokens' };
    } catch (err) {
      if (job.controller.signal.aborted) throw err;
      failure = timeout.aborted ? timeoutError() : err;
    }
  }
  throw failure;
}

export interface CompressOptions {
  /** focus instructions for this run (`/compact …`) */
  instructions?: string;
  auto?: boolean;
  /** apply as soon as it is made instead of waiting for the threshold */
  apply?: boolean;
  /**
   * The chat of a request a generation is about to send (its first, or a reply's next tool step):
   * summarize in the middle of the generation, everything before the request's turn (or before the
   * step's latest tool record, which the model goes on from).
   */
  request?: ChatMessage[];
}

/**
 * Make a summary of the chat so far and keep it as pending (or apply it at once). Returns it, or
 * null when nothing followed the summary in effect; a cancelled run throws an AbortError.
 */
export async function compress(opts: CompressOptions = {}): Promise<Summary | null> {
  const session = st.session;
  if (!session) throw new Error(t('No chat is open'));
  if (live.job) throw new Error(t('A compression is already running'));
  if (session.generating && !opts.request) throw new Error(t('A reply is being generated; compress once it ends'));
  const state = chatState(session.header.chat_metadata);
  // the messages as they are now: the chat may change while the model writes
  const chat = [...session.messages];
  const before = coverage(chat, state);
  const end = opts.request ? requestBoundary(chat, opts.request) : lastSettled(chat);
  if (end <= before.boundary) return null;
  const from = before.boundary + 1;
  for (let i = from; i <= end; i++) messageContext(chat[i]);
  const job: CompressionJob = {
    chat: session.file, startedAt: Date.now(), auto: !!opts.auto, apply: !!opts.apply, to: end,
    messages: (before.summary?.messages ?? 0) + (region(session, from, end, chat)?.messages ?? 0), target: compactionTarget(),
    promptTokens: 0, chars: 0, usage: {}, controller: new AbortController(),
  };
  live.job = job;
  live.lastError = null;
  changed();
  try {
    const { request, promptTokens, prefill, to } = await compactionRequest(session, job.target, opts.instructions ?? '', chat, opts.request ?? chat, from, end);
    // what it covers: up to `end`, or fewer when they do not all fit in one request
    const toId = messageContext(chat[to]).id;
    const fromId = messageContext(chat[from]).id;
    const print = fingerprint(chat, from, to);
    const added = region(session, from, to, chat);
    const covered = (before.summary?.messages ?? 0) + (added?.messages ?? 0);
    Object.assign(job, { to, messages: covered, promptTokens });
    changed();
    let result = await summarize(session, job, request);
    // the model reached for one of the chat's tools instead of writing: once more without tool use
    if (result.toolCalls && !result.text.trim() && request.tools?.length) result = await summarize(session, job, { ...request, tool_choice: 'none' });
    if (st.session !== session || session.closed) throw new DOMException('chat changed', 'AbortError');
    if (result.truncated) throw new Error(t('The summary went over "Max output tokens" and was cut off; raise it in the compression settings and try again'));
    // a prefilled reply starts with the prefill (e.g. an opening <summary>)
    const text = cleanSummary(prefill + result.text);
    if (!text) throw new Error(result.toolCalls ? t('The model called a tool instead of writing a summary') : t('The model returned an empty summary'));
    const summary: Summary = {
      id: crypto.randomUUID(), text, toId, fromId, toIndex: to, messages: covered,
      sourceTokens: (before.summary?.tokens ?? 0) + (added?.tokens ?? 0), tokens: countTokens(text, tokenizerOf(session)), createdAt: Date.now(),
      model: result.model || job.target.model, profile: job.target.name, auto: !!opts.auto,
      ...(opts.instructions?.trim() ? { instructions: opts.instructions.trim() } : {}),
      fingerprint: print, usage: { ...job.usage, duration: Date.now() - job.startedAt },
    };
    state.pending = summary;
    if (opts.apply) compacted(applyPending(state));
    session.touch();
    syncInjection(session);
    scheduleMark();
    return summary;
  } catch (err) {
    if (job.controller.signal.aborted || isAbort(err)) throw new DOMException(t('Compression cancelled'), 'AbortError');
    live.lastError = (err as Error).message;
    throw err;
  } finally {
    live.job = null;
    if (!session.closed) await session.flush().catch(() => {});
    changed();
    void refreshPreview();
  }
}

export const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

export function cancelCompression(): void {
  live.job?.controller.abort();
}

/** Tell scripts a summary took effect (a tool keeping what the model has read forgets it). */
function compacted(summary: Summary | null): Summary | null {
  if (summary) void eventSource.emit(event_types.CONTEXT_COMPACTED, { id: summary.id, messages: summary.messages });
  return summary;
}

/** Apply the pending summary when enough followed it (automatic mode), or (`force`) before a request that does not fit. */
function maybeApply(session: ChatSession, force = false): Summary | null {
  const status = compressionStatus(session);
  if (!status?.pending || !status.active || status.phase === 'running') return null;
  if (!(force || (status.auto && status.apply?.due))) return null;
  const summary = compacted(applyPending(chatState(session.header.chat_metadata)));
  if (!summary) return null;
  session.touch();
  void session.flush().catch(() => {});
  syncInjection(session);
  scheduleMark();
  changed();
  if (cmSettings().compression.notify) toast('success', t`Replaced ${summary.messages} messages with the summary (${fmtK(summary.sourceTokens)} → ${fmtK(summary.tokens)} tokens)`);
  return summary;
}

/** After a reply: apply a pending summary that is due, then make one when the first threshold is reached. */
export async function afterReply(): Promise<void> {
  const session = st.session;
  if (!session || session.generating || live.job) return;
  await refreshPreview();
  if (st.session !== session || session.generating || live.job) return;
  if (maybeApply(session)) await refreshPreview();
  const status = compressionStatus(session);
  // a request that no longer fits is compressed before it is sent (compactOverflow)
  if (!status?.active || !status.auto || !status.prepare?.due || status.next < 0) return;
  const c = cmSettings().compression;
  try {
    const made = await compress({ auto: true });
    if (!made) return;
    if (maybeApply(session)) { await refreshPreview(); return; }
    const hit = made.usage?.input ? ` · ${t`cache hit ${Math.round(((made.usage.cacheRead ?? 0) / made.usage.input) * 100)}%`}` : '';
    if (c.notify) toast('success', `${t`Summarized ${made.messages} messages`}${hit}; ${t`replacing ${thresholdPhrase('apply', c.preset.applyAfter, session.config.maxContext, fmtK)}`}`);
  } catch (err) {
    if (!isAbort(err)) toast('error', t`Automatic compression failed: ${(err as Error).message}`);
  }
}

// ---- applying summaries to prompts ----------------------------------------------------------------------

export function applyCompression(session: ChatSession, chat: ChatMessage[]): { chat: ChatMessage[]; removed: number; cleared: number } {
  const c = cmSettings().compression;
  let out = chat, removed = 0, cleared = 0;
  if (c.enabled) {
    const r = applySummary(chat, peekState(session.header.chat_metadata), {
      inHistory: c.preset.injection.mode === 'history', role: c.preset.injection.role, template: c.preset.injection.template, userName: session.config.userName, charName: session.charName,
    });
    out = r.chat;
    removed = r.removed;
  }
  // measured before clearing, so a cleared prompt does not drop under the trigger and restore the results
  if (c.preset.toolClearing.enabled && measure(c.preset.toolClearing.trigger, { tokens: historyTokens(session, out), rounds: roundsAfter(out, -1), window: session.config.maxContext }).due) {
    const t = clearToolResults(out, c.preset.toolClearing);
    out = t.chat;
    cleared = t.cleared;
  }
  return { chat: out, removed, cleared };
}

/** The summary as an extension prompt, for the positions outside the history. */
export function syncInjection(session: ChatSession): void {
  const c = cmSettings().compression;
  const state = peekState(session.header.chat_metadata);
  const cov = coverage(session.messages, state);
  const text = cov.summary?.text.trim();
  const position = ({ before_main: 2, after_main: 0 } as Record<string, number>)[c.preset.injection.mode];
  if (!c.enabled || state.disabled || !text || position === undefined) {
    delete session.extensionPrompts[INJECTION_KEY];
    return;
  }
  const value = fillTemplate(c.preset.injection.template, { summary: text, last_index: cov.boundary, message_count: cov.boundary + 1 });
  session.setExtensionPrompt(INJECTION_KEY, value, position, 0, false, { system: 0, user: 1, assistant: 2 }[c.preset.injection.role]);
}

/** The summary in effect in the open chat ({{context_summary}}). */
export function currentSummary(): string {
  const session = st.session;
  if (!session || !cmSettings().compression.enabled) return '';
  const state = peekState(session.header.chat_metadata);
  return state.disabled ? '' : coverage(session.messages, state).summary?.text.trim() ?? '';
}

/**
 * Tokens of a reply's next tool step: the prompt its last step sent, and the messages it has added
 * since (its tool records).
 */
function stepTokens(session: ChatSession): number | null {
  const snap = session.lastPrompt;
  if (!snap) return null;
  const sent = new Set(snap.plan.history.map(h => h.sourceId).filter(Boolean));
  const chat = session.messages;
  const last = chat.findLastIndex(m => sent.has(m.extra?.mytavern?.id));
  const tokens = messageTokens(session);
  let added = 0;
  for (let i = last + 1; i < chat.length; i++) if (isDepthMessage(chat[i], chat)) added += tokens(chat[i]);
  return promptTokens(session, snap) + added;
}

/**
 * Between two tool steps of a reply: once the next step's prompt reaches the first threshold, the
 * reply waits while everything but its latest tool record is summarized, and the summary replaces
 * at once. Not again for a stretch too small to be worth a summary.
 */
async function compactStep(session: ChatSession, chat: ChatMessage[]): Promise<void> {
  const c = cmSettings().compression;
  const state = peekState(session.header.chat_metadata);
  if (!c.enabled || !c.auto || state.disabled || live.job || c.preset.prepareAt.unit === 'rounds' || !chat.at(-1)?.extra?.tool_invocations?.length) return;
  const tokens = stepTokens(session);
  if (tokens === null || !measure(c.preset.prepareAt, { tokens, rounds: 0, window: session.config.maxContext }).due) return;
  const from = coverage(session.messages, state).boundary + 1;
  const covered = region(session, from, requestBoundary(session.messages, chat));
  if (!covered || covered.tokens < tokens / 4) return;
  try {
    const made = await compress({ auto: true, apply: true, request: [...chat] });
    if (made && c.notify) toast('success', t`Compressed mid-reply: the summary replaced ${made.messages} messages (${fmtK(made.sourceTokens)} → ${fmtK(made.tokens)} tokens); the reply goes on`);
  } catch (err) {
    if (!isAbort(err)) toast('error', t`Mid-reply compression failed: ${(err as Error).message}`);
  }
}

/** Tokens of the prompt besides its history (the last preview's) and of `chat`'s history: a quick guess of a request's size. */
function roughTokens(session: ChatSession, chat: ChatMessage[]): number | null {
  const p = live.preview?.chat === session.file ? live.preview : null;
  if (!p) return null;
  return p.tokens - (p.categories.find(c => c.id === 'history')?.tokens ?? 0) + historyTokens(session, applyCompression(session, chat).chat);
}

/**
 * How far the request a generation is about to send (`chat`) is over the context budget, built as the
 * generation will: tokens over, the messages it would leave out counted, and how many it leaves out.
 */
async function overBudget(session: ChatSession, chat: ChatMessage[], type: GenerationType): Promise<{ tokens: number; omitted: number }> {
  const applied = applyCompression(session, chat).chat;
  const snap = await session.buildPrompt(type, applied, { isDryRun: true, forRequest: true });
  const tokens = messageTokens(session);
  const omitted = snap.result.omittedHistory;
  const over = Math.max(0, promptTokens(session, snap) - (session.config.maxContext - session.config.maxTokens));
  return { tokens: over + omitted.reduce((n, i) => n + tokens(applied[i]), 0), omitted: omitted.length };
}

/** Summarizing rounds at most before one request. */
const OVERFLOW_ROUNDS = 3;

/**
 * Before a request is sent: one that does not fit in the context window is compressed first rather
 * than sent with its oldest messages left out. The pending summary is applied; in automatic mode what
 * comes before the request's turn is then summarized and replaces at once (a few rounds at most).
 * Without that, or with too little left to summarize, the oldest messages are left out and the user told.
 */
async function compactOverflow(session: ChatSession, chat: ChatMessage[], type: GenerationType): Promise<void> {
  const c = cmSettings().compression;
  if (!c.enabled || peekState(session.header.chat_metadata).disabled || live.job) return;
  // a dry run only near the limit, or when the preview this guess starts from is out of date
  const rough = roughTokens(session, chat);
  if (rough !== null && !previewBehind() && rough < (session.config.maxContext - session.config.maxTokens) * 0.8) return;
  for (let round = 0; ; round++) {
    const over = await overBudget(session, chat, type);
    if (!over.tokens) return;
    if (maybeApply(session, true)) continue;
    const from = coverage(session.messages, peekState(session.header.chat_metadata)).boundary + 1;
    const covered = region(session, from, requestBoundary(session.messages, chat));
    if (!c.auto || round >= OVERFLOW_ROUNDS || !covered || covered.tokens < over.tokens) {
      if (over.omitted) toast('warning', c.auto ? t`The request does not fit in the context window: its oldest ${over.omitted} messages are left out`
        : t`The request does not fit in the context window: its oldest ${over.omitted} messages are left out. /compact summarizes them`);
      return;
    }
    try {
      const made = await compress({ auto: true, apply: true, request: [...chat] });
      if (!made) return;
      if (c.notify) toast('success', t`Compressed before sending: the summary replaced ${made.messages} messages (${fmtK(made.sourceTokens)} → ${fmtK(made.tokens)} tokens)`);
    } catch (err) {
      if (!isAbort(err)) toast('error', t`Compression before sending failed: ${(err as Error).message}`);
      return;
    }
  }
}

/**
 * Generation interceptor: apply a pending summary that is due, compress a request that does not fit,
 * then leave out what the summary covers.
 */
export async function contextInterceptor(chat: ChatMessage[], _contextSize: number, _abort: unknown, type: string): Promise<void> {
  const session = st.session;
  if (!session) return;
  // what to compress is decided on exact counts: the messages are counted off the main thread first
  await settle(estimate => estimating(estimate, () => { historyTokens(session, session.messages); historyTokens(session, chat); }));
  if (session.generating && type === 'normal') await compactStep(session, chat);
  if (['normal', 'regenerate', 'swipe', 'continue'].includes(type)) {
    maybeApply(session);
    await compactOverflow(session, chat, type as GenerationType);
  }
  syncInjection(session);
  const applied = applyCompression(session, chat);
  if (applied.chat !== chat) chat.splice(0, chat.length, ...applied.chat);
}

// ---- per-chat state edits ------------------------------------------------------------------------------------

function editState<T>(change: (state: ReturnType<typeof chatState>, session: ChatSession) => T): T {
  const session = st.session;
  if (!session) throw new Error(t('No chat is open'));
  const out = change(chatState(session.header.chat_metadata), session);
  session.touch();
  void session.flush().catch(() => {});
  syncInjection(session);
  scheduleMark();
  schedulePreview(300);
  changed();
  return out;
}

export const chatContext = {
  state: () => (st.session ? peekState(st.session.header.chat_metadata) : null),
  /** edit the text of the summary in effect or the pending one */
  edit: (id: string, text: string) => editState((state, session) => {
    const s = state.pending?.id === id ? state.pending : state.summaries.find(x => x.id === id);
    if (!s || s.text === text) return;
    s.text = text;
    s.tokens = countTokens(text, tokenizerOf(session));
  }),
  /** apply the pending summary now */
  apply: () => editState((state, session) => {
    const p = coverage(session.messages, state).pending;
    return p && !p.outdated ? compacted(applyPending(state)) : null;
  }),
  discard: () => editState(state => { delete state.pending; }),
  /** undo the summary in effect (the one before it, if any, takes over) */
  undo: () => editState((state, session) => undoApplied(state, session.messages)),
  clear: () => editState(state => { state.summaries = []; delete state.pending; }),
  setDisabled: (disabled: boolean) => editState(state => { state.disabled = disabled || undefined; }),
};
