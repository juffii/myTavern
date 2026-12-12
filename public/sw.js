/*
 * Opens the app without waiting on the network (first-paint.ts registers this).
 * - the page: from the cache at once, refreshed in the background; a page that changed is announced
 * - /mt-assets/: named by content, so a cached copy is always right, and an open older build keeps its chunks
 * - avatars, backgrounds and page images: from the cache at once, refreshed in the background
 * - tokenizer files: large, the same for everyone, and changed only by a SillyTavern release; kept for a week
 * - character cards and world books: the local copy only after the server confirms it is current (304)
 * Everything else, the API above all, goes to the server untouched: data is never served unconfirmed.
 * The previews (/preview/, and what their pages ask for) are left alone.
 *
 * With user accounts (the page and the login page say so, src/web/account.ts): the page is asked of the server
 * first, so a visit without a session meets its redirect to the login page, and the login page is never kept as
 * the page; each user's pictures and cards are kept apart (the default user's under the names they always had),
 * and while nobody is signed in none are kept or served.
 */
const PAGE = 'mytavern-page-v2';
const ASSETS = 'mytavern-assets-v1';
const IMAGES = 'mytavern-images-v1';
const TOKENIZERS = 'mytavern-tokenizers-v1';
const TOKENIZER_MAX_AGE = 7 * 24 * 3600 * 1000;
const TOKENIZER_FILE = /^\/api\/tokenizers\/[^/]+\/(json|model)$/;
// the page keeps here too the cards it reads many at once (src/web/card-cache.ts): under the same URLs, with
// the ETag those URLs answer with, so either copy serves the other's reads
const CARDS = 'mytavern-cards-v1';
/** Every card the page reads at startup (ST loads them all), with room to spare: one pushed out downloads again. */
const MAX_CARDS = 1000;
const CARD_OR_BOOK = /^\/api\/(characters|worlds)\/[^/]+$/;
/** About three builds' worth of files; the oldest go first. */
const MAX_ASSETS = 150;
const MAX_IMAGES = 300;
const MAX_IMAGE_BYTES = 5_000_000;
const isImage = path => path === '/thumbnail' || path.startsWith('/img/') || path.startsWith('/backgrounds/');
/** a user's own pictures (the page's own images under /img/ are everyone's) */
const isUserImage = path => path === '/thumbnail' || path.startsWith('/backgrounds/');

/** where the page's last word on accounts is kept: the worker may be stopped and started again between pages */
const ACCOUNT = 'mytavern-account-v1';
const ACCOUNT_KEY = '/__mt-account';
/** { enabled, handle }: accounts on or off, and who is signed in (null: nobody) */
let account = null;
async function accountState() {
  if (account) return account;
  try {
    const hit = await (await caches.open(ACCOUNT)).match(ACCOUNT_KEY);
    account = hit ? await hit.json() : null;
  } catch { /* none kept */ }
  account ??= { enabled: false, handle: 'default-user' };
  return account;
}
self.addEventListener('message', event => {
  if (event.data?.type !== 'mt-account') return;
  const next = { enabled: !!event.data.enabled, handle: typeof event.data.handle === 'string' ? event.data.handle : null };
  // every page says it as it starts: written only when it changed
  if (account && account.enabled === next.enabled && account.handle === next.handle) return;
  account = next;
  const kept = new Response(JSON.stringify(account), { headers: { 'Content-Type': 'application/json' } });
  event.waitUntil(caches.open(ACCOUNT).then(cache => cache.put(ACCOUNT_KEY, kept)).catch(() => {}));
});
/** A user's cache of `name` (src/web/account.ts userKey): the default user's is `name` itself; null while nobody is signed in. */
const cacheFor = (name, state) => (!state.enabled || state.handle === 'default-user' ? name : state.handle ? `${name}@${state.handle}` : null);

