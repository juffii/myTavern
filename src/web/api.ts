import type { Character, CharacterSummary, ChatFile, ChatHeader, ChatMessage, ChatSummary, Persona, Preset, RegexScript, WorldBook } from '@core/st/types';
import type { LLMRequest, LLMStreamEvent, ConnectionProfile } from '@core/llm/types';
import type { QuickReplySet } from '@core/quick-reply';
import type { ChatGroup } from '@core/st/types';

export type Profile = ConnectionProfile & { keyRef?: string; postProcessing?: string };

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
  tags?: Array<{ id: string; name: string; [key: string]: unknown }>;
  tagMap?: Record<string, string[]>;
  version: 2;
  profiles: Profile[];
  activeProfile: string;
  autoConnect?: boolean;
  proxyPresets?: Array<{ id: string; name: string; url: string; hasPassword?: boolean }>;
  presetName: string;
  personaAvatar: string;
  maxSteps: number;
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
  ui: { theme: 'st' | 'system' | 'light' | 'dark'; showReasoning: boolean; showToolCalls: boolean; fontSize: number; inspector: boolean; sendOnEnter: boolean };
  importedAt?: number;
}

export interface Bootstrap {
  st: { available: boolean; dir: string; root: string };
  settings: AppSettings;
  characters: CharacterSummary[];
  groups: ChatGroup[];
  presets: string[];
  worlds: string[];
  userAvatars: string[];
  stUserName: string;
}

const enc = encodeURIComponent;

