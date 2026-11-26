import type { Character, CharacterSummary, ChatFile, ChatHeader, ChatMessage, ChatSummary, Persona, Preset, RegexScript, UsageStats, WorldBook } from '@core/st/types';
import type { LLMRequest, LLMStreamEvent, ConnectionProfile } from '@core/llm/types';
import type { QuickReplySet } from '@core/quick-reply';
import type { ChatGroup } from '@core/st/types';
import type { ExtensionEntry, ExtensionVersion } from '@core/st/extensions';
import type { UsageRecord } from '@core/context/usage';
import type { CatalogModel, CatalogPage, PricingFile } from '@core/context/pricing';
import { INLINE_PROFILE, type InlineConnection } from '@core/llm/connections';
import { toSTWire, fromSTWire, wireFingerprint } from '@core/llm/st-wire';
import type { CacheSourceStatus } from '@core/context/cache-rule-sources';
import type { UserCacheRule } from '@core/context/cache-user-rules';
import type { PermissionMode } from '@core/agent/permissions';
import type { PermissionAccess, PermissionTarget } from '@core/st/types';
import { changeItems, mergeApproved, type ChangeItem, type ReviewKind } from '@core/agent/review';
import { t } from './i18n';

/** Who made a request, recorded in the usage ledger (chat, quiet, script, compress …). */
export interface StreamMeta {
  source?: string;
  chat?: string;
  character?: string;
  /** ST chat_completion_source of the connection, sent on the wire for extensions that branch on it */
  stSource?: string;
}

export interface StreamStart {
  profileId: string;
  request: LLMRequest;
  meta: StreamMeta;
  startedAt: number;
}

/** Sees every request through the proxy: called at the start, its handlers for each event and the end. */
export type StreamObserver = (start: StreamStart) => { event?: (ev: LLMStreamEvent) => void; end?: (outcome: 'done' | 'error' | 'aborted') => void } | void;
const streamObservers = new Set<StreamObserver>();
export function observeStreams(fn: StreamObserver): () => void {
  streamObservers.add(fn);
  return () => void streamObservers.delete(fn);
}

export type Profile = ConnectionProfile & { keyRef?: string; postProcessing?: string };

/** An entry of OpenRouter's public model list; prices are USD per token, as strings. */
export interface OpenRouterModel {
  id: string;
  name: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
}

export interface WorldInfoSettings {
  depth: number;
  budgetPercent: number;
  budgetCap: number;
  recursive: boolean;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  useGroupScoring: boolean;
  maxRecursionSteps: number;
  minActivations: number;
  minActivationsDepthMax: number;
  includeNames: boolean;
  characterStrategy: number;
  overflowAlert?: boolean;
}

export interface AppSettings {
  /** prompt-cache rules the user added or overrode (core/context/cache-user-rules.ts) */
  cacheRules?: UserCacheRule[];
  tags?: Array<{ id: string; name: string; [key: string]: unknown }>;
  tagMap?: Record<string, string[]>;
  version: 2;
  profiles: Profile[];
  activeProfile: string;
  autoConnect?: boolean;
  /** ST cc_sort_models / cc_group_models: order of the model lists that have prices and context sizes */
  sortModels?: string;
  groupModels?: boolean;
  /** ST bias_presets: logit bias presets by name (the preset picks one with bias_preset_selected) */
  biasPresets?: Record<string, Array<{ id?: string; text: string; value: number }>>;
  proxyPresets?: Array<{ id: string; name: string; url: string; hasPassword?: boolean }>;
  presetName: string;
  personaAvatar: string;
  maxSteps: number;
  toolMode: 'native' | 'text' | 'off';
  /** undo what tool calls changed when their messages are regenerated, swiped away, deleted or left out of a branch */
  rollback?: 'ask' | 'always' | 'never';
  /** ask before tool calls read or change books, presets and cards, run commands, change messages (core/agent/permissions.ts) */
  permissionMode?: PermissionMode;
  /** where AI tools search the web (server/search.ts); keys are secrets under ST's names, such as api_key_tavily */
  webSearch?: { provider?: 'duckduckgo' | 'searxng' | 'tavily' | 'serper' | 'serpapi' | 'zai'; searxngUrl?: string };
  trustedScripts: string[];
  trustedPresetScripts: string[];
  allowedRegex: string[];
  allowedPresetRegex: string[];
  characterVars: Record<string, Record<string, any>>;
  presetVars: Record<string, Record<string, any>>;
  scriptVars: Record<string, Record<string, any>>;
  extensionSettings: Record<string, any>;
  powerUser: Record<string, any>;
  personas: Persona[];
  worldInfo: WorldInfoSettings;
  globalLorebooks: string[];
  charLore: Array<{ name: string; extraBooks: string[] }>;
  regex: RegexScript[];
  background: { name: string; fitting: string };
  authorNote: { prompt: string; interval: number; position: number; depth: number; role: number };
  ui: { theme: 'st' | 'system' | 'light' | 'dark'; showReasoning: boolean; toolCallRender: 'lines' | 'block' | 'sillytavern' | 'hidden'; fontSize: number; inspector: boolean; sendOnEnter: boolean };
}

