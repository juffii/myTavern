/**
 * The file tree the tools work on: characters/<name>/…, worldbooks/<book>/<folder>/…/<entry>.<type>,
 * presets/<preset>/<prompt>.txt, chats/<character>/<chat>.txt (read-only), workspace/….
 * Reads and writes go to the raw data (world books and presets through SillyTavern's own functions,
 * characters through Tavern Helper and writeExtensionField), so fields the files do not show are kept.
 */
import type { Character, ChatMessage, ChatSummary, PresetPrompt, RegexScript, WorldBook, WorldEntry } from '@core/st/types';
import { getMessageVariables } from '@core/st/chat';
import { ENTRY_TYPES, IMAGE_TYPES, entryFileName, entryImage, entryTitle, entryType, extensionOf, isImageType } from '@core/worldinfo/file-types';
import { folderEnd, folderName, folderOf, isWithin, normalizeFolder, parentFolder, relocate, treeOrder, type TreeItem } from '@core/worldinfo/folders';
import { ctx, g } from './env';
import * as YAML from 'yaml';
import * as F from './format';
import { MANIFEST_PATH, STATE_DIR, TREE_DIR, within, type Manifest } from './copies';

export class ToolError extends Error {}

export const ROOTS = ['characters', 'worldbooks', 'presets', 'chats', 'workspace'] as const;
/** read-only: the saved chats of each character */
export const CHATS = 'chats';
/** the tools' own folder on this computer (scripts, notes): plain files, also where shell commands start */
export const WORKSPACE = 'workspace';

export type Kind = 'info' | 'text' | 'greeting' | 'regex' | 'script' | 'vars' | 'legacy' | 'entry' | 'prompt' | 'params';
export interface FileRec {
  /** path inside its character / book / preset */
  rel: string;
  text: string;
  kind: Kind;
  flags: string[];
  /** characters of the body, for listings */
  size: number;
  raw?: unknown;
  readonly?: boolean;
  /** the text is left out of the listing (large, or fetched on demand): read it with the container's read() */
  lazy?: boolean;
}
export interface Container {
  scope: (typeof ROOTS)[number];
  name: string;
  files(): Promise<FileRec[]>;
  write(rel: string, text: string): Promise<{ rel: string; note?: string }>;
  /** several files in one save (a worldbook is saved whole each time); a file that fails has `error` */
  writeMany?(items: Array<{ rel: string; text: string }>): Promise<Array<{ rel: string; note?: string; error?: string }>>;
  remove(rel: string): Promise<string | void>;
  move(rel: string, to?: string, before?: string): Promise<string>;
  /** extra lines under a listing */
  footer?(): Promise<string[]>;
  /** one file, when files() leaves some texts out (large files) */
  read?(rel: string): Promise<FileRec | null>;
  /** a picture (a data URL) as an image entry at `rel` */
  addImage?(rel: string, url: string): Promise<string>;
}

/** characters/<name>, worldbooks/<book>, presets/<preset>, or the workspace itself */
export const baseOf = (c: Container): string => (c.scope === WORKSPACE ? WORKSPACE : `${c.scope}/${c.name}`);
/** whether `base` is one character card, book, preset or the workspace (files are inside it), not a whole root */
export const isContainerBase = (base: string): boolean => base === WORKSPACE || base.includes('/');

export const splitPath = (path: string): string[] => String(path ?? '').replaceAll('\\', '/').split('/').map(s => s.trim()).filter(Boolean);
const bodySize = (text: string) => F.splitFile(text).body.length;
const clone = <T>(v: T): T => structuredClone(v);

// ---- characters ---------------------------------------------------------------------------

interface CardRef { avatar: string; stem: string; name: string }

function cardRefs(): CardRef[] {
  return ctx().characters.map(c => ({ avatar: c.avatar, stem: c.avatar.replace(/\.png$/i, ''), name: c.name }));
}
export function openAvatar(): string | undefined {
  const c = ctx();
  return c.characterId === undefined ? undefined : c.characters[Number(c.characterId)]?.avatar;
}
export function findCard(stem: string): CardRef | undefined {
  const refs = cardRefs();
  return refs.find(r => r.stem === stem) ?? (refs.filter(r => r.name === stem).length === 1 ? refs.find(r => r.name === stem) : undefined);
}
async function loadCard(ref: CardRef): Promise<Character['data']> {
  const c = ctx();
  const open = c.characterId === undefined ? undefined : c.characters[Number(c.characterId)];
  if (open?.avatar === ref.avatar && open.data && !open.shallow) return clone(open.data);
  const res = await fetch(`/api/characters/${encodeURIComponent(ref.avatar)}`, { cache: 'no-cache' });
  if (!res.ok) throw new ToolError(`reading the character card failed: ${res.status}`);
  return ((await res.json()) as Character).data;
}

/**
 * The open character's Tavern Helper script trees as saved on the character: the tools write them there, and Tavern
 * Helper's own list is what it loaded with the chat.
 */
export async function openCardScripts(): Promise<TH['scripts'] | null> {
  const c = ctx();
  const open = c.characterId === undefined ? undefined : c.characters[Number(c.characterId)];
  if (!open) return null;
  return readTH(await loadCard({ avatar: open.avatar } as CardRef)).scripts;
}

interface TH { scripts: Array<F.ScriptItem | F.ScriptFolder>; variables: Record<string, unknown>; [key: string]: unknown }
function readTH(data: Character['data']): TH {
  const ext = (data.extensions ?? {}) as Record<string, any>;
  let th = ext.tavern_helper;
  if (Array.isArray(th)) th = Object.fromEntries(th);
  th = th && typeof th === 'object' ? clone(th) : {};
  if (!Array.isArray(th.scripts)) th.scripts = Array.isArray(ext.TavernHelper_scripts) ? clone(ext.TavernHelper_scripts) : [];
  if (!th.variables || typeof th.variables !== 'object') th.variables = clone(ext.TavernHelper_characterScriptVariables ?? {});
  return th as TH;
}

const LEGACY: Array<[string, (d: Character['data']) => string]> = [
  ['personality.txt', d => d.personality], ['scenario.txt', d => d.scenario], ['example_dialogue.txt', d => d.mes_example],
  ['system_prompt.txt', d => d.system_prompt], ['post_history_instructions.txt', d => d.post_history_instructions],
  ['character_note.txt', d => (d.extensions as any)?.depth_prompt?.prompt ?? ''],
];

