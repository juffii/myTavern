/**
 * Saving a change to a JSON document instead of the whole document (core/json-patch.ts), for what the page
 * edits and saves again and again: world books, cards, presets (kept in files) and the large settings.
 *
 * The page names the version it worked the change out against. When the server has another version, or the
 * change does not fit, the answer is 409 and the page sends the whole document, as it always did: a change is
 * only ever a smaller way of sending the same save. After a save the page is told the version it made and
 * `fix`, what turns the document it sent into the document the server now reads back (the server completes
 * some fields on reading): with that it knows the server's document exactly, and the next save can be a change.
 */
import fsp from 'node:fs/promises';
import { applyPatch, diff, PatchError, textHash, type PatchOp } from '../core/json-patch';
import type { Character, Preset, WorldBook } from '../core/st/types';
import type { Library } from './library';
import { sanitizeFileName } from './stdata';

/**
 * A file's version: its time and size, which every write changes, and `code`, what turns the file into the
 * document (index.ts SERVER_CODE: a server that reads it differently has another version). The same text as
 * the file's ETag (index.ts jsonFromFile), so the page learns it from the read it makes anyway. '' when there
 * is no file.
 */
export async function fileVersion(file: string | null, code: string): Promise<string> {
  try {
    const stat = file ? await fsp.stat(file) : null;
    return stat ? `${code}-${stat.mtimeMs.toString(36)}-${stat.size.toString(36)}` : '';
  } catch {
    return '';
  }
}

/** A document kept in a file, as the page reads and saves it. */
export interface DocFile<T> {
  /** the version of the file the document is read from now ('' when there is none) */
  version: () => Promise<string>;
  /** the document as the page's read gets it: a new object each time */
  read: () => Promise<T | null>;
  /** what the whole save does with a document */
  write: (doc: T) => Promise<void>;
  /** whether the whole save would accept the document; one it would refuse goes back (409) to be sent whole, which says why */
  valid?: (doc: T) => boolean;
}

export interface SavedVersion { version: string; fix?: PatchOp[] }
export type PatchAnswer = { status: 200; body: { ok: true } & SavedVersion } | { status: 409; body: { error: string; version: string } };

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value) ?? 'null');

/** The document with the version it was read at; '' when the file changed while it was being read. */
async function readVersioned<T>(doc: DocFile<T>): Promise<{ version: string; value: T | null }> {
  const before = await doc.version();
  const value = before ? await doc.read().catch(() => null) : null;
  return { version: before && before === (await doc.version()) ? before : '', value };
}

/**
 * What the page is told after it saved `written` (a whole save or a change): the version now, and the
 * operations from `written` to the document read back, when they differ. No version when the file is gone
 * or another write came in between: the page then knows no version, and sends its next save whole.
 */
export async function savedVersion<T>(doc: DocFile<T>, written: unknown): Promise<SavedVersion> {
  const { version, value } = await readVersioned(doc);
  if (!version || value === null) return { version: '' };
  const fix = diff(plain(written), plain(value));
  return fix.length ? { version, fix } : { version };
}

/**
 * Applies a change `{ base, ops }` to the document version `base` has, and saves the result as the whole save
 * would. 409 when the file is at another version, the operations do not fit, or the whole save would refuse
 * the result.
 */
export async function patchDoc<T>(doc: DocFile<T>, body: unknown): Promise<PatchAnswer> {
  const { base, ops } = (body && typeof body === 'object' ? body : {}) as { base?: unknown; ops?: unknown };
  const current = await doc.version();
  const conflict = (error: string): PatchAnswer => ({ status: 409, body: { error, version: current } });
  if (!current || base !== current || !Array.isArray(ops)) return conflict('another version');
  const { version, value } = await readVersioned(doc);
  if (version !== current || value === null || typeof value !== 'object') return conflict('another version');
  let next: T;
  try {
    next = applyPatch(value, ops as PatchOp[]);
  } catch (err) {
    if (err instanceof PatchError) return conflict(err.message);
    throw err;
  }
  if (doc.valid && !doc.valid(next)) return conflict('not a document the whole save accepts');
  await doc.write(next);
  return { status: 200, body: { ok: true, ...(await savedVersion(doc, next)) } };
}