export interface ShellResult { shell: string; code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; ms: number }
export interface WorkspaceFile { path: string; size: number; mtime: number }

export interface Bootstrap {
  st: { available: boolean; dir: string };
  settings: AppSettings;
  characters: CharacterSummary[];
  groups: ChatGroup[];
  presets: string[];
  /** every chat completion preset (ST's openai_settings) */
  presetData?: Record<string, Preset>;
  worlds: string[];
  userAvatars: string[];
  stUserName: string;
}

const enc = encodeURIComponent;

/** Marks the app's own requests for fetch-patching extensions to see. It proves nothing: see isAppRequest. */
export const APP_REQUEST_HEADER = 'x-mytavern-app';

/** The RequestInit objects the app itself built: only code holding one can pass it off as the app's. */
const appInits = new WeakSet<object>();

/**
 * Whether a request is the app's own. The header is public, so any script could send it; the init
 * object is not, so this checks that. A fetch hook that passes the init on keeps it the app's; one that
 * rebuilds it makes it an ordinary request, which is then checked like any other.
 */
export const isAppRequest = (init?: RequestInit): boolean => !!init && appInits.has(init);

/**
 * The app's own requests go through the live `window.fetch`, so an extension that patches it (ST's
 * request-level extensions) sees them like ST's own requests. st/permissions.ts does not check them as
 * a tool's request (isAppRequest).
 */
const fetch: typeof globalThis.fetch = (input, init) => {
  const headers = new Headers(init?.headers ?? {});
  headers.set(APP_REQUEST_HEADER, '1');
  const own: RequestInit = { ...init, headers };
  appInits.add(own);
  return globalThis.fetch.call(globalThis, input, own);
};

interface AccessGuard {
  check(target: PermissionTarget, access: PermissionAccess, detail?: string): Promise<void>;
  /** for synchronous reads: throws while the user has not answered yet */
  checkSync(target: PermissionTarget, access: PermissionAccess): void;
  /** whether a write to `target` now is a tool call's that the user reviews first */
  reviews?(target: PermissionTarget): boolean;
  /**
   * Shows the change list of a write; resolves with the parts the user applies (`whole`: all or none),
   * rejects with a message for the model when they deny it.
   */
  review?(target: PermissionTarget, items: ChangeItem[], whole: boolean): Promise<string[]>;
}
let accessGuard: AccessGuard | null = null;
/** Asks the user before a tool call does what the chat does not allow it yet (st/permissions.ts). */
export function guardAccess(guard: AccessGuard | null): void {
  accessGuard = guard;
}
/** Resolves when allowed (at once outside tool calls); rejects with a message for the model when denied. */
export const checkAccess = (target: PermissionTarget, access: PermissionAccess, detail?: string): Promise<void> =>
  accessGuard ? accessGuard.check(target, access, detail) : Promise.resolve();

/** A server older than this page (started before an update and not restarted) lacks its newer endpoints. */
function staleServer(res: Response): Error {
  const where = (() => { try { return new URL(res.url).pathname; } catch { return 'API'; } })();
  return new Error(t`The server doesn't provide ${where}: the myTavern server may still be running the version from before the update. Restart it (close it and run Start.bat or npm start again), then reload the page`);
}

/** The request never reached the server: the page stays usable after the server was stopped, and its raw
 *  browser error ("Failed to fetch") says nothing. Rejection mapper for calls a user fires deliberately,
 *  such as deleting an extension. */
function unreachable(): Promise<never> {
  return Promise.reject(new Error(t`Could not reach the myTavern server: it may have been stopped. Nothing was changed on disk — start the server again (Start.bat), reload this page and retry`));
}

async function json<T>(res: Response): Promise<T> {
  // older servers answer unknown paths with the app page
  if (/text\/html/i.test(res.headers.get('content-type') ?? '')) throw staleServer(res);
  if (res.status === 404 && /^unknown API /.test(await res.clone().json().then(j => String(j?.error ?? '')).catch(() => ''))) throw staleServer(res);
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j?.error) msg = typeof j.error === 'string' ? j.error : j.error.message ?? msg;
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

const put = (url: string, body: unknown) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** A write to a character card (by avatar file), world book or preset. */
export type ResourceWrite =
  | { type: 'save' | 'delete' | 'rename' | 'image'; kind: 'world' | 'preset' | 'character'; name: string }
  | { type: 'create'; kind: 'character' };
type WriteTracker = <T>(write: ResourceWrite, run: () => Promise<T>) => Promise<T>;
let writeTracker: WriteTracker | null = null;
/** Sees every write to cards, world books and presets (st/changes.ts records what tool calls change). */
export function trackWrites(fn: WriteTracker | null): void {
  writeTracker = fn;
}
/**
 * The app's other pages (other tabs, a tool's tab among them) hear of every write to cards, world
 * books and presets, so they drop what they keep of the old version (st/other-pages.ts).
 */
