/**
 * The app in a tool's tab (st/tab.ts opens it, st/tab-api.ts serves it), where a tool plays a character
 * card with a chosen preset, connection and global world books. It works on the real data: its chats are
 * saved, and what the card's scripts change in cards, world books and presets is changed. Only the page's
 * own state stays in it, because the user's page shares it: the settings (the preset, connection and
 * world books chosen here, global and character variables), and local and session storage. Imported
 * first by main.tsx, before any other module runs. Errors and warnings are collected for the results.
 */
import type { LLMRequest, LLMStreamEvent } from '@core/llm/types';

const params = new URLSearchParams(location.search);

/** The tab's options; `id` tells this page from the one the tab showed before. */
export const TAB: { id: string; avatar: string; preset: string; connection: string; worldbooks: string[] } | null = params.has('mytavern-tab')
  ? { id: params.get('mytavern-tab') ?? '', avatar: params.get('avatar') ?? '', preset: params.get('preset') ?? '', connection: params.get('connection') ?? '', worldbooks: params.getAll('worldbook') }
  : null;

/** Errors and warnings since the last tab call cleared them. */
export const tabRecord: { problems: string[] } = { problems: [] };

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
const MAX_RECORD = 200;
const note = (list: string[], line: string) => {
  if (list.length < MAX_RECORD && !list.includes(line)) list.push(line);
};

/**
 * The settings the tab runs with: the chosen preset and connection, and the card's own world books with
 * only the chosen global ones; the card's scripts and regexes run (playing was allowed);
 * nothing that sends requests of its own (cache keep-alive, compression, vectors, expression
 * classifying), and no chat opened by itself.
 */
function tabSettings(s: Record<string, any>): Record<string, any> {
  const avatar = TAB!.avatar;
  const ext = { ...(s.extensionSettings ?? {}) };
  ext.disabledExtensions = [...new Set([...(ext.disabledExtensions ?? []), 'context-manager', 'vectors', 'expressions'])];
  // Tavern Helper's records: the card's scripts are enabled and it doesn't ask
  const th = structuredClone(ext.tavern_helper ?? {});
  const script = (th.script ??= {});
  for (const key of ['enabled', 'popuped'] as const) {
    script[key] ??= {};
    script[key].characters = [...new Set([...(script[key].characters ?? []), avatar])];
  }
  ext.tavern_helper = th;
  return {
    ...s,
    presetName: TAB!.preset || s.presetName,
    activeProfile: TAB!.connection || s.activeProfile,
    globalLorebooks: TAB!.worldbooks,
    allowedRegex: [...new Set([...(s.allowedRegex ?? []), avatar])],
    extensionSettings: ext,
    powerUser: { ...(s.powerUser ?? {}), auto_load_chat: false },
  };
}

let settings: Record<string, unknown> = {};

/** The settings stay in the page: the app adopts the ones the server answers with, here these. */
function keepSettings(): void {
  const native = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    // a script frame's Request comes from another window: tell it by shape
    const request = typeof input === 'object' && !(input instanceof URL) ? input as Request : null;
    const url = new URL(request ? request.url : String(input), location.href);
    if (url.origin !== location.origin) return native(input, init);
    const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase();
    if (url.pathname === '/api/bootstrap' && method === 'GET') {
      const res = await native(input, init);
      if (!res.ok) return res;
      const boot = await res.json();
      settings = tabSettings(boot.settings ?? {});
      return json({ ...boot, settings });
    }
    if (url.pathname === '/api/settings' && method === 'PATCH') {
      const patch = typeof init?.body === 'string' ? JSON.parse(init.body) : request ? await request.clone().json() : {};
      settings = { ...settings, ...patch };
      return json(settings);
    }
    // ST's whole settings save (st/settings-wire.ts): the page holds these settings itself, nothing is sent
    if (url.pathname === '/api/settings/save' && method === 'POST') return json({ result: 'ok' });
    // settings saved as changes to the server's values: the server has others, so the page sends them
    // whole, to the request above
    if (url.pathname === '/api/settings/changes' && method === 'PATCH') return new Response(JSON.stringify({ error: 'another version' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
    return native(input, init);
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

const problemText = (args: unknown[]) => args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ').slice(0, 500);

function collectProblems(): void {
  for (const level of ['error', 'warn'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      note(tabRecord.problems, `${level === 'error' ? 'error' : 'warning'}: ${problemText(args)}`);
      original(...args);
    };
  }
  window.addEventListener('error', e => note(tabRecord.problems, `error: ${e.message}`));
  window.addEventListener('unhandledrejection', e => note(tabRecord.problems, `error: ${problemText([e.reason])}`));
}

if (TAB) {
  keepSettings();
  overlayStorage();
  collectProblems();
  // script frames (the prelude of st/frame-guard.ts) use these instead of their own, and report their errors
  Object.assign(window, {
    __mtTabPage: { fetch: window.fetch, localStorage: window.localStorage, sessionStorage: window.sessionStorage },
    __mtFrameProblem: (level: string, args: unknown[], frame: string) => note(tabRecord.problems, `${level === 'error' ? 'error' : 'warning'} (script ${frame || 'frame'}): ${problemText(args)}`),
  });
}

/** While a preview runs, a generation hands the request it would send here, and stops. */
export const previewCapture: { request?: (request: LLMRequest) => void } = {};
export const PREVIEW_STOP = 'mytavern-tab-preview';

export async function* capturedStream(request: LLMRequest): AsyncGenerator<LLMStreamEvent> {
  previewCapture.request?.(request);
  throw new Error(PREVIEW_STOP);
}
