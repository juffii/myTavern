/**
 * Several files in one request body, between two myTavern servers: for each, four bytes (big-endian) giving the
 * length of a JSON header, the header, then `header.size` bytes of content. A first sync of a library is
 * thousands of small files; one request per file would take minutes through a tunnel.
 */
export interface Frame<H extends object> {
  header: H;
  data?: Buffer;
}

/** The most a batch carries (a larger file goes alone). */
export const BATCH_BYTES = 8 * 1024 * 1024;

export function encodeFrames<H extends object>(frames: Array<Frame<H>>): Buffer {
  const parts: Buffer[] = [];
  for (const { header, data } of frames) {
    const json = Buffer.from(JSON.stringify({ ...header, size: data?.length ?? 0 }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.length);
    parts.push(length, json);
    if (data) parts.push(data);
  }
  return Buffer.concat(parts);
}

export function decodeFrames<H extends object>(body: Buffer): Array<Frame<H & { size: number }>> {
  const out: Array<Frame<H & { size: number }>> = [];
  let at = 0;
  while (at < body.length) {
    if (at + 4 > body.length) throw new Error('Cut-off batch');
    const length = body.readUInt32BE(at);
    at += 4;
    if (length > 64 * 1024 || at + length > body.length) throw new Error('Bad batch header');
    const header = JSON.parse(body.subarray(at, at + length).toString('utf8')) as H & { size: number };
    at += length;
    const size = Number(header.size ?? 0);
    if (!Number.isSafeInteger(size) || size < 0 || at + size > body.length) throw new Error('Bad batch size');
    out.push({ header, data: body.subarray(at, at + size) });
    at += size;
  }
  return out;
}

/** Split items into batches of at most BATCH_BYTES by their sizes. */
export function batches<T>(items: T[], size: (item: T) => number): T[][] {
  const out: T[][] = [];
  let current: T[] = [], bytes = 0;
  for (const item of items) {
    const s = size(item);
    if (current.length && bytes + s > BATCH_BYTES) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += s;
  }
  if (current.length) out.push(current);
  return out;
}