const otherPages = typeof BroadcastChannel === 'function' ? new BroadcastChannel('mytavern-writes') : null;
export function onOtherPageWrite(fn: (write: ResourceWrite) => void): void {
  otherPages?.addEventListener('message', e => fn(e.data as ResourceWrite));
}
const tracked = <A extends unknown[], T>(write: (first: NoInfer<A>[0]) => ResourceWrite, fn: (...args: A) => Promise<T>) =>
  async (...args: A): Promise<T> => {
    const w = write(args[0]);
    const target = { kind: w.kind, name: w.type === 'create' ? '' : w.name };
    // asked first: what tracking reads before and after the write is the app's own doing
    if (accessGuard?.reviews?.(target)) await reviewWrite(w, target, args);
    else await checkAccess(target, 'write');
    const result = await (writeTracker ? writeTracker(w, () => fn(...args)) : fn(...args));
    otherPages?.postMessage(w);
    return result;
  };

/** A card, book or preset as it is now, or undefined. */
async function currentDoc(kind: ResourceWrite['kind'], name: string): Promise<unknown> {
  try {
    return (kind === 'world' ? await api.world(name) : kind === 'preset' ? await api.preset(name) : await api.character(name)) ?? undefined;
  } catch {
    return undefined;
  }
}

const isDoc = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !(v instanceof Blob);

/**
 * The change list of a tool call's write, shown before it is made (st/permissions.ts): a save part by
 * part, of which the user may apply some (the saved document then has only those); a delete, rename,
 * new picture or new card as a whole.
 */
async function reviewWrite(w: ResourceWrite, target: PermissionTarget, args: unknown[]): Promise<void> {
  const whole = (label: string, change: ChangeItem['change'], before: string, after: string): ChangeItem[] =>
    [{ id: 'whole', label, group: '', change, before, after }];
  let items: ChangeItem[];
  let partial = false;
  let before: unknown;
  if (w.type === 'create') {
    const card = args[0];
    items = isDoc(card) ? changeItems('character', undefined, card)
      : whole(typeof args[1] === 'string' ? t`Import ${args[1]}` : t`Copy of ${String(args[0])}`, 'add', '', typeof args[1] === 'string' ? args[1] : String(args[0]));
  } else if (w.type === 'save' && isDoc(args[1])) {
    before = await currentDoc(w.kind, w.name);
    items = changeItems(w.kind, before, args[1]);
    partial = true;
  } else if (w.type === 'save') {
    items = whole(t('Replaced with an imported file'), 'edit', w.name, typeof args[2] === 'string' ? args[2] : '');
  } else if (w.type === 'delete') {
    const doc = await currentDoc(w.kind, w.name);
    items = doc ? changeItems(w.kind, doc, undefined) : whole(w.name, 'remove', w.name, '');
  } else if (w.type === 'rename') {
    items = whole(t('Name'), 'edit', w.name, String(args[1] ?? ''));
  } else {
    items = whole(t('Card image'), 'edit', t('(the current picture)'), t('(a new picture)'));
  }
  // a save that changes nothing
  if (!items.length) return;
  const approved = await accessGuard!.review!(target, items, !partial);
  if (partial && approved.length < items.length) args[1] = mergeApproved(w.kind as ReviewKind, before, args[1], approved);
}

/**
 * A closed chat leaves the screen at once and its last save finishes behind it (a remote link can take
 * seconds). Whatever reads, renames or deletes that owner's chats (a card's or group's) waits for that
 * save, so a reopened chat is current and a deleted one is not written back.
 */
const closingSaves = new Map<string, Set<Promise<unknown>>>();

export function trackClosingSave(owner: string, save: Promise<unknown>): void {
  const saves = closingSaves.get(owner) ?? new Set();
  closingSaves.set(owner, saves);
  const done: Promise<unknown> = save.catch(() => {}).finally(() => {
    saves.delete(done);
    if (!saves.size && closingSaves.get(owner) === saves) closingSaves.delete(owner);
  });
  saves.add(done);
}

export const hasClosingSaves = () => closingSaves.size > 0;

/** `run` once the closing saves of `owner` (of everyone without one) are done. */
async function afterSaves<T>(owner: string | null, run: () => Promise<T>): Promise<T> {
  const waiting = owner === null ? [...closingSaves.values()].flatMap(saves => [...saves]) : [...(closingSaves.get(owner) ?? [])];
  if (waiting.length) await Promise.all(waiting);
  return run();
}

