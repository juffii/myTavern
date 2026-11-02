import type { Character, CharacterSummary, ChatFile, ChatHeader, ChatMessage, ChatSummary, Persona, Preset, RegexScript, UsageStats, WorldBook } from '@core/st/types';
import type { LLMRequest, LLMStreamEvent, ConnectionProfile } from '@core/llm/types';
import type { QuickReplySet } from '@core/quick-reply';
import type { ChatGroup } from '@core/st/types';
import type { ExtensionEntry, ExtensionVersion } from '@core/st/extensions';
import type { UsageRecord } from '@core/context/usage';
import type { CatalogModel, CatalogPage, PricingFile } from '@core/context/pricing';
import { INLINE_PROFILE, type InlineConnection } from '@core/llm/connections';
import type { CacheSourceStatus } from '@core/context/cache-rule-sources';
import type { UserCacheRule } from '@core/context/cache-user-rules';
import type { PermissionMode } from '@core/agent/permissions';
import type { PermissionAccess, PermissionTarget } from '@core/st/types';
import { t } from './i18n';

/** Who made a request, recorded in the usage ledger (chat, quiet, script, compress …). */
export interface StreamMeta {
  source?: string;
  chat?: string;
  character?: string;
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
  worlds: string[];
  userAvatars: string[];
  stUserName: string;
}

const enc = encodeURIComponent;

let unguarded: typeof globalThis.fetch | undefined;
/** The fetch from before st/permissions.ts guarded it: the app's own requests are not a tool's. */
export function setUnguardedFetch(fn: typeof globalThis.fetch): void {
  unguarded = fn;
}
const fetch: typeof globalThis.fetch = (input, init) => (unguarded ?? globalThis.fetch).call(globalThis, input, init);

interface AccessGuard {
  check(target: PermissionTarget, access: PermissionAccess, detail?: string): Promise<void>;
  /** for synchronous reads: throws while the user has not answered yet */
  checkSync(target: PermissionTarget, access: PermissionAccess): void;
}
let accessGuard: AccessGuard | null = null;
/** Asks the user before a tool call does what the chat does not allow it yet (st/permissions.ts). */
export function guardAccess(guard: AccessGuard | null): void {
  accessGuard = guard;
}
/** Resolves when allowed (at once outside tool calls); rejects with a message for the model when denied. */
export const checkAccess = (target: PermissionTarget, access: PermissionAccess, detail?: string): Promise<void> =>
  accessGuard ? accessGuard.check(target, access, detail) : Promise.resolve();
export const checkAccessSync = (target: PermissionTarget, access: PermissionAccess): void => accessGuard?.checkSync(target, access);

