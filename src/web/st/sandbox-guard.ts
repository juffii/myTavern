/**
 * A sandboxed copy of the app: the iframe a play-test runs in (st/playtest.ts opens it, st/sandbox.ts
 * serves it). It reads the real data but never changes it. Imported first by main.tsx, so the guards
 * are in place before any other module runs:
 * - requests that would change data on the server are answered here without reaching it; world books,
 *   cards and presets written are kept in memory and read back, so a card's scripts that change their
 *   own book or card see it;
 * - local and session storage are in-memory overlays over the real ones;
 * - errors and warnings are collected for the play-test report.
 */
import type { LLMRequest, LLMStreamEvent } from '@core/llm/types';

const params = new URLSearchParams(location.search);

export const SANDBOX: { avatar: string; preset: string; connection: string; worldbooks: string[] } | null = params.has('mytavern-sandbox')
  ? { avatar: params.get('avatar') ?? '', preset: params.get('preset') ?? '', connection: params.get('connection') ?? '', worldbooks: params.getAll('worldbook') }
  : null;

export interface SandboxRecord { blocked: string[]; problems: string[] }
/** What happened since the last report: writes kept from the server, errors and warnings. */
export const sandboxRecord: SandboxRecord = { blocked: [], problems: [] };

/** POST endpoints that only read (or ask the AI). */
const READ_POSTS = [
  /^\/api\/ping$/, /^\/api\/search\//, /^\/api\/tokenizers\//, /^\/api\/backends\/chat-completions\/(status|generate)$/,
  /^\/api\/worldinfo\/(get|list)$/, /^\/api\/characters\/(all|get)$/, /^\/api\/chats\/get$/, /^\/api\/settings\/get$/,
  /^\/api\/llm\/(stream|models)$/, /^\/api\/vector\/(list|query|query-multi|models)$/,
];

const worlds = new Map<string, unknown>();
const cards = new Map<string, unknown>();
const presets = new Map<string, unknown>();
let settings: Record<string, unknown> = {};
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
const MAX_RECORD = 200;
const note = (list: string[], line: string) => {
  if (list.length < MAX_RECORD && !list.includes(line)) list.push(line);
};

/**
 * The settings a play-test runs with: the chosen preset and connection, and the card's own world books
 * with only the chosen global ones; the card's
 * scripts and regexes run (the play-test was allowed); nothing that sends requests of its own
 * (cache keep-alive, compression, vectors, expression classifying), and no chat opened by itself.
 */
function sandboxSettings(s: Record<string, any>): Record<string, any> {
  const avatar = SANDBOX!.avatar;
  const ext = { ...(s.extensionSettings ?? {}) };
  ext.disabledExtensions = [...new Set([...(ext.disabledExtensions ?? []), 'context-manager', 'vectors', 'expressions'])];
  return {
    ...s,
    presetName: SANDBOX!.preset || s.presetName,
    activeProfile: SANDBOX!.connection || s.activeProfile,
    globalLorebooks: SANDBOX!.worldbooks,
    permissionMode: 'allow',
    trustedScripts: [...new Set([...(s.trustedScripts ?? []), avatar])],
    allowedRegex: [...new Set([...(s.allowedRegex ?? []), avatar])],
    extensionSettings: ext,
    powerUser: { ...(s.powerUser ?? {}), auto_load_chat: false },
  };
}

