/**
 * Client-side access to ST data with ST's function names and side effects:
 * world books (`world_names`, loadWorldInfo / saveWorldInfo → WORLDINFO_UPDATED),
 * presets, and character card writes (saveCharacter / writeExtensionField → CHARACTER_EDITED).
 * Everything that changes data the open chat depends on refreshes the session.
 */
import { debounce, cloneDeep } from 'lodash-es';
import type { AgentToolCall, Character, Preset, WorldBook, WorldEntry } from '@core/st/types';
import { normalizeWorldBook } from '@core/st/card';
import { api, checkAccess } from '../api';
import { eventSource, event_types } from './bus';
import { st, setOpenCharacter } from './state';
import { asWriteOwner, writeOwner } from './write-owner';

// ---- world info ---------------------------------------------------------------

/** ST `world_names` (live array) */
export const worldNames: string[] = [];
const worldCache = new Map<string, Promise<WorldBook | null>>();

export function setWorldNames(names: string[]): void {
  worldNames.splice(0, worldNames.length, ...[...names].sort((a, b) => a.localeCompare(b)));
}

export async function refreshWorldNames(): Promise<string[]> {
  setWorldNames(await api.worlds());
  return worldNames;
}

export function loadWorldInfo(name: string): Promise<WorldBook | null> {
  if (!name) return Promise.resolve(null);
  return checkAccess({ kind: 'world', name }, 'read').then(() => {
    if (!worldCache.has(name)) worldCache.set(name, api.world(name).catch(() => null));
    return worldCache.get(name)!;
  });
}

export function invalidateWorld(name?: string): void {
  if (name) worldCache.delete(name);
  else worldCache.clear();
}

/** Entries of a book in display order. */
export async function worldEntries(name: string): Promise<WorldEntry[]> {
  const w = await loadWorldInfo(name);
  return w ? Object.values(w.entries).sort((a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid)) : [];
}

/** ST saveWorldInfo: persist, update caches and the open session, emit WORLDINFO_UPDATED. */
export async function saveWorldInfo(name: string, data: Partial<WorldBook> & { entries: Record<string, any> }, _immediately = true): Promise<void> {
  if (!name) return;
  const book = normalizeWorldBook({ ...data }, name);
  const { name: _n, ...toSave } = book as WorldBook & { name?: string };
  await api.saveWorld(name, { ...data, entries: data.entries } as WorldBook);
  worldCache.set(name, Promise.resolve(book));
  if (!worldNames.includes(name)) setWorldNames([...worldNames, name]);
  refreshSessionBook(name, book);
  void toSave;
  await eventSource.emit(event_types.WORLDINFO_UPDATED, name, book);
}

export async function createNewWorldInfo(name: string, _opts: { interactive?: boolean } = {}): Promise<boolean> {
  if (!name) return false;
  if (worldNames.includes(name)) return false;
  await saveWorldInfo(name, { entries: {} });
  return true;
}

export async function deleteWorldInfo(name: string): Promise<boolean> {
  if (!worldNames.includes(name)) return false;
  await api.deleteWorld(name);
  worldCache.delete(name);
  setWorldNames(worldNames.filter(n => n !== name));
  const s = st.session;
  if (s) s.books = s.books.filter(b => b.name !== name);
  return true;
}

export async function renameWorldInfo(from: string, to: string): Promise<string> {
  const { name } = await api.renameWorld(from, to);
  worldCache.delete(from);
  setWorldNames(worldNames.map(n => (n === from ? name : n)));
  return name;
}

function refreshSessionBook(name: string, book: WorldBook): void {
  const s = st.session;
  if (!s) return;
  const ref = s.books.find(b => b.name === name);
  if (ref) {
    ref.entries = Object.values(book.entries);
    s.notify();
  }
}

/** A new entry with ST's defaults (newWorldInfoEntryTemplate). */
export function newWorldEntry(uid: number, patch: Partial<WorldEntry> = {}): WorldEntry {
  return {
    uid,
    key: [],
    keysecondary: [],
    comment: '',
    content: '',
    constant: false,
    vectorized: false,
    selective: true,
    selectiveLogic: 0,
    addMemo: true,
    order: 100,
    position: 0,
    disable: false,
    ignoreBudget: false,
    excludeRecursion: false,
    preventRecursion: false,
    matchPersonaDescription: false,
    matchCharacterDescription: false,
    matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false,
    matchScenario: false,
    matchCreatorNotes: false,
    delayUntilRecursion: false,
    probability: 100,
    useProbability: true,
    depth: 4,
    outletName: '',
    group: '',
    groupOverride: false,
    groupWeight: 100,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    useGroupScoring: null,
    automationId: '',
    role: null,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    displayIndex: uid,
    triggers: [],
    characterFilter: { isExclude: false, names: [], tags: [] },
    ...patch,
  } as WorldEntry;
}