// ---- what the page saves ---------------------------------------------------------------------------------
// Each as the whole save treats it: a change applied to it and saved is the same write as the whole document
// sent. A card or book only in the SillyTavern folder is copied into myTavern's library by that write too.

/**
 * A card as the page reads (GET, the version in its ETag) and saves it. The saved file depends only on the
 * card's `data`, `chat` and `create_date` (buildCardJson), with the linked book embedded again from its file.
 */
export const cardFile = (library: Library, code: string, avatar: string): DocFile<Character> => ({
  version: () => fileVersion(library.avatarPath(avatar), code),
  read: () => library.getCharacter(avatar),
  write: card => library.saveCharacter(avatar, card),
  valid: card => !!card?.data?.name,
});

/** A world book as the page reads (GET, the version in its ETag) and saves it. */
export const worldFile = (library: Library, code: string, name: string, backup = true): DocFile<WorldBook> => ({
  version: () => fileVersion(library.worldFile(name), code),
  read: () => library.getWorld(name),
  write: book => library.saveWorld(name, book, { backup }),
  // the save writes under the cleaned name: a change is only made to the file it was read from
  valid: book => !!book && typeof book === 'object' && !Array.isArray(book) && name === sanitizeFileName(name),
});

/**
 * A preset file as it was saved. Its read (GET) completes the shape and gives a prompt without an identifier
 * a new one each time, so a change is made to the file's own JSON, which is what the page sent last: the page
 * learns the version from its saves.
 */
export const presetFile = (library: Library, code: string, name: string): DocFile<Preset> => ({
  version: () => fileVersion(library.presetFile(name), code),
  read: async () => {
    const file = library.presetFile(name);
    return file ? JSON.parse(await fsp.readFile(file, 'utf8')) : null;
  },
  write: async preset => { await library.savePreset(name, preset); },
  valid: preset => !!preset && typeof preset === 'object' && !Array.isArray(preset) && name === sanitizeFileName(name),
});

// ---- settings ----------------------------------------------------------------------------------------

/**
 * Settings that are never saved as a change: the server rewrites them on the way in (key references, cache
 * rules) or they are small. The rest may be, when they are objects: extensionSettings above all, often MB
 * (extensions keep scripts and data in it), of which a save mostly changes one value.
 */
const WHOLE_SETTINGS = new Set(['version', 'profiles', 'activeProfile', 'proxyPresets', 'vectorKeyRefs', 'cacheRules']);
export const settingPatchable = (key: string): boolean => !WHOLE_SETTINGS.has(key);

export interface SettingChange { base: string; ops: PatchOp[] }

/**
 * The values of settings saved as changes: each `{ base, ops }` against the value the server has, `base` being
 * the textHash of that value's JSON text. Settings are one file that every page writes, so the check is on
 * the content: a value another page or the server changed since has another hash. Any change that does not
 * fit gives the list of those keys, and nothing is applied.
 */
export function applySettingChanges(data: Record<string, unknown>, changes: unknown): { values: Record<string, unknown> } | { conflict: string[] } {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return { conflict: [] };
  const values: Record<string, unknown> = {}, conflict: string[] = [];
  for (const [key, change] of Object.entries(changes as Record<string, Partial<SettingChange> | null>)) {
    const current = Object.hasOwn(data, key) ? data[key] : undefined;
    if (!settingPatchable(key) || !current || typeof current !== 'object' || !change || typeof change.base !== 'string' || !Array.isArray(change.ops)) {
      conflict.push(key);
      continue;
    }
    const text = JSON.stringify(current);
    if (textHash(text) !== change.base) {
      conflict.push(key);
      continue;
    }
    try {
      values[key] = applyPatch(JSON.parse(text), change.ops);
    } catch (err) {
      if (!(err instanceof PatchError)) throw err;
      conflict.push(key);
    }
  }
  return conflict.length ? { conflict } : { values };
}

/** The hash of each of `keys` as the server keeps it: the page checks that its own copy came out the same. */
export const settingHashes = (data: Record<string, unknown>, keys: string[]): Record<string, string> =>
  Object.fromEntries(keys.map(key => [key, textHash(JSON.stringify(data[key]) ?? '')]));