interface ScriptPlace { rel: string; folder?: F.ScriptFolder; list: Array<F.ScriptItem | F.ScriptFolder>; item: F.ScriptItem }
function scriptPlaces(trees: Array<F.ScriptItem | F.ScriptFolder>): ScriptPlace[] {
  const out: ScriptPlace[] = [];
  const level = (list: Array<F.ScriptItem | F.ScriptFolder>, prefix: string, folder?: F.ScriptFolder) => {
    const scripts = list.filter((t): t is F.ScriptItem => t.type !== 'folder');
    F.uniqueStems(scripts, s => s.name, s => s.id.slice(0, 8)).forEach((stem, i) => out.push({ rel: `${prefix}${stem}.js`, folder, list, item: scripts[i] }));
  };
  level(trees, 'scripts/');
  const folders = trees.filter((t): t is F.ScriptFolder => t.type === 'folder');
  F.uniqueStems(folders, f => f.name, f => f.id.slice(0, 8)).forEach((stem, i) => level(folders[i].scripts, `scripts/${stem}/`, folders[i]));
  return out;
}

function cardContainer(ref: CardRef): Container {
  const index = () => ctx().characters.findIndex(c => c.avatar === ref.avatar);
  const writeExtension = async (key: string, value: unknown) => {
    const i = index();
    if (i < 0) throw new ToolError(`character card ${ref.stem} does not exist`);
    await ctx().writeExtensionField(i, key, value);
  };
  // Tavern Helper builds the saved character from the character's `characters` entry: load it in full first (ST's lazy-loaded entries)
  const patch = async (fields: Record<string, unknown>) => {
    await ctx().unshallowCharacter(index());
    return g.replaceCharacter(ref.avatar, fields);
  };
  const greetings = (d: Character['data']) => [d.first_mes ?? '', ...(d.alternate_greetings ?? [])];
  const regexStems = (list: RegexScript[]) => F.uniqueStems(list, r => r.scriptName, r => String(r.id).slice(0, 8));
  const greetingIndex = (rel: string) => {
    const m = rel.match(/^greetings\/(\d+)\.txt$/);
    if (!m) throw new ToolError("a greeting's path is greetings/<number>.txt, numbered from 0");
    return Number(m[1]);
  };

  const container: Container = {
    scope: 'characters',
    name: ref.stem,
    async files() {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const files: FileRec[] = [
        { rel: 'character.yaml', text: F.cardInfoText({ name: d.name, creator: d.creator ?? '', version: d.character_version ?? '', worldbook: ext.world ?? '' }), kind: 'info', flags: [], size: 0 },
        { rel: 'description.txt', text: d.description ?? '', kind: 'text', flags: [], size: (d.description ?? '').length },
        { rel: 'creator_notes.txt', text: d.creator_notes ?? '', kind: 'text', flags: [], size: (d.creator_notes ?? '').length },
      ];
      greetings(d).forEach((t, i) => files.push({ rel: `greetings/${i}.txt`, text: t, kind: 'greeting', flags: [], size: t.length }));
      const regexes = (ext.regex_scripts ?? []) as RegexScript[];
      regexStems(regexes).forEach((stem, i) => {
        const r = regexes[i];
        files.push({ rel: `regex/${stem}.txt`, text: F.regexText(r), kind: 'regex', raw: r, size: (r.replaceString ?? '').length,
          flags: [...(r.disabled ? ['disabled'] : []), `→ ${F.regexScope(r)}`] });
      });
      const th = readTH(d);
      for (const p of scriptPlaces(th.scripts)) {
        files.push({ rel: p.rel, text: F.scriptText(p.item), kind: 'script', raw: p.item, size: (p.item.content ?? '').length,
          flags: [...(p.item.enabled === false ? ['disabled'] : []), ...(p.folder && !p.folder.enabled ? ['folder disabled'] : [])] });
      }
      if (Object.keys(th.variables).length) {
        const text = F.dumpYaml(th.variables);
        files.push({ rel: 'variables.yaml', text, kind: 'vars', flags: [], size: text.length });
      }
      for (const [name, get] of LEGACY) {
        const text = get(d) ?? '';
        if (text) files.push({ rel: `legacy/${name}`, text, kind: 'legacy', flags: ['read-only'], size: text.length, readonly: true });
      }
      return files;
    },
    async footer() {
      const d = await loadCard(ref);
      const world = (d.extensions as any)?.world;
      if (!world) return ['No worldbook is bound (to bind one, write its name as `worldbook` in character.yaml)'];
      const book = await ctx().loadWorldInfo(world);
      return [book ? `Bound worldbook: worldbooks/${world}/ (${Object.keys(book.entries ?? {}).length} entries)` : `The bound worldbook ${world} does not exist`];
    },
    async write(rel, text) {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const [head] = rel.split('/');
      switch (head) {
        case 'character.yaml': {
          const info = F.cardInfoFromText(text);
          if (info.name !== undefined && info.name !== d.name) throw new ToolError('name cannot be changed here (the user renames a character card in the app)');
          const fields: Record<string, unknown> = {};
          if (info.creator !== undefined) fields.creator = info.creator;
          if (info.version !== undefined) fields.version = info.version;
          let note: string | undefined;
          if (info.worldbook !== undefined) {
            fields.worldbook = info.worldbook || null;
            // Tavern Helper sends the character's old extensions too, and ST merges them over the new binding: name it there as well
            fields.extensions = { world: info.worldbook || '' };
            if (info.worldbook && !ctx().worldNames.includes(info.worldbook)) {
              await ctx().saveWorldInfo(info.worldbook, { entries: {} });
              note = `Created the empty worldbook worldbooks/${info.worldbook}/`;
            }
          }
          await patch(fields);
          return { rel, note };
        }
        case 'description.txt': await patch({ description: text }); return { rel };
        case 'creator_notes.txt': await patch({ creator_notes: text }); return { rel };
        case 'greetings': {
          const list = greetings(d);
          const i = greetingIndex(rel);
          if (i > list.length) throw new ToolError(`greetings are numbered without gaps: the next one is greetings/${list.length}.txt`);
          list[i] = text;
          await patch({ first_messages: list });
          return { rel };
        }
        case 'regex': {
          const m = rel.match(/^regex\/([^/]+)\.txt$/);
          if (!m) throw new ToolError("a regex's path is regex/<name>.txt");
          const list = clone((ext.regex_scripts ?? []) as RegexScript[]);
          const at = regexStems(list).indexOf(m[1]);
          const prev = at >= 0 ? list[at] : undefined;
          const next = F.regexFromText(prev?.scriptName ?? m[1], text, prev ? { id: String(prev.id) } : undefined);
          if (prev) list[at] = { ...next } as RegexScript;
          else list.push(next);
          await writeExtension('regex_scripts', list);
          return { rel };
        }
        case 'scripts': {
          const m = rel.match(/^scripts\/(?:([^/]+)\/)?([^/]+)\.js$/);
          if (!m) throw new ToolError("a script's path is scripts/<name>.js or scripts/<folder>/<name>.js");
          const th = readTH(d);
          const place = scriptPlaces(th.scripts).find(p => p.rel === rel);
          if (place) {
            const at = place.list.indexOf(place.item);
            place.list[at] = F.scriptFromText(place.item.name, text, place.item);
          } else {
            let list = th.scripts;
            if (m[1]) {
              let folder = th.scripts.find((t): t is F.ScriptFolder => t.type === 'folder' && F.fileStem(t.name) === m[1]);
              if (!folder) th.scripts.push(folder = { type: 'folder', enabled: true, name: m[1], id: F.uuid(), icon: 'fa-solid fa-folder', scripts: [] });
              list = folder.scripts;
            }
            list.push(F.scriptFromText(m[2], text));
          }
          await writeExtension('tavern_helper', th);
          return { rel };
        }
        case 'variables.yaml': {
          let vars: unknown;
          try {
            vars = g.YAML.parse(text) ?? {};
          } catch (err) {
            throw new ToolError(`not valid YAML: ${(err as Error).message}`);
          }
          if (typeof vars !== 'object' || Array.isArray(vars)) throw new ToolError('variables.yaml must be YAML `key: value` pairs');
          const th = readTH(d);
          th.variables = vars as Record<string, unknown>;
          await writeExtension('tavern_helper', th);
          return { rel };
        }
        case 'legacy': throw new ToolError('legacy/ is read-only: Tavern Helper and current character cards no longer use these fields; put the text in the worldbook or description.txt');
      }
      throw new ToolError('a character card has no such file. Writable files: character.yaml, description.txt, creator_notes.txt, greetings/<number>.txt, regex/<name>.txt, scripts/<name>.js, variables.yaml');
    },
    async remove(rel) {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const files = await container.files();
      if (!files.some(f => f.rel === rel)) throw new ToolError(`no such file: ${rel}`);
      const [head] = rel.split('/');
      if (head === 'greetings') {
        const list = greetings(d);
        const i = greetingIndex(rel);
        list.splice(i, 1);
        await patch({ first_messages: list.length ? list : [''] });
        return i < list.length ? `The greetings after it moved up one number; there are ${Math.max(list.length, 1)} now` : undefined;
      }
      if (head === 'regex') {
        const list = (ext.regex_scripts ?? []) as RegexScript[];
        const stems = regexStems(list);
        await writeExtension('regex_scripts', list.filter((_, i) => `regex/${stems[i]}.txt` !== rel));
        return;
      }
      if (head === 'scripts') {
        const th = readTH(d);
        const place = scriptPlaces(th.scripts).find(p => p.rel === rel)!;
        place.list.splice(place.list.indexOf(place.item), 1);
        if (place.folder && !place.folder.scripts.length) th.scripts.splice(th.scripts.indexOf(place.folder), 1);
        await writeExtension('tavern_helper', th);
        return;
      }
      if (head === 'variables.yaml') {
        const th = readTH(d);
        th.variables = {};
        await writeExtension('tavern_helper', th);
        return;
      }
      throw new ToolError('this file cannot be deleted; to empty it, write empty content');
    },
    async move(rel, to, before) {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const [head] = rel.split('/');
      if (to && to.split('/')[0] !== head) throw new ToolError('a file moves only among files of its own kind');
      if (before && before.split('/')[0] !== head) throw new ToolError('before must be a file of the same kind');
      if (head === 'greetings') {
        if (to) throw new ToolError('greetings have no names: use before to change their order');
        const list = greetings(d);
        const i = greetingIndex(rel);
        if (i >= list.length) throw new ToolError(`no such file: ${rel}`);
        const [item] = list.splice(i, 1);
        const j = before ? greetingIndex(before) : list.length + 1;
        list.splice(j > i ? j - 1 : j, 0, item);
        await patch({ first_messages: list });
        return 'Reordered the greetings; their numbers changed with it';
      }
      if (head === 'regex') {
        const list = clone((ext.regex_scripts ?? []) as RegexScript[]);
        const stems = regexStems(list);
        const at = stems.findIndex(s => `regex/${s}.txt` === rel);
        if (at < 0) throw new ToolError(`no such file: ${rel}`);
        const [item] = list.splice(at, 1);
        stems.splice(at, 1);
        if (to) {
          const m = to.match(/^regex\/([^/]+)\.txt$/);
          if (!m) throw new ToolError("a regex's path is regex/<name>.txt");
          if (stems.includes(m[1])) throw new ToolError(`${to} already exists`);
          item.scriptName = m[1];
        }
        const j = before ? stems.findIndex(s => `regex/${s}.txt` === before) : -1;
        if (before && j < 0) throw new ToolError(`no such file: ${before}`);
        list.splice(j >= 0 ? j : to ? at : list.length, 0, item);
        await writeExtension('regex_scripts', list);
        return to ? `Renamed to ${to}` : 'Reordered';
      }
      if (head === 'scripts') {
        const th = readTH(d);
        const places = scriptPlaces(th.scripts);
        const from = places.find(p => p.rel === rel);
        if (!from) throw new ToolError(`no such file: ${rel}`);
        const target = to ?? rel;
        const m = target.match(/^scripts\/(?:([^/]+)\/)?([^/]+)\.js$/);
        if (!m) throw new ToolError("a script's path is scripts/<name>.js or scripts/<folder>/<name>.js");
        if (to && to !== rel && places.some(p => p.rel === to)) throw new ToolError(`${to} already exists`);
        const anchor = before ? places.find(p => p.rel === before) : undefined;
        if (before && !anchor) throw new ToolError(`no such file: ${before}`);
        const fromAt = from.list.indexOf(from.item);
        from.list.splice(fromAt, 1);
        if (to) from.item.name = m[2];
        let list = th.scripts;
        if (m[1]) {
          let folder = th.scripts.find((t): t is F.ScriptFolder => t.type === 'folder' && F.fileStem(t.name) === m[1]);
          if (!folder) th.scripts.push(folder = { type: 'folder', enabled: true, name: m[1], id: F.uuid(), icon: 'fa-solid fa-folder', scripts: [] });
          list = folder.scripts;
        }
        if (anchor && anchor.list !== list) throw new ToolError('before must be in the same folder as the target');
        const j = anchor ? list.indexOf(anchor.item) : to && list === from.list ? fromAt : list.length;
        list.splice(j, 0, from.item);
        if (from.folder && !from.folder.scripts.length) th.scripts.splice(th.scripts.indexOf(from.folder), 1);
        await writeExtension('tavern_helper', th);
        return to ? `Moved to ${to}` : 'Reordered';
      }
      throw new ToolError('only greetings, regexes and scripts can be moved');
    },
  };
  return container;
}

