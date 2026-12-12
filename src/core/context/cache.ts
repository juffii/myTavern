/**
 * Prompt cache diagnostics. Providers cache the longest prefix a request shares with a recent one
 * (Anthropic up to an explicit breakpoint, OpenAI / DeepSeek / Gemini automatically). Comparing a
 * request with the previous one shows how much of it could be read from cache and, when the prefix
 * broke early, which message changed and how — a time macro, a random pick, a re-ordered lore entry.
 */
import type { LLMMessage, LLMTool } from '../llm/types';
import { recognizeCacheRule, type LongCache } from './cache-rules';
import { toSTMessage } from '../llm/content';
export { LONG_CACHE_TTL, type LongCache } from './cache-rules';

/** FNV-1a over UTF-16 code units, two lanes for a 64-bit-ish digest. */
export function hashString(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** Everything about a message that reaches the provider (not the cache flag or our bookkeeping). */
export function messageKey(m: LLMMessage): string {
  // pictures are parts once a prompt is handed out (a sent request), still `images` in a preview
  const content = m.blocks ?? (m.images?.length ? toSTMessage(m).content : m.content ?? '');
  return JSON.stringify([m.role, m.name ?? '', content, m.tool_calls?.map(c => [c.id, c.name, c.arguments]) ?? null, m.tool_call_id ?? '', m.reasoning ?? '', m.reasoningSignature ?? '']);
}

/** How a request asks for a longer cache lifetime on this connection and model; null when it cannot. */
export function longCacheKind(provider: string | undefined, baseUrl: string | undefined, model: string, source?: string): LongCache | null {
  return recognizeCacheRule({ provider: provider as 'openai' | 'anthropic' | 'mock', baseUrl, source }, model).rule.long ?? null;
}

/** Known/estimated default lifetime, or 0 when unpublished. Prefer resolveCachePolicy for profiles. */
export function builtinCacheTtl(baseUrl: string | undefined, model: string): number {
  return recognizeCacheRule({ baseUrl }, model).rule.ttl ?? 0;
}

export const fingerprints =(messages: LLMMessage[]): string[] => messages.map(m => hashString(messageKey(m)));
export const toolsFingerprint = (tools?: LLMTool[]): string => hashString(JSON.stringify(tools ?? []));

export interface TextDiff {
  /** first differing character */
  offset: number;
  before: string;
  after: string;
}

/** Where two texts first differ, with some context on both sides. */
export function diffExcerpt(a: string, b: string, context = 48): TextDiff {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  // common suffix, without crossing the prefix
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const start = Math.max(0, i - context);
  const cut = (s: string) => {
    const end = Math.min(s.length, Math.max(i, s.length - j) + context);
    return (start > 0 ? '…' : '') + s.slice(start, end) + (end < s.length ? '…' : '');
  };
  return { offset: i, before: cut(a), after: cut(b) };
}

export type PrefixKind = 'first' | 'identical' | 'appended' | 'changed' | 'removed' | 'tools';

export interface PrefixAnalysis {
  kind: PrefixKind;
  /** messages shared with the previous request */
  sharedMessages: number;
  totalMessages: number;
  sharedTokens: number;
  totalTokens: number;
  /** first message that differs (index into this request); -1 when none does */
  divergeAt: number;
  role?: string;
  diff?: TextDiff;
  /** messages flagged as cache breakpoints */
  breakpoints: number[];
  /** tokens up to the last breakpoint inside the shared prefix (what an explicit cache can serve) */
  breakpointTokens: number;
}

const text = (m: LLMMessage | undefined) => (m ? (m.blocks ? JSON.stringify(m.blocks) : m.content ?? '') + (m.tool_calls?.length ? `\n${JSON.stringify(m.tool_calls)}` : '') : '');

/**
 * Compare a request with the previous one on the same connection and model. `count` measures the
 * tokens of a message list (the session tokenizer).
 */
export function analyzePrefix(
  prev: { messages: LLMMessage[]; tools?: LLMTool[] } | null,
  next: { messages: LLMMessage[]; tools?: LLMTool[] },
  count: (messages: LLMMessage[]) => number,
): PrefixAnalysis {
  const totalTokens = count(next.messages);
  const breakpoints = next.messages.flatMap((m, i) => (m.cache ? [i] : []));
  const base = { totalMessages: next.messages.length, totalTokens, breakpoints };
  if (!prev) return { ...base, kind: 'first', sharedMessages: 0, sharedTokens: 0, divergeAt: 0, breakpointTokens: 0 };
  if (toolsFingerprint(prev.tools) !== toolsFingerprint(next.tools)) {
    return { ...base, kind: 'tools', sharedMessages: 0, sharedTokens: 0, divergeAt: 0, breakpointTokens: 0 };
  }
  const a = fingerprints(prev.messages), b = fingerprints(next.messages);
  let shared = 0;
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++;
  const sharedTokens = shared ? (shared === next.messages.length ? totalTokens : count(next.messages.slice(0, shared))) : 0;
  const lastBreakpoint = breakpoints.filter(i => i < shared).at(-1);
  const breakpointTokens = lastBreakpoint === undefined ? 0 : lastBreakpoint + 1 === shared ? sharedTokens : count(next.messages.slice(0, lastBreakpoint + 1));
  const kind: PrefixKind = shared === b.length && shared === a.length ? 'identical'
    : shared === a.length ? 'appended'
    : shared === b.length ? 'removed'
    : 'changed';
  const divergeAt = kind === 'identical' || kind === 'appended' ? -1 : shared;
  const result: PrefixAnalysis = { ...base, kind, sharedMessages: shared, sharedTokens, divergeAt, breakpointTokens };
  if (kind === 'changed') {
    result.role = next.messages[shared].role;
    result.diff = diffExcerpt(text(prev.messages[shared]), text(next.messages[shared]));
  }
  return result;
}

/**
 * What a renewal of a long cache on Claude sends: the request up to its last hour-long breakpoint. The
 * five-minute ones after it (LLMMessage.cacheShort) have expired by then and the next turn does not read
 * them, so sending them again would only write them anew. Unchanged when nothing is short, or when the
 * cut would end on an assistant message (a prefill, which a thinking request turns into another message).
 */
export function renewalMessages(messages: LLMMessage[]): LLMMessage[] {
  const firstShort = messages.findIndex(m => m.cache && m.cacheShort);
  if (firstShort < 0) return messages;
  const end = messages.findLastIndex((m, i) => i < firstShort && m.cache);
  if (end < 0 || messages[end].role === 'assistant') return messages;
  return messages.slice(0, end + 1);
}

/** Share of the prompt read from cache. */
export const hitRate = (input?: number, cacheRead?: number): number | null => (input ? Math.min(1, (cacheRead ?? 0) / input) : null);