async function json<T>(res: Response): Promise<T> {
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
  saveCharacter: (avatar: string, character: Character) => put(`/api/characters/${enc(avatar)}`, character).then(r => json<Character>(r)),
  createCharacter: async (character: Character, avatarFile?: Blob) => {
    if (!avatarFile) return post('/api/characters', character).then(r => json<{ avatar: string }>(r));
    const form = new FormData();
    form.append('character', JSON.stringify(character));
    form.append('avatar', avatarFile, 'avatar.png');
    return fetch('/api/characters', { method: 'POST', body: form }).then(r => json<{ avatar: string }>(r));
  },
  importCharacter: (file: Blob, name: string) => {
    const form = new FormData();
    form.append('file', file, name);
    return fetch('/api/characters/import', { method: 'POST', body: form }).then(r => json<{ avatar: string; name: string; hasBook: boolean }>(r));
  },
  duplicateCharacter: (avatar: string) => fetch(`/api/characters/${enc(avatar)}/duplicate`, { method: 'POST' }).then(r => json<{ avatar: string }>(r)),
  renameCharacter: (avatar: string, name: string, chats = false) => post(`/api/characters/${enc(avatar)}/rename`, { name, chats }).then(r => json<{ avatar: string; settings: AppSettings }>(r)),
  replaceCharacterImage: (avatar: string, file: Blob) => {
    const form = new FormData();
    form.append('file', file, 'avatar.png');
    return fetch(`/api/characters/${enc(avatar)}/image`, { method: 'PUT', body: form }).then(r => json<{ ok: true }>(r));
  },
  deleteCharacter: (avatar: string, deleteChats: boolean) => fetch(`/api/characters/${enc(avatar)}?chats=${deleteChats ? 1 : 0}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
  avatarUrl: (avatar: string) => `/thumbnail?type=avatar&file=${enc(avatar)}`,
  characterExportUrl: (avatar: string, format: 'png' | 'json') => `/api/characters/${enc(avatar)}/export?format=${format}`,

  // personas / backgrounds / themes
  userAvatarUrl: (file: string) => `/thumbnail?type=persona&file=${enc(file)}`,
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
  extensions: () => fetch('/api/extensions').then(r => json<Array<{ folder: string; type: 'system' | 'global' | 'local'; manifest: { display_name?: string; version?: string; author?: string; homePage?: string } }>>(r)),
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
  saveWorld: (name: string, data: WorldBook) => put(`/api/worlds/${enc(name)}`, data).then(r => json<{ ok: true }>(r)),
  renameWorld: (name: string, to: string) => post(`/api/worlds/${enc(name)}/rename`, { name: to }).then(r => json<{ name: string }>(r)),
  deleteWorld: (name: string) => fetch(`/api/worlds/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),

  // presets
  presets: () => fetch('/api/presets', { cache: 'no-cache' }).then(r => json<string[]>(r)),
  templates: (kind: 'instruct' | 'context' | 'reasoning' | 'sysprompt' | 'movingUI') => fetch(`/api/templates/${kind}`, { cache: 'no-cache' }).then(r => json<Array<{ name: string; data: Record<string, any> }>>(r)),
  preset: (name: string) => fetch(`/api/presets/${enc(name)}`, { cache: 'no-cache' }).then(r => (r.status === 404 ? null : json<Preset>(r))),
  savePreset: (name: string, data: Preset) => put(`/api/presets/${enc(name)}`, data).then(r => json<{ name: string }>(r)),
  renamePreset: (name: string, to: string) => post(`/api/presets/${enc(name)}/rename`, { name: to }).then(r => json<{ name: string }>(r)),
  deletePreset: (name: string) => fetch(`/api/presets/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),

  // settings
  patchSettings: (patch: Partial<AppSettings>) => fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(r => json<AppSettings>(r)),
  reimportSettings: () => fetch('/api/settings/reimport', { method: 'POST' }).then(r => json<AppSettings>(r)),
  setKey: (profileId: string, key: string, source?: string) => post(`/api/profiles/${enc(profileId)}/key`, { key, source }).then(r => json<AppSettings>(r)),
  keys: (profileId: string, source?: string) => fetch(`/api/profiles/${enc(profileId)}/keys${source ? `?source=${enc(source)}` : ''}`).then(r => json<Array<{ id: string; name: string; active: boolean; imported: boolean }>>(r)),
  scriptSecret: (body: { key?: string; action: string; value?: string; id?: string; label?: string; empty?: boolean }) => post('/api/secrets/stscript', body).then(r => json<{ value: string; settings?: AppSettings }>(r)),
  addKey: (profileId: string, key: string, name: string, source?: string) => post(`/api/profiles/${enc(profileId)}/key`, { key, name, source }).then(r => json<AppSettings>(r)),
  manageKey: (profileId: string, keyId: string, action: 'select' | 'delete' | 'rename', name?: string, source?: string) => post(`/api/profiles/${enc(profileId)}/keys/${enc(keyId)}`, { action, name, source }).then(r => json<AppSettings>(r)),
  copyKeys: (profileId: string, from: string) => post(`/api/profiles/${enc(profileId)}/copy-keys`, { from }).then(r => json<AppSettings>(r)),
  proxyPassword: (profileId: string, password: string, source?: string) => post(`/api/profiles/${enc(profileId)}/proxy-password`, { password, source }).then(r => json<AppSettings>(r)),
  saveProxy: (profileId: string, name: string, source?: string) => post('/api/proxy-presets', { profileId, name, source }).then(r => json<AppSettings>(r)),
  deleteProxy: (id: string) => fetch(`/api/proxy-presets/${enc(id)}`, { method: 'DELETE' }).then(r => json<AppSettings>(r)),
  modelCatalog: () => fetch('/api/llm/catalog').then(r => json<Record<string, Array<{ id: string; name: string }>>>(r)),
  models: (profileId: string, signal?: AbortSignal) => fetch(`/api/llm/models?profileId=${enc(profileId)}`, { signal }).then(r => json<string[]>(r)),

  /** Stream an LLM completion through the server proxy. */
  async *stream(profileId: string, request: LLMRequest, signal?: AbortSignal, useSaved = false): AsyncGenerator<LLMStreamEvent> {
    const res = await fetch('/api/llm/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId, request, useSaved }),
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
