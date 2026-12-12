/**
 * The preview: a page of the chat's folders, or of a dev server on this computer, shown in a tab of the
 * workbench (st/workbench.ts, ui/workbench/preview.tsx), on this server's own origin (server/preview.ts serves it under
 * /preview/). The preview agent in each of its pages passes what the page logs, throws and fails to load
 * here, kept across reloads; tools run code in the page with the agent's helpers (`getContext().preview`,
 * Lyra's Eval with a url). A screenshot is taken by the server's headless browser, in a page of its own.
 */
import { api, checkAccess, type PreviewShot } from '../api';
import { isWithinFolder } from '@core/agent/permissions';
import { chatFolders, chatId, files, scratchOf } from './files';
import { st } from './state';
import { isAdminUser } from '../account';

export interface PreviewLog { seq: number; at: number; kind: 'log' | 'info' | 'warn' | 'error' | 'debug' | 'exception' | 'rejection' | 'network' | 'load'; text: string; url: string }
export interface PreviewRun { printed: string[]; value?: string; error?: string }
export type { PreviewShot };

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i;
const MAX_LOGS = 2000;
const LOAD_TIMEOUT = 30_000;
const NOTIFY_GAP = 100;

// ---- state, for the preview tab -----------------------------------------------------------------------

export const previewState = {
  open: false,
  /** the page shown (path, query and hash), null before one is */
  url: null as string | null,
  phone: false,
};
let version = 0;
const listeners = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | null = null;
/** the preview tab and the console re-render on these */
export const previewVersion = () => version;
export function onPreviewChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function changed(now = false): void {
  const run = () => {
    notifyTimer = null;
    version++;
    for (const fn of listeners) fn();
  };
  if (now) {
    if (notifyTimer) clearTimeout(notifyTimer);
    run();
  } else if (!notifyTimer) {
    notifyTimer = setTimeout(run, NOTIFY_GAP);
  }
}

/** Switch the preview between its tab's size and a phone's. */
export function togglePhoneSize(): void {
  previewState.phone = !previewState.phone;
  changed(true);
}

// ---- logs ------------------------------------------------------------------------------------

const logs: PreviewLog[] = [];
let seq = 0;
let taken = 0;

function addLog(kind: PreviewLog['kind'], text: string, url: string): void {
  logs.push({ seq: ++seq, at: Date.now(), kind, text, url });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  changed();
}

// the agent in the window's pages reports here (server/preview-agent.js)
(window as any).__mtPreviewHost = {
  log(entry: { kind: PreviewLog['kind']; text: string }, url: string) {
    addLog(entry.kind, String(entry.text), String(url));
  },
};

// ---- the frame --------------------------------------------------------------------------------

let frame: HTMLIFrameElement | null = null;
let waiting: Array<() => void> = [];

const here = (w: Window) => `${w.location.pathname}${w.location.search}${w.location.hash}`;

/** The window's frame (made once; the window puts it in place). */
export function previewFrame(): HTMLIFrameElement {
  if (frame) return frame;
  const f = document.createElement('iframe');
  f.className = 'mt-preview-frame';
  f.setAttribute('allow', 'autoplay; fullscreen; clipboard-read; clipboard-write; gamepad; microphone; camera');
  f.addEventListener('load', () => {
    let url: string | null = null;
    try { url = f.contentWindow && f.contentWindow.location.href !== 'about:blank' ? here(f.contentWindow) : null; } catch { /* another origin */ }
    if (url) {
      previewState.url = url;
      addLog('load', `loaded ${url}`, url);
    }
    const done = waiting;
    waiting = [];
    for (const fn of done) fn();
    changed(true);
  });
  frame = f;
  return f;
}

/** Load `url` in the frame (again when `reload`), resolving once it has loaded. */
function navigate(url: string, reload: boolean): Promise<boolean> {
  const f = previewFrame();
  return new Promise(resolve => {
    const timer = setTimeout(() => { waiting = waiting.filter(w => w !== done); resolve(false); }, LOAD_TIMEOUT);
    const done = () => { clearTimeout(timer); resolve(true); };
    waiting.push(done);
    const w = f.contentWindow;
    let current: string | null = null;
    try { current = w && w.location.href !== 'about:blank' ? here(w) : null; } catch { /* another origin */ }
    if (reload && current === url) w!.location.reload();
    else if (w && current) w.location.href = url;
    else f.src = url;
  });
}

/** Show the preview tab (the workbench opens). */
async function showWindow(): Promise<void> {
  previewState.open = true;
  await (await import('./workbench')).openPreviewTab();
  changed(true);
}

// ---- addresses ----------------------------------------------------------------------------------

const encodePath = (rel: string) => rel.split('/').map(encodeURIComponent).join('/');

/**
 * The preview address of `target`: an absolute path (a folder, or a file in one), a port of this
 * computer (`5173`), a URL of this computer (`http://localhost:5173/game`), or a /preview/ address.
 * A folder is served from the chat's folder it is in, so pages may reach up to that folder's root. In
 * an AI tool call, a folder outside the chat's folders is asked about as reading it, a port as reading
 * a site.
 */
