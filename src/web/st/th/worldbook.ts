/** Tavern Helper world book APIs (function/worldbook.ts, lorebook.ts, lorebook_entry.ts). */
import { cloneDeep, isEqual, max, merge, pick, random, remove, sortBy } from 'lodash-es';
import { promptState as st, chatMetadata, charaFileName } from '../state';
import { worldNames, loadWorldInfo, saveWorldInfo, createNewWorldInfo, deleteWorldInfo } from '../data';
import { parseRegexFromString } from '../util';
import { findCharacter } from './character';
import { t } from '../../i18n';

// ---- binding ----------------------------------------------------------------------------

export function getWorldbookNames(): string[] {
  return cloneDeep(worldNames);
}

export function getGlobalWorldbookNames(): string[] {
  return cloneDeep(st.settings?.globalLorebooks ?? []);
}

export async function rebindGlobalWorldbooks(names: string[]): Promise<void> {
  await st.saveSettings({ globalLorebooks: [...names] }, { reload: true });
}

export function getCharLorebooks({ name = 'current' }: { name?: string; type?: string } = {}): { primary: string | null; additional: string[] } {
  const character = findCharacter(name);
  const books = { primary: null as string | null, additional: [] as string[] };
  if (!character) {
    if (name === 'current') return books;
    throw Error(t`No character card named '${name}' was found`);
  }
  const world = character.data?.extensions?.world;
  if (world) books.primary = world || null;
  const file = String(character.avatar).replace(/\.[^/.]+$/, '');
  const extra = st.settings?.charLore?.find(e => e.name === file);
  if (extra && Array.isArray(extra.extraBooks)) books.additional = [...extra.extraBooks];
  return cloneDeep(books);
}

export function getCharWorldbookNames(name = 'current') {
  return getCharLorebooks({ name });
}

export function getCurrentCharPrimaryLorebook(): string | null {
  return getCharLorebooks().primary;
}

export async function setCurrentCharLorebooks(books: { primary?: string | null; additional?: string[] }): Promise<void> {
  const c = st.character;
  if (!c) throw Error(t('No character card is open'));
  const missing = [...(books.primary ? [books.primary] : []), ...(books.additional ?? [])].filter(b => !worldNames.includes(b));
  if (missing.length) throw Error(t`Tried to change the lorebooks bound to '${charaFileName()}', but these lorebooks were not found: ${missing}`);
  if (books.primary !== undefined) {
    c.data.extensions ??= {};
    if (books.primary) c.data.extensions.world = books.primary;
    else {
      delete c.data.extensions.world;
      delete c.data.character_book;
    }
    const { saveCharacter } = await import('../data');
    await saveCharacter(c);
    await st.refreshSession();
  }
  if (books.additional !== undefined) {
    const file = charaFileName();
    const charLore = cloneDeep(st.settings?.charLore ?? []);
    const idx = charLore.findIndex(e => e.name === file);
    if (idx === -1) {
      if (books.additional.length) charLore.push({ name: file, extraBooks: books.additional });
    } else if (!books.additional.length) charLore.splice(idx, 1);
    else charLore[idx].extraBooks = books.additional;
    await st.saveSettings({ charLore }, { reload: true });
  }
}

export async function rebindCharWorldbooks(name: string, books: { primary: string | null; additional: string[] }): Promise<void> {
  if (name !== 'current') throw Error(t('bindCharWorldbooks only supports the current character card for now'));
  return setCurrentCharLorebooks(books);
}

export function getChatLorebook(): string | null {
  if (!st.session) throw Error(t('No chat is open, so there is no chat lorebook'));
  const md = chatMetadata();
  const book = md.world_info as string;
  if (book && worldNames.includes(book)) return book;
  delete md.world_info;
  return null;
}

export async function setChatLorebook(book: string | null): Promise<void> {
  const md = chatMetadata();
  if (book === null) delete md.world_info;
  else {
    if (!worldNames.includes(book)) throw new Error(t`Tried to bind a chat lorebook, but the lorebook '${book}' does not exist`);
    md.world_info = book;
  }
  await st.session?.flush();
  await st.refreshSession();
}