async function storePage(cache, response) {
  if (response.status !== 200 || !/text\/html/i.test(response.headers.get('content-type') ?? '')) return false;
  // sent on to another page (the login page, with accounts): that is not the app's page
  if (response.redirected || new URL(response.url, location.href).pathname !== '/') return false;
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
      // a user's own (`mytavern-images-v1@alice`) goes with the version it belongs to
      if (/^mytavern-(page|assets|images|tokenizers|cards)-/.test(name) && ![PAGE, ASSETS, IMAGES, TOKENIZERS, CARDS].includes(name.split('@')[0])) await caches.delete(name);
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
  // with accounts the server decides: the app for a session, its redirect to the login page without one (the
  // navigation's own request does not follow it: the browser does). The kept page is for when it can't be reached
  const signIn = (await accountState()).enabled;
  if (cached && !signIn) {
    event.waitUntil(refreshPage(cache).catch(() => {}));
    return cached;
  }
  let response;
  try {
    response = await fetch(event.request);
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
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
  // the validator too: the next refresh asks whether this copy is current instead of downloading it again
  const etag = response.headers.get('etag');
  await cache.put(request, new Response(body, { headers: { 'Content-Type': response.headers.get('content-type') ?? body.type, ...(etag ? { ETag: etag } : {}) } }));
  await trim(cache, MAX_IMAGES);
}

/** A page asks for the same image several times while it starts: one refresh serves them all. */
const IMAGE_REFRESH_GAP = 30000;
const refreshing = new Map();
const refreshedAt = new Map();

async function openImage(event) {
  const name = isUserImage(new URL(event.request.url).pathname) ? cacheFor(IMAGES, await accountState()) : IMAGES;
  if (!name) return fetch(event.request);
  const cache = await caches.open(name);
  const url = event.request.url;
  const hit = await cache.match(event.request, { ignoreVary: true });
  // by cache and URL: one user's refresh is not another's
  const key = `${name} ${url}`;
  let refresh = refreshing.get(key);
  if (!refresh && !(hit && Date.now() - (refreshedAt.get(key) ?? 0) < IMAGE_REFRESH_GAP)) {
    // a 304 keeps the cached copy (storeImage takes only a 200)
    const tag = hit?.headers.get('etag');
    const fresh = tag ? fetch(url, { cache: 'no-store', headers: { 'If-None-Match': tag } }) : fetch(url, { cache: 'no-cache' });
    const stored = fresh.then(r => storeImage(cache, url, r.clone())).catch(() => {}).finally(() => {
      refreshing.delete(key);
      refreshedAt.set(key, Date.now());
    });
    refreshing.set(key, refresh = { fresh, stored });
  }
  if (refresh) event.waitUntil(refresh.stored);
  // a request without a copy that shares a refresh with one: a 304 is no image for it
  return hit ?? refresh.fresh.then(r => (r.status === 304 ? fetch(url, { cache: 'no-cache' }) : r.clone()));
}

/** Asks the server whether the local copy is current; offline or on any error the page sees that, never old data. */
async function openCardOrBook(event) {
  const url = event.request.url;
  const name = cacheFor(CARDS, await accountState());
  if (!name) return fetch(url, { cache: 'no-store' });
  const cache = await caches.open(name);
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
  // the previews' pages and what they load are theirs, never the app's (server/preview.ts)
  if (url.pathname.startsWith('/preview/') || /^https?:\/\/[^/]+\/preview\//.test(request.referrer)) return;
  if (request.mode === 'navigate' && url.pathname === '/' && !url.searchParams.has('mytavern-sandbox')) event.respondWith(openPage(event));
  else if (request.headers.has('range')) return;
  else if (url.pathname.startsWith('/mt-assets/')) event.respondWith(openAsset(event));
  else if (TOKENIZER_FILE.test(url.pathname)) event.respondWith(openTokenizer(event));
  else if (CARD_OR_BOOK.test(url.pathname) && !url.search) event.respondWith(openCardOrBook(event));
  else if (isImage(url.pathname) && request.destination === 'image') event.respondWith(openImage(event));
});
