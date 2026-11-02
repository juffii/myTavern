import type { CardBook, Character, CharacterData, WorldBook, WorldEntry } from './types';
import { WILogic, WIPosition } from './types';
import { migrateWorldLifecycle } from '../prompt/lifecycle';

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : v == null ? fallback : String(v));
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/**
 * Normalize any of V1 (flat), V2 (`chara_card_v2`) or V3 (`chara_card_v3`) card JSON
 * into a Character. Unknown fields in `data` are kept as-is.
 */
export function normalizeCard(raw: any, avatar: string): Character {
  const src = raw ?? {};
  const d = src.data && typeof src.data === 'object' ? src.data : src;
  const pick = (key: string, legacy?: string) => d[key] ?? (legacy ? src[legacy] : undefined) ?? src[key];

  const data: CharacterData = {
    ...d,
    name: str(pick('name')),
    description: str(pick('description')),
    personality: str(pick('personality')),
    scenario: str(pick('scenario')),
    first_mes: str(pick('first_mes')),
    mes_example: str(pick('mes_example')),
    creator_notes: str(d.creator_notes ?? src.creatorcomment ?? src.creator_notes),
    system_prompt: str(pick('system_prompt')),
    post_history_instructions: str(pick('post_history_instructions')),
    alternate_greetings: arr<string>(pick('alternate_greetings')).map(x => str(x)),
    tags: arr<string>(pick('tags')).map(x => str(x)),
    creator: str(pick('creator')),
    character_version: str(pick('character_version')),
    extensions: { ...(d.extensions ?? {}) },
  };
  if (d.character_book) data.character_book = d.character_book as CardBook;

  return {
    avatar,
    name: data.name || avatar.replace(/\.[^.]+$/, ''),
    data,
    spec: src.spec,
    spec_version: src.spec_version,
    create_date: src.create_date,
    chat: src.chat,
  };
}

/** Serialize a character back into the V2/V3-compatible JSON ST writes into the PNG. */
export function serializeCard(character: Character): any {
  const d = character.data;
  return {
    name: d.name,
    description: d.description,
    personality: d.personality,
    scenario: d.scenario,
    first_mes: d.first_mes,
    mes_example: d.mes_example,
    creatorcomment: d.creator_notes,
    avatar: 'none',
    chat: character.chat,
    talkativeness: d.extensions?.talkativeness ?? '0.5',
    fav: d.extensions?.fav ?? false,
    tags: d.tags,
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: d,
    create_date: character.create_date,
  };
}

export const DEFAULT_DEPTH = 4;
export const DEFAULT_WEIGHT = 100;

/** Fill an entry with ST's defaults so the scanner can rely on every field existing. */
export function normalizeWorldEntry(e: Partial<WorldEntry>, uid: number): WorldEntry {
  // a card's book that went through ST keeps myTavern's settings under the entry's extensions
  const carried = (e.extensions as { mytavern?: unknown } | undefined)?.mytavern;
  if (!e.mytavern && carried && typeof carried === 'object') e = { ...e, mytavern: carried };
  e = migrateWorldLifecycle(e);
  return {
    ...e,
    uid: typeof e.uid === 'number' ? e.uid : uid,
    key: arr<string>(e.key).map(k => str(k)),
    keysecondary: arr<string>(e.keysecondary).map(k => str(k)),
    comment: str(e.comment),
    content: str(e.content),
    constant: !!e.constant,
    selective: e.selective ?? true,
    selectiveLogic: Number(e.selectiveLogic ?? WILogic.AND_ANY),
    order: Number(e.order ?? 100),
    position: Number(e.position ?? WIPosition.before),
    disable: !!e.disable,
    ignoreBudget: !!e.ignoreBudget,
    excludeRecursion: !!e.excludeRecursion,
    preventRecursion: !!e.preventRecursion,
    delayUntilRecursion: e.delayUntilRecursion ?? false,
    probability: Number(e.probability ?? 100),
    useProbability: e.useProbability ?? true,
    depth: Number(e.depth ?? DEFAULT_DEPTH),
    outletName: str(e.outletName),
    group: str(e.group),
    groupOverride: !!e.groupOverride,
    groupWeight: Number(e.groupWeight ?? DEFAULT_WEIGHT),
    scanDepth: e.scanDepth ?? null,
    caseSensitive: e.caseSensitive ?? null,
    matchWholeWords: e.matchWholeWords ?? null,
    useGroupScoring: e.useGroupScoring ?? null,
    role: e.role ?? 0,
    sticky: e.sticky ?? null,
    cooldown: e.cooldown ?? null,
    delay: e.delay ?? null,
    triggers: arr<string>(e.triggers),
  };
}

export function normalizeWorldBook(raw: any, name?: string): WorldBook {
  const entries: Record<string, WorldEntry> = {};
  const src = raw?.entries ?? {};
  const list: any[] = Array.isArray(src) ? src : Object.values(src);
  list.forEach((e, i) => {
    const entry = normalizeWorldEntry(e ?? {}, i);
    entries[String(entry.uid)] = entry;
  });
  return { ...raw, name: name ?? raw?.name, entries };
}

