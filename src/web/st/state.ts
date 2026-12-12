/**
 * The page's SillyTavern-shaped global state: what ST keeps in module globals
 * (`chat`, `chat_metadata`, `characters`, `this_chid`, `name1/name2`, `extension_settings`,
 * `power_user`, `oai_settings` …). The zustand store owns the data; this module hands out the
 * same objects so card scripts that keep references keep seeing live data.
 */
import type { ChatSession } from '@core/session';
import type { Character, CharacterSummary, Preset, ChatGroup } from '@core/st/types';
import type { AppSettings, Bootstrap } from '../api';
import { cloneDeep } from 'lodash-es';

export interface STCharacter {
  name: string;
  avatar: string;
  chat: string;
  description?: string;
  personality?: string;
  scenario?: string;
  first_mes?: string;
  mes_example?: string;
  creatorcomment?: string;
  tags: string[];
  talkativeness?: number | string;
  fav: boolean;
  create_date?: string;
  date_added?: number;
  date_last_chat?: number;
  data: any;
  shallow?: boolean;
  json_data?: string;
  [k: string]: unknown;
}

interface STState {
  boot: Bootstrap | null;
  settings: AppSettings | null;
  session: ChatSession | null;
  groups: ChatGroup[];
  groupId: string | null;
  /** ST `characters` */
  characters: STCharacter[];
  /** ST `this_chid` (index into characters) */
  thisChid: number | undefined;
  /** full data of the open character */
  character: Character | null;
  preset: Preset | null;
  presetName: string;
  onlineStatus: string;
  /** set by the store */
  saveSettings: (patch: Partial<AppSettings>, opts?: { reload?: boolean }) => Promise<void>;
  /** set by the store: open a character's chat (ST selectCharacterById / openCharacterChat) */
  openChat: (avatar: string, file?: string) => Promise<void>;
  reloadChat: () => Promise<void>;
  /** set by the store: refresh the character list */
  refreshCharacters: () => Promise<void>;
  /** set by the store: rebuild the open session's config and world books (settings / bindings changed) */
  refreshSession: () => Promise<void>;
}

export const st: STState = {
  boot: null,
  settings: null,
  session: null,
  groups: [],
  groupId: null,
  characters: [],
  thisChid: undefined,
  character: null,
  preset: null,
  presetName: '',
  onlineStatus: 'no_connection',
  saveSettings: async () => {},
  openChat: async () => {},
  reloadChat: async () => {},
  refreshCharacters: async () => {},
  refreshSession: async () => {},
};

let promptSession: ChatSession | null = null;
let promptSettings: AppSettings | null = null;
/** Compatibility APIs see a background snapshot only while its prompt hooks run. UI state stays live. */
export const promptState = new Proxy(st, {
  get(target, key: keyof STState) {
    if (!promptSession) return target[key];
    if (key === 'session') return promptSession;
    if (promptSession.isBackground) {
      if (key === 'settings') return promptSettings;
      if (key === 'character') return promptSession.character;
      if (key === 'preset') return promptSession.config.preset;
      if (key === 'saveSettings') return async () => {};
    }
    return target[key];
  },
});
export function enterPromptContext(session: ChatSession): () => void {
  if (promptSession) throw new Error('Overlapping compatibility prompt hooks are not supported');
  promptSession = session;
  promptSettings = session.isBackground ? cloneDeep(st.settings) : st.settings;
  if (session.isBackground && promptSettings) {
    promptSettings.extensionSettings ??= {};
    promptSettings.extensionSettings.variables ??= {};
    promptSettings.extensionSettings.variables.global = session.vars.ref({ type: 'global' });
  }
  return () => { promptSession = null; promptSettings = null; };
}

/** ST `chat` — the open chat's messages array (live). Empty array when no chat is open. */
const EMPTY: any[] = [];
export const chat = (): any[] => (promptState.session?.messages as any[]) ?? EMPTY;
export const chatMetadata = (): Record<string, any> => (promptState.session?.header.chat_metadata as any) ?? {};

