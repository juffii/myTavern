/**
 * Compression, in two steps that both keep the prompt cache: once the context reaches the first
 * threshold, the chat's next request (a dry run) gets a summarizing instruction appended and goes to
 * the chat's own model, reading the cached prefix of the last reply; the summary waits until the
 * second threshold of new messages followed it, then replaces every message it covers (generation
 * interceptor). Nothing is deleted from the chat file.
 */
import { api } from '../../api';
import { st } from '../state';
import type { ChatSession } from '@core/session';
import type { ChatMessage } from '@core/st/types';
import type { LLMRequest } from '@core/llm/types';
import { isDepthMessage, messageContext } from '@core/st/history';
import { countMessagesTokens, countTokens, getTokenizerModel } from '@core/tokens';
import { postProcess, type PostProcessing } from '@core/prompt/postprocess';
import { sourceOf, type InlineConnection } from '@core/llm/connections';
import type { Threshold } from '@core/context/settings';
import {
  applyPending, applySummary, chatState, cleanSummary, clearToolResults, compactionMessages, coverage, fillTemplate, fingerprint, lastSettled, measure, peekState, roundsAfter,
  undoApplied, type CompactionUsage, type Coverage, type Progress, type Summary,
} from '@core/context/compress';
import { changed, cmSettings, live, toast } from './core';
import { scheduleMark } from './marks';
import { refreshPreview, schedulePreview } from './preview';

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

function messageTokens(session: ChatSession): (m: ChatMessage) => number {
  const model = tokenizerOf(session);
  return m => {
    const text = m.extra?.tool_invocations?.length ? m.extra.tool_invocations.map(i => `${i.name} ${i.parameters} ${i.result}`).join('\n') : m.mes ?? '';
    const memo = tokenMemo.get(m);
    if (memo && memo.text === text && memo.model === model) return memo.n;
    const n = countTokens(text, model);
    tokenMemo.set(m, { text, model, n });
    return n;
  };
}

/** A stretch of the chat: its messages that reach prompts, and their tokens. */
export interface ChatRegion { from: number; to: number; messages: number; tokens: number }

function region(session: ChatSession, from: number, to: number): ChatRegion | null {
  const chat = session.messages;
  const tokens = messageTokens(session);
  let n = 0, messages = 0;
  for (let i = Math.max(0, from); i <= to && i < chat.length; i++) {
    if (!isDepthMessage(chat[i], chat)) continue;
    n += tokens(chat[i]);
    messages++;
  }
  return messages ? { from, to, messages, tokens: n } : null;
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
  /** the next prompt no longer fits (a pending summary is applied regardless of its threshold) */
  overflow: boolean;
  regions: { compressed: ChatRegion | null; pending: ChatRegion | null; recent: ChatRegion | null };
  /** the last message a summary made now would cover; -1 = nothing new to summarize */
  next: number;
}

export function compressionStatus(session: ChatSession | null = st.session): CompressionStatus | null {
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
    compressed: cov.boundary >= 0 ? region(session, 0, cov.boundary) : null,
    pending: pending ? region(session, cov.boundary + 1, pendingTo) : null,
    recent: region(session, Math.max(cov.boundary, pendingTo) + 1, chat.length - 1),
  };
  const active = c.enabled && !state.disabled;
  const end = lastSettled(chat);
  return {
    phase: live.job?.chat === session.file ? 'running' : !active ? 'off' : pending ? 'waiting' : 'collecting',
    active, auto: c.auto, cov, pending, window, budget,
    promptTokens: p?.tokens ?? null,
    prepare: !pending && p ? measure(c.prepareAt, { tokens: p.tokens, rounds: roundsAfter(chat, cov.boundary), window }) : null,
    apply: pending ? measure(c.applyAfter, { tokens: regions.recent?.tokens ?? 0, rounds: roundsAfter(chat, pendingTo), window }) : null,
    overflow: !!p && (p.includedHistory < p.totalHistory || p.tokens >= budget * 0.95),
    regions,
    next: end > cov.boundary ? end : -1,
  };
}

/**
 * A threshold in words: when a summary is made (“上下文达到 60%（76.8K tokens）”, “积累 3 轮回复”) and
 * how much follows it before it replaces (“再新增 8K tokens”, “再过 2 轮回复”, “无需等待”).
 */
export function thresholdPhrase(kind: 'prepare' | 'apply', t: Threshold, window: number, fmt: (n: number) => string): string {
  const size = t.unit === 'percent' ? (window ? `${t.value}%（${fmt(Math.round((t.value / 100) * window))} tokens）` : `${t.value}%`) : `${fmt(t.value)} tokens`;
  if (kind === 'prepare') return t.unit === 'rounds' ? `积累 ${t.value} 轮回复` : `上下文达到 ${size}`;
  if (!t.value) return '无需等待';
  return t.unit === 'rounds' ? `再过 ${t.value} 轮回复` : `再新增 ${size}`;
}

