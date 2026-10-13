/**
 * Pictures in tool results (core/agent/tools.ts toolResultOf): an inline (data:) picture is scaled down
 * to what models read and stored under user/images/tool-results/, so the chat keeps a link and the
 * server inlines the file when a prompt is sent (server/index.ts prepareImages).
 */
import { toolResultOf } from '@core/agent/tools';

/** longest side models read without scaling down themselves (Anthropic's guidance) */
const MAX_SIDE = 1568;
const FORMATS = ['png', 'jpeg', 'webp', 'gif'];

async function scaled(dataUrl: string): Promise<string> {
  const type = /^data:([^;]+);/.exec(dataUrl)?.[1] ?? '';
  const format = type.split('/')[1] ?? '';
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  } catch {
    return dataUrl;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  // a gif keeps its frames when it needs no scaling; anything else unusual becomes a png
  if (scale === 1 && FORMATS.includes(format)) return dataUrl;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL(format === 'jpeg' || format === 'webp' ? type : 'image/png');
}

async function store(dataUrl: string, index: number): Promise<string> {
  const data = /^data:image\/([^;]+);base64,(.+)$/s.exec(await scaled(dataUrl));
  if (!data) return dataUrl;
  const res = await fetch('/api/images/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: data[2], format: data[1], ch_name: 'tool-results', filename: `tool_${Date.now()}_${index}` }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.path) throw new Error(body.error || 'saving the picture of a tool result failed');
  return `/${body.path}`;
}

/** A tool's return value with its inline pictures stored; any other value as it is. */
export async function storeToolPictures(value: unknown): Promise<unknown> {
  if (!toolResultOf(value).images.length) return value;
  let index = 0;
  return Promise.all((value as Array<Record<string, any>>).map(async part => {
    const url = String(part.image_url?.url ?? '');
    if (part.type !== 'image_url' || !url.startsWith('data:')) return part;
    return { ...part, image_url: { ...part.image_url, url: await store(url, index++) } };
  }));
}