export async function getOrCreateChatLorebook(book?: string): Promise<string> {
  const existing = getChatLorebook();
  if (existing) return existing;
  let name = book;
  if (name) {
    if (worldNames.includes(name)) throw new Error(t`Tried to create a chat lorebook, but the name '${name}' already exists`);
  } else {
    name = `Chat Book ${st.session?.file ?? ''}`.replace(/[^a-z0-9]/gi, '_').replace(/_{2,}/g, '_').substring(0, 64);
  }
  await createNewWorldInfo(name);
  await setChatLorebook(name);
  return name;
}

export function getChatWorldbookName(chatName = 'current'): string | null {
  if (chatName !== 'current') throw Error(t('getChatWorldbookName only supports the current chat for now'));
  return getChatLorebook();
}
export async function rebindChatWorldbook(chatName: string, name: string): Promise<void> {
  if (chatName !== 'current') throw Error(t('rebindChatWorldbook only supports the current chat for now'));
  await setChatLorebook(name);
}
export async function getOrCreateChatWorldbook(chatName: string, name?: string): Promise<string> {
  if (chatName !== 'current') throw Error(t('getOrCreateChatWorldbook only supports the current chat for now'));
  return getOrCreateChatLorebook(name);
}

// ---- WorldbookEntry (new API) ---------------------------------------------------------------

const POS_TO = { 0: 'before_character_definition', 1: 'after_character_definition', 5: 'before_example_messages', 6: 'after_example_messages', 2: 'before_author_note', 3: 'after_author_note', 4: 'at_depth', 7: 'outlet' } as Record<number, string>;
const POS_FROM: Record<string, number> = { before_character_definition: 0, after_character_definition: 1, before_example_messages: 5, after_example_messages: 6, before_author_note: 2, after_author_note: 3, at_depth: 4, outlet: 7 };
const LOGIC_TO = ['and_any', 'not_all', 'not_any', 'and_all'];
const LOGIC_FROM: Record<string, number> = { and_any: 0, not_all: 1, not_any: 2, and_all: 3 };
const ROLE_TO = ['system', 'user', 'assistant'];
const ROLE_FROM: Record<string, number> = { system: 0, user: 1, assistant: 2 };

const IMPLICIT_DEFAULTS: Record<string, unknown> = {
  addMemo: true,
  matchPersonaDescription: false,
  matchCharacterDescription: false,
  matchCharacterPersonality: false,
  matchCharacterDepthPrompt: false,
  matchScenario: false,
  matchCreatorNotes: false,
  group: '',
  groupOverride: false,
  groupWeight: 100,
  caseSensitive: null,
  matchWholeWords: null,
  useGroupScoring: null,
  automationId: '',
  ignoreBudget: false,
  outletName: '',
  triggers: [],
  characterFilter: { isExclude: false, names: [], tags: [] },
};

const positive = (v: unknown) => (typeof v === 'number' && v > 0 ? v : null);

export function toWorldbookEntry(e: any): any {
  const out: any = {
    uid: e.uid,
    name: e.comment,
    enabled: !e.disable,
    strategy: {
      type: e.constant ? 'constant' : e.vectorized ? 'vectorized' : 'selective',
      keys: (e.key ?? []).map((v: string) => parseRegexFromString(v) ?? v),
      keys_secondary: { logic: LOGIC_TO[e.selectiveLogic ?? 0] ?? 'and_any', keys: (e.keysecondary ?? []).map((v: string) => parseRegexFromString(v) ?? v) },
      scan_depth: e.scanDepth ?? 'same_as_global',
    },
    position: { type: POS_TO[e.position] ?? 'at_depth', role: ROLE_TO[e.role ?? 0] ?? 'system', depth: e.depth, order: e.order },
    content: e.content,
    probability: e.useProbability ? e.probability : 100,
    recursion: { prevent_incoming: !!e.excludeRecursion, prevent_outgoing: !!e.preventRecursion, delay_until: typeof e.delayUntilRecursion === 'number' && e.delayUntilRecursion > 0 ? e.delayUntilRecursion : null },
    effect: { sticky: positive(e.sticky), cooldown: positive(e.cooldown), delay: positive(e.delay) },
  };
  if (e.extra) out.extra = e.extra;
  // myTavern's own settings (lifecycle) survive a script's read-modify-write
  if (e.mytavern) out.mytavern = cloneDeep(e.mytavern);
  return merge(out, pick(e, Object.keys(IMPLICIT_DEFAULTS)));
}

