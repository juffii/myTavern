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

export const extensionSettings = (): Record<string, any> => {
  const s = promptState.settings;
  if (!s) return {};
  s.extensionSettings ??= {};
  s.extensionSettings.variables ??= { global: {} };
  s.extensionSettings.variables.global ??= {};
  return s.extensionSettings;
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

/** ST characters entry for a summary (shallow) */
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
    data: { name: c.name, tags: c.tags ?? [], creator: (c as any).creator ?? '', character_version: (c as any).version ?? '', creator_notes: c.creator_notes, extensions: { fav: !!c.fav } },
    shallow: true,
  };
}

/** ST characters entry for a fully loaded character */
export function fullCharacter(c: Character, chatFile?: string): STCharacter {
  const d = c.data;
  return {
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
}

/** Rebuild `characters` from the store's list, keeping full data for the open character. */
export function syncCharacters(list: CharacterSummary[]): void {
  const open = st.character;
  const out: STCharacter[] = [];
  for (const c of list) {
    const prev = st.characters.find(x => x.avatar === c.avatar);
    if (open && c.avatar === open.avatar) out.push(prev && !prev.shallow ? prev : fullCharacter(open, st.session?.file));
    else out.push(prev && !prev.shallow ? prev : shallowCharacter(c));
  }
  st.characters.splice(0, st.characters.length, ...out);
  st.thisChid = open ? out.findIndex(x => x.avatar === open.avatar) : undefined;
  if (st.thisChid === -1) st.thisChid = undefined;
}

/** Install a freshly loaded character as `characters[this_chid]`. */
export function setOpenCharacter(c: Character | null, chatFile?: string): void {
  st.character = c;
  if (!c?.avatar) {
    st.thisChid = undefined;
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
}
