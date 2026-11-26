/**
 * The change list: what an AI tool call's write to a world book, preset or character card changes,
 * split into parts the user can apply one by one — a book's entries, a preset's prompts, a card's
 * fields — each with its text before and after (st/permissions.ts shows them before the write).
 * `mergeApproved` builds the document the write saves when only some parts are applied.
 */
import DiffMatchPatch from 'diff-match-patch';
import { cloneDeep, isEqual } from 'lodash-es';
import type { CardBookEntry, Character, Preset, PresetPrompt, WorldBook } from '../st/types';
import { normalizeWorldEntry } from '../st/card';

export type ReviewKind = 'world' | 'preset' | 'character';

export interface ChangeItem {
  /** the part (`entry:12`, `prompt:main`, `field:description`, …), or `whole` for a write that cannot be split */
  id: string;
  /** what the part is, for the user: an entry's folder and title, a prompt's name, a field */
  label: string;
  /** the group it is listed under: Entries, Prompts, Fields, … */
  group: string;
  change: 'add' | 'edit' | 'remove';
  before: string;
  after: string;
}

// ---- the parts of a document -------------------------------------------------------------------------

interface Part { id: string; label: string; group: string; value: unknown }

/** keys of an object that are not the listed ones */
const rest = (doc: Record<string, unknown> | undefined, skip: string[]) =>
  Object.fromEntries(Object.entries(doc ?? {}).filter(([k, v]) => !skip.includes(k) && v !== undefined));

const entryLabel = (e: { comment?: string; uid?: number; id?: number; mytavern?: { folder?: string } }) => {
  const folder = e.mytavern?.folder ? `${e.mytavern.folder}/` : '';
  return `${folder}${e.comment || `#${e.uid ?? e.id}`}`;
};

function worldParts(doc: WorldBook | undefined): Part[] {
  if (!doc) return [];
  const parts: Part[] = Object.entries(doc.entries ?? {}).map(([uid, e]) => ({ id: `entry:${uid}`, label: entryLabel(e), group: 'Entries', value: e }));
  const book = rest(doc, ['entries']);
  if (Object.keys(book).length) parts.push({ id: 'book', label: 'Book settings', group: 'Book', value: book });
  return parts;
}

function presetParts(doc: Preset | undefined): Part[] {
  if (!doc) return [];
  const parts: Part[] = (doc.prompts ?? []).map(p => ({ id: `prompt:${p.identifier}`, label: p.name || p.identifier, group: 'Prompts', value: p }));
  if (doc.prompt_order) parts.push({ id: 'prompt_order', label: 'Prompt order', group: 'Prompts', value: doc.prompt_order });
  for (const [k, v] of Object.entries((doc as { extensions?: Record<string, unknown> }).extensions ?? {})) parts.push({ id: `ext:${k}`, label: k, group: 'Extension data', value: v });
  const settings = rest(doc as unknown as Record<string, unknown>, ['prompts', 'prompt_order', 'extensions']);
  if (Object.keys(settings).length) parts.push({ id: 'settings', label: 'Parameters', group: 'Parameters', value: settings });
  return parts;
}

const CARD_TEXT = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions', 'creator_notes', 'alternate_greetings', 'tags'];

function characterParts(doc: Character | undefined): Part[] {
  if (!doc) return [];
  const data = doc.data ?? ({} as Character['data']);
  const parts: Part[] = CARD_TEXT.filter(k => data[k] !== undefined).map(k => ({ id: `field:${k}`, label: k, group: 'Fields', value: data[k] }));
  for (const e of data.character_book?.entries ?? []) parts.push({ id: `book_entry:${e.id}`, label: entryLabel(e as CardBookEntry & { comment?: string }), group: 'Embedded lorebook', value: e });
  if (data.character_book) {
    const book = rest(data.character_book as unknown as Record<string, unknown>, ['entries']);
    if (Object.keys(book).length) parts.push({ id: 'book', label: 'Embedded lorebook settings', group: 'Embedded lorebook', value: book });
  }
  for (const [k, v] of Object.entries(data.extensions ?? {})) if (v !== undefined) parts.push({ id: `ext:${k}`, label: k, group: 'Extension data', value: v });
  const card = { ...rest(doc as unknown as Record<string, unknown>, ['data']), data: rest(data, [...CARD_TEXT, 'character_book', 'extensions']) };
  parts.push({ id: 'card', label: 'Card info', group: 'Fields', value: card });
  return parts;
}

