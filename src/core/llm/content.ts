/**
 * ST hands extensions chat completion messages whose pictures make `content` an array of parts
 * ({ type: 'text' } / { type: 'image_url' }). myTavern keeps the text in `content` (what token counts,
 * cache rules and the inspector read) and the parts in `blocks`; pictures of chat messages wait in
 * `images` until a prompt is handed to extensions.
 */
import { cloneDeep } from 'lodash-es';
import type { LLMMessage } from './types';

/** The ST view of a message: pictures turn `content` into parts. */
export function toSTMessage(m: LLMMessage): any {
  const parts = m.blocks ?? (m.images?.length
    ? [{ type: 'text', text: m.content }, ...m.images.map(i => ({ type: 'image_url', image_url: { url: i.url, detail: i.detail ?? 'auto' } }))]
    : null);
  if (!parts) return m;
  const { blocks: _blocks, images: _images, ...rest } = m;
  return { ...rest, content: cloneDeep(parts) };
}

/** Back from the ST view: the text parts make `content`, all parts stay in `blocks`. */
export function fromSTMessage(m: any): LLMMessage {
  if (!Array.isArray(m.content)) return { ...m, content: typeof m.content === 'string' ? m.content : String(m.content ?? '') };
  const { images: _images, ...rest } = m;
  return { ...rest, blocks: cloneDeep(m.content), content: m.content.filter((p: any) => p?.type === 'text').map((p: any) => p.text).join('\n') };
}
