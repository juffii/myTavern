/**
 * Client-side access to ST data with ST's function names and side effects:
 * world books (`world_names`, loadWorldInfo / saveWorldInfo → WORLDINFO_UPDATED),
 * presets, and character card writes (saveCharacter / writeExtensionField → CHARACTER_EDITED).
 * Everything that changes data the open chat depends on refreshes the session.
 */
import { debounce, cloneDeep } from 'lodash-es';
import type { AgentToolCall, Character, Preset, WorldBook, WorldEntry } from '@core/st/types';
import { normalizeWorldBook } from '@core/st/card';
import { normalizePreset } from '@core/st/preset';
import { api, checkAccess, type ResourceWrite } from '../api';
import { cardCache, keptCards, type KeptCard } from '../card-cache';
import { eventSource, event_types } from './bus';
import { st, setOpenCharacter, fullCharacter, charactersChanged, putCharacter } from './state';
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

/**
 * A change to a world book: saved, deleted or renamed in this page, or written in another page
 * (otherPageWrote). A save in this page has `saved`, the object it was given, and `book`, the book as saved.
 */
export interface WorldWrite {
  name: string;
  saved?: object;
  book?: WorldBook;
}
const worldWatchers = new Set<(w: WorldWrite) => void>();
/** Hears of every change to a world book, whoever made it (the World Info panel keeps its own copy of the books it shows). */
export function watchWorlds(fn: (w: WorldWrite) => void): () => void {
  worldWatchers.add(fn);
  return () => void worldWatchers.delete(fn);
}
function worldWritten(w: WorldWrite): void {
  for (const fn of worldWatchers) {
    try {
      fn(w);
    } catch (err) {
      console.warn('[myTavern] a change to a world book could not be shown', err);
    }
  }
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
  worldWritten({ name, saved: data, book });
  void toSave;
  await eventSource.emit(event_types.WORLDINFO_UPDATED, name, book);
}

/**
 * saveWorldInfo for extensions that rebuild entries from ST's fields (Tavern Helper's worldbook functions keep
 * only those): an entry saved without myTavern's own settings (`mytavern`: lifecycle, folder) keeps the ones
 * it has, found by uid. They know nothing of these settings, so leaving them out is not removing them.
 */
export async function saveWorldInfoKeepingSettings(name: string, data: Partial<WorldBook> & { entries: Record<string, any> }, immediately = true): Promise<void> {
  const before = name && worldNames.includes(name) ? await loadWorldInfo(name).catch(() => null) : null;
  const old = new Map(Object.values(before?.entries ?? {}).filter(e => e.mytavern).map(e => [Number(e.uid), e.mytavern]));
  if (old.size && data?.entries) {
    const entries: Record<string, any> = {};
    for (const [key, entry] of Object.entries(data.entries)) {
      const kept = entry && !('mytavern' in entry) ? old.get(Number(entry.uid)) : undefined;
      entries[key] = kept ? { ...entry, mytavern: cloneDeep(kept) } : entry;
    }
    data = { ...data, entries };
  }
  await saveWorldInfo(name, data, immediately);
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
  worldWritten({ name });
  return true;
}

