/**
 * Previews: the pages a chat's folders make, served by this server on its own origin, so that a phone
 * reaches them over the same link as myTavern (docs/agent.md, "预览").
 *
 * - `/preview/<id>/…` serves a folder's files with their MIME types; the id names a folder a page asked
 *   for (POST /api/preview), kept in the user's previews.json so a preview's address outlives a restart.
 * - `/preview/port/<port>/…` passes requests, WebSocket ones included (a dev server's hot reload), to
 *   that port on this computer.
 * - Every HTML page gets the preview agent (preview-agent.js) as its first script: it keeps the page's
 *   logs, errors and failed loads, and sends its requests for this computer through the preview.
 * - A request for this server's root from a preview page (`/src/main.js` in a page under
 *   /preview/<id>/) goes to the same path under that preview, by its Referer.
 * - Screenshots: a page of the server's headless browser (browser.ts) per chat, opened on a preview, runs a
 *   tool's code and saves a picture of itself in the chat's scratch folder.
 *
 * The previews share myTavern's origin: their code can call myTavern's API and read its storage, as a
 * card's scripts can. Folders other than the tools' own and ports need allowShell.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { Page } from 'playwright-core';
import { absolute, FileError, isWithin, scratchDir, slashPath } from './files';
import type { HeadlessBrowser } from './browser';
import { directDispatcher } from './private-address';

export const AGENT_PATH = '/preview/_/agent.js';
const AGENT = fs.readFileSync(new URL('./preview-agent.js', import.meta.url), 'utf8');
const AGENT_TAG = `<script src="${AGENT_PATH}"></script>`;
const AGENT_TAG_ETAG = `"${createHash('sha1').update(AGENT).digest('base64url').slice(0, 16)}"`;
/** the root of a preview page: a folder's or a port's */
const ROOT = /^\/preview\/(port\/(\d{1,5})|[0-9a-f]{12})(\/|$)/;
/** the header of a screenshot page's requests */
const SHOT_HEADER = 'x-mytavern-preview-shot';
const SHOT_IDLE_MS = 15 * 60_000;
const SHOT_TIMEOUT = 120_000;
const MAX_SHOT_TIMEOUT = 600_000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
};
const typeOf = (file: string) => TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
const isHtml = (type: string | null | undefined) => !!type && /^\s*text\/html/i.test(type);