const PARTS: Record<ReviewKind, (doc: any) => Part[]> = { world: worldParts, preset: presetParts, character: characterParts };

/** Writes `value` (undefined: removes it) as the part `id` of `doc`, in place. */
function setPart(kind: ReviewKind, doc: any, id: string, value: unknown, order: string[]): void {
  const [head, ...tail] = id.split(':');
  const key = tail.join(':');
  if (kind === 'world') {
    if (head === 'entry') {
      doc.entries ??= {};
      if (value === undefined) delete doc.entries[key];
      else doc.entries[key] = value;
    } else replaceRest(doc, ['entries'], value);
    return;
  }
  if (kind === 'preset') {
    if (head === 'prompt') {
      const prompts: PresetPrompt[] = (doc.prompts ??= []);
      const at = prompts.findIndex(p => p.identifier === key);
      if (value === undefined) { if (at >= 0) prompts.splice(at, 1); }
      else if (at >= 0) prompts[at] = value as PresetPrompt;
      else prompts.splice(insertAt(prompts.map(p => `prompt:${p.identifier}`), order, id), 0, value as PresetPrompt);
    } else if (head === 'prompt_order') {
      if (value === undefined) delete doc.prompt_order; else doc.prompt_order = value;
    } else if (head === 'ext') {
      doc.extensions ??= {};
      if (value === undefined) delete doc.extensions[key]; else doc.extensions[key] = value;
    } else replaceRest(doc, ['prompts', 'prompt_order', 'extensions'], value);
    return;
  }
  doc.data ??= {};
  const data = doc.data;
  if (head === 'field') {
    if (value === undefined) delete data[key]; else data[key] = value;
  } else if (head === 'book_entry') {
    data.character_book ??= { entries: [] };
    const entries: CardBookEntry[] = (data.character_book.entries ??= []);
    const at = entries.findIndex(e => String(e.id) === key);
    if (value === undefined) { if (at >= 0) entries.splice(at, 1); }
    else if (at >= 0) entries[at] = value as CardBookEntry;
    else entries.splice(insertAt(entries.map(e => `book_entry:${e.id}`), order, id), 0, value as CardBookEntry);
  } else if (head === 'book') {
    if (value === undefined && !data.character_book?.entries?.length) delete data.character_book;
    else replaceRest((data.character_book ??= { entries: [] }), ['entries'], value);
  } else if (head === 'ext') {
    data.extensions ??= {};
    if (value === undefined) delete data.extensions[key]; else data.extensions[key] = value;
  } else if (head === 'card') {
    const card = (value ?? { data: {} }) as Record<string, any>;
    replaceRest(doc, ['data'], rest(card, ['data']));
    replaceRest(data, [...CARD_TEXT, 'character_book', 'extensions'], card.data ?? {});
  }
}

/** Sets the keys of `doc` other than `keep` to those of `value`. */
function replaceRest(doc: Record<string, unknown>, keep: string[], value: unknown): void {
  for (const k of Object.keys(doc)) if (!keep.includes(k)) delete doc[k];
  Object.assign(doc, rest(value as Record<string, unknown>, keep));
}

/** Where a new part goes among `ids`: after the part that precedes it in the written document. */
function insertAt(ids: string[], order: string[], id: string): number {
  for (let i = order.indexOf(id) - 1; i >= 0; i--) {
    const at = ids.indexOf(order[i]);
    if (at >= 0) return at + 1;
  }
  return 0;
}

// ---- text of a part --------------------------------------------------------------------------------------

const DEFAULT_ENTRY = normalizeWorldEntry({}, 0);
const HIDDEN_KEYS = ['content', 'uid', 'id', 'displayIndex', 'identifier'];

const line = (k: string, v: unknown) => `${k}: ${JSON.stringify(v)}`;

/** An entry or prompt: the settings shown (`keys`), then its content. */
function recordText(value: Record<string, unknown>, keys: string[]): string {
  const settings = keys.map(k => line(k, value[k]));
  const content = typeof value.content === 'string' ? value.content : '';
  return settings.length ? `${settings.join('\n')}\n---\n${content}` : content;
}

/** The settings an added or removed entry shows: those that are not the defaults. */
function notDefault(value: Record<string, unknown>, defaults: Record<string, unknown>): string[] {
  return Object.keys(value).filter(k => !HIDDEN_KEYS.includes(k) && value[k] !== undefined && !isEqual(value[k], defaults[k])).sort();
}