export async function renameWorldInfo(from: string, to: string): Promise<string> {
  const { name } = await api.renameWorld(from, to);
  worldCache.delete(from);
  setWorldNames(worldNames.map(n => (n === from ? name : n)));
  worldWritten({ name: from });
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

/**
 * Another page of the app (another tab, a tool's tab) wrote a card, world book or preset (api.ts
 * onOtherPageWrite): what this page keeps of it is read again when next needed, and the open chat's
 * world books take the new version at once. True when the open chat's card or preset changed, which
 * the caller applies to the session.
 */
export async function otherPageWrote(w: ResourceWrite): Promise<boolean> {
  if (w.kind === 'world') {
    if (w.type !== 'save') {
      invalidateWorld();
      await refreshWorldNames();
      worldWritten({ name: w.name });
      return false;
    }
    invalidateWorld(w.name);
    if (!worldNames.includes(w.name)) setWorldNames([...worldNames, w.name]);
    worldWritten({ name: w.name });
    if (st.session?.books.some(b => b.name === w.name)) {
      const book = await api.world(w.name).catch(() => null);
      if (book) refreshSessionBook(w.name, book);
    }
    return false;
  }
  if (w.kind === 'preset') {
    invalidatePreset(w.type === 'save' ? w.name : undefined);
    return w.type === 'save' && w.name === st.presetName;
  }
  if (w.type === 'create') return false;
  const idx = st.characters.findIndex(c => c.avatar === w.name);
  if (idx < 0 || (w.type !== 'save' && w.type !== 'image')) return false;
  const c = await api.character(w.name).catch(() => null);
  if (!c) return false;
  const open = st.character;
  if (open?.avatar !== w.name) {
    st.characters[idx] = fullCharacter(c);
    return false;
  }
  open.name = c.name;
  open.data = c.data;
  if (st.session) st.session.character = open;
  setOpenCharacter(open, st.session?.file);
  return true;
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
/**
 * ST's openai_settings: every preset loaded, by name, as the objects extensions read and change in place
 * before they save them (getPresetList, getCompletionPresetByName). `stalePresets`: to be read again.
 */
const presetObjects = new Map<string, Preset>();
const stalePresets = new Set<string>();

/**
 * ST's openai_settings / openai_setting_names: one array and one name → index map for the page's life,
 * in step with presetNames. Extensions push a new preset onto them before saving it (Tavern Helper).
 */
export const openaiSettings: Preset[] = [];
export const openaiSettingNames: Record<string, number> = {};

function syncOpenAISettings(): void {
  // presets an extension added and has not saved yet stay
  const added = Object.entries(openaiSettingNames).filter(([n, i]) => !presetNames.includes(n) && openaiSettings[i]).map(([n, i]) => [n, openaiSettings[i]] as const);
  openaiSettings.length = 0;
  for (const n of Object.keys(openaiSettingNames)) delete openaiSettingNames[n];
  presetNames.forEach((n, i) => {
    openaiSettings.push(presetObjects.get(n) ?? ({} as Preset));
    openaiSettingNames[n] = i;
  });
  for (const [n, preset] of added) openaiSettingNames[n] = openaiSettings.push(preset) - 1;
}

export function setPresetNames(names: string[]): void {
  presetNames.splice(0, presetNames.length, ...[...names].sort((a, b) => a.localeCompare(b)));
  syncOpenAISettings();
}

/** Settles when the startup's presets are in: a preset read before then waits for them. */
let presetsIn: Promise<unknown> = Promise.resolve();

/**
 * The startup's presets, which arrive after the first screen (store.boot). Failing, each preset is read on its
 * own when asked for.
 */
export function presetsArriving(load: Promise<Record<string, Preset>>): Promise<void> {
  const done = load.then(setPresetObjects);
  presetsIn = done.catch(() => {});
  return done;
}

/** All presets as the server sent them at startup. */
export function setPresetObjects(data: Record<string, Preset>): void {
  presetObjects.clear();
  presetCache.clear();
  stalePresets.clear();
  for (const [name, preset] of Object.entries(data)) presetObjects.set(name, normalizePreset(preset));
  syncOpenAISettings();
}

/** A preset's loaded object (ST getCompletionPresetByName), without asking for access or loading it. */
export function presetObject(name: string): Preset | undefined {
  const i = openaiSettingNames[name];
  return presetObjects.get(name) ?? (i === undefined ? undefined : openaiSettings[i]);
}

/** A preset's object under its new name. */
export function movePresetObject(from: string, to: string): void {
  const preset = presetObjects.get(from);
  presetObjects.delete(from);
  presetCache.delete(from);
  if (preset) presetObjects.set(to, preset);
  stalePresets.add(to);
  syncOpenAISettings();
}

export function loadPresetData(name: string): Promise<Preset | null> {
  return presetsIn.then(() => checkAccess({ kind: 'preset', name }, 'read')).then(() => {
    if (!presetCache.has(name)) {
      const loaded = presetObjects.get(name);
      if (loaded && !stalePresets.has(name)) presetCache.set(name, Promise.resolve(loaded));
      // the file may not be quite a preset (imported by hand, made by another tool): complete its shape once
      else presetCache.set(name, api.preset(name).then(p => {
        const preset = p ? normalizePreset(p) : null;
        stalePresets.delete(name);
        if (preset) presetObjects.set(name, preset);
        else presetObjects.delete(name);
        syncOpenAISettings();
        return preset;
      }).catch(() => null));
    }
    return presetCache.get(name)!;
  });
}

/** Rename a preset (and follow it when it's the selected one); false when there is no such preset. */
export async function renamePreset(name: string, newName: string): Promise<boolean> {
  if (!presetNames.includes(name)) return false;
  const res = await api.renamePreset(name, newName);
  setPresetNames(presetNames.map(n => (n === name ? res.name : n)));
  movePresetObject(name, res.name);
  if (st.presetName === name) await st.saveSettings({ presetName: res.name }, { reload: true });
  return true;
}

/** Read `name`'s preset (every preset without one) from the server again when next loaded. */
export function invalidatePreset(name?: string): void {
  for (const n of name ? [name] : [...presetObjects.keys()]) stalePresets.add(n);
  if (name) presetCache.delete(name);
  else presetCache.clear();
}

export async function savePresetData(name: string, data: Preset): Promise<string> {
  const saved = await api.savePreset(name, data);
  presetCache.set(saved.name, Promise.resolve(data));
  presetObjects.set(saved.name, data);
  stalePresets.delete(saved.name);
  if (!presetNames.includes(saved.name)) setPresetNames([...presetNames, saved.name]);
  else syncOpenAISettings();
  if (saved.name === st.presetName && st.session) {
    st.session.config.preset = data;
    st.preset = data;
  }
  return saved.name;
}

/**
 * savePreset for extensions that rebuild prompts from ST's fields (Tavern Helper's preset functions keep only
 * those, in the preset object itself): a prompt saved without myTavern's own settings (`mytavern`: lifecycle,
 * anchor) keeps the saved ones, found by identifier.
 */
export async function savePresetKeepingSettings(name: string, data: Preset): Promise<string> {
  const before = presetNames.includes(name) ? await api.preset(name).catch(() => null) : null;
  const old = new Map((before?.prompts ?? []).filter(p => p.mytavern).map(p => [p.identifier, p.mytavern]));
  for (const prompt of data?.prompts ?? []) {
    const kept = prompt && !('mytavern' in prompt) ? old.get(prompt.identifier) : undefined;
    if (kept) prompt.mytavern = cloneDeep(kept);
  }
  return savePresetData(name, data);
}

export async function deletePresetData(name: string): Promise<void> {
  await api.deletePreset(name);
  presetCache.delete(name);
  presetObjects.delete(name);
  delete openaiSettingNames[name];
  setPresetNames(presetNames.filter(n => n !== name));
  await eventSource.emit(event_types.PRESET_DELETED, { apiId: 'openai', name });
}

// ---- characters ---------------------------------------------------------------------

/** Full card data of any character (ST unshallowCharacter). */
export async function getCharacterFull(avatar: string): Promise<Character> {
  await checkAccess({ kind: 'character', name: avatar }, 'read');
  if (st.character?.avatar === avatar) return st.character;
  return inForeground(() => api.character(avatar));
}

// a card the page needs now (to open it, for a script) goes ahead of the cards read in the background
let foreground = 0;
const foregroundDone: Array<() => void> = [];
async function inForeground<T>(work: () => Promise<T>): Promise<T> {
  foreground++;
  try {
    return await work();
  } finally {
    if (--foreground === 0) for (const resume of foregroundDone.splice(0)) resume();
  }
}
const foregroundIdle = (): Promise<void> => (foreground ? new Promise(resolve => foregroundDone.push(resolve)) : Promise.resolve());

/**
 * ST getOneCharacter: the card's full data into its `characters` entry (an open card's session too), as
 * extensions expect after unshallowCharacter or after they saved the card themselves.
 */
export async function getOneCharacter(avatar: string): Promise<void> {
  const idx = st.characters.findIndex(c => c.avatar === avatar);
  if (idx === -1) {
    (window as any).toastr?.error(`Character ${avatar} not found in the list`, 'Error', { timeOut: 5000, preventDuplicates: true });
    return;
  }
  await checkAccess({ kind: 'character', name: avatar }, 'read');
  const c = await inForeground(() => api.character(avatar));
  const open = st.character;
  if (open?.avatar === avatar) {
    // a main book bound or unbound on the server (ST's character form) changes what the chat's world info scans
    const bookChanged = (open.data?.extensions?.world || '') !== (c.data?.extensions?.world || '');
    open.name = c.name;
    open.data = c.data;
    if (st.session) st.session.character = open;
    setOpenCharacter(open, st.session?.file);
    if (bookChanged) await st.refreshSession();
  } else {
    putCharacter(idx, c);
    charactersChanged();
  }
}

/** A card read in full into its `characters` entry; the open card's entry is the session's, kept up to date as it is edited. */
function cardRead(avatar: string, card: Character): void {
  const idx = st.characters.findIndex(c => c.avatar === avatar);
  if (idx !== -1 && st.character?.avatar !== avatar) putCharacter(idx, card);
}

/** Cards each on its own request: one that did not change is a 304 and the browser's copy. */
async function readOneByOne(avatars: string[], background: boolean): Promise<void> {
  let next = 0;
  const reader = async () => {
    while (next < avatars.length) {
      if (background) await foregroundIdle();
      if (next >= avatars.length) break;
      const avatar = avatars[next++];
      try {
        cardRead(avatar, await api.character(avatar, background ? 'low' : undefined, true));
      } catch (err) {
        console.warn(`[myTavern] could not read the character ${avatar}`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(background ? 3 : 32, avatars.length) }, reader));
}

/** Cards one batch may name (server/card-batch.ts MAX_BATCH_CARDS): those this browser keeps mostly come back `unchanged`, a line each. */
const KEPT_BATCH = 200;
/** A batch of cards to download: about this much card text at most, or this many cards, whichever comes first. */
const BATCH_TEXT = 1_000_000;
const BATCH_CARDS = 20;

/**
 * The cards to download in batches small enough that a card the page needs now soon gets its turn. The size of
 * a card is the list's `data_size` (ST calculateDataSize): the length of the card's text fields. Its embedded
 * book and extension data (scripts) count as a few characters each, so a card can be much larger than that:
 * the count keeps such batches small too.
 */
function downloadBatches(avatars: string[]): string[][] {
  const size = new Map(st.characters.map(c => [c.avatar, Number(c.data_size) || 0]));
  const batches: string[][] = [];
  let batch: string[] = [], text = 0;
  for (const avatar of avatars) {
    const n = size.get(avatar) ?? 0;
    if (batch.length && (batch.length >= BATCH_CARDS || text + n > BATCH_TEXT)) {
      batches.push(batch);
      batch = [];
      text = 0;
    }
    batch.push(avatar);
    text += n;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/**
 * Cards many to a request (api.ts charactersBatch), where this browser keeps cards (card-cache.ts): the ones it
 * keeps go together with their versions and mostly come back `unchanged`; the others download in batches, one
 * after another. Each card goes into `characters` as it arrives. What a batch could not bring is read one by one.
 */
async function readInBatches(avatars: string[], kept: Map<string, KeptCard>, background: boolean): Promise<void> {
  const batches = [...chunks(avatars.filter(a => kept.has(a)), KEPT_BATCH), ...downloadBatches(avatars.filter(a => !kept.has(a)))];
  for (const batch of batches) {
    if (background) await foregroundIdle();
    const missed = await api.charactersBatch(batch.map(avatar => ({ avatar, kept: kept.get(avatar) })), (avatar, card, error) => {
      if (card) cardRead(avatar, card);
      else console.warn(`[myTavern] could not read the character ${avatar}`, error);
    }, background ? 'low' : undefined);
    if (missed.length) await readOneByOne(missed, background);
  }
}

/**
 * ST getCharacters, second half: the cards of `characters` in full, as ST loads them by default (none with lazy
 * loading, config.json performance.lazyLoadCharacters: then a card is read when opened). Where this browser keeps
 * cards (a secure context: card-cache.ts) they come many to a request, naming the version of each copy, so a
 * library that did not change is one request; elsewhere each card is its own request, a 304 when it did not
 * change. A card that can't be read stays shallow, as ST leaves out a card it can't process.
 * - `all`: every card (getCharacters: any may have changed)
 * - `kept`: the cards this browser keeps: cheap, so alongside the extensions at startup
 * - `rest`: the entries still shallow, after the extensions as ST reads its cards, at low priority, pausing
 *   while the page reads a card it needs now (a chat being opened): a browser's first visit downloads every
 *   card, MB each
 */
export async function readCharacters(which: 'all' | 'kept' | 'rest' = 'all'): Promise<void> {
  if (st.boot?.lazyLoadCharacters) return;
  let avatars = st.characters.filter(c => which !== 'rest' || c.shallow).map(c => c.avatar);
  const background = which === 'rest';
  if (await cardCache()) {
    const kept = await keptCards(avatars);
    if (which === 'kept') avatars = avatars.filter(avatar => kept.has(avatar));
    await readInBatches(avatars, kept, background);
  } else if (which !== 'kept') {
    // without a cache of its own the page can't tell which cards it keeps: the browser's HTTP cache answers
    await readOneByOne(avatars, background);
  }
  charactersChanged();
}

/** ST unshallowCharacter: load a shallow entry of `characters` in full. */
export async function unshallowCharacter(characterId: number | string | undefined): Promise<void> {
  if (characterId === undefined) return;
  const character = st.characters[Number(characterId)];
  if (!character?.shallow) return;
  await getOneCharacter(character.avatar);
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
    if (idx !== -1) st.characters[idx] = Object.assign(fullCharacter(saved), { date_added: st.characters[idx].date_added, date_last_chat: st.characters[idx].date_last_chat, chat_size: st.characters[idx].chat_size, data_size: st.characters[idx].data_size });
    charactersChanged();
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
