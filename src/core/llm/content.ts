/**
 * ST hands extensions chat completion messages whose pictures make `content` an array of parts
 * ({ type: 'text' } / { type: 'image_url' }). myTavern keeps the text in `content` (what token counts,
 * cache rules and the inspector read) and the parts in `blocks`; pictures of chat messages wait in
 * `images` until a prompt is handed to extensions.
 */
import { cloneDeep } from 'lodash-es';
import type { LLMMessage } from './types';

/** ST's parts of inline media (openai.js Message.addImage / addVideo / addAudio). */
function mediaPart(i: NonNullable<LLMMessage['images']>[number]): Record<string, unknown> {
  if (i.type === 'video') return { type: 'video_url', video_url: { url: i.url, detail: i.detail ?? 'auto' } };
  if (i.type === 'audio') return { type: 'audio_url', audio_url: { url: i.url } };
  return { type: 'image_url', image_url: { url: i.url, detail: i.detail ?? 'auto' } };
}

/** The ST view of a message: pictures turn `content` into parts. */
export function toSTMessage(m: LLMMessage): any {
  const parts = m.blocks ?? (m.images?.length
    ? [{ type: 'text', text: m.content }, ...m.images.map(mediaPart)]
    : null);
  if (!parts) return m;
  const { blocks: _blocks, images: _images, ...rest } = m;
  return { ...rest, content: cloneDeep(parts) };
}

/** A message of its own, with tool calls of its own: what edits the copy in place leaves the original. */
export const copyMessage = (m: LLMMessage): LLMMessage => ({ ...m, ...(m.tool_calls ? { tool_calls: m.tool_calls.map(call => ({ ...call })) } : {}) });

/**
 * `after` with the tool calls and tool results of `before` as they were. Request hooks rewrite the
 * prompt's text (an extension's macros and templates), and would rewrite these with it: a file a tool
 * read then reaches the model with its `{{…}}` evaluated, and a call already made with other arguments.
 * The text beside a call is the model's own writing and stays as the hooks left it.
 */
export function keepToolRecords(before: LLMMessage[], after: LLMMessage[]): LLMMessage[] {
  const results = new Map<string, LLMMessage>();
  const calls = new Map<string, NonNullable<LLMMessage['tool_calls']>[number]>();
  for (const m of before) {
    if (m.role === 'tool' && m.tool_call_id) results.set(m.tool_call_id, m);
    for (const call of m.tool_calls ?? []) if (call.id) calls.set(call.id, call);
  }
  if (!results.size && !calls.size) return after;
  return after.map(m => {
    const result = m.role === 'tool' && m.tool_call_id ? results.get(m.tool_call_id) : undefined;
    if (result) {
      const { blocks: _blocks, images: _images, ...rest } = m;
      return { ...rest, content: result.content, ...(result.blocks ? { blocks: result.blocks } : {}), ...(result.images ? { images: result.images } : {}) };
    }
    if (m.tool_calls?.some(call => call.id && calls.has(call.id))) return { ...m, tool_calls: m.tool_calls.map(call => (call.id && calls.get(call.id)) || call) };
    return m;
  });
}

/** Back from the ST view: the text parts make `content`, all parts stay in `blocks`. */
export function fromSTMessage(m: any): LLMMessage {
  if (!Array.isArray(m.content)) return { ...m, content: typeof m.content === 'string' ? m.content : String(m.content ?? '') };
  const { images: _images, ...rest } = m;
  return { ...rest, blocks: cloneDeep(m.content), content: m.content.filter((p: any) => p?.type === 'text').map((p: any) => p.text).join('\n') };
}