/** A server older than this page (started before an update and not restarted) lacks its newer endpoints. */
function staleServer(res: Response): Error {
  const where = (() => { try { return new URL(res.url).pathname; } catch { return 'API'; } })();
  return new Error(t`The server doesn't provide ${where}: the myTavern server may still be running the version from before the update. Restart it (close it and run Start.bat or npm start again), then reload the page`);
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
const tracked = <A extends unknown[], T>(write: (first: NoInfer<A>[0]) => ResourceWrite, fn: (...args: A) => Promise<T>) =>
  async (...args: A): Promise<T> => {
    const w = write(args[0]);
    // asked first: what tracking reads before and after the write is the app's own doing
    await checkAccess({ kind: w.kind, name: w.type === 'create' ? '' : w.name }, 'write');
    return writeTracker ? writeTracker(w, () => fn(...args)) : fn(...args);
  };

export const api = {
  bootstrap: () => fetch('/api/bootstrap').then(r => json<Bootstrap>(r)),

  groups: () => fetch('/api/groups', { cache: 'no-cache' }).then(r => json<ChatGroup[]>(r)),
  createGroup: (group: Partial<ChatGroup>) => post('/api/groups', group).then(r => json<ChatGroup>(r)),
  saveGroup: (group: ChatGroup) => put(`/api/groups/${enc(group.id)}`, group).then(r => json<ChatGroup>(r)),
  deleteGroup: (id: string, chats = true) => fetch(`/api/groups/${enc(id)}?chats=${chats ? 1 : 0}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
  groupChats: (id: string) => fetch(`/api/groups/${enc(id)}/chats`, { cache: 'no-cache' }).then(r => json<ChatSummary[]>(r)),
  groupChat: (id: string, file: string) => fetch(`/api/groups/${enc(id)}/chats/${enc(file)}`, { cache: 'no-cache' }).then(r => json<ChatFile>(r)),
  saveGroupChat: (id: string, file: string, header: ChatHeader, messages: ChatMessage[]) => put(`/api/groups/${enc(id)}/chats/${enc(file)}`, { header, messages }).then(r => json<{ ok: true }>(r)),
  renameGroupChat: (id: string, file: string, name: string) => post(`/api/groups/${enc(id)}/chats/${enc(file)}/rename`, { name }).then(r => json<{ file: string }>(r)),
  deleteGroupChat: (id: string, file: string) => fetch(`/api/groups/${enc(id)}/chats/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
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
  renameCharacter: tracked(avatar => ({ type: 'rename', kind: 'character', name: avatar }), (avatar: string, name: string, chats: boolean = false) => post(`/api/characters/${enc(avatar)}/rename`, { name, chats }).then(r => json<{ avatar: string; settings: AppSettings }>(r))),
  replaceCharacterImage: tracked(avatar => ({ type: 'image', kind: 'character', name: avatar }), (avatar: string, file: Blob) => {
    const form = new FormData();
    form.append('file', file, 'avatar.png');
    return fetch(`/api/characters/${enc(avatar)}/image`, { method: 'PUT', body: form }).then(r => json<{ ok: true }>(r));
  }),
  deleteCharacter: tracked(avatar => ({ type: 'delete', kind: 'character', name: avatar }), (avatar: string, deleteChats: boolean) => fetch(`/api/characters/${enc(avatar)}?chats=${deleteChats ? 1 : 0}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),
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
  extensions: () => fetch('/api/extensions').then(r => json<ExtensionEntry[]>(r)),
  installExtension: (url: string, branch = '') => post('/api/extensions/install', { url, branch }).then(r => json<ExtensionEntry>(r)),
  extensionVersion: (folder: string, fetchRemote = false) => fetch(`/api/extensions/${enc(folder)}/version${fetchRemote ? '?fetch=1' : ''}`).then(r => json<ExtensionVersion>(r)),
  updateExtension: (folder: string) => post(`/api/extensions/${enc(folder)}/update`, {}).then(r => json<ExtensionVersion & { isUpToDate: boolean }>(r)),
  deleteExtension: (folder: string) => fetch(`/api/extensions/${enc(folder)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
  quickReplies: () => fetch('/api/quick-replies').then(r => json<Array<{ name: string; data: any }>>(r)),
  saveQuickReplySet: (set: QuickReplySet, create = false) => (create ? post('/api/quick-replies', set) : put(`/api/quick-replies/${enc(set.name)}`, set)).then(r => json<QuickReplySet>(r)),
  renameQuickReplySet: (from: string, name: string) => post(`/api/quick-replies/${enc(from)}/rename`, { name }).then(r => json<QuickReplySet>(r)),
  deleteQuickReplySet: (name: string) => fetch(`/api/quick-replies/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),

  // chats
  chats: (avatar: string) => fetch(`/api/characters/${enc(avatar)}/chats`, { cache: 'no-cache' }).then(r => json<ChatSummary[]>(r)),
  recentChats: (limit: number) => fetch(`/api/recent-chats?limit=${limit}`, { cache: 'no-cache' }).then(r => json<Array<ChatSummary & { avatar: string }>>(r)),
  version: () => fetch('/version').then(r => json<{ pkgVersion: string }>(r)),
  chat: (avatar: string, file: string) => fetch(`/api/chats/${enc(avatar)}/${enc(file)}`, { cache: 'no-cache' }).then(r => json<ChatFile>(r)),
  saveChat: (avatar: string, file: string, header: ChatHeader, messages: ChatMessage[]) => put(`/api/chats/${enc(avatar)}/${enc(file)}`, { header, messages }).then(r => json<{ ok: true }>(r)),
  renameChat: (avatar: string, file: string, name: string) => post(`/api/chats/${enc(avatar)}/${enc(file)}/rename`, { name }).then(r => json<{ file: string }>(r)),
  deleteChat: (avatar: string, file: string) => fetch(`/api/chats/${enc(avatar)}/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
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
  workspaceFiles: () => fetch('/api/workspace', { cache: 'no-cache' }).then(r => json<{ dir: string; files: WorkspaceFile[] }>(r)),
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
    const res = await fetch('/api/llm/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(typeof target === 'string' ? { profileId: target } : { connection: target }), request, useSaved, meta }),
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
          const data = chunk
            .split('\n')
            .filter(l => l.startsWith('data:'))
            .map(l => l.slice(5).replace(/^ /, ''))
            .join('\n');
          if (!data) continue;
          try {
            yield JSON.parse(data) as LLMStreamEvent;
          } catch { /* skip malformed */ }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },
};
