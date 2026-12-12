/**
 * Final prompt post-processing, applied after a layout produced messages.
 * `mergeMessages` is a port of ST's server-side prompt converter used for custom
 * OpenAI-compatible endpoints ("prompt post-processing" setting).
 */
import type { LLMMessage } from '../llm/types';

export type PostProcessing = 'none' | 'merge' | 'semi' | 'strict' | 'single' | 'merge_tools' | 'semi_tools' | 'strict_tools';

export function postProcessingAllowsTools(mode: PostProcessing): boolean {
  return mode === 'none' || mode.endsWith('_tools');
}

export const PROMPT_PLACEHOLDER = "Let's get started.";

interface Names {
  charName: string;
  userName: string;
}

export function mergeMessages(
  input: LLMMessage[],
  names: Names,
  { strict = false, placeholders = false, single = false, tools = false } = {},
): LLMMessage[] {
  const messages = input.map(m => ({ ...m, content: m.content ?? '' }));
  for (const m of messages) {
    if (m.role === 'system' && m.name === 'example_assistant' && names.charName && !m.content.startsWith(`${names.charName}: `)) {
      m.content = `${names.charName}: ${m.content}`;
    }
    if (m.role === 'system' && m.name === 'example_user' && names.userName && !m.content.startsWith(`${names.userName}: `)) {
      m.content = `${names.userName}: ${m.content}`;
    }
    if (m.name && m.role !== 'system' && m.role !== 'tool' && !m.frozen && !m.content.startsWith(`${m.name}: `)) m.content = `${m.name}: ${m.content}`;
    if (m.role === 'tool' && !tools) m.role = 'user';
    if (!tools) {
      delete m.tool_calls;
      delete m.tool_call_id;
    }
    if (single && !m.tool_calls?.length && m.role !== 'tool') {
      if (m.role === 'assistant' && names.charName && !m.content.startsWith(`${names.charName}: `)) m.content = `${names.charName}: ${m.content}`;
      if (m.role === 'user' && names.userName && !m.content.startsWith(`${names.userName}: `)) m.content = `${names.userName}: ${m.content}`;
      m.role = 'user';
    }
    delete m.name;
  }
  const merged: LLMMessage[] = [];
  for (const m of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role && m.content && m.role !== 'tool' && !last.tool_calls && !m.tool_calls && (single || !last.cache && !last.frozen && !m.frozen && !last.sourceId && !m.sourceId && !last.blocks && !m.blocks)) {
      // Single-message conversion runs after snapshots are recorded; keep structured content too.
      if (last.blocks || m.blocks) last.blocks = [
        ...(last.blocks ?? [{ type: 'text', text: last.content }]),
        ...(m.blocks ?? [{ type: 'text', text: m.content }]),
      ];
      last.content += '\n\n' + m.content;
      // the merged breakpoint ends where the later message did: its lifetime too
      if (m.cache) {
        last.cache = true;
        last.cacheShort = m.cacheShort;
      }
    } else merged.push(m);
  }
  if (!merged.length) merged.push({ role: 'user', content: PROMPT_PLACEHOLDER });
  if (strict) {
    for (let i = 1; i < merged.length; i++) if (merged[i].role === 'system') merged[i].role = 'user';
    if (placeholders) {
      if (merged[0].role === 'system' && (merged.length === 1 || merged[1].role !== 'user')) merged.splice(1, 0, { role: 'user', content: PROMPT_PLACEHOLDER });
      else if (merged[0].role !== 'system' && merged[0].role !== 'user') merged.unshift({ role: 'user', content: PROMPT_PLACEHOLDER });
    }
    return mergeMessages(merged, names, { strict: false, placeholders, single: false, tools });
  }
  return merged;
}

export function postProcess(messages: LLMMessage[], mode: PostProcessing, names: Names, tools: boolean): LLMMessage[] {
  tools = tools && postProcessingAllowsTools(mode);
  switch (mode) {
    case 'merge':
    case 'merge_tools':
      return mergeMessages(messages, names, { tools });
    case 'semi':
    case 'semi_tools':
      return mergeMessages(messages, names, { strict: true, tools });
    case 'strict':
    case 'strict_tools':
      return mergeMessages(messages, names, { strict: true, placeholders: true, tools });
    case 'single':
      return mergeMessages(messages, names, { single: true, tools });
    default:
      return messages;
  }
}

/** Apply a text transform to every message's content (macro-likes, EJS, …). */
export async function mapContents(messages: LLMMessage[], fn: (text: string, msg: LLMMessage, index: number) => string | Promise<string>): Promise<LLMMessage[]> {
  const out: LLMMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    out.push({ ...m, content: m.content && !m.frozen ? await fn(m.content, m, i) : m.content });
  }
  return out;
}

/** Whether a message has nothing to send: no text, media, tool calls or replayed reasoning (tool results always count). */
export function isEmptyMessage(m: { role: string; content?: unknown; tool_calls?: unknown[]; blocks?: unknown[]; images?: unknown[]; reasoning?: string }): boolean {
  const text = typeof m.content === 'string' ? m.content : Array.isArray(m.content) && m.content.length ? 'parts' : '';
  return !text.trim() && m.role !== 'tool' && !m.tool_calls?.length && !m.blocks?.length && !m.images?.length && !m.reasoning;
}

/**
 * Messages a request hook left empty, such as prompt template (EJS) entries that render nothing, are dropped;
 * a cache breakpoint on one moves to the message before it.
 */
export function dropEmptyMessages(messages: LLMMessage[]): LLMMessage[] {
  const out: LLMMessage[] = [];
  for (const m of messages) {
    if (!isEmptyMessage(m)) out.push(m);
    else if (m.cache && out.length) {
      const prev = out[out.length - 1];
      out[out.length - 1] = { ...prev, cache: true, cacheShort: prev.cache ? prev.cacheShort : m.cacheShort };
    }
  }
  return out;
}