// ---- world books -------------------------------------------------------------------------------

async function loadBook(name: string): Promise<WorldBook | null> {
  if (!ctx().worldNames.includes(name)) return null;
  const book = await ctx().loadWorldInfo(name);
  return book ? clone(book) : null;
}

/** An entry's file: <folder>/<name>.txt, the folder from mytavern.folder (core/worldinfo/folders.ts). */
interface EntryPlace { rel: string; folder: string; entry: WorldEntry }

/** Entries in the book's display order with their paths; repeated names in one folder get `~uid`. */
function entryPlaces(book: WorldBook): EntryPlace[] {
  const entries = treeOrder(Object.values(book.entries ?? {}) as WorldEntry[]);
  const byFolder = new Map<string, WorldEntry[]>();
  for (const e of entries) {
    const f = folderOf(e);
    if (!byFolder.has(f)) byFolder.set(f, []);
    byFolder.get(f)!.push(e);
  }
  const rels = new Map<WorldEntry, string>();
  for (const [folder, list] of byFolder) {
    // the title is the file name and its extension the type; a repeated name gets ~uid before the extension
    const names = list.map(e => entryFileName(F.fileStem(e.comment)));
    const count = new Map<string, number>();
    for (const n of names) count.set(n, (count.get(n) ?? 0) + 1);
    names.forEach((n, i) => rels.set(list[i], `${folder ? `${folder}/` : ''}${count.get(n)! > 1 ? n.replace(/(\.[^.]+)$/, `~${list[i].uid}$1`) : n}`));
  }
  return entries.map(entry => ({ rel: rels.get(entry)!, folder: folderOf(entry), entry }));
}