/** `html` with the preview agent as its first script */
export function withAgent(html: string): string {
  if (html.includes(AGENT_TAG)) return html;
  const at = /<head(\s[^>]*)?>/i.exec(html) ?? /<html(\s[^>]*)?>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  return at ? html.slice(0, at.index + at[0].length) + AGENT_TAG + html.slice(at.index + at[0].length) : AGENT_TAG + html;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

/** The id of a folder: the same folder always gets the same one. */
export function previewId(dir: string): string {
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
  return createHash('sha1').update(key).digest('hex').slice(0, 12);
}

class Registry {
  private dirs: Record<string, string> = {};
  private file: string;
  constructor(userRoot: string) {
    this.file = path.join(userRoot, 'previews.json');
    try { this.dirs = JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {}; } catch { this.dirs = {}; }
  }
  dirOf(id: string): string | null { return this.dirs[id] ?? null; }
  async add(dir: string): Promise<string> {
    const id = previewId(dir);
    if (this.dirs[id] === dir) return id;
    this.dirs[id] = dir;
    await fsp.writeFile(this.file, JSON.stringify(this.dirs, null, 2), 'utf8');
    return id;
  }
}

// ---- a folder's files ---------------------------------------------------------------------------

/** `rel` (a decoded URL path) under `base`, or null when it would leave it */
function under(base: string, rel: string): string | null {
  const full = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  const root = path.resolve(base);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

function listing(urlPath: string, entries: fs.Dirent[]): string {
  const rows = entries
    .filter(e => e.isFile() || e.isDirectory())
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .map(e => {
      const name = e.name + (e.isDirectory() ? '/' : '');
      return `<li><a href="${encodeURIComponent(e.name)}${e.isDirectory() ? '/' : ''}">${escapeHtml(name)}</a></li>`;
    });
  return withAgent(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(urlPath)}</title>`
    + '<style>body{font:14px/1.6 system-ui,sans-serif;margin:1.5em;color-scheme:light dark}a{text-decoration:none}</style></head>'
    + `<body><h3>${escapeHtml(urlPath)}</h3><ul>${urlPath.split('/').filter(Boolean).length > 2 ? '<li><a href="../">../</a></li>' : ''}${rows.join('')}</ul></body></html>`);
}

async function serveFile(c: Context, dir: string, rel: string): Promise<Response> {
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD') return c.text('a folder preview serves files only', 405);
  const full = under(dir, rel);
  if (!full) return c.text('not found', 404);
  let stat = await fsp.stat(full).catch(() => null);
  if (!stat) return c.text(`not found: ${rel}`, 404);
  const url = new URL(c.req.url);
  let file = full;
  if (stat.isDirectory()) {
    if (!url.pathname.endsWith('/')) return c.redirect(`${url.pathname}/${url.search}`, 301);
    const index = path.join(full, 'index.html');
    const s = await fsp.stat(index).catch(() => null);
    if (!s?.isFile()) {
      const html = listing(decodeURIComponent(url.pathname), await fsp.readdir(full, { withFileTypes: true }));
      return c.html(html, 200, { 'Cache-Control': 'no-cache' });
    }
    file = index;
    stat = s;
  }
  if (!stat.isFile()) return c.text('not found', 404);
  const type = typeOf(file);
  const tag = `W/"${stat.mtimeMs.toString(36)}-${stat.size.toString(36)}${isHtml(type) ? `-${AGENT_TAG_ETAG.slice(1, 9)}` : ''}"`;
  const headers: Record<string, string> = { 'Cache-Control': 'no-cache', ETag: tag, 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  if (c.req.header('if-none-match') === tag) return c.body(null, 304, headers);
  if (isHtml(type)) {
    const html = withAgent(await fsp.readFile(file, 'utf8'));
    return c.body(html, 200, headers);
  }
  // audio and video seek by ranges
  const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '');
  if (range && (range[1] || range[2])) {
    const size = stat.size;
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return c.body(null, 416, { ...headers, 'Content-Range': `bytes */${size}` });
    const fd = await fsp.open(file, 'r');
    try {
      const buf = Buffer.alloc(end - start + 1);
      await fd.read(buf, 0, buf.length, start);
      return c.body(new Uint8Array(buf), 206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` });
    } finally {
      await fd.close();
    }
  }
  return c.body(new Uint8Array(await fsp.readFile(file)), 200, headers);
}

// ---- a port on this computer ------------------------------------------------------------------------

/** headers that belong to one connection, not passed on */
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-authenticate', 'host', 'authorization', 'content-length']);