export function freeUid(entries: Record<string, unknown>): number {
  const used = new Set(Object.keys(entries).map(Number));
  for (let i = 0; i < 1_000_000; i++) if (!used.has(i)) return i;
  return Date.now();
}

// ---- presets ---------------------------------------------------------------------

export const presetNames: string[] = [];
const presetCache = new Map<string, Promise<Preset | null>>();

export function setPresetNames(names: string[]): void {
  presetNames.splice(0, presetNames.length, ...[...names].sort((a, b) => a.localeCompare(b)));
}

export function loadPresetData(name: string): Promise<Preset | null> {
  return checkAccess({ kind: 'preset', name }, 'read').then(() => {
    if (!presetCache.has(name)) presetCache.set(name, api.preset(name).catch(() => null));
    return presetCache.get(name)!;
  });
}

export function invalidatePreset(name?: string): void {
  if (name) presetCache.delete(name);
  else presetCache.clear();
}

export async function savePresetData(name: string, data: Preset): Promise<string> {
  const saved = await api.savePreset(name, data);
  presetCache.set(saved.name, Promise.resolve(data));
  if (!presetNames.includes(saved.name)) setPresetNames([...presetNames, saved.name]);
  if (saved.name === st.presetName && st.session) {
    st.session.config.preset = data;
    st.preset = data;
  }
  return saved.name;
}

export async function deletePresetData(name: string): Promise<void> {
  await api.deletePreset(name);
  presetCache.delete(name);
  setPresetNames(presetNames.filter(n => n !== name));
  await eventSource.emit(event_types.PRESET_DELETED, { apiId: 'openai', name });
}

// ---- characters ---------------------------------------------------------------------

/** Full card data of any character (ST unshallowCharacter). */
export async function getCharacterFull(avatar: string): Promise<Character> {
  await checkAccess({ kind: 'character', name: avatar }, 'read');
  if (st.character?.avatar === avatar) return st.character;
  return api.character(avatar);
}

/** Write a character back to its PNG and refresh everything that shows it. */
export async function saveCharacter(character: Character): Promise<Character> {
  const saved = await api.saveCharacter(character.avatar, character);
  const isOpen = st.character?.avatar === character.avatar;
  if (isOpen) {
    // keep object identity for the session
    const cur = st.character!;
    cur.name = saved.name;
    cur.data = saved.data;
    if (st.session) st.session.character = cur;
    setOpenCharacter(cur, st.session?.file);
  } else {
    const idx = st.characters.findIndex(c => c.avatar === character.avatar);
    if (idx !== -1) Object.assign(st.characters[idx], { name: saved.name, tags: saved.data.tags, data: saved.data, shallow: true });
  }
  await eventSource.emit(event_types.CHARACTER_EDITED, { detail: { id: String(st.characters.findIndex(c => c.avatar === character.avatar)), character: st.characters.find(c => c.avatar === character.avatar) } });
  st.session?.notify();
  return saved;
}

/** each with the tool call it was asked for during, which its write is recorded on */
const pendingCharacterSaves = new Map<string, { character: Character; owner?: AgentToolCall }>();
export function cancelCharacterSave(avatar: string): void { pendingCharacterSaves.delete(avatar); }
const flushCharacterSaves = debounce(async () => {
  const items = [...pendingCharacterSaves.values()];
  pendingCharacterSaves.clear();
  for (const { character, owner } of items) {
    try {
      await asWriteOwner(owner, () => saveCharacter(character));
    } catch (err) {
      console.error('[myTavern] saving character failed', err);
    }
  }
}, 1000);

/** ST saveCharacterDebounced for the open character */
export function saveCharacterDebounced(character: Character | null = st.character): void {
  if (!character) return;
  pendingCharacterSaves.set(character.avatar, { character, owner: writeOwner() ?? pendingCharacterSaves.get(character.avatar)?.owner });
  flushCharacterSaves();
}

/** ST writeExtensionField: set `data.extensions[key]` of a character and save it. */
export async function writeExtensionField(characterId: number | string, key: string, value: unknown): Promise<void> {
  const target = st.characters[Number(characterId)];
  if (!target) throw new Error(`character ${characterId} not found`);
  const full = await getCharacterFull(target.avatar);
  const next: Character = { ...full, data: { ...full.data, extensions: { ...(full.data.extensions ?? {}), [key]: cloneDeep(value) } } };
  if (st.character?.avatar === target.avatar) st.character.data.extensions = next.data.extensions;
  await saveCharacter(next);
}