export function fromWorldbookEntry(entry: any, displayIndex: number): any {
  const s = entry?.strategy ?? {};
  const out: any = {
    uid: entry.uid,
    displayIndex,
    comment: entry.name ?? '',
    disable: !(entry.enabled ?? true),
    constant: s.type ? s.type === 'constant' : true,
    selective: s.type === 'selective',
    key: (s.keys ?? []).map((k: unknown) => String(k)),
    selectiveLogic: LOGIC_FROM[s.keys_secondary?.logic ?? 'and_any'] ?? 0,
    keysecondary: (s.keys_secondary?.keys ?? []).map((k: unknown) => String(k)),
    scanDepth: s.scan_depth === 'same_as_global' ? null : s.scan_depth ?? null,
    vectorized: s.type === 'vectorized',
    position: POS_FROM[entry?.position?.type ?? 'at_depth'] ?? 4,
    role: ROLE_FROM[entry?.position?.role ?? 'system'] ?? 0,
    depth: entry?.position?.depth ?? 4,
    order: entry?.position?.order ?? 100,
    content: entry.content ?? '',
    useProbability: true,
    probability: entry.probability ?? 100,
    excludeRecursion: entry.recursion?.prevent_incoming ?? false,
    preventRecursion: entry.recursion?.prevent_outgoing ?? false,
    delayUntilRecursion: entry.recursion?.delay_until ?? false,
    sticky: entry.effect?.sticky ?? null,
    cooldown: entry.effect?.cooldown ?? null,
    delay: entry.effect?.delay ?? null,
  };
  if (entry.extra) out.extra = entry.extra;
  if (entry.mytavern) out.mytavern = cloneDeep(entry.mytavern);
  return merge(out, cloneDeep(IMPLICIT_DEFAULTS), pick(entry, Object.keys(IMPLICIT_DEFAULTS)));
}

function resolveUidCollision(entries: any[]): any[] {
  const MAX = 1_000_000;
  const used = new Set<number>();
  return entries.map(e => {
    let i = e.uid === undefined ? random(0, MAX - 1) : Number(e.uid);
    for (let k = 1; used.has(i); k++) i = (i + k * k) % MAX;
    used.add(i);
    return { ...e, uid: i };
  });
}

export async function getWorldbook(name: string): Promise<any[]> {
  if (!worldNames.includes(name)) throw Error(t`Lorebook '${name}' not found`);
  const book = await loadWorldInfo(name);
  return cloneDeep(sortBy(Object.values(book?.entries ?? {}), 'displayIndex').map(toWorldbookEntry));
}

export async function createOrReplaceWorldbook(name: string, worldbook: any[] = [], _opts: { render?: string } = {}): Promise<boolean> {
  const existing = worldNames.includes(name);
  if (!existing) {
    const ok = await createNewWorldInfo(name);
    if (!ok) return false;
  }
  if (existing || worldbook.length) {
    const entries: Record<string, any> = {};
    resolveUidCollision(worldbook).forEach((e, i) => {
      const raw = fromWorldbookEntry(e, i);
      entries[raw.uid] = raw;
    });
    await saveWorldInfo(name, { entries });
  }
  return !existing;
}

export async function createWorldbook(name: string, worldbook: any[] = []): Promise<boolean> {
  if (worldNames.includes(name)) return false;
  return createOrReplaceWorldbook(name, worldbook);
}

export async function deleteWorldbook(name: string): Promise<boolean> {
  return deleteWorldInfo(name);
}