/**
 * ST extensions.js `extension_settings` defaults: the saved settings are laid over these, so built-in
 * extensions find their objects (`extension_settings.sd.character_prompts`, …). Left out are the keys
 * myTavern keeps its own way (regex, connection profiles, expressions, vectors, variables).
 */
const ST_EXTENSION_DEFAULTS = (): Record<string, any> => ({
  apiUrl: 'http://localhost:5100',
  apiKey: '',
  autoConnect: false,
  notifyUpdates: false,
  disabledExtensions: [],
  expressionOverrides: [],
  memory: {},
  note: { default: '', chara: [], wiAddition: [] },
  caption: { refine_mode: false },
  dice: {},
  tts: {},
  sd: { prompts: {}, character_prompts: {}, character_negative_prompts: {} },
  chromadb: {},
  translate: {},
  objective: {},
  quickReply: {},
  randomizer: { controls: [], fluctuation: 0.1, enabled: false },
  speech_recognition: {},
  rvc: {},
  hypebot: {},
  attachments: [],
  character_attachments: {},
  disabled_attachments: [],
  gallery: { folders: {}, sort: 'dateAsc' },
});
const withDefaults = new WeakSet<object>();

export const extensionSettings = (): Record<string, any> => {
  const s = promptState.settings;
  if (!s) return {};
  s.extensionSettings ??= {};
  const ext = s.extensionSettings;
  if (!withDefaults.has(ext)) {
    withDefaults.add(ext);
    for (const [key, value] of Object.entries(ST_EXTENSION_DEFAULTS())) if (!(key in ext)) ext[key] = value;
  }
  ext.variables ??= { global: {} };
  ext.variables.global ??= {};
  // ST keeps the global regex scripts in extension_settings.regex; myTavern saves them as `regex` in its
  // settings. Not enumerable, so saving extension_settings doesn't copy them there.
  if (!Object.getOwnPropertyDescriptor(ext, 'regex')?.get) {
    if (Array.isArray(ext.regex) && !Array.isArray(s.regex)) s.regex = ext.regex;
    delete ext.regex;
    Object.defineProperty(ext, 'regex', {
      configurable: true,
      enumerable: false,
      get: () => (Array.isArray(s.regex) ? s.regex : (s.regex = [])),
      set: (value: unknown) => { s.regex = Array.isArray(value) ? value : []; },
    });
  }
  return ext;
};

export const powerUser = (): Record<string, any> => st.settings?.powerUser ?? {};

export const name1 = (): string => st.session?.config.userName ?? currentPersona()?.name ?? 'User';
export const name2 = (): string => st.session?.charName ?? st.character?.name ?? '';

export function currentPersona() {
  const s = st.settings;
  return s?.personas.find(p => p.avatar === s.personaAvatar) ?? null;
}

export function userAvatar(): string {
  return st.settings?.personaAvatar ?? '';
}

/** Card file name without extension (ST getCharaFilename) */
export const charaFileName = (avatar?: string) => (avatar ?? st.character?.avatar ?? '').replace(/\.[^.]+$/, '');

/** ST characters entry for a summary without its card: ST's toShallow (config.json performance.lazyLoadCharacters) */
export function shallowCharacter(c: CharacterSummary): STCharacter {
  return {
    name: c.name,
    avatar: c.avatar,
    chat: (c as any).chat ?? '',
    tags: c.tags ?? [],
    fav: !!c.fav,
    create_date: (c as any).create_date,
    date_added: (c as any).date_added,
    date_last_chat: c.dateLastChat,
    creatorcomment: c.creator_notes,
    data: { name: c.name, tags: c.tags ?? [], creator: c.creator ?? '', character_version: c.version ?? '', creator_notes: c.creator_notes, extensions: { fav: !!c.fav, world: c.world ?? '' } },
    shallow: true,
  };
}