const unreachable = (port: number) => withAgent(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="2"><title>Port ${port}</title>`
  + '<style>body{font:14px/1.6 system-ui,sans-serif;margin:1.5em;color-scheme:light dark}</style></head>'
  + `<body><p>Nothing answers on port ${port} of this computer yet. This page tries again every two seconds.</p></body></html>`);

async function servePort(c: Context, port: number, rest: string): Promise<Response> {
  const url = new URL(c.req.url);
  const local = `http://localhost:${port}`;
  const mine = `/preview/port/${port}`;
  const headers = new Headers();
  for (const [k, v] of c.req.raw.headers) if (!HOP.has(k)) headers.set(k, v);
  headers.set('host', `localhost:${port}`);
  if (headers.has('origin')) headers.set('origin', local);
  const referer = headers.get('referer');
  if (referer) {
    try {
      const r = new URL(referer);
      headers.set('referer', r.pathname.startsWith(`${mine}/`) ? `${local}${r.pathname.slice(mine.length)}${r.search}` : local + '/');
    } catch { headers.delete('referer'); }
  }
  const method = c.req.method;
  let res: Response;
  try {
    res = await fetch(`${local}${rest}${url.search}`, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : c.req.raw.body,
      redirect: 'manual',
      // a streamed request body (Node's fetch)
      duplex: 'half',
      signal: c.req.raw.signal,
      // a port of this computer is what an admin's preview is for: the private-address filter is not for it
      ...(directDispatcher() ? { dispatcher: directDispatcher() } : {}),
    } as RequestInit);
  } catch (err) {
    const code = (err as any)?.cause?.code;
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') {
      return isHtml(c.req.header('accept')?.split(',')[0]) ? c.html(unreachable(port), 502) : c.text(`nothing answers on port ${port}`, 502);
    }
    throw err;
  }
  const out = new Headers();
  // Node's fetch has taken the encoding off the body
  for (const [k, v] of res.headers) if (!HOP.has(k) && k !== 'content-encoding' && k !== 'set-cookie') out.append(k, v);
  for (const cookie of res.headers.getSetCookie()) out.append('set-cookie', cookie);
  const location = res.headers.get('location');
  if (location) {
    try {
      const to = new URL(location, `${local}${rest}`);
      if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(to.hostname) && (to.port || '80') === String(port)) out.set('location', `${mine}${to.pathname}${to.search}${to.hash}`);
    } catch { /* left as it is */ }
  }
  if (isHtml(res.headers.get('content-type')) && method !== 'HEAD' && res.body) {
    const html = withAgent(await res.text());
    return new Response(html, { status: res.status, statusText: res.statusText, headers: out });
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

/** The WebSocket of a port preview (a dev server's hot reload): passed on as raw bytes once accepted. */
function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, opts: PreviewOptions): void {
  const m = /^\/preview\/port\/(\d{1,5})(\/[^?]*)?(\?.*)?$/.exec(req.url ?? '');
  const refuse = (status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  if (!m) return refuse('404 Not Found');
  // the upgrade passes by the app's middleware: the server says who asks and whether that user may (index.ts)
  if (opts.authorize) {
    void opts.authorize(req).then(refused => (refused ? refuse(refused) : connectPort(req, socket, head, m)), () => refuse('500 Internal Server Error'));
    return;
  }
  if (!opts.allowed()) return refuse('403 Forbidden');
  if (opts.auth) {
    const expected = `Basic ${Buffer.from(`${opts.auth.username}:${opts.auth.password}`).toString('base64')}`;
    if (req.headers.authorization !== expected) return refuse('401 Unauthorized');
  }
  connectPort(req, socket, head, m);
}

function connectPort(req: IncomingMessage, socket: Duplex, head: Buffer, m: RegExpExecArray): void {
  const refuse = (status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* refused below */ }
    if (host !== req.headers.host && host !== req.headers['x-forwarded-host']) return refuse('403 Forbidden');
  }
  const port = Number(m[1]);
  const target = `${m[2] || '/'}${m[3] ?? ''}`;
  const upstream = net.connect({ host: 'localhost', port, autoSelectFamily: true });
  upstream.on('connect', () => {
    const lines = [`${req.method} ${target} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i], value = req.rawHeaders[i + 1];
      const lower = name.toLowerCase();
      if (lower === 'host') lines.push(`Host: localhost:${port}`);
      else if (lower === 'origin') lines.push(`Origin: http://localhost:${port}`);
      else if (lower !== 'authorization') lines.push(`${name}: ${value}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => (socket.writable && !upstream.readableEnded ? refuse('502 Bad Gateway') : socket.destroy()));
  socket.on('error', () => upstream.destroy());
  socket.on('close', () => upstream.destroy());
}

// ---- screenshots ------------------------------------------------------------------------------------

interface ShotPage { page: Page; idle?: NodeJS.Timeout }
export interface ShotResult { path: string; url: string; printed: string[]; value?: string; error?: string; logs: Array<{ kind: string; text: string }> }

class Shots {
  private pages = new Map<string, Promise<ShotPage>>();
  /** `token`: the user's internal token (user-context.ts), which the pages' requests to this server carry */
  constructor(private browser: HeadlessBrowser, private userRoot: string, private token?: string) {}

  private async pageOf(chat: string, width: number, height: number): Promise<ShotPage> {
    let p = this.pages.get(chat);
    if (p) {
      const s = await p.catch(() => null);
      if (s && !s.page.isClosed()) return s;
      this.pages.delete(chat);
    }
    p = this.browser.openPage({ width, height }).then(async page => {
      await page.setExtraHTTPHeaders({ [SHOT_HEADER]: '1' });
      // the user's token goes to this server only, never to the other sites a preview's page loads from
      if (this.token) await this.browser.sendToken(page, this.token);
      const s: ShotPage = { page };
      page.on('close', () => { if (this.pages.get(chat) === p) this.pages.delete(chat); clearTimeout(s.idle); });
      return s;
    });
    p.catch(() => this.pages.delete(chat));
    this.pages.set(chat, p);
    return p;
  }

  async take(o: { chat: string; url: string; code?: string; width: number; height: number; restart: boolean; timeout: number; full: boolean }): Promise<ShotResult> {
    const s = await this.pageOf(o.chat, o.width, o.height);
    clearTimeout(s.idle);
    const page = s.page;
    const target = new URL(o.url, `${this.browser.baseUrl}/`).toString();
    const size = page.viewportSize();
    if (size?.width !== o.width || size?.height !== o.height) await page.setViewportSize({ width: o.width, height: o.height });
    let opened = false;
    if (o.restart || page.url() !== target) {
      await page.goto(target, { waitUntil: 'load', timeout: o.timeout });
      opened = true;
    }
    const hasAgent = await page.evaluate(() => !!(window as any).__mtPreview).catch(() => false);
    const result: ShotResult = { path: '', url: page.url(), printed: [], logs: [] };
    if (o.code?.trim()) {
      if (!hasAgent) result.error = 'the page has no preview agent (it is not an HTML page of the preview), so the code did not run';
      else Object.assign(result, await page.evaluate(([code, timeout]) => (window as any).__mtPreview.run(code, timeout), [o.code, o.timeout] as const));
    } else if (opened) {
      // a page just opened draws its first frames
      await page.waitForTimeout(300);
    }
    if (hasAgent) result.logs = await page.evaluate(() => (window as any).__mtPreview.take().map((l: any) => ({ kind: l.kind, text: l.text }))).catch(() => []);
    const dir = path.join(scratchDir(this.userRoot, o.chat), 'screenshots');
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    await page.screenshot({ path: file, fullPage: o.full });
    result.path = slashPath(file);
    result.url = page.url();
    s.idle = setTimeout(() => void page.close().catch(() => {}), SHOT_IDLE_MS);
    s.idle.unref?.();
    return result;
  }

  async close(chat: string): Promise<boolean> {
    const p = this.pages.get(chat);
    if (!p) return false;
    this.pages.delete(chat);
    const s = await p.catch(() => null);
    await s?.page.close().catch(() => {});
    return true;
  }

  /** Every screenshot page (the user is closed). */
  async closeAll(): Promise<void> {
    await Promise.all([...this.pages.keys()].map(chat => this.close(chat)));
  }
}

/** One user's previews: the folders its pages asked for (its previews.json) and its screenshot pages. */
export class Previews {
  readonly registry: Registry;
  readonly shots: Shots;
  constructor(browser: HeadlessBrowser, readonly root: string, token?: string) {
    this.registry = new Registry(root);
    this.shots = new Shots(browser, root, token);
  }
}

// ---- routes ---------------------------------------------------------------------------------------

export interface PreviewOptions {
  /** the requesting user's previews */
  previews: () => Previews;
  /** allowShell (for admins, with accounts): folders other than the tools' own, and ports */
  allowed: () => boolean;
  auth?: { username: string; password: string };
  /**
   * Whether a port preview's WebSocket request may go through, which no middleware sees: null when it may, else
   * the status that refuses it. Without it, `allowed` and `auth` decide.
   */
  authorize?: (req: IncomingMessage) => Promise<null | '401 Unauthorized' | '403 Forbidden'>;
  /** what turns on what `allowed` refuses, for the message (by default: allowShell in config.json) */
  how?: () => string;
}

const clamp = (n: unknown, min: number, max: number, fallback: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
};

/**
 * A preview page's request for this server's root (`/src/main.js` from a page under /preview/<id>/):
 * redirected to the same path under its preview. Before every other route, which would answer it.
 */
export function registerPreviewRedirect(app: Hono): void {
  // a screenshot page runs the AI's code unwatched: it gets nothing of myTavern's own
  app.use('/api/*', async (c, next) => (c.req.header(SHOT_HEADER) ? c.json({ error: 'a page opened for a screenshot may not call myTavern' }, 403) : next()));
  app.use('*', async (c, next) => {
    const p = c.req.path;
    const referer = c.req.header('referer');
    if (!referer || p.startsWith('/preview/')) return next();
    let from: URL;
    try { from = new URL(referer); } catch { return next(); }
    const m = ROOT.exec(from.pathname);
    if (!m) return next();
    return c.redirect(`/preview/${m[1]}${p}${new URL(c.req.url).search}`, 307);
  });
}

export function registerPreviewRoutes(app: Hono, browser: HeadlessBrowser, opts: PreviewOptions): void {
  const registry = () => opts.previews().registry;
  const shots = () => opts.previews().shots;
  const own = () => [slashPath(path.resolve(opts.previews().root, 'scratch')), slashPath(path.resolve(opts.previews().root, 'storage'))];
  const mayServe = (dir: string) => opts.allowed() || own().some(r => isWithin(dir, r));
  const how = () => opts.how?.() ?? 'set "allowShell": true in config.json and restart myTavern';

  app.get(AGENT_PATH, c => (c.req.header('if-none-match') === AGENT_TAG_ETAG
    ? c.body(null, 304)
    : c.body(AGENT, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', ETag: AGENT_TAG_ETAG })));

  app.all('/preview/*', async c => {
    const url = new URL(c.req.url);
    const m = ROOT.exec(url.pathname);
    if (!m) return c.text('not found', 404);
    const rest = url.pathname.slice(`/preview/${m[1]}`.length) || '/';
    if (m[2]) {
      if (!opts.allowed()) return c.text(`previews of ports are off: ${how()}`, 403);
      const port = Number(m[2]);
      if (port < 1 || port > 65535) return c.text('no such port', 404);
      if (!m[3]) return c.redirect(`/preview/${m[1]}/${url.search}`, 301);
      return servePort(c, port, rest);
    }
    const dir = registry().dirOf(m[1]);
    if (!dir) return c.text('no such preview: open it again from myTavern', 404);
    if (!mayServe(dir)) return c.text(`previews of ${dir} are off: ${how()}`, 403);
    let rel: string;
    try { rel = decodeURIComponent(rest); } catch { return c.text('bad path', 400); }
    return serveFile(c, dir, rel);
  });

  // the address of a folder's preview
  app.post('/api/preview', async c => {
    const body = await c.req.json().catch(() => ({}));
    let dir: string;
    try { dir = absolute(body?.dir); } catch (err) { return c.json({ error: (err as Error).message }, 400); }
    if (!mayServe(dir)) return c.json({ error: `previews of folders other than the tools' own are off: ${how()} (${dir})` }, 403);
    const s = await fsp.stat(dir).catch(() => null);
    if (!s?.isDirectory()) return c.json({ error: `not a folder: ${dir}` }, 404);
    const id = await registry().add(dir);
    return c.json({ id, dir, url: `/preview/${id}/` });
  });

  // a screenshot by the server's headless browser
  app.post('/api/preview/shot', async c => {
    const body = await c.req.json().catch(() => ({}));
    const chat = typeof body?.chat === 'string' ? body.chat : '';
    const url = typeof body?.url === 'string' ? body.url : '';
    if (!chat) return c.json({ error: 'chat is required' }, 400);
    if (!url.startsWith('/preview/')) return c.json({ error: `a screenshot is of a preview: a URL under /preview/, not ${url || '(none)'}` }, 400);
    if (!browser.available) return c.json({ error: 'screenshots need Chrome or Edge on the server (set MYTAVERN_BROWSER to another Chromium)' }, 501);
    try {
      return c.json(await shots().take({
        chat, url,
        code: typeof body.code === 'string' ? body.code : undefined,
        width: clamp(body.width, 200, 3840, 1280),
        height: clamp(body.height, 200, 3840, 800),
        restart: !!body.restart,
        full: !!body.fullPage,
        timeout: clamp(body.timeout, 1000, MAX_SHOT_TIMEOUT, SHOT_TIMEOUT),
      }));
    } catch (err) {
      if (err instanceof FileError) return c.json({ error: err.message }, err.status);
      return c.json({ error: (err as Error).message }, 500);
    }
  });
  app.delete('/api/preview/shot', async c => c.json({ closed: await shots().close(c.req.query('chat') ?? '') }));
}

/** Pass the WebSocket requests of port previews on. */
export function attachPreviewSockets(server: Server, opts: PreviewOptions): void {
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => upgrade(req, socket, head, opts));
}