export const api = {
  bootstrap: () => fetch('/api/bootstrap').then(r => json<Bootstrap>(r)),

  groups: () => fetch('/api/groups', { cache: 'no-cache' }).then(r => json<ChatGroup[]>(r)),
  createGroup: (group: Partial<ChatGroup>) => post('/api/groups', group).then(r => json<ChatGroup>(r)),
  saveGroup: (group: ChatGroup) => put(`/api/groups/${enc(group.id)}`, group).then(r => json<ChatGroup>(r)),
  deleteGroup: (id: string, chats = true) => afterSaves(id, () => fetch(`/api/groups/${enc(id)}?chats=${chats ? 1 : 0}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),
  groupChats: (id: string) => afterSaves(id, () => fetch(`/api/groups/${enc(id)}/chats`, { cache: 'no-cache' }).then(r => json<ChatSummary[]>(r))),
  groupChat: (id: string, file: string) => afterSaves(id, () => fetch(`/api/groups/${enc(id)}/chats/${enc(file)}`, { cache: 'no-cache' }).then(r => json<ChatFile>(r))),
  saveGroupChat: (id: string, file: string, header: ChatHeader, messages: ChatMessage[]) => put(`/api/groups/${enc(id)}/chats/${enc(file)}`, { header, messages }).then(r => json<{ ok: true }>(r)),
  renameGroupChat: (id: string, file: string, name: string) => afterSaves(id, () => post(`/api/groups/${enc(id)}/chats/${enc(file)}/rename`, { name }).then(r => json<{ file: string }>(r))),
  deleteGroupChat: (id: string, file: string) => afterSaves(id, () => fetch(`/api/groups/${enc(id)}/chats/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),
  groupChatExportUrl: (id: string, file: string, format: 'jsonl' | 'txt') => `/api/groups/${enc(id)}/chats/${enc(file)}/export?format=${format}`,

  // characters
  characters: () => fetch('/api/characters').then(r => json<CharacterSummary[]>(r)),
  character: (avatar: string) => fetch(`/api/characters/${enc(avatar)}`, { cache: 'no-cache' }).then(r => json<Character>(r)),
  rawCharacter: (avatar: string) => fetch(`/api/characters/${enc(avatar)}/raw`, { cache: 'no-cache' }).then(r => json<any>(r)),
  saveCharacter: tracked(avatar => ({ type: 'save', kind: 'character', name: avatar }), (avatar: string, character: Character) => put(`/api/characters/${enc(avatar)}`, character).then(r => json<Character>(r))),
  createCharacter: tracked(() => ({ type: 'create', kind: 'character' }), async (character: Character, avatarFile?: Blob) => {
    if (!avatarFile) return post('/api/characters', character).then(r => json<{ avatar: string }>(r));
    const form = new FormData();
    form.append('character', JSON.stringify(character));
    form.append('avatar', avatarFile, 'avatar.png');
    return fetch('/api/characters', { method: 'POST', body: form }).then(r => json<{ avatar: string }>(r));
  }),
  importCharacter: tracked(() => ({ type: 'create', kind: 'character' }), (file: Blob, name: string) => {
    const form = new FormData();
    form.append('file', file, name);
    return fetch('/api/characters/import', { method: 'POST', body: form }).then(r => json<{ avatar: string; name: string; hasBook: boolean }>(r));
  }),
  /** Import a card file over the card `avatar`: its file name and chats stay. */
  reimportCharacter: tracked(avatar => ({ type: 'save', kind: 'character', name: avatar }), (avatar: string, file: Blob, name: string) => {
    const form = new FormData();
    form.append('file', file, name);
    return fetch(`/api/characters/${enc(avatar)}/import`, { method: 'POST', body: form }).then(r => json<{ avatar: string; name: string; hasBook: boolean }>(r));
  }),
  duplicateCharacter: tracked(() => ({ type: 'create', kind: 'character' }), (avatar: string) => fetch(`/api/characters/${enc(avatar)}/duplicate`, { method: 'POST' }).then(r => json<{ avatar: string }>(r))),
  renameCharacter: tracked(avatar => ({ type: 'rename', kind: 'character', name: avatar }), (avatar: string, name: string, chats: boolean = false) => afterSaves(avatar, () => post(`/api/characters/${enc(avatar)}/rename`, { name, chats }).then(r => json<{ avatar: string; settings: AppSettings }>(r)))),
  replaceCharacterImage: tracked(avatar => ({ type: 'image', kind: 'character', name: avatar }), (avatar: string, file: Blob) => {
    const form = new FormData();
    form.append('file', file, 'avatar.png');
    return fetch(`/api/characters/${enc(avatar)}/image`, { method: 'PUT', body: form }).then(r => json<{ ok: true }>(r));
  }),
  deleteCharacter: tracked(avatar => ({ type: 'delete', kind: 'character', name: avatar }), (avatar: string, deleteChats: boolean) => afterSaves(avatar, () => fetch(`/api/characters/${enc(avatar)}?chats=${deleteChats ? 1 : 0}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)))),
  avatarUrl: (avatar: string, full = false) => `/thumbnail?type=avatar&file=${enc(avatar)}${full ? '&full=1' : ''}`,
  characterExportUrl: (avatar: string, format: 'png' | 'json') => `/api/characters/${enc(avatar)}/export?format=${format}`,

  // personas / backgrounds / themes
  userAvatarUrl: (file: string, full = false) => `/thumbnail?type=persona&file=${enc(file)}${full ? '&full=1' : ''}`,
  userAvatars: () => fetch('/api/user-avatars').then(r => json<string[]>(r)),
  uploadUserAvatar: (file: Blob, name?: string) => {
    const form = new FormData();
    form.append('file', file, 'avatar.png');
    if (name) form.append('name', name);
    return fetch('/api/user-avatars', { method: 'POST', body: form }).then(r => json<{ file: string }>(r));
  },
  deleteUserAvatar: (file: string) => fetch(`/api/user-avatars/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
  backgrounds: () => fetch('/api/backgrounds').then(r => json<string[]>(r)),
  themes: () => fetch('/api/themes').then(r => json<Array<{ name: string; data: any }>>(r)),
  saveTheme: (name: string, data: Record<string, unknown>) => put(`/api/themes/${enc(name)}`, data).then(r => json<{ name: string }>(r)),
  deleteTheme: (name: string) => fetch(`/api/themes/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
  extensions: () => fetch('/api/extensions').then(r => json<ExtensionEntry[]>(r), unreachable),
  installExtension: (url: string, branch = '') => post('/api/extensions/install', { url, branch }).then(r => json<ExtensionEntry>(r), unreachable),
  extensionVersion: (folder: string, fetchRemote = false) => fetch(`/api/extensions/${enc(folder)}/version${fetchRemote ? '?fetch=1' : ''}`).then(r => json<ExtensionVersion>(r), unreachable),
  updateExtension: (folder: string) => post(`/api/extensions/${enc(folder)}/update`, {}).then(r => json<ExtensionVersion & { isUpToDate: boolean }>(r), unreachable),
  serverPlugins: () => fetch('/api/server-plugins').then(r => json<import('@core/st/extensions').PluginsState>(r), unreachable),
  deleteExtension: (folder: string) => fetch(`/api/extensions/${enc(folder)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r), unreachable),
  quickReplies: () => fetch('/api/quick-replies').then(r => json<Array<{ name: string; data: any }>>(r)),
  saveQuickReplySet: (set: QuickReplySet, create = false) => (create ? post('/api/quick-replies', set) : put(`/api/quick-replies/${enc(set.name)}`, set)).then(r => json<QuickReplySet>(r)),
  renameQuickReplySet: (from: string, name: string) => post(`/api/quick-replies/${enc(from)}/rename`, { name }).then(r => json<QuickReplySet>(r)),
  deleteQuickReplySet: (name: string) => fetch(`/api/quick-replies/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),

  // chats
  chats: (avatar: string) => afterSaves(avatar, () => fetch(`/api/characters/${enc(avatar)}/chats`, { cache: 'no-cache' }).then(r => json<ChatSummary[]>(r))),
  recentChats: (limit: number) => afterSaves(null, () => fetch(`/api/recent-chats?limit=${limit}`, { cache: 'no-cache' }).then(r => json<Array<ChatSummary & { avatar: string }>>(r))),
  version: () => fetch('/version').then(r => json<{ pkgVersion: string }>(r)),
  chat: (avatar: string, file: string) => afterSaves(avatar, () => fetch(`/api/chats/${enc(avatar)}/${enc(file)}`, { cache: 'no-cache' }).then(r => json<ChatFile>(r))),
  saveChat: (avatar: string, file: string, header: ChatHeader, messages: ChatMessage[]) => put(`/api/chats/${enc(avatar)}/${enc(file)}`, { header, messages }).then(r => json<{ ok: true }>(r)),
  renameChat: (avatar: string, file: string, name: string) => afterSaves(avatar, () => post(`/api/chats/${enc(avatar)}/${enc(file)}/rename`, { name }).then(r => json<{ file: string }>(r))),
  deleteChat: (avatar: string, file: string) => afterSaves(avatar, () => fetch(`/api/chats/${enc(avatar)}/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),
  chatExportUrl: (avatar: string, file: string, format: 'jsonl' | 'txt') => `/api/chats/${enc(avatar)}/${enc(file)}/export?format=${format}`,

  // world info
  worlds: () => fetch('/api/worlds', { cache: 'no-cache' }).then(r => json<string[]>(r)),
  world: (name: string) => fetch(`/api/worlds/${enc(name)}`, { cache: 'no-cache' }).then(r => (r.status === 404 ? null : json<WorldBook>(r))),
  saveWorld: tracked(name => ({ type: 'save', kind: 'world', name }), (name: string, data: WorldBook) => put(`/api/worlds/${enc(name)}`, data).then(r => json<{ ok: true }>(r))),
  renameWorld: tracked(name => ({ type: 'rename', kind: 'world', name }), (name: string, to: string) => post(`/api/worlds/${enc(name)}/rename`, { name: to }).then(r => json<{ name: string }>(r))),
  deleteWorld: tracked(name => ({ type: 'delete', kind: 'world', name }), (name: string) => fetch(`/api/worlds/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),

  // presets
  presets: () => fetch('/api/presets', { cache: 'no-cache' }).then(r => json<string[]>(r)),
  templates: (kind: 'instruct' | 'context' | 'reasoning' | 'sysprompt' | 'movingUI') => fetch(`/api/templates/${kind}`, { cache: 'no-cache' }).then(r => json<Array<{ name: string; data: Record<string, any> }>>(r)),
  preset: (name: string) => fetch(`/api/presets/${enc(name)}`, { cache: 'no-cache' }).then(r => (r.status === 404 ? null : json<Preset>(r))),
  savePreset: tracked(name => ({ type: 'save', kind: 'preset', name }), (name: string, data: Preset) => put(`/api/presets/${enc(name)}`, data).then(r => json<{ name: string }>(r))),
  renamePreset: tracked(name => ({ type: 'rename', kind: 'preset', name }), (name: string, to: string) => post(`/api/presets/${enc(name)}/rename`, { name: to }).then(r => json<{ name: string }>(r))),
  deletePreset: tracked(name => ({ type: 'delete', kind: 'preset', name }), (name: string) => fetch(`/api/presets/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),

  // settings
  patchSettings: (patch: Partial<AppSettings>) => fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(r => json<AppSettings>(r)),
  setKey: (profileId: string, key: string, source?: string) => post(`/api/profiles/${enc(profileId)}/key`, { key, source }).then(r => json<AppSettings>(r)),
  keys: (profileId: string, source?: string) => fetch(`/api/profiles/${enc(profileId)}/keys${source ? `?source=${enc(source)}` : ''}`).then(r => json<Array<{ id: string; name: string; value: string; active: boolean }>>(r)),
  stats: () => fetch('/api/stats').then(r => json<UsageStats>(r)),
  /** run a command on this computer (server/shell.ts); st/shell.ts asks the user first */
  shell: (command: string, timeout?: number, signal?: AbortSignal) =>
    fetch('/api/shell', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, timeout }), signal }).then(r => json<ShellResult>(r)),
  /** every file of the workspace, or those under `dir`; `skip` leaves folders out by path */
  workspaceFiles: (opts: { dir?: string; skip?: string[] } = {}) => {
    const query = [...(opts.dir ? [`dir=${enc(opts.dir)}`] : []), ...(opts.skip ?? []).map(s => `skip=${enc(s)}`)].join('&');
    return fetch(`/api/workspace${query ? `?${query}` : ''}`, { cache: 'no-cache' }).then(r => json<{ dir: string; files: WorkspaceFile[] }>(r));
  },
  /** a text file of the workspace; null when there is none */
  workspaceRead: async (path: string) => {
    const res = await fetch(`/api/workspace/file?path=${enc(path)}`, { cache: 'no-cache' });
    if (res.status === 404 && /json/.test(res.headers.get('content-type') ?? '')) return null;
    if (!res.ok) await json(res);
    return res.text();
  },
  /** a file of the workspace as a data URL (pictures); null when there is none */
  workspaceDataUrl: async (path: string) => {
    const res = await fetch(`/api/workspace/raw?path=${enc(path)}`, { cache: 'no-cache' });
    if (res.status === 404) return null;
    if (!res.ok) await json(res);
    const blob = await res.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  },
  workspaceWrite: (path: string, text: string) => fetch(`/api/workspace/file?path=${enc(path)}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: text }).then(r => json<{ ok: true }>(r)),
  workspaceRemove: (path: string) => fetch(`/api/workspace/file?path=${enc(path)}`, { method: 'DELETE' }).then(r => json<{ ok: boolean }>(r)),
  workspaceMove: (from: string, to: string) => post('/api/workspace/move', { from, to }).then(r => json<{ ok: true }>(r)),
  keyValue: (profileId: string, keyId: string) => fetch(`/api/profiles/${enc(profileId)}/keys/${enc(keyId)}/value`).then(r => json<{ value: string }>(r)),
  scriptSecret: (body: { key?: string; action: string; value?: string; id?: string; label?: string; empty?: boolean }) => post('/api/secrets/stscript', body).then(r => json<{ value: string; settings?: AppSettings }>(r)),
  addKey: (profileId: string, key: string, name: string, source?: string) => post(`/api/profiles/${enc(profileId)}/key`, { key, name, source }).then(r => json<AppSettings>(r)),
  manageKey: (profileId: string, keyId: string, action: 'select' | 'delete' | 'rename', name?: string, source?: string) => post(`/api/profiles/${enc(profileId)}/keys/${enc(keyId)}`, { action, name, source }).then(r => json<AppSettings>(r)),
  copyKeys: (profileId: string, from: string) => post(`/api/profiles/${enc(profileId)}/copy-keys`, { from }).then(r => json<AppSettings>(r)),
  proxyPassword: (profileId: string, password: string, source?: string) => post(`/api/profiles/${enc(profileId)}/proxy-password`, { password, source }).then(r => json<AppSettings>(r)),
  saveProxy: (profileId: string, name: string, source?: string) => post('/api/proxy-presets', { profileId, name, source }).then(r => json<AppSettings>(r)),
  deleteProxy: (id: string) => fetch(`/api/proxy-presets/${enc(id)}`, { method: 'DELETE' }).then(r => json<AppSettings>(r)),
  modelCatalog: () => fetch('/api/llm/catalog').then(r => json<Record<string, Array<{ id: string; name: string }>>>(r)),
  models: (profileId: string, signal?: AbortSignal) => fetch(`/api/llm/models?profileId=${enc(profileId)}`, { signal }).then(r => json<string[]>(r)),
  openRouterModels: () => fetch('/api/llm/openrouter/models').then(r => json<OpenRouterModel[]>(r)),
  openRouterProviders: (model: string) => fetch(`/api/llm/openrouter/providers?model=${enc(model)}`).then(r => json<Array<{ name: string; tag: string }>>(r)),
  openRouterCredits: (profileId: string) => fetch(`/api/llm/openrouter/credits?profileId=${enc(profileId)}`).then(r => json<{ remaining: number; total_credits: number; total_usage: number }>(r)),

  usage: (from?: number, to?: number) => fetch(`/api/usage?${new URLSearchParams({ ...(from ? { from: String(from) } : {}), ...(to ? { to: String(to) } : {}) })}`, { cache: 'no-cache' }).then(r => json<UsageRecord[]>(r)),
  pricing: () => fetch('/api/pricing', { cache: 'no-cache' }).then(r => json<{ pricing: PricingFile; path: string }>(r)),
  cacheRuleStatus: () => fetch('/api/cache-rules/status', { cache: 'no-cache' }).then(r => json<CacheSourceStatus>(r)),
  checkCacheRules: () => post('/api/cache-rules/check', {}).then(r => json<CacheSourceStatus>(r)),
  autoCheckCacheRules: (auto: boolean) => fetch('/api/cache-rules/status', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto }) }).then(r => json<CacheSourceStatus>(r)),
  savePricing: (pricing: PricingFile) => put('/api/pricing', pricing).then(r => json<{ pricing: PricingFile; path: string }>(r)),
  reloadPricing: () => post('/api/pricing/reload', {}).then(r => json<{ pricing: PricingFile; path: string }>(r)),
  syncPricing: () => post('/api/pricing/sync', {}).then(r => json<{ pricing: PricingFile; path: string; updated: number; added: number }>(r)),
  openPricingFolder: () => post('/api/pricing/open', {}).then(r => json<{ ok: true }>(r)),
  pricingCatalog: (q: string, limit = 100) => fetch(`/api/pricing/catalog?${new URLSearchParams({ q, limit: String(limit) })}`).then(r => json<CatalogModel[]>(r)),
  searchPricingCatalog: (q: string, provider = '', offset = 0, limit = 50) => fetch(`/api/pricing/catalog/search?${new URLSearchParams({ q, provider, offset: String(offset), limit: String(limit) })}`).then(r => json<CatalogPage>(r)),
  /** Models of an inline connection. */
  inlineModels: (connection: InlineConnection, signal?: AbortSignal) => fetch('/api/llm/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ connection }), signal }).then(r => json<string[]>(r)),
  clearUsage: (before?: number) => fetch(`/api/usage${before ? `?before=${before}` : ''}`, { method: 'DELETE' }).then(r => json<{ removed: number }>(r)),

  /** Stream an LLM completion through the server proxy, on a connection profile or an inline connection. */
  async *stream(target: string | InlineConnection, request: LLMRequest, signal?: AbortSignal, useSaved = false, meta: StreamMeta = {}): AsyncGenerator<LLMStreamEvent> {
    const profileId = typeof target === 'string' ? target : INLINE_PROFILE;
    const watchers = [...streamObservers].flatMap(fn => {
      try { return [fn({ profileId, request, meta, startedAt: Date.now() }) ?? {}]; } catch (err) { console.error('[api] stream observer failed', err); return []; }
    });
    const tell = (ev: LLMStreamEvent) => { for (const w of watchers) try { w.event?.(ev); } catch (err) { console.error('[api] stream observer failed', err); } };
    let outcome: 'done' | 'error' | 'aborted' = 'done';
    try {
      for await (const ev of api.rawStream(target, request, signal, useSaved, meta)) {
        if (ev.type === 'error') outcome = 'error';
        tell(ev);
        yield ev;
      }
    } catch (err) {
      outcome = signal?.aborted ? 'aborted' : 'error';
      if (!signal?.aborted) tell({ type: 'error', message: (err as Error).message });
      throw err;
    } finally {
      if (signal?.aborted && outcome === 'done') outcome = 'aborted';
      for (const w of watchers) try { w.end?.(outcome); } catch (err) { console.error('[api] stream observer failed', err); }
    }
  },

  async *rawStream(target: string | InlineConnection, request: LLMRequest, signal?: AbortSignal, useSaved = false, meta: StreamMeta = {}): AsyncGenerator<LLMStreamEvent> {
    // An inline connection has no ST source of its own: the provider-neutral endpoint takes it.
    if (typeof target !== 'string') {
      yield* providerStream(target, request, signal, useSaved, meta);
      return;
    }
    // The ST wire form, so a SillyTavern extension that rewrites generations by patching window.fetch
    // (防截断, prompt injectors, tool shims …) sees this request exactly like ST's own. `mytavern`
    // carries the untouched request: a fingerprint match lets the server keep every myTavern extra.
    const wire = toSTWire(request);
    const streamed = wire.stream !== false;
    const payload = {
      ...wire,
      chat_completion_source: meta.stSource ?? 'custom',
      mytavern: { profileId: target, useSaved, meta, request, fingerprint: wireFingerprint(wire) },
    };
    // globalThis.fetch on purpose: the app's own `fetch` keeps the pre-hook copy so hooks cannot see it.
    const res = await globalThis.fetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      // the server reports a provider error as 502 with the provider's own status in the body
      const text = await res.text().catch(() => '');
      let error: any;
      try { error = JSON.parse(text)?.error; } catch { /* not JSON */ }
      if (error && typeof error === 'object' && error.message) yield { type: 'error', message: String(error.message), status: Number(error.status) || res.status };
      else yield { type: 'error', message: `${res.status} ${text}`, status: res.status };
      return;
    }
    if (!streamed) {
      let json: any;
      try { json = await res.json(); } catch (err) { yield { type: 'error', message: `Bad response: ${(err as Error).message}` }; return; }
      if (json?.error) { yield wireError(json.error); return; }
      for (const ev of wireEvents(json)) yield ev;
      yield { type: 'done', finishReason: json?.choices?.[0]?.finish_reason ?? 'stop' };
      return;
    }
    if (!res.body) { yield { type: 'error', message: 'Missing response stream' }; return; }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const data = chunk
            .split('\n')
            .filter(l => l.startsWith('data:'))
            .map(l => l.slice(5).replace(/^ /, ''))
            .join('\n');
          if (!data || data === '[DONE]') continue;
          try {
            for (const ev of wireEvents(JSON.parse(data))) yield ev;
          } catch { /* skip malformed */ }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },
};

/** The provider-neutral endpoint: used for inline connections (Tavern Helper custom_api, vectors). */
async function* providerStream(target: InlineConnection, request: LLMRequest, signal: AbortSignal | undefined, useSaved: boolean, meta: StreamMeta): AsyncGenerator<LLMStreamEvent> {
  const res = await fetch('/api/llm/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connection: target, request, useSaved, meta }),
    signal,
  });
  if (!res.ok || !res.body) {
    yield { type: 'error', message: `${res.status} ${await res.text().catch(() => '')}`, status: res.status };
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        try { yield JSON.parse(data) as LLMStreamEvent; } catch { /* skip malformed */ }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** A wire error, keeping the provider's status (the agent loop falls back to text tools on a 400/422). */
function wireError(error: any): LLMStreamEvent {
  const status = Number(error?.status);
  return { type: 'error', message: String(error?.message ?? error), ...(status ? { status } : {}) };
}

/** One OpenAI-style chunk (or a whole non-stream answer) as the session's events. */
function* wireEvents(json: any): Generator<LLMStreamEvent> {
  if (json?.error) { yield wireError(json.error); return; }
  const extra = json?.mytavern;
  if (extra?.type === 'usage') {
    const { type: _t, ...usage } = extra;
    yield { type: 'usage', ...usage };
  } else if (extra?.type === 'image') {
    yield { type: 'image', url: String(extra.url ?? '') };
  } else if (extra?.type === 'done') {
    yield { type: 'done', finishReason: extra.finishReason };
  } else if (extra) {
    if (extra.usage) yield { type: 'usage', ...extra.usage };
    for (const url of extra.images ?? []) yield { type: 'image', url: String(url) };
  }
  // a non-stream answer carries both: the server's own usage (above) wins over the OpenAI copy
  if (json?.usage && extra?.type !== 'usage' && !extra?.usage) {
    yield {
      type: 'usage',
      input: Number(json.usage.prompt_tokens ?? 0) || undefined,
      output: Number(json.usage.completion_tokens ?? 0) || undefined,
      cached: Number(json.usage.prompt_tokens_details?.cached_tokens ?? 0) || undefined,
    };
  }
  for (const choice of json?.choices ?? []) {
    const delta = choice?.delta ?? choice?.message ?? {};
    if (typeof delta.content === 'string' && delta.content) yield { type: 'text', delta: delta.content };
    const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
    if (typeof reasoning === 'string' && reasoning) yield { type: 'reasoning', delta: reasoning };
    if (typeof delta.signature === 'string' && delta.signature) yield { type: 'signature', delta: delta.signature };
    for (const call of delta.tool_calls ?? []) {
      yield {
        type: 'tool_call',
        index: Number(call?.index ?? 0),
        ...(call?.id ? { id: String(call.id) } : {}),
        ...(call?.function?.name ? { name: String(call.function.name) } : {}),
        ...(typeof call?.function?.arguments === 'string' ? { argsDelta: call.function.arguments } : {}),
      };
    }
  }
}