function guardFetch(): void {
  const native = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    // a script frame's Request comes from another window: tell it by shape
    const request = typeof input === 'object' && !(input instanceof URL) ? input as Request : null;
    const url = new URL(request ? request.url : String(input), location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return native(input, init);
    const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    const body = async () => (typeof init?.body === 'string' ? JSON.parse(init.body) : request ? await request.clone().json() : {});
    const worldPath = path.match(/^\/api\/worlds\/([^/]+)$/);
    if (worldPath) {
      const name = decodeURIComponent(worldPath[1]);
      if (method === 'GET' && worlds.has(name)) return json(worlds.get(name));
      if (method === 'PUT') {
        worlds.set(name, await body());
        note(sandboxRecord.blocked, `changes to the worldbook "${name}" stay in the playtest`);
        return json({ ok: true });
      }
    }
    if (path === '/api/worldinfo/get' && method === 'POST') {
      const { name } = await body();
      if (worlds.has(name)) return json(worlds.get(name));
    }
    if (path === '/api/worldinfo/edit' && method === 'POST') {
      const { name, data } = await body();
      worlds.set(name, data);
      note(sandboxRecord.blocked, `changes to the worldbook "${name}" stay in the playtest`);
      return json({ ok: true });
    }
    // a card or preset saved (a script writing its variables, say) is answered with itself, as the server
    // would, and read back from memory: the app adopts the answer as the card
    const cardPath = path.match(/^\/api\/characters\/([^/]+)$/);
    if (cardPath) {
      const avatar = decodeURIComponent(cardPath[1]);
      if (method === 'GET' && cards.has(avatar)) return json(cards.get(avatar));
      if (method === 'PUT') {
        const card = await body();
        cards.set(avatar, card);
        note(sandboxRecord.blocked, `changes to the character card "${avatar.replace(/\.png$/i, '')}" stay in the playtest`);
        return json(card);
      }
    }
    if (path === '/api/characters/get' && method === 'POST') {
      const { avatar_url } = await body();
      if (cards.has(avatar_url)) return json(cards.get(avatar_url));
    }
    const presetPath = path.match(/^\/api\/presets\/([^/]+)$/);
    if (presetPath) {
      const name = decodeURIComponent(presetPath[1]);
      if (method === 'GET' && presets.has(name)) return json(presets.get(name));
      if (method === 'PUT') {
        presets.set(name, await body());
        note(sandboxRecord.blocked, `changes to the preset "${name}" stay in the playtest`);
        return json({ name });
      }
    }
    // the app adopts the settings the server answers with
    if (path === '/api/bootstrap' && method === 'GET') {
      const res = await native(input, init);
      if (!res.ok) return res;
      const boot = await res.json();
      settings = sandboxSettings(boot.settings ?? {});
      return json({ ...boot, settings });
    }
    if (path === '/api/settings' && method === 'PATCH') {
      settings = { ...settings, ...(await body()) };
      return json(settings);
    }
    if (method === 'GET' || method === 'HEAD' || (method === 'POST' && READ_POSTS.some(re => re.test(path)))) return native(input, init);
    // the chat file and settings are saved all the time; nothing to report about those
    if (!/^\/api\/(chats\/|settings$)/.test(path)) note(sandboxRecord.blocked, `${method} ${path}`);
    return json({ ok: true });
  };
}

function overlayStorage(): void {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const real = window[name];
    const overlay = new Map<string, string | null>();
    const proto = Object.getPrototypeOf(real) as Storage;
    const get = proto.getItem, key = proto.key;
    Object.defineProperty(window, name, {
      configurable: true,
      value: new Proxy(real, {
        get(target, prop) {
          if (prop === 'getItem') return (k: string) => (overlay.has(k) ? overlay.get(k)! : get.call(target, k));
          if (prop === 'setItem') return (k: string, v: string) => void overlay.set(k, String(v));
          if (prop === 'removeItem') return (k: string) => void overlay.set(k, null);
          if (prop === 'clear') return () => {
            for (let i = 0; i < target.length; i++) overlay.set(key.call(target, i)!, null);
            for (const k of overlay.keys()) overlay.set(k, null);
          };
          if (prop === 'key') return (i: number) => key.call(target, i);
          if (prop === 'length') return target.length;
          const value = Reflect.get(target, prop);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
    });
  }
}

function collectProblems(): void {
  const text = (args: unknown[]) => args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ').slice(0, 500);
  for (const level of ['error', 'warn'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      note(sandboxRecord.problems, `${level === 'error' ? 'error' : 'warning'}: ${text(args)}`);
      original(...args);
    };
  }
  window.addEventListener('error', e => note(sandboxRecord.problems, `error: ${e.message}`));
  window.addEventListener('unhandledrejection', e => note(sandboxRecord.problems, `error: ${text([e.reason])}`));
}

if (SANDBOX) {
  guardFetch();
  overlayStorage();
  collectProblems();
  // script frames (public/th/predefine.js) use these instead of their own
  Object.assign(window, { __mtSandbox: { fetch: window.fetch, localStorage: window.localStorage, sessionStorage: window.sessionStorage } });
}

/** While a preview runs, a generation hands the request it would send here, and stops. */
export const sandboxCapture: { request?: (request: LLMRequest) => void } = {};
export const PREVIEW_STOP = 'mytavern-sandbox-preview';

export async function* capturedStream(request: LLMRequest): AsyncGenerator<LLMStreamEvent> {
  sandboxCapture.request?.(request);
  throw new Error(PREVIEW_STOP);
}