function partTexts(part: string, before: unknown, after: unknown): [string, string] {
  const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && 'content' in (v as object);
  if (isRecord(before) || isRecord(after)) {
    const defaults = part.startsWith('entry:') || part.startsWith('book_entry:') ? DEFAULT_ENTRY as unknown as Record<string, unknown> : {};
    const keys = isRecord(before) && isRecord(after)
      ? [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => !HIDDEN_KEYS.includes(k) && !isEqual(before[k], after[k])).sort()
      : notDefault((isRecord(after) ? after : before) as Record<string, unknown>, defaults);
    return [isRecord(before) ? recordText(before, keys) : '', isRecord(after) ? recordText(after, keys) : ''];
  }
  return [valueText(part, before), valueText(part, after)];
}

function valueText(part: string, value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (part === 'field:alternate_greetings' && Array.isArray(value)) return value.map((g, i) => `--- greeting ${i + 1} ---\n${g}`).join('\n');
  if (part === 'field:tags' && Array.isArray(value)) return value.join('\n');
  if (part === 'prompt_order' && Array.isArray(value)) {
    return value.map(o => [`[character ${o.character_id}]`, ...(o.order ?? []).map((x: { identifier: string; enabled: boolean }) => `${x.enabled ? '✓' : '✗'} ${x.identifier}`)].join('\n')).join('\n');
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    // one line per key, so a changed key is one changed line
    return Object.keys(value).sort().map(k => line(k, (value as Record<string, unknown>)[k])).join('\n');
  }
  return JSON.stringify(value, null, 2);
}

// ---- the list ------------------------------------------------------------------------------------------

/** What writing `after` over `before` changes, part by part (unchanged parts left out). */
export function changeItems(kind: ReviewKind, before: unknown, after: unknown): ChangeItem[] {
  const b = new Map(PARTS[kind](before).map(p => [p.id, p]));
  const a = new Map(PARTS[kind](after).map(p => [p.id, p]));
  const ids = [...new Set([...a.keys(), ...b.keys()])];
  const items: ChangeItem[] = [];
  for (const id of ids) {
    const was = b.get(id), now = a.get(id);
    if (was && now && isEqual(was.value, now.value)) continue;
    const [beforeText, afterText] = partTexts(id, was?.value, now?.value);
    items.push({
      id,
      label: (now ?? was)!.label,
      group: (now ?? was)!.group,
      change: !was ? 'add' : !now ? 'remove' : 'edit',
      before: beforeText,
      after: afterText,
    });
  }
  return items;
}

/** `before` with only the `approved` parts of `after` written (the rest left as they were). */
export function mergeApproved<T>(kind: ReviewKind, before: T | undefined, after: T, approved: Iterable<string>): T {
  const ok = new Set(approved);
  const doc = cloneDeep(before ?? ({} as T)) as any;
  const afterParts = new Map(PARTS[kind](after).map(p => [p.id, p]));
  const order = [...afterParts.keys()];
  for (const item of changeItems(kind, before, after)) {
    if (!ok.has(item.id)) continue;
    setPart(kind, doc, item.id, cloneDeep(afterParts.get(item.id)?.value), order);
  }
  return doc as T;
}

// ---- line diff ---------------------------------------------------------------------------------------------

export interface DiffLine { op: ' ' | '+' | '-'; text: string }

const dmp = new DiffMatchPatch();
dmp.Diff_Timeout = 2;

/** `before` → `after` line by line. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const { chars1, chars2, lineArray } = dmp.diff_linesToChars_(before, after);
  const diffs = dmp.diff_main(chars1, chars2, false);
  dmp.diff_charsToLines_(diffs, lineArray);
  const out: DiffLine[] = [];
  for (const [op, text] of diffs) {
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    for (const l of lines) out.push({ op: op === 0 ? ' ' : op > 0 ? '+' : '-', text: l });
  }
  return out;
}

/** How many lines a change adds and removes. */
export function diffStats(item: ChangeItem): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const l of lineDiff(item.before, item.after)) {
    if (l.op === '+') added++;
    else if (l.op === '-') removed++;
  }
  return { added, removed };
}

/** For the model: which parts the user left unapplied. */
export function describeItems(items: ChangeItem[]): string {
  return items.map(i => `${i.change === 'add' ? 'adding' : i.change === 'remove' ? 'removing' : 'changing'} ${i.group === 'Entries' || i.group === 'Embedded lorebook' ? 'entry' : i.group === 'Prompts' ? 'prompt' : 'part'} "${i.label}"`).join(', ');
}

