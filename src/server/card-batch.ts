/**
 * Many cards in one request (POST /api/characters/batch). The page reads every card at startup, as ST does,
 * and over a remote link each request costs a round trip however small: a library of a hundred cards was a
 * hundred requests even when every one was a 304. Here the page names the cards and the version of each it
 * keeps (the ETag of /api/characters/:avatar), and each comes back as one line: `unchanged` when the page's
 * copy is current, or the card as /api/characters/:avatar answers it. The lines go out as each card is read,
 * so the page uses the first while the server still reads the later ones.
 */
import { PassThrough, Readable, pipeline } from 'node:stream';
import zlib from 'node:zlib';
import type { Library } from './library';
import { fileVersion } from './versioned';

/** Cards one request may name: the page asks for more in several requests. */
export const MAX_BATCH_CARDS = 200;

/** A card the page asks for, with the version of the copy it keeps (none: it keeps none). */
export interface BatchCard { avatar: string; version?: string }

/** The cards a request names (`{ cards: [{ avatar, version? }] }`), or why it is refused. */
export function batchCards(body: unknown): BatchCard[] | { error: string } {
  const cards = (body && typeof body === 'object' ? body as { cards?: unknown } : {}).cards;
  if (!Array.isArray(cards)) return { error: 'cards must be a list' };
  if (cards.length > MAX_BATCH_CARDS) return { error: `at most ${MAX_BATCH_CARDS} cards per request` };
  const out: BatchCard[] = [];
  for (const card of cards) {
    const { avatar, version } = (card && typeof card === 'object' ? card : {}) as { avatar?: unknown; version?: unknown };
    if (typeof avatar !== 'string' || !avatar) return { error: 'each card needs an avatar' };
    if (version !== undefined && typeof version !== 'string') return { error: 'a version is text' };
    out.push(version ? { avatar, version } : { avatar });
  }
  return out;
}

/**
 * One line of the answer, for one card. The version is the one /api/characters/:avatar puts in its ETag, taken
 * before the card is read as there. A card that can't be read is a line of its own, as ST leaves out a card it
 * can't process: the others still come.
 */
async function cardLine(library: Library, code: string, { avatar, version: kept }: BatchCard): Promise<string> {
  try {
    const version = await fileVersion(library.avatarPath(avatar), code);
    if (!version) return JSON.stringify({ avatar, error: 'not found' });
    if (kept === version) return JSON.stringify({ avatar, version, unchanged: true });
    return JSON.stringify({ avatar, version, card: await library.getCharacter(avatar) });
  } catch (err) {
    return JSON.stringify({ avatar, error: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not found' : (err as Error).message || String(err) });
  }
}

/** The answer's lines, in the order of the request. */
export async function* cardBatchLines(library: Library, code: string, cards: BatchCard[]): AsyncGenerator<string> {
  for (const card of cards) yield await cardLine(library, code, card);
}

/**
 * Lines as an NDJSON response, each sent as soon as it is made. Compressed here when the browser takes gzip,
 * flushed after every line: the app's compression (hono's compress) passes this type through uncompressed,
 * and would hold small lines back until it had a block's worth. A client that goes away stops the reading.
 */
export function ndjsonResponse(lines: AsyncIterable<string>, acceptEncoding?: string): Response {
  const gzip = /\bgzip\b/i.test(acceptEncoding ?? '');
  const out = gzip ? zlib.createGzip({ flush: zlib.constants.Z_SYNC_FLUSH }) : new PassThrough();
  pipeline(Readable.from((async function* () { for await (const line of lines) yield `${line}\n`; })()), out, () => {});
  const headers: Record<string, string> = { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' };
  if (gzip) headers['Content-Encoding'] = 'gzip';
  return new Response(Readable.toWeb(out) as unknown as ReadableStream<Uint8Array>, { headers });
}