export async function replaceWorldbook(name: string, worldbook: any[], options?: { render?: string }): Promise<void> {
  if (!worldNames.includes(name)) throw Error(t`Lorebook '${name}' not found`);
  await createOrReplaceWorldbook(name, worldbook, options);
}

export async function updateWorldbookWith(name: string, updater: (w: any[]) => any, options?: { render?: string }): Promise<any[]> {
  await replaceWorldbook(name, await updater(await getWorldbook(name)), options);
  return getWorldbook(name);
}

export async function createWorldbookEntries(name: string, newEntries: any[], options?: { render?: string }) {
  let start = 0;
  const worldbook = await updateWorldbookWith(
    name,
    data => {
      start = data.length;
      return [...data, ...newEntries];
    },
    options,
  );
  return { worldbook, new_entries: worldbook.slice(start) };
}

export async function deleteWorldbookEntries(name: string, predicate: (e: any) => boolean, options?: { render?: string }) {
  let deleted: any[] = [];
  const worldbook = await updateWorldbookWith(
    name,
    data => {
      deleted = remove(data, predicate);
      return data;
    },
    options,
  );
  return { worldbook, deleted_entries: deleted };
}

// ---- legacy Lorebook* API -------------------------------------------------------------------

export function getLorebookSettings() {
  const wi = st.settings?.worldInfo ?? ({} as any);
  return cloneDeep({
    selected_global_lorebooks: st.settings?.globalLorebooks ?? [],
    scan_depth: wi.depth,
    context_percentage: wi.budgetPercent,
    budget_cap: wi.budgetCap,
    min_activations: wi.minActivations,
    max_depth: wi.minActivationsDepthMax,
    max_recursion_steps: wi.maxRecursionSteps,
    insertion_strategy: ({ 0: 'evenly', 1: 'character_first', 2: 'global_first' } as Record<number, string>)[wi.characterStrategy] ?? 'character_first',
    include_names: wi.includeNames,
    recursive: wi.recursive,
    case_sensitive: wi.caseSensitive,
    match_whole_words: wi.matchWholeWords,
    use_group_scoring: wi.useGroupScoring,
    overflow_alert: !!wi.overflowAlert,
  });
}

export async function setLorebookSettings(settings: Record<string, any>): Promise<void> {
  if (settings.selected_global_lorebooks) {
    const missing = settings.selected_global_lorebooks.filter((b: string) => !worldNames.includes(b));
    if (missing.length) throw Error(t`Tried to change the globally enabled lorebooks, but these lorebooks were not found: ${JSON.stringify(missing)}`);
  }
  const s = st.settings;
  if (!s) return;
  const wi = { ...s.worldInfo };
  const map: Record<string, string> = {
    scan_depth: 'depth',
    context_percentage: 'budgetPercent',
    budget_cap: 'budgetCap',
    min_activations: 'minActivations',
    max_depth: 'minActivationsDepthMax',
    max_recursion_steps: 'maxRecursionSteps',
    include_names: 'includeNames',
    recursive: 'recursive',
    case_sensitive: 'caseSensitive',
    match_whole_words: 'matchWholeWords',
    use_group_scoring: 'useGroupScoring',
    overflow_alert: 'overflowAlert',
  };
  for (const [k, v] of Object.entries(settings)) if (map[k] && v !== undefined) (wi as any)[map[k]] = v;
  if (settings.insertion_strategy) wi.characterStrategy = ({ evenly: 0, character_first: 1, global_first: 2 } as Record<string, number>)[settings.insertion_strategy] ?? 1;
  const patch: any = { worldInfo: wi };
  if (settings.selected_global_lorebooks) patch.globalLorebooks = [...settings.selected_global_lorebooks];
  await st.saveSettings(patch, { reload: true });
}

export const getLorebooks = getWorldbookNames;
export const deleteLorebook = deleteWorldInfo;
export const createLorebook = (name: string) => createNewWorldInfo(name, { interactive: false });