/** Port of ST's `convertCharacterBook`: embedded V2 book → world book format. */
export function convertCharacterBook(book: CardBook, name?: string): WorldBook {
  const entries: Record<string, WorldEntry> = {};
  arr<any>(book?.entries).forEach((entry, index) => {
    const id = entry.id ?? index;
    const x = entry.extensions ?? {};
    entries[String(id)] = normalizeWorldEntry(
      {
        uid: id,
        key: entry.keys ?? [],
        keysecondary: entry.secondary_keys ?? [],
        comment: entry.comment ?? '',
        content: entry.content ?? '',
        constant: entry.constant ?? false,
        selective: entry.selective ?? false,
        order: entry.insertion_order ?? 100,
        position: x.position ?? (entry.position === 'before_char' ? WIPosition.before : WIPosition.after),
        excludeRecursion: x.exclude_recursion ?? false,
        preventRecursion: x.prevent_recursion ?? false,
        delayUntilRecursion: x.delay_until_recursion ?? false,
        disable: !(entry.enabled ?? true),
        displayIndex: x.display_index ?? index,
        probability: x.probability ?? 100,
        useProbability: x.useProbability ?? true,
        depth: x.depth ?? DEFAULT_DEPTH,
        selectiveLogic: x.selectiveLogic ?? WILogic.AND_ANY,
        outletName: x.outlet_name ?? '',
        group: x.group ?? '',
        groupOverride: x.group_override ?? false,
        groupWeight: x.group_weight ?? DEFAULT_WEIGHT,
        scanDepth: x.scan_depth ?? null,
        caseSensitive: x.case_sensitive ?? null,
        matchWholeWords: x.match_whole_words ?? null,
        useGroupScoring: x.use_group_scoring ?? null,
        automationId: x.automation_id ?? '',
        role: x.role ?? 0,
        vectorized: x.vectorized ?? false,
        sticky: x.sticky ?? null,
        cooldown: x.cooldown ?? null,
        delay: x.delay ?? null,
        ignoreBudget: x.ignore_budget ?? false,
        matchPersonaDescription: x.match_persona_description ?? false,
        matchCharacterDescription: x.match_character_description ?? false,
        matchCharacterPersonality: x.match_character_personality ?? false,
        matchCharacterDepthPrompt: x.match_character_depth_prompt ?? false,
        matchScenario: x.match_scenario ?? false,
        matchCreatorNotes: x.match_creator_notes ?? false,
        triggers: x.triggers ?? [],
        ...(x.mytavern ? { mytavern: x.mytavern } : {}),
      },
      index,
    );
  });
  return { entries, name: name ?? book?.name };
}

/**
 * Port of ST's `convertWorldInfoToCharacterBook`: world book → embedded V2 book, the form a card
 * carries its world book in. myTavern's own entry settings travel in `extensions.mytavern`.
 */
export function convertWorldInfoToCharacterBook(name: string, entries: Record<string, WorldEntry> | WorldEntry[]): CardBook {
  const list = Array.isArray(entries) ? entries : Object.values(entries);
  return {
    name,
    entries: list.map(entry => ({
      id: entry.uid,
      keys: entry.key,
      secondary_keys: entry.keysecondary,
      comment: entry.comment,
      content: entry.content,
      constant: entry.constant,
      selective: entry.selective,
      insertion_order: entry.order,
      enabled: !entry.disable,
      position: entry.position == WIPosition.before ? 'before_char' : 'after_char',
      use_regex: true,
      extensions: {
        ...(entry.extensions as Record<string, unknown> | undefined),
        position: entry.position,
        exclude_recursion: entry.excludeRecursion,
        display_index: entry.displayIndex,
        probability: entry.probability ?? null,
        useProbability: entry.useProbability ?? false,
        depth: entry.depth ?? DEFAULT_DEPTH,
        selectiveLogic: entry.selectiveLogic ?? WILogic.AND_ANY,
        outlet_name: entry.outletName ?? '',
        group: entry.group ?? '',
        group_override: entry.groupOverride ?? false,
        group_weight: entry.groupWeight ?? null,
        prevent_recursion: entry.preventRecursion ?? false,
        delay_until_recursion: entry.delayUntilRecursion ?? false,
        scan_depth: entry.scanDepth ?? null,
        match_whole_words: entry.matchWholeWords ?? null,
        use_group_scoring: entry.useGroupScoring ?? null,
        case_sensitive: entry.caseSensitive ?? null,
        automation_id: entry.automationId ?? '',
        role: entry.role ?? 0,
        vectorized: entry.vectorized ?? false,
        sticky: entry.sticky ?? null,
        cooldown: entry.cooldown ?? null,
        delay: entry.delay ?? null,
        match_persona_description: entry.matchPersonaDescription ?? false,
        match_character_description: entry.matchCharacterDescription ?? false,
        match_character_personality: entry.matchCharacterPersonality ?? false,
        match_character_depth_prompt: entry.matchCharacterDepthPrompt ?? false,
        match_scenario: entry.matchScenario ?? false,
        match_creator_notes: entry.matchCreatorNotes ?? false,
        triggers: entry.triggers ?? [],
        ignore_budget: entry.ignoreBudget ?? false,
        ...(entry.mytavern ? { mytavern: entry.mytavern } : {}),
      },
    })),
  } as CardBook;
}
