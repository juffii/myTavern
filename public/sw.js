/*
 * Opens the app without waiting on the network (first-paint.ts registers this).
 * - the page: from the cache at once, refreshed in the background; a page that changed is announced
 * - /mt-assets/: named by content, so a cached copy is always right, and an open older build keeps its chunks
 * - avatars, backgrounds and page images: from the cache at once, refreshed in the background
 * - tokenizer files: large, the same for everyone, and changed only by a SillyTavern release; kept for a week
 * - character cards and world books: the local copy only after the server confirms it is current (304)
 * Everything else, the API above all, goes to the server untouched: data is never served unconfirmed.
 */
const PAGE = 'mytavern-page-v2';
const ASSETS = 'mytavern-assets-v1';
const IMAGES = 'mytavern-images-v1';
const TOKENIZERS = 'mytavern-tokenizers-v1';
const TOKENIZER_MAX_AGE = 7 * 24 * 3600 * 1000;
const TOKENIZER_FILE = /^\/api\/tokenizers\/[^/]+\/(json|model)$/;
const CARDS = 'mytavern-cards-v1';
const MAX_CARDS = 30;
const CARD_OR_BOOK = /^\/api\/(characters|worlds)\/[^/]+$/;
/** About three builds' worth of files; the oldest go first. */
const MAX_ASSETS = 150;
const MAX_IMAGES = 300;
const MAX_IMAGE_BYTES = 5_000_000;
const isImage = path => path === '/thumbnail' || path.startsWith('/img/') || path.startsWith('/backgrounds/');

async function storePage(cache, response) {
  if (response.status !== 200 || !/text\/html/i.test(response.headers.get('content-type') ?? '')) return false;
  const before = await cache.match('/');
  const [was, now] = await Promise.all([before ? before.text() : null, response.clone().text()]);
  await cache.put('/', response);
  return was !== null && was !== now;
}

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(caches.open(PAGE).then(async cache => {
    const response = await fetch('/', { cache: 'no-cache' }).catch(() => null);
    if (response) await storePage(cache, response);
  }));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // earlier versions kept a picture of the last screen here
    await caches.delete('mytavern-first-paint');
    for (const name of await caches.keys()) {
      if (/^mytavern-(page|assets|images|tokenizers|cards)-/.test(name) && ![PAGE, ASSETS, IMAGES, TOKENIZERS, CARDS].includes(name)) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

async function refreshPage(cache) {
  const response = await fetch('/', { cache: 'no-cache' });
  if (!(await storePage(cache, response))) return;
  for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'mt-new-build' });
}

async function openPage(event) {
  const cache = await caches.open(PAGE);
  const cached = await cache.match('/');
  if (cached) {
    event.waitUntil(refreshPage(cache).catch(() => {}));
    return cached;
  }
  const response = await fetch(event.request);
  if (response.status === 401) {
    // a worker's request can't show the password prompt: step aside so the browser's own navigation does
    await self.registration.unregister();
    return new Response('<!doctype html><script>location.reload()</script>', { headers: { 'Content-Type': 'text/html' } });
  }
  event.waitUntil(storePage(cache, response.clone()).catch(() => {}));
  return response;
}

async function trim(cache, max) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(key);
}

async function storeImage(cache, request, response) {
  if (response.status !== 200 || response.type !== 'basic') return;
  const body = await response.blob();
  if (body.size > MAX_IMAGE_BYTES) return;
  await cache.put(request, new Response(body, { headers: { 'Content-Type': response.headers.get('content-type') ?? body.type } }));
  await trim(cache, MAX_IMAGES);
}

/** A page asks for the same image several times while it starts: one refresh serves them all. */
const IMAGE_REFRESH_GAP = 30000;
const refreshing = new Map();
const refreshedAt = new Map();

async function openImage(event) {
  const cache = await caches.open(IMAGES);
  const url = event.request.url;
  const hit = await cache.match(event.request, { ignoreVary: true });
  let refresh = refreshing.get(url);
  if (!refresh && !(hit && Date.now() - (refreshedAt.get(url) ?? 0) < IMAGE_REFRESH_GAP)) {
    const fresh = fetch(url, { cache: 'no-cache' });
    const stored = fresh.then(r => storeImage(cache, url, r.clone())).catch(() => {}).finally(() => {
      refreshing.delete(url);
      refreshedAt.set(url, Date.now());
    });
    refreshing.set(url, refresh = { fresh, stored });
  }
  if (refresh) event.waitUntil(refresh.stored);
  return hit ?? refresh.fresh.then(r => r.clone());
}

/** Asks the server whether the local copy is current; offline or on any error the page sees that, never old data. */
async function openCardOrBook(event) {
  const cache = await caches.open(CARDS);
  const url = event.request.url;
  const hit = await cache.match(url, { ignoreVary: true });
  const tag = hit?.headers.get('etag');
  const response = await fetch(url, { cache: 'no-store', headers: tag ? { 'If-None-Match': tag } : {} });
  if (response.status === 304 && hit) return hit;
  if (response.status === 200 && response.type === 'basic' && response.headers.get('etag')) {
    // cloned now: the page starts reading the response as soon as it is returned
    const copy = response.clone();
    event.waitUntil(cache.delete(url, { ignoreVary: true }).then(() => cache.put(url, copy)).then(() => trim(cache, MAX_CARDS)).catch(() => {}));
  } else if (hit) {
    event.waitUntil(cache.delete(url, { ignoreVary: true }).catch(() => {}));
  }
  return response;
}

async function openTokenizer(event) {
  const cache = await caches.open(TOKENIZERS);
  const url = event.request.url;
  const hit = await cache.match(url);
  if (hit && Date.now() - Number(hit.headers.get('x-mt-stored') ?? 0) < TOKENIZER_MAX_AGE) return hit;
  let response;
  try {
    response = await fetch(event.request);
  } catch (err) {
    if (hit) return hit;
    throw err;
  }
  if (response.status !== 200 || response.type !== 'basic') return hit ?? response;
  event.waitUntil(response.clone().blob().then(body => cache.put(url, new Response(body, {
    headers: { 'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream', 'x-mt-stored': String(Date.now()) },
  }))).catch(() => {}));
  return response;
}

async function openAsset(event) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(event.request, { ignoreVary: true });
  if (hit) return hit;
  const response = await fetch(event.request);
  if (response.status === 200 && response.type === 'basic') {
    event.waitUntil(cache.put(event.request, response.clone()).then(() => trim(cache, MAX_ASSETS)).catch(() => {}));
  }
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/' && !url.searchParams.has('mytavern-sandbox')) event.respondWith(openPage(event));
  else if (request.headers.has('range')) return;
  else if (url.pathname.startsWith('/mt-assets/')) event.respondWith(openAsset(event));
  else if (TOKENIZER_FILE.test(url.pathname)) event.respondWith(openTokenizer(event));
  else if (CARD_OR_BOOK.test(url.pathname) && !url.search) event.respondWith(openCardOrBook(event));
  else if (isImage(url.pathname) && request.destination === 'image') event.respondWith(openImage(event));
});