export async function previewUrlOf(target: string): Promise<string> {
  const s = String(target ?? '').trim();
  if (!s) throw new Error('nothing to preview: give a folder, a file, a port or a URL of this computer');
  if (s.startsWith('/preview/')) return s;
  let port: string | null = null;
  let rest = '/';
  if (/^\d{1,5}$/.test(s)) port = s;
  else if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    if (u.origin === location.origin && u.pathname.startsWith('/preview/')) return `${u.pathname}${u.search}${u.hash}`;
    if (!LOCAL.test(u.hostname) && u.hostname !== location.hostname) throw new Error(`only pages of this computer can be previewed, not ${u.host}`);
    port = u.port || (u.protocol === 'https:' ? '443' : '80');
    rest = `${u.pathname}${u.search}${u.hash}`;
  }
  if (port) {
    // the server answers a port's preview with its refusal page: said here, where a tool reads it
    if (!isAdminUser()) throw new Error('previews of ports on this computer are for admins only, and the myTavern account signed in is not an admin');
    if (st.session?.activeToolCall) await checkAccess({ kind: 'web', name: `localhost:${port}` }, 'read', `http://localhost:${port}${rest}`);
    return `/preview/port/${port}${rest}`;
  }
  const path = s.replaceAll('\\', '/').replace(/^([a-z]):/, (_, d: string) => `${d.toUpperCase()}:`);
  if (!/^([A-Z]:\/|\/)/.test(path)) throw new Error(`not an absolute path: ${target}`);
  // a tool call reads it as files.stat does (asked outside the chat's folders); the user opens what they like
  const stat = st.session?.activeToolCall ? await files.stat(path) : await api.fileStat(path);
  if (!stat) throw new Error(`no such file or folder: ${path}`);
  const full = stat.path.replace(/\/+$/, '') || stat.path;
  const { cwd, dirs } = chatFolders(st.session);
  const scratch = st.session ? await scratchOf(st.session).catch(() => null) : null;
  const root = [cwd, ...dirs, scratch].filter((d): d is string => !!d).filter(d => isWithinFolder(full, d)).sort((a, b) => b.length - a.length)[0]
    ?? (stat.type === 'dir' ? full : full.replace(/\/[^/]*$/, ''));
  const { url } = await api.previewFolder(root);
  const rel = full.length > root.length ? full.slice(root.replace(/\/+$/, '').length + 1) : '';
  return `${url}${encodePath(rel)}${rel && stat.type === 'dir' ? '/' : ''}`;
}

// ---- the API ----------------------------------------------------------------------------------------

/** `getContext().preview`: the preview window and screenshots of previews. */
export const preview = {
  urlOf: previewUrlOf,
  /**
   * Show `target` (see previewUrlOf) in the preview window, loading it unless it is shown already (or
   * again with reload). Resolves with its address once it has loaded.
   */
  async open(target: string, opts: { reload?: boolean } = {}): Promise<{ url: string; loaded: boolean }> {
    const url = await previewUrlOf(target);
    await showWindow();
    const w = frame?.contentWindow;
    let current: string | null = null;
    try { current = w && w.location.href !== 'about:blank' ? here(w) : null; } catch { /* another origin */ }
    if (current === url && !opts.reload) return { url, loaded: true };
    previewState.url = url;
    changed(true);
    const loaded = await navigate(url, !!opts.reload);
    return { url: previewState.url ?? url, loaded };
  },
  /** what the window shows, null when it shows nothing */
  url: (): string | null => (previewState.open ? previewState.url : null),
  /** the window's page, null when the window is closed */
  window: (): Window | null => (previewState.open && frame?.contentWindow) || null,
  /** Run `code` in the window's page: the body of an async function with `preview` (the agent's helpers) and `print`. */
  async run(code: string, timeout = 120_000): Promise<PreviewRun> {
    const w = preview.window() as any;
    if (!w) throw new Error('the preview window is not open');
    const agent = w.__mtPreview;
    if (!agent) throw new Error('the page in the preview window has no preview agent (it is not an HTML page of the preview)');
    return agent.run(String(code), timeout);
  },
  /** the logs of the window's pages, kept across reloads; `since` a seq */
  logs: (since = 0): PreviewLog[] => logs.filter(l => l.seq > since),
  /** the logs since the last take */
  take(): PreviewLog[] {
    const out = logs.filter(l => l.seq > taken);
    taken = seq;
    return out;
  },
  clearLogs(): void {
    logs.length = 0;
    changed(true);
  },
  /** Close the preview tab (its page stops). */
  close(): void {
    previewState.open = false;
    previewState.url = null;
    if (frame) frame.src = 'about:blank';
    changed(true);
    void import('./workbench').then(w => { if (w.workbench.tabs.some(t => t.kind === 'preview')) w.closeTab('preview'); });
  },
  /**
   * A picture of a preview by the server's headless browser, saved in the chat's scratch folder: a page
   * of its own for the chat, kept between calls (on the same address it is not loaded again unless
   * restart), where `code` runs first. Default the address the window shows.
   */
  async screenshot(o: { url?: string; code?: string; width?: number; height?: number; restart?: boolean; fullPage?: boolean; timeout?: number } = {}): Promise<PreviewShot> {
    const session = st.session;
    if (!session) throw new Error('open a chat first');
    const url = o.url ? await previewUrlOf(o.url) : preview.url();
    if (!url) throw new Error('nothing to take a picture of: give url, or open the preview window');
    return api.previewShot({ ...o, chat: chatId(session), url });
  },
};

/** Show `target` in the preview window: the user's own (the slash command, the folder section). */
export async function openPreview(target: string): Promise<void> {
  await preview.open(target);
}