/** ST characters entry for a fully loaded character */
export function fullCharacter(c: Character, chatFile?: string): STCharacter {
  const d = c.data;
  const entry: STCharacter = {
    name: c.name,
    avatar: c.avatar,
    chat: chatFile ?? c.chat ?? '',
    description: d.description,
    personality: d.personality,
    scenario: d.scenario,
    first_mes: d.first_mes,
    mes_example: d.mes_example,
    creatorcomment: d.creator_notes,
    tags: d.tags ?? [],
    talkativeness: (d.extensions?.talkativeness as any) ?? '0.5',
    fav: !!d.extensions?.fav,
    create_date: c.create_date,
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: d,
    shallow: false,
  };
  // ST's card JSON as read from the file; made when asked for, as most never read it
  Object.defineProperty(entry, 'json_data', {
    get() { return JSON.stringify({ ...entry, json_data: undefined }); },
    // a plain field in ST, which extensions also write
    set(value) { Object.defineProperty(entry, 'json_data', { value, writable: true, enumerable: false, configurable: true }); },
    enumerable: false, configurable: true,
  });
  return entry;
}

/** The list's fields of a card (ST processCharacter's) on its `characters` entry. */
function withListFields(entry: STCharacter, c: CharacterSummary): STCharacter {
  return Object.assign(entry, {
    date_added: c.date_added,
    date_last_chat: c.dateLastChat,
    chat_size: c.chat_size ?? 0,
    data_size: c.data_size ?? 0,
    create_date: c.create_date || entry.create_date,
  });
}

/**
 * ST getCharacters, first half: `characters` from the store's list. The list has no cards: a new character's
 * entry is shallow until its card is read (data.ts readCharacters, or unshallowCharacter with lazy loading), and
 * one already read keeps its card until then. The open card keeps its loaded entry.
 */
export function syncCharacters(list: CharacterSummary[]): void {
  const open = st.character;
  const out = list.map(c => {
    const prev = st.characters.find(x => x.avatar === c.avatar);
    if (open && c.avatar === open.avatar) return withListFields(prev && !prev.shallow ? prev : fullCharacter(open, st.session?.file), c);
    return withListFields(prev && !prev.shallow ? prev : shallowCharacter(c), c);
  });
  st.characters.splice(0, st.characters.length, ...out);
  st.thisChid = open ? out.findIndex(x => x.avatar === open.avatar) : undefined;
  if (st.thisChid === -1) st.thisChid = undefined;
  charactersChanged();
}

/** A card read in full in its `characters` entry's place (ST getOneCharacter), keeping the entry's list fields. */
export function putCharacter(index: number, card: Character): void {
  const prev = st.characters[index];
  st.characters[index] = Object.assign(fullCharacter(card), {
    date_added: prev?.date_added,
    date_last_chat: prev?.date_last_chat,
    chat_size: prev?.chat_size ?? 0,
    data_size: prev?.data_size ?? 0,
    create_date: card.create_date || prev?.create_date,
  });
}

/** Called after `characters` or the open card changed (ST's character form follows them, ./character-form.ts). */
const characterListeners = new Set<() => void>();
export function onCharactersChanged(listener: () => void): void {
  characterListeners.add(listener);
}
export function charactersChanged(): void {
  for (const listener of characterListeners) listener();
}

/** Install a freshly loaded character as `characters[this_chid]`. */
export function setOpenCharacter(c: Character | null, chatFile?: string): void {
  st.character = c;
  if (!c?.avatar) {
    st.thisChid = undefined;
    charactersChanged();
    return;
  }
  let idx = st.characters.findIndex(x => x.avatar === c.avatar);
  const full = fullCharacter(c, chatFile);
  if (idx === -1) {
    st.characters.push(full);
    idx = st.characters.length - 1;
  } else {
    // keep the object identity scripts may hold, refresh its fields
    const target = st.characters[idx];
    for (const k of Object.keys(target)) delete (target as any)[k];
    Object.assign(target, full);
  }
  st.thisChid = idx;
  charactersChanged();
}