const ENTRY_PATH = `an entry's path is worldbooks/<book>/[<folder>/…/]<name>.<type>, the type one of ${ENTRY_TYPES.map(t => `.${t}`).join(', ')}`;
/** An entry file's folder and title (".txt" is left off the title; other extensions stay, as the type). */
function entryPath(rel: string): { folder: string; name: string } {
  const parts = splitPath(rel);
  const file = parts.pop() ?? '';
  const ext = extensionOf(file);
  if (!ext || file.length <= ext.length + 1) throw new ToolError(ENTRY_PATH);
  return { folder: parts.join('/'), name: entryTitle(file) };
}

function worldContainer(name: string): Container {
  const save = async (book: WorldBook, entries: WorldEntry[]) => {
    await ctx().saveWorldInfo(name, { ...book, entries: Object.fromEntries(entries.map(e => [String(e.uid), e])) });
  };
  const must = async () => {
    const book = await loadBook(name);
    if (!book) throw new ToolError(`worldbook ${name} does not exist`);
    return book;
  };
  /** The book's entries with `text` at `rel`: in place of the entry there, or a new one at the end of its folder. */
  const put = (book: WorldBook, rel: string, text: string): WorldEntry[] => {
    const { folder, name: stem } = entryPath(rel);
    const places = entryPlaces(book);
    const found = places.find(p => p.rel === rel);
    const entries = places.map(p => p.entry);
    if (found) {
      const prev = found.entry;
      const image = (prev.mytavern as { image?: string } | undefined)?.image;
      entries[entries.indexOf(prev)] = F.entryFromText(prev.comment, text, { uid: prev.uid, displayIndex: prev.displayIndex, folder: found.folder, image });
    } else {
      if (places.some(p => p.rel.startsWith(`${rel}/`))) throw new ToolError(`${rel} is a folder`);
      const uid = entries.reduce((m, e) => Math.max(m, e.uid), -1) + 1;
      entries.splice(folderEnd(entries, folder), 0, F.entryFromText(stem, text, { uid, folder }));
      entries.forEach((e, i) => (e.displayIndex = i));
    }
    return entries;
  };
  const container: Container = {
    scope: 'worldbooks',
    name,
    async files() {
      const book = await loadBook(name);
      if (!book) return [];
      return entryPlaces(book).map(({ rel, entry }) => {
        const picture = isImageType(entryType(entry.comment)) ? entryImage(entry) : null;
        const image = isImageType(entryType(entry.comment)) ? [picture ? `image ${Math.round((picture.length * 0.75) / 1024)} KB` : 'image (no picture)'] : [];
        return { rel, text: F.entryText(entry), kind: 'entry' as const, raw: entry, flags: [...image, ...F.entryFlags(entry)], size: (entry.content ?? '').length };
      });
    },
    async write(rel, text) {
      const book = (await loadBook(name)) ?? { entries: {} };
      const entries = put(book, rel, text);
      const created = !ctx().worldNames.includes(name);
      await save(book, entries);
      return { rel, note: created ? `Created the worldbook worldbooks/${name}/` : undefined };
    },
    async writeMany(items) {
      const book = (await loadBook(name)) ?? { entries: {} };
      const created = !ctx().worldNames.includes(name);
      const out: Array<{ rel: string; note?: string; error?: string }> = [];
      let entries: WorldEntry[] | null = null;
      for (const { rel, text } of items) {
        try {
          entries = put(book, rel, text);
          book.entries = Object.fromEntries(entries.map(e => [String(e.uid), e]));
          out.push({ rel });
        } catch (err) {
          out.push({ rel, error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (entries) {
        await save(book, entries);
        const first = out.find(o => !o.error);
        if (created && first) first.note = `Created the worldbook worldbooks/${name}/`;
      }
      return out;
    },
    async addImage(rel, url) {
      const { folder, name: title } = entryPath(rel);
      if (!isImageType(entryType(title))) throw new ToolError(`a picture goes to a path ending in ${IMAGE_TYPES.map(t => `.${t}`).join(', ')}`);
      const book = (await loadBook(name)) ?? { entries: {} };
      const places = entryPlaces(book);
      if (places.some(p => p.rel === rel)) throw new ToolError(`${rel} already exists`);
      const entries = places.map(p => p.entry);
      const uid = entries.reduce((m, e) => Math.max(m, e.uid), -1) + 1;
      entries.splice(folderEnd(entries, folder), 0, F.entryFromText(title, '', { uid, folder, image: url }));
      entries.forEach((e, i) => (e.displayIndex = i));
      await save(book, entries);
      return rel;
    },
    async remove(rel) {
      const book = await must();
      const places = entryPlaces(book);
      const found = places.find(p => p.rel === rel);
      if (!found) throw new ToolError(`no such file: ${rel}`);
      await save(book, places.filter(p => p !== found).map(p => p.entry));
    },
    /** `rel` may be a folder: it moves (or is renamed) with everything in it. */
    async move(rel, to, before) {
      const book = await must();
      const places = entryPlaces(book);
      const file = places.find(p => p.rel === rel);
      const dir = file ? '' : normalizeFolder(rel);
      const moving = file ? [file] : places.filter(p => dir && isWithin(p.folder, dir));
      if (!moving.length) throw new ToolError(`no such file or folder: ${rel}`);
      const rest = places.filter(p => !moving.includes(p));
      // the new paths
      let target: string, next: string, rels: string[];
      if (file) {
        const path = to ? entryPath(to) : { folder: file.folder, name: file.entry.comment };
        [target, next] = [path.folder, path.name];
        rels = [to ? `${target ? `${target}/` : ''}${entryFileName(next)}` : rel];
      } else {
        const path = to ? normalizeFolder(to) : dir;
        if (!path) throw new ToolError('a folder cannot become the book itself: give to a folder path');
        if (isWithin(path, dir) && path !== dir) throw new ToolError(`${rel} cannot move into itself`);
        [target, next] = [parentFolder(path), folderName(path)];
        rels = moving.map(p => `${path}${p.rel.slice(dir.length)}`);
      }
      const clash = rels.find(r => rest.some(p => p.rel === r || p.rel.startsWith(`${r}/`)));
      if (clash) throw new ToolError(`${clash} already exists`);
      // in front of `before` (a file or folder in the target folder), where it was when only the name
      // changes, or else at the end of the target folder
      let anchor: TreeItem | 'stay' | null = null;
      if (before) {
        const anchorFile = rest.find(p => p.rel === before);
        const anchorDir = anchorFile ? '' : normalizeFolder(before);
        if (!anchorFile && !rest.some(p => anchorDir && isWithin(p.folder, anchorDir))) throw new ToolError(`no such file or folder: ${before}`);
        if ((anchorFile ? anchorFile.folder : parentFolder(anchorDir)) !== target) throw new ToolError('before must be in the folder the file or folder moves to');
        anchor = anchorFile ? { uid: anchorFile.entry.uid } : { folder: anchorDir };
      } else if (to && (file ? file.folder : parentFolder(dir)) === target) anchor = 'stay';
      const entries = relocate(places.map(p => p.entry), file ? { uid: file.entry.uid } : { folder: dir }, target, anchor, file ? undefined : next);
      if (file && to) entries.find(e => e.uid === file.entry.uid)!.comment = next;
      await save(book, entries);
      if (!to) return 'Reordered the list (the order entries are inserted in is still position.order)';
      return file ? `Moved to ${rels[0]}` : `Moved the folder with its ${moving.length} entries to ${target ? `${target}/` : ''}${next}/`;
    },
  };
  return container;
}

// ---- presets -----------------------------------------------------------------------------------

type PresetData = { prompts: PresetPrompt[]; prompt_order: Array<{ character_id: number; order: Array<{ identifier: string; enabled: boolean }> }>; [key: string]: unknown };

async function loadPreset(name: string): Promise<PresetData | null> {
  const pm = ctx().getPresetManager('openai');
  if (!pm.getAllPresets().includes(name)) return null;
  const data = await pm.getPresetSettings(name);
  if (!data) return null;
  const copy = clone(data) as PresetData;
  copy.prompts ??= [];
  copy.prompt_order ??= [];
  return copy;
}
function orderOf(p: PresetData) {
  let o = p.prompt_order.find(x => Number(x.character_id) === 100001) ?? p.prompt_order.find(x => Number(x.character_id) === 100000) ?? p.prompt_order[0];
  if (!o) p.prompt_order.push(o = { character_id: 100001, order: [] });
  return o.order;
}
function promptItems(p: PresetData) {
  const items = orderOf(p).map(o => ({ order: o, prompt: p.prompts.find(x => x.identifier === o.identifier) })).filter(x => x.prompt) as Array<{ order: { identifier: string; enabled: boolean }; prompt: PresetPrompt }>;
  const stems = F.uniqueStems(items, x => x.prompt.name || x.prompt.identifier, x => x.prompt.identifier.slice(0, 8));
  return items.map((x, i) => ({ ...x, rel: `${stems[i]}.txt` }));
}

/** The parameters parameters.yaml shows and takes, by the preset's own field names. */
const PARAMS: Record<string, 'number' | 'boolean' | 'effort'> = {
  temperature: 'number', top_p: 'number', top_k: 'number', frequency_penalty: 'number', presence_penalty: 'number',
  openai_max_context: 'number', openai_max_tokens: 'number', stream_openai: 'boolean', reasoning_effort: 'effort',
  show_thoughts: 'boolean', squash_system_messages: 'boolean', names_behavior: 'number', seed: 'number',
};
const EFFORTS = ['auto', 'min', 'low', 'medium', 'high', 'max'];
const PARAMS_FILE = 'parameters.yaml';
const COPY_KEY = 'copy_from';

function paramsText(p: PresetData): string {
  const shown: Record<string, unknown> = {};
  for (const k of Object.keys(PARAMS)) if (p[k] !== undefined) shown[k] = p[k];
  return `# the preset's request parameters; what each one does: the docs page on preset parameters\n${F.dumpYaml(shown)}`;
}

/** The parameters of parameters.yaml's text, checked; copy_from names the preset a new one copies. */
function parseParams(text: string): { params: Record<string, unknown>; copyFrom?: string } {
  let data: unknown;
  try {
    data = YAML.parse(text) ?? {};
  } catch (err) {
    throw new ToolError(`parameters.yaml is not valid YAML: ${(err as Error).message}`);
  }
  if (typeof data !== 'object' || Array.isArray(data)) throw new ToolError('parameters.yaml must be YAML `key: value` pairs');
  const params: Record<string, unknown> = {};
  let copyFrom: string | undefined;
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (k === COPY_KEY) { copyFrom = String(v ?? '').trim() || undefined; continue; }
    const type = PARAMS[k];
    if (!type) throw new ToolError(`unknown parameter \`${k}\`; valid: ${Object.keys(PARAMS).join(', ')}, ${COPY_KEY} (only when creating a preset)`);
    if (type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) throw new ToolError(`${k} must be a number`);
    if (type === 'boolean' && typeof v !== 'boolean') throw new ToolError(`${k} must be true or false`);
    if (type === 'effort' && !EFFORTS.includes(String(v))) throw new ToolError(`${k} must be one of: ${EFFORTS.join(', ')}`);
    params[k] = v;
  }
  return { params, copyFrom };
}

/** A preset with only the usual markers, for parameters.yaml written to a preset that does not exist. */
function emptyPreset(): PresetData {
  const marker = (identifier: string, name: string): PresetPrompt => ({ identifier, name, system_prompt: true, marker: true } as PresetPrompt);
  const prompts: PresetPrompt[] = [
    { identifier: 'main', name: 'Main Prompt', role: 'system', content: '', system_prompt: true } as PresetPrompt,
    marker('worldInfoBefore', 'World Info (before)'), marker('personaDescription', 'Persona Description'),
    marker('charDescription', 'Char Description'), marker('charPersonality', 'Char Personality'), marker('scenario', 'Scenario'),
    marker('worldInfoAfter', 'World Info (after)'), marker('dialogueExamples', 'Chat Examples'), marker('chatHistory', 'Chat History'),
  ];
  return {
    temperature: 1, top_p: 1, openai_max_context: 128000, openai_max_tokens: 4000, stream_openai: true,
    prompts, prompt_order: [{ character_id: 100001, order: prompts.map(x => ({ identifier: x.identifier, enabled: true })) }],
  };
}

function presetContainer(name: string): Container {
  const nameOf = (rel: string) => {
    const m = rel.match(/^([^/]+)\.txt$/);
    if (!m) throw new ToolError("a prompt's path is presets/<preset>/<prompt>.txt");
    return m[1];
  };
  const must = async () => {
    const p = await loadPreset(name);
    if (!p) throw new ToolError(`preset ${name} does not exist; to create it, write presets/${name}/parameters.yaml (${COPY_KEY}: <an existing preset> copies one)`);
    return p;
  };
  const save = (p: PresetData) => ctx().getPresetManager('openai').savePreset(name, p);
  return {
    scope: 'presets',
    name,
    async files() {
      const p = await loadPreset(name);
      if (!p) return [];
      const params = paramsText(p);
      return [{ rel: PARAMS_FILE, text: params, kind: 'params' as const, flags: [], size: params.length }, ...promptItems(p).map(x => ({
        rel: x.rel, text: F.promptText(x.prompt, x.order.enabled !== false), kind: 'prompt' as const, raw: x.prompt, size: (x.prompt.content ?? '').length,
        flags: [...(x.order.enabled === false ? ['disabled'] : []), ...(x.prompt.marker ? ['marker'] : []), ...(Number(x.prompt.injection_position) === 1 ? [`in_chat depth ${x.prompt.injection_depth ?? 4}`] : [])],
      }))];
    },
    async write(rel, text) {
      if (rel === PARAMS_FILE) {
        const { params, copyFrom } = parseParams(text);
        const existing = await loadPreset(name);
        if (existing) {
          await save({ ...existing, ...params });
          return { rel, note: copyFrom ? `${COPY_KEY} only applies when creating a preset; ignored` : undefined };
        }
        let base = emptyPreset();
        if (copyFrom) {
          const source = await loadPreset(copyFrom);
          if (!source) throw new ToolError(`the ${COPY_KEY} preset ${copyFrom} does not exist`);
          base = source;
        }
        await save({ ...base, ...params });
        return { rel, note: `Created the preset ${name}${copyFrom ? ` (a copy of ${copyFrom})` : ''}` };
      }
      const p = await must();
      const items = promptItems(p);
      const found = items.find(x => x.rel === rel);
      const { prompt, enabled } = F.promptFromText(found ? found.prompt.name || nameOf(rel) : nameOf(rel), text, found?.prompt);
      if (found) {
        p.prompts[p.prompts.indexOf(found.prompt)] = prompt;
        found.order.enabled = enabled;
      } else {
        p.prompts.push(prompt);
        orderOf(p).push({ identifier: prompt.identifier, enabled });
      }
      await save(p);
      return { rel };
    },
    async remove(rel) {
      if (rel === PARAMS_FILE) throw new ToolError('parameters.yaml cannot be deleted');
      const p = await must();
      const found = promptItems(p).find(x => x.rel === rel);
      if (!found) throw new ToolError(`no such file: ${rel}`);
      if (found.prompt.marker) throw new ToolError('a marker cannot be deleted; set enabled: false instead');
      const order = orderOf(p);
      order.splice(order.indexOf(found.order), 1);
      p.prompts.splice(p.prompts.indexOf(found.prompt), 1);
      await save(p);
    },
    async move(rel, to, before) {
      if (rel === PARAMS_FILE) throw new ToolError('parameters.yaml cannot be moved or renamed');
      const p = await must();
      const items = promptItems(p);
      const found = items.find(x => x.rel === rel);
      if (!found) throw new ToolError(`no such file: ${rel}`);
      if (to) {
        const next = nameOf(to);
        if (items.some(x => x !== found && x.rel === to)) throw new ToolError(`${to} already exists`);
        found.prompt.name = next;
      }
      if (before || !to) {
        const anchor = before ? items.find(x => x.rel === before) : undefined;
        if (before && !anchor) throw new ToolError(`no such file: ${before}`);
        const order = orderOf(p);
        order.splice(order.indexOf(found.order), 1);
        order.splice(anchor ? order.indexOf(anchor.order) : order.length, 0, found.order);
      }
      await save(p);
      return to ? `Renamed to ${to}` : 'Reordered';
    },
  };
}

// ---- the workspace -----------------------------------------------------------------------------

/** texts up to this size come with the listing (for search); larger ones are read one at a time */
const WORKSPACE_TEXT_MAX = 200_000;

function workspaceApi() {
  const w = ctx().workspace;
  if (!w) throw new ToolError('this version of myTavern has no workspace');
  return w;
}

async function workspaceRec(path: string, size: number): Promise<FileRec> {
  try {
    const text = (await workspaceApi().read(path)) ?? '';
    return { rel: path, text, kind: 'text', flags: [], size: text.length };
  } catch {
    return { rel: path, text: '', kind: 'text', flags: [`binary, ${size} bytes`], size, readonly: true };
  }
}

/** folders a listing of the whole workspace leaves out: the working copies (thousands of files) and Lyra's bookkeeping */
const HIDDEN = [TREE_DIR, STATE_DIR];
const parentOf = (rel: string) => rel.split('/').slice(0, -1).join('/');

export async function loadManifest(): Promise<Manifest> {
  try {
    const data = JSON.parse((await workspaceApi().read(MANIFEST_PATH)) || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Manifest : {};
  } catch {
    return {};
  }
}
export const saveManifest = (m: Manifest): Promise<void> => workspaceApi().write(MANIFEST_PATH, JSON.stringify(m));

/**
 * The workspace; `rel` is the path asked for. Under tree/ (the working copies) files are listed by name
 * and size only, the folder asked for at a time: their texts are read one by one (Read) or in a
 * shell command.
 */
function workspaceContainer(rel = ''): Container {
  const inCopies = within(rel, TREE_DIR) || within(rel, STATE_DIR);
  return {
    scope: WORKSPACE,
    name: '',
    async files() {
      if (inCopies) {
        let { files } = await workspaceApi().list({ dir: rel });
        // `rel` may be a file: it is found among the files of its folder
        if (!files.length && rel.includes('/')) ({ files } = await workspaceApi().list({ dir: parentOf(rel) }));
        return files.map(f => ({ rel: f.path, text: '', kind: 'text' as Kind, flags: [], size: f.size }));
      }
      const { files } = await workspaceApi().list({ skip: HIDDEN });
      return Promise.all(files.map(f => (f.size <= WORKSPACE_TEXT_MAX
        ? workspaceRec(f.path, f.size)
        : { rel: f.path, text: '', kind: 'text' as Kind, flags: [`${f.size} bytes`], size: f.size, lazy: true })));
    },
    async footer() {
      const counts = new Map<string, number>();
      for (const copy of Object.keys(await loadManifest())) {
        const dir = copy.split('/').slice(0, 3).join('/');
        counts.set(dir, (counts.get(dir) ?? 0) + 1);
      }
      return [...counts].map(([dir, n]) => `${dir}/ ${n} files (a working copy made by Export; list it with Glob ${WORKSPACE}/${dir}/**)`);
    },
    async read(path) {
      try {
        const text = await workspaceApi().read(path);
        return text === null ? null : { rel: path, text, kind: 'text' as Kind, flags: [], size: text.length };
      } catch {
        // a binary file, or a directory
        const dir = parentOf(path);
        const f = (await workspaceApi().list(dir ? { dir } : { skip: HIDDEN })).files.find(x => x.path === path);
        return f ? workspaceRec(f.path, f.size) : null;
      }
    },
    async write(rel, text) {
      await workspaceApi().write(rel, text);
      return { rel };
    },
    async remove(rel) {
      if (!(await workspaceApi().remove(rel))) throw new ToolError(`no such file: ${WORKSPACE}/${rel}`);
    },
    async move(rel, to) {
      if (!to) throw new ToolError('workspace files have no order: give Move a destination');
      const parts = splitPath(to);
      const target = (parts[0] === WORKSPACE ? parts.slice(1) : parts).join('/');
      await workspaceApi().move(rel, target);
      return `Renamed to ${WORKSPACE}/${target}`;
    },
  };
}

// ---- chats -------------------------------------------------------------------------------------

const enc = encodeURIComponent;
const VARIABLES_SUFFIX = '.variables.yaml';
/** a message's text in a chat file is cut to this */
const MESSAGE_MAX = 20_000;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new ToolError(`reading ${url} failed: ${res.status}`);
  return res.json() as Promise<T>;
}

interface ChatData { header?: { chat_metadata?: { variables?: unknown } }; messages: ChatMessage[] }

/** A chat as text: each message under a "----- #n name (role) -----" line. */
function chatText(messages: ChatMessage[]): string {
  return messages.map((m, i) => {
    const who = m.is_user ? 'user' : m.is_system ? 'system' : 'AI';
    const tools = (m.extra as any)?.tool_invocations as Array<{ name: string }> | undefined;
    const swipes = Array.isArray(m.swipes) && m.swipes.length > 1 ? `, swipe ${(m.swipe_id ?? 0) + 1} of ${m.swipes.length}` : '';
    const called = tools?.length ? `, called ${tools.map(t => t.name).join(', ')}` : '';
    const text = String(m.mes ?? '');
    const body = text.length > MESSAGE_MAX ? `${text.slice(0, MESSAGE_MAX)}\n… (${text.length} characters; the rest is not shown)` : text;
    return `----- #${i} ${m.name} (${who}${swipes}${called}) -----\n${body}`;
  }).join('\n');
}

/** The chat's variables and the message variables of its latest message that has any. */
function chatVariables(data: ChatData): string {
  const msgs = data.messages ?? [];
  let at = -1;
  for (let i = msgs.length - 1; i >= 0 && at < 0; i--) if (Object.keys(getMessageVariables(msgs[i]) ?? {}).length) at = i;
  const vars: Record<string, unknown> = { chat: data.header?.chat_metadata?.variables ?? {} };
  if (at >= 0) vars[`message #${at}`] = getMessageVariables(msgs[at]);
  return F.dumpYaml(vars);
}

/**
 * chats/<character>/: the character's saved chats, read-only. Each chat is <chat>.txt (its messages) and
 * <chat>.variables.yaml (the chat's variables and those of its latest message that has any). Their texts
 * are fetched when read or searched; reading them is reading the character, which the user is asked for.
 */
function chatContainer(ref: CardRef): Container {
  const readOnly = (): never => { throw new ToolError(`${CHATS}/ is read-only: chats change in the chat itself`); };
  const summaries = async (): Promise<ChatSummary[]> => {
    await getJson(`/api/characters/${enc(ref.avatar)}`);
    return (await getJson<ChatSummary[]>(`/api/characters/${enc(ref.avatar)}/chats`)).sort((x, y) => y.lastDate - x.lastDate);
  };
  const stemOf = (rel: string) => (rel.endsWith(VARIABLES_SUFFIX) ? rel.slice(0, -VARIABLES_SUFFIX.length) : rel.replace(/\.txt$/, ''));
  return {
    scope: CHATS,
    name: ref.stem,
    async files() {
      return (await summaries()).flatMap(c => {
        const stem = c.file;
        const when = new Date(c.lastDate).toLocaleString();
        return [
          { rel: `${stem}.txt`, text: '', kind: 'text' as Kind, flags: [`${c.messageCount} messages, last ${when}`], size: c.size, readonly: true, lazy: true },
          { rel: `${stem}${VARIABLES_SUFFIX}`, text: '', kind: 'text' as Kind, flags: [], size: 0, readonly: true, lazy: true },
        ];
      });
    },
    async read(rel) {
      if (!rel.endsWith('.txt') && !rel.endsWith(VARIABLES_SUFFIX)) return null;
      // chat names come without .jsonl, as the server lists them
      const file = stemOf(rel);
      if (!(await summaries()).some(c => c.file === file)) return null;
      const data = await getJson<ChatData>(`/api/chats/${enc(ref.avatar)}/${enc(file)}`);
      const text = rel.endsWith(VARIABLES_SUFFIX) ? chatVariables(data) : chatText(data.messages ?? []);
      return { rel, text, kind: 'text' as Kind, flags: [], size: text.length, readonly: true };
    },
    write: readOnly,
    remove: readOnly,
    move: readOnly,
  };
}

// ---- resolving paths ---------------------------------------------------------------------------

export interface Resolved {
  container?: Container;
  /** path of the container, e.g. characters/Lyra */
  base: string;
  rel: string;
}

export function resolve(path: string): Resolved {
  const parts = splitPath(path);
  if (!parts.length) return { base: '', rel: '' };
  const [root, name, ...rest] = parts;
  if (!(ROOTS as readonly string[]).includes(root)) throw new ToolError(`a path starts with ${ROOTS.map(x => `${x}/`).join(', ')}`);
  if (root === WORKSPACE) return { container: workspaceContainer(parts.slice(1).join('/')), base: WORKSPACE, rel: parts.slice(1).join('/') };
  if (!name) return { base: root, rel: '' };
  const base = `${root}/${name}`;
  const rel = rest.join('/');
  if (root === 'characters' || root === CHATS) {
    const ref = findCard(name);
    const make = root === CHATS ? chatContainer : cardContainer;
    return { container: ref ? make(ref) : undefined, base: ref ? `${root}/${ref.stem}` : base, rel };
  }
  if (root === 'worldbooks') return { container: worldContainer(name), base, rel };
  return { container: presetContainer(name), base, rel };
}

/** Text of a file, or null when it does not exist; throws for directories. */
export async function current(path: string): Promise<{ text: string; file: FileRec; base: string } | null> {
  const r = resolve(path);
  if (!r.container || !r.rel) return null;
  const one = await r.container.read?.(r.rel);
  if (one) return { text: one.text, file: one, base: r.base };
  const files = await r.container.files();
  // a lazy file's listing has no text: only its container's read gives it
  const file = files.find(f => f.rel === r.rel && !f.lazy);
  if (file) return { text: file.text, file, base: r.base };
  if (files.some(f => f.rel.startsWith(`${r.rel}/`))) throw new ToolError(`${path} is a directory: list it with Glob`);
  return null;
}

/** New character from characters/<name>/character.yaml. */
export async function createCard(stem: string, text: string): Promise<string> {
  const info = F.cardInfoFromText(text);
  const name = info.name || stem;
  if (cardRefs().some(r => r.name === name)) throw new ToolError(`a character card named ${name} already exists`);
  if (info.worldbook && !ctx().worldNames.includes(info.worldbook)) await ctx().saveWorldInfo(info.worldbook, { entries: {} });
  const ok = await g.createCharacter(name, { creator: info.creator ?? '', version: info.version ?? '', worldbook: info.worldbook || null });
  if (!ok) throw new ToolError(`creating the character card ${name} failed`);
  const ref = cardRefs().find(r => r.name === name);
  if (!ref) throw new ToolError(`created the character card ${name} but cannot find it`);
  return `characters/${ref.stem}`;
}

/** Every character card, book and preset under `root` (character cards, worldbooks or presets), or the workspace. */
export function containersOf(root: string): Container[] {
  if (root === 'characters') return cardRefs().map(cardContainer);
  if (root === CHATS) return cardRefs().map(chatContainer);
  if (root === 'worldbooks') return [...ctx().worldNames].map(worldContainer);
  if (root === WORKSPACE) return ctx().workspace ? [workspaceContainer()] : [];
  return ctx().getPresetManager('openai').getAllPresets().map(presetContainer);
}

export async function rootListing(): Promise<string> {
  const pm = ctx().getPresetManager('openai');
  const files = await ctx().workspace?.list({ skip: HIDDEN }).then(w => w.files.length).catch(() => null);
  return [
    `characters/ ${cardRefs().length} character cards`, `worldbooks/ ${ctx().worldNames.length} books`, `presets/ ${pm.getAllPresets().length} presets`,
    `chats/ the saved chats of each character (read-only)`,
    ...(files == null ? [] : [`workspace/ ${files} files (your own scripts and notes; shell commands start here)`]),
  ].join('\n');
}

export async function collectionListing(root: string): Promise<string[]> {
  if (root === 'characters' || root === CHATS) {
    const open = openAvatar();
    return cardRefs().map(r => `${r.stem}/${r.name !== r.stem ? ` (shown as ${r.name})` : ''}${r.avatar === open ? ' ← this chat' : ''}`);
  }
  if (root === 'worldbooks') {
    const open = openAvatar();
    const bound = open ? ((ctx().characters.find(c => c.avatar === open)?.data?.extensions as any)?.world as string | undefined) : undefined;
    return [...ctx().worldNames].map(n => `${n}/${n === bound ? " ← the worldbook of this chat's character card" : ''}`);
  }
  const pm = ctx().getPresetManager('openai');
  const selected = pm.getSelectedPresetName();
  return pm.getAllPresets().map(n => `${n}/${n === selected ? ' ← in use' : ''}`);
}

export { bodySize };