function toLorebookEntry(e: any): any {
  return {
    uid: e.uid,
    display_index: e.displayIndex,
    comment: e.comment,
    enabled: !e.disable,
    type: e.constant ? 'constant' : e.vectorized ? 'vectorized' : 'selective',
    position: ({ 0: 'before_character_definition', 1: 'after_character_definition', 5: 'before_example_messages', 6: 'after_example_messages', 2: 'before_author_note', 3: 'after_author_note' } as Record<number, string>)[e.position] ?? (e.role === 1 ? 'at_depth_as_user' : e.role === 2 ? 'at_depth_as_assistant' : 'at_depth_as_system'),
    depth: e.position === 4 ? e.depth : null,
    order: e.order,
    probability: e.probability,
    key: e.key,
    keys: e.key,
    logic: LOGIC_TO[e.selectiveLogic ?? 0],
    filter: e.keysecondary,
    filters: e.keysecondary,
    scan_depth: e.scanDepth ?? 'same_as_global',
    case_sensitive: e.caseSensitive ?? 'same_as_global',
    match_whole_words: e.matchWholeWords ?? 'same_as_global',
    use_group_scoring: e.useGroupScoring ?? 'same_as_global',
    automation_id: e.automationId || null,
    exclude_recursion: e.excludeRecursion,
    prevent_recursion: e.preventRecursion,
    delay_until_recursion: e.delayUntilRecursion,
    content: e.content,
    group: e.group,
    group_prioritized: e.groupOverride,
    group_weight: e.groupWeight,
    sticky: e.sticky || null,
    cooldown: e.cooldown || null,
    delay: e.delay || null,
    ...(e.mytavern ? { mytavern: cloneDeep(e.mytavern) } : {}),
  };
}

const LEGACY_DEFAULT = {
  key: [], keysecondary: [], comment: '', content: '', constant: false, vectorized: false, selective: true, selectiveLogic: 0, addMemo: true, order: 100, position: 0,
  disable: false, excludeRecursion: false, preventRecursion: false, matchPersonaDescription: false, matchCharacterDescription: false, matchCharacterPersonality: false,
  matchCharacterDepthPrompt: false, matchScenario: false, matchCreatorNotes: false, delayUntilRecursion: 0, probability: 100, useProbability: true, depth: 4, group: '',
  groupOverride: false, groupWeight: 100, scanDepth: null, caseSensitive: null, matchWholeWords: null, useGroupScoring: null, automationId: '', role: 0, sticky: null, cooldown: null, delay: null,
};

function fromLorebookEntry(entry: any): any {
  const t: Record<string, (v: any) => Record<string, unknown>> = {
    uid: v => ({ uid: v }),
    display_index: v => ({ displayIndex: v }),
    comment: v => ({ comment: v }),
    enabled: v => ({ disable: !v }),
    type: v => ({ constant: v === 'constant', vectorized: v === 'vectorized' }),
    position: v => ({
      position: ({ before_character_definition: 0, after_character_definition: 1, before_example_messages: 5, after_example_messages: 6, before_author_note: 2, after_author_note: 3, at_depth_as_system: 4, at_depth_as_user: 4, at_depth_as_assistant: 4 } as Record<string, number>)[v],
      role: ({ at_depth_as_system: 0, at_depth_as_user: 1, at_depth_as_assistant: 2 } as Record<string, number>)[v] ?? null,
    }),
    depth: v => ({ depth: v === null ? 4 : v }),
    order: v => ({ order: v }),
    probability: v => ({ probability: v }),
    keys: v => ({ key: v }),
    key: v => ({ key: v }),
    logic: v => ({ selectiveLogic: LOGIC_FROM[v] ?? 0 }),
    filters: v => ({ keysecondary: v }),
    filter: v => ({ keysecondary: v }),
    scan_depth: v => ({ scanDepth: v === 'same_as_global' ? null : v }),
    case_sensitive: v => ({ caseSensitive: v === 'same_as_global' ? null : v }),
    match_whole_words: v => ({ matchWholeWords: v === 'same_as_global' ? null : v }),
    use_group_scoring: v => ({ useGroupScoring: v === 'same_as_global' ? null : v }),
    automation_id: v => ({ automationId: v === null ? '' : v }),
    exclude_recursion: v => ({ excludeRecursion: v }),
    prevent_recursion: v => ({ preventRecursion: v }),
    delay_until_recursion: v => ({ delayUntilRecursion: v }),
    content: v => ({ content: v }),
    group: v => ({ group: v }),
    group_prioritized: v => ({ groupOverride: v }),
    group_weight: v => ({ groupWeight: v }),
    sticky: v => ({ sticky: v === null ? 0 : v }),
    cooldown: v => ({ cooldown: v === null ? 0 : v }),
    delay: v => ({ delay: v === null ? 0 : v }),
    mytavern: v => ({ mytavern: cloneDeep(v) }),
  };
  return merge(
    {},
    LEGACY_DEFAULT,
    ...Object.entries(entry)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => t[k]?.(v) ?? {}),
  );
}