const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}K` : String(n));

// ---- compression: making a summary -------------------------------------------------------------------------

/**
 * The summarizing request: the prompt's messages around the chat's next request as it would be sent
 * now. On the chat's connection everything else is the chat request's too (prompt, tools and
 * parameters), so it reads the prefix the last reply cached; our own connection has its own model
 * and parameters.
 */
async function compactionRequest(session: ChatSession, target: CompactionTarget, focus: string): Promise<{ request: LLMRequest; promptTokens: number; prefill: string }> {
  const c = cmSettings().compression;
  const { snapshot, request } = await session.dryRunRequest(applyCompression(session, session.messages).chat);
  const context = [...request.messages];
  // a reply prefix (prefill) ends the chat's request; the summary prompt follows the conversation instead
  const prefix = session.substitute(session.config.replyPrefix ?? '');
  if (prefix && context.at(-1)?.role === 'assistant' && context.at(-1)!.content === prefix && !context.at(-1)!.sourceId) context.pop();
  const built = compactionMessages(c.prompt.entries, context, {
    instructions: [c.prompt.instructions, focus].map(x => x.trim()).filter(Boolean).join('；'), targetLength: c.prompt.targetLength,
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
  const promptTokens = countMessagesTokens(out.messages, tokenizerOf(session));
  // keep the reply inside the chat's context window
  const room = session.config.maxContext - promptTokens;
  if (target.same && room < out.max_tokens! && room >= 1024) out.max_tokens = room;
  return { request: out, promptTokens, prefill: built.prefill };
}

async function summarize(session: ChatSession, job: CompressionJob, request: LLMRequest): Promise<{ text: string; model: string; toolCalls: boolean; truncated: boolean }> {
  const c = cmSettings().compression;
  const timeoutError = () => new Error(`摘要请求超过 ${c.api.timeout} 秒未完成`);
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
}

/**
 * Make a summary of the chat so far and keep it as pending (or apply it at once). Returns it, or
 * null when nothing followed the summary in effect; a cancelled run throws an AbortError.
 */
export async function compress(opts: CompressOptions = {}): Promise<Summary | null> {
  const session = st.session;
  if (!session) throw new Error('未打开聊天');
  if (live.job) throw new Error('已有压缩任务正在进行');
  if (session.generating) throw new Error('正在生成回复，结束后再压缩');
  const state = chatState(session.header.chat_metadata);
  const chat = session.messages;
  const before = coverage(chat, state);
  const to = lastSettled(chat);
  if (to <= before.boundary) return null;
  const from = before.boundary + 1;
  // ids and fingerprint now: the chat may change while the model writes
  const toId = messageContext(chat[to]).id;
  const fromId = messageContext(chat[from]).id;
  const print = fingerprint(chat, from, to);
  const added = region(session, from, to);
  const covered = (before.summary?.messages ?? 0) + (added?.messages ?? 0);
  const job: CompressionJob = {
    chat: session.file, startedAt: Date.now(), auto: !!opts.auto, apply: !!opts.apply, to, messages: covered, target: compactionTarget(),
    promptTokens: 0, chars: 0, usage: {}, controller: new AbortController(),
  };
  live.job = job;
  live.lastError = null;
  changed();
  try {
    const { request, promptTokens, prefill } = await compactionRequest(session, job.target, opts.instructions ?? '');
    job.promptTokens = promptTokens;
    changed();
    let result = await summarize(session, job, request);
    // the model reached for one of the chat's tools instead of writing: once more without tool use
    if (result.toolCalls && !result.text.trim() && request.tools?.length) result = await summarize(session, job, { ...request, tool_choice: 'none' });
    if (st.session !== session || session.closed) throw new DOMException('chat changed', 'AbortError');
    if (result.truncated) throw new Error('摘要超出「最大输出 tokens」被截断，请在压缩设置中调大后重试');
    // a prefilled reply starts with the prefill (e.g. an opening <summary>)
    const text = cleanSummary(prefill + result.text);
    if (!text) throw new Error(result.toolCalls ? '模型调用了工具，没有写出摘要' : '模型返回了空摘要');
    const summary: Summary = {
      id: crypto.randomUUID(), text, toId, fromId, toIndex: to, messages: covered,
      sourceTokens: (before.summary?.tokens ?? 0) + (added?.tokens ?? 0), tokens: countTokens(text, tokenizerOf(session)), createdAt: Date.now(),
      model: result.model || job.target.model, profile: job.target.name, auto: !!opts.auto,
      ...(opts.instructions?.trim() ? { instructions: opts.instructions.trim() } : {}),
      fingerprint: print, usage: { ...job.usage, duration: Date.now() - job.startedAt },
    };
    state.pending = summary;
    if (opts.apply) applyPending(state);
    session.touch();
    syncInjection(session);
    scheduleMark();
    return summary;
  } catch (err) {
    if (job.controller.signal.aborted || isAbort(err)) throw new DOMException('压缩已取消', 'AbortError');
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

/** Apply the pending summary when enough followed it (automatic mode) or the prompt no longer fits. */
function maybeApply(session: ChatSession): Summary | null {
  const status = compressionStatus(session);
  if (!status?.pending || !status.active || status.phase === 'running') return null;
  if (!(status.overflow || (status.auto && status.apply?.due))) return null;
  const summary = applyPending(chatState(session.header.chat_metadata));
  if (!summary) return null;
  session.touch();
  void session.flush().catch(() => {});
  syncInjection(session);
  scheduleMark();
  changed();
  if (cmSettings().compression.notify) toast('success', `已用摘要替换 ${summary.messages} 条消息（${fmtK(summary.sourceTokens)} → ${fmtK(summary.tokens)} tokens）`);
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
  // also when the prompt no longer fits (the new summary then replaces at once), unless only a reply or two followed the last one
  const overflowing = !!status?.overflow && roundsAfter(session.messages, status.cov.boundary) >= 2;
  if (!status?.active || !status.auto || !(status.prepare?.due || overflowing) || status.next < 0) return;
  const c = cmSettings().compression;
  try {
    const made = await compress({ auto: true });
    if (!made) return;
    if (maybeApply(session)) { await refreshPreview(); return; }
    const hit = made.usage?.input ? ` · 缓存命中 ${Math.round(((made.usage.cacheRead ?? 0) / made.usage.input) * 100)}%` : '';
    if (c.notify) toast('success', `已生成摘要，覆盖 ${made.messages} 条消息${hit}；${thresholdPhrase('apply', c.applyAfter, session.config.maxContext, fmtK)}后替换`);
  } catch (err) {
    if (!isAbort(err)) toast('error', `自动压缩失败：${(err as Error).message}`);
  }
}

// ---- applying summaries to prompts ----------------------------------------------------------------------

export function applyCompression(session: ChatSession, chat: ChatMessage[]): { chat: ChatMessage[]; removed: number; cleared: number } {
  const c = cmSettings().compression;
  let out = chat, removed = 0, cleared = 0;
  if (c.enabled) {
    const r = applySummary(chat, peekState(session.header.chat_metadata), {
      inHistory: c.injection.mode === 'history', role: c.injection.role, template: c.injection.template, userName: session.config.userName, charName: session.charName,
    });
    out = r.chat;
    removed = r.removed;
  }
  if (c.toolClearing.enabled) {
    const t = clearToolResults(out, c.toolClearing);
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
  const position = ({ before_main: 2, after_main: 0 } as Record<string, number>)[c.injection.mode];
  if (!c.enabled || state.disabled || !text || position === undefined) {
    delete session.extensionPrompts[INJECTION_KEY];
    return;
  }
  const value = fillTemplate(c.injection.template, { summary: text, last_index: cov.boundary, message_count: cov.boundary + 1 });
  session.setExtensionPrompt(INJECTION_KEY, value, position, 0, false, { system: 0, user: 1, assistant: 2 }[c.injection.role]);
}

/** The summary in effect in the open chat ({{context_summary}}). */
export function currentSummary(): string {
  const session = st.session;
  if (!session || !cmSettings().compression.enabled) return '';
  const state = peekState(session.header.chat_metadata);
  return state.disabled ? '' : coverage(session.messages, state).summary?.text.trim() ?? '';
}

/** Generation interceptor: apply a pending summary that is due, then leave out what the summary covers. */
export async function contextInterceptor(chat: ChatMessage[], _contextSize: number, _abort: unknown, type: string): Promise<void> {
  const session = st.session;
  if (!session) return;
  if (['normal', 'regenerate', 'swipe', 'continue'].includes(type)) maybeApply(session);
  syncInjection(session);
  const applied = applyCompression(session, chat);
  if (applied.chat !== chat) chat.splice(0, chat.length, ...applied.chat);
}

// ---- per-chat state edits ------------------------------------------------------------------------------------

function editState<T>(change: (state: ReturnType<typeof chatState>, session: ChatSession) => T): T {
  const session = st.session;
  if (!session) throw new Error('未打开聊天');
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
    return p && !p.outdated ? applyPending(state) : null;
  }),
  discard: () => editState(state => { delete state.pending; }),
  /** undo the summary in effect (the one before it, if any, takes over) */
  undo: () => editState((state, session) => undoApplied(state, session.messages)),
  clear: () => editState(state => { state.summaries = []; delete state.pending; }),
  setDisabled: (disabled: boolean) => editState(state => { state.disabled = disabled || undefined; }),
};
