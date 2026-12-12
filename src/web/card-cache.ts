/**
 * The cards this browser keeps: public/sw.js's cache of /api/characters/:avatar (its CARDS), which the page
 * reads and writes too. The page asks for its cards many at once (api.ts charactersBatch) naming the version
 * of each copy here, and stores each card it is sent in full as the worker would have: under the card's own
 * URL, with the ETag that URL answers with, so a later read of that URL through the worker is a 304 and this
 * copy. Only in a secure context (https, or this computer): elsewhere there is no Cache API, and each card is
 * its own request, which the browser's HTTP cache answers 304.
 */
import { userKey } from './account';

/** public/sw.js CARDS */
const CARDS = 'mytavern-cards-v1';
/** public/sw.js MAX_CARDS: every card the page reads at startup, with room to spare */
const MAX_CARDS = 1000;

/** A card's copy here: the version its ETag names, and its text, read once when it is needed. */
export interface KeptCard {
  version: string;
  text: () => Promise<string | null>;
}

const cardUrl = (avatar: string) => new URL(`/api/characters/${encodeURIComponent(avatar)}`, location.href).href;

let opened: { name: string; cache: Promise<Cache | null> } | undefined;
/**
 * The cache, or null where there is none (no Cache API, or the browser refuses it: a private window). Each
 * user's own (public/sw.js cacheFor): the next user of the browser starts without the cards of the last.
 */
export function cardCache(): Promise<Cache | null> {
  const name = userKey(CARDS);
  if (opened?.name !== name) opened = { name, cache: typeof caches === 'undefined' ? Promise.resolve(null) : caches.open(name).catch(() => null) };
  return opened.cache;
}

/** The copies of `avatars` this browser keeps, by avatar; one without a version can't be named and is left out. */
export async function keptCards(avatars: string[]): Promise<Map<string, KeptCard>> {
  const kept = new Map<string, KeptCard>();
  const cache = await cardCache();
  if (!cache) return kept;
  await Promise.all(avatars.map(async avatar => {
    const hit = await cache.match(cardUrl(avatar), { ignoreVary: true }).catch(() => undefined);
    // the version, as api.ts etagVersion reads it
    const version = /^W\/"(.+)"$/.exec(hit?.headers.get('etag') ?? '')?.[1];
    if (!hit || !version) return;
    let text: Promise<string | null> | undefined;
    kept.set(avatar, { version, text: () => (text ??= hit.text().catch(() => null)) });
  }));
  return kept;
}

/** A card sent in full, kept as the worker keeps what it fetched: the old copy goes, the new one is the latest. */
export async function storeCard(avatar: string, version: string, text: string): Promise<void> {
  const cache = await cardCache();
  if (!cache) return;
  const url = cardUrl(avatar);
  try {
    await cache.delete(url, { ignoreVary: true });
    await cache.put(url, new Response(text, { headers: { 'Content-Type': 'application/json', ETag: `W/"${version}"` } }));
  } catch {
    // full, or refused: the card downloads again next time
  }
}

/** A card the server could not read: its copy is no longer the server's (as the worker drops it on an error). */
export async function dropCard(avatar: string): Promise<void> {
  await (await cardCache())?.delete(cardUrl(avatar), { ignoreVary: true }).catch(() => false);
}

/** At most MAX_CARDS copies, the oldest going first (public/sw.js trim). */
export async function trimCards(): Promise<void> {
  const cache = await cardCache();
  if (!cache) return;
  try {
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_CARDS))) await cache.delete(key);
  } catch {
    // nothing to trim
  }
}