export async function getLorebookEntries(name: string, { filter = 'none' }: { filter?: 'none' | Record<string, any> } = {}): Promise<any[]> {
  if (!worldNames.includes(name)) throw Error(t`Lorebook '${name}' not found`);
  const book = await loadWorldInfo(name);
  let entries = Object.values(book?.entries ?? {}).map(toLorebookEntry);
  if (filter !== 'none') {
    entries = entries.filter(entry =>
      Object.entries(filter).every(([field, expected]) => {
        const v = entry[field];
        if (Array.isArray(v)) return (expected as string[]).every(x => v.includes(x));
        if (typeof v === 'string') return v.includes(expected as string);
        return isEqual(v, expected);
      }),
    );
  }
  return cloneDeep(entries);
}

export async function replaceLorebookEntries(name: string, entries: any[]): Promise<void> {
  if (!worldNames.includes(name)) throw Error(t`Lorebook '${name}' not found`);
  let maxIndex = max(entries.map(e => e.display_index ?? -1)) ?? -1;
  const withIds = resolveUidCollision(entries).map(e => ({ ...e, display_index: e.display_index ?? ++maxIndex }));
  const out: Record<string, any> = {};
  for (const e of withIds) {
    const raw = fromLorebookEntry(e);
    out[raw.uid] = raw;
  }
  await saveWorldInfo(name, { entries: out });
}

export async function updateLorebookEntriesWith(name: string, updater: (e: any[]) => any): Promise<any[]> {
  await replaceLorebookEntries(name, await updater(await getLorebookEntries(name)));
  return getLorebookEntries(name);
}

export async function setLorebookEntries(name: string, entries: any[]): Promise<any[]> {
  return updateLorebookEntriesWith(name, data => {
    for (const e of entries) {
      const target = data.find((x: any) => x.uid === e.uid);
      if (target) merge(target, e);
    }
    return data;
  });
}

export async function createLorebookEntries(name: string, entries: any[]): Promise<{ entries: any[]; new_uids: number[] }> {
  const newUids: number[] = [];
  const updated = await updateLorebookEntriesWith(name, data => {
    const used = new Set(data.map((e: any) => e.uid));
    for (const e of entries) {
      let i = 0;
      while (used.has(i)) i++;
      used.add(i);
      newUids.push(i);
      e.uid = i;
    }
    return [...data, ...entries];
  });
  return { entries: updated, new_uids: newUids };
}

export async function createLorebookEntry(name: string, fields: any): Promise<number> {
  return (await createLorebookEntries(name, [fields])).new_uids[0];
}

export async function deleteLorebookEntries(name: string, uids: number[]): Promise<{ entries: any[]; delete_occurred: boolean }> {
  let deleted = false;
  const updated = await updateLorebookEntriesWith(name, data => {
    deleted = remove(data, (e: any) => uids.includes(e.uid)).length > 0;
    return data;
  });
  return { entries: updated, delete_occurred: deleted };
}

export async function deleteLorebookEntry(name: string, uid: number): Promise<boolean> {
  return (await deleteLorebookEntries(name, [uid])).delete_occurred;
}

