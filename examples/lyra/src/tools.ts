/** Lyra's tools: the file tools on the store (Read, Write, Edit, Delete, Move, Glob, Grep, Export, Import) and the task list. */
import { ctx, g } from './env';
import * as F from './format';
import type { WorldEntry } from '@core/st/types';
import { entryImage } from '@core/worldinfo/file-types';
import { checkFile, syntaxError, type Issue } from './checks';
import { baseOf, CHATS, collectionListing, containersOf, current, createCard, isContainerBase, loadManifest, openAvatar, openCardScripts, resolve, rootListing, ROOTS, saveManifest, splitPath, ToolError, WORKSPACE, type Container, type FileRec } from './store';
import { SLASH_TOOLS } from './slash';
import { SHELL_TOOLS } from './shell';
import { EVAL_TOOLS } from './eval';
import { AGENT_TOOLS } from './agent';
import { WEB_TOOLS } from './web';
import { numbered, OUTPUT_LIMIT, listing, readLines, spill } from './limits';
import { finder, matchLines, MAX_CONTEXT, type Finder } from './find';
import { assignCopyPaths, copyPathOf, hashText, MANIFEST_PATH, planImport, pool, STATE_DIR, TREE_DIR, within, type CopyFile, type ImportStep } from './copies';

import { seen } from './reads';
import { remember } from './history';
/** A script of the open character changed: restart the scripts after this reply, not while a tool runs. */
let reloadPending = false;

const keyOf = (base: string, rel: string) => `${base}/${rel}`;

const missing = (base: string) => `${base} does not exist${base.startsWith('characters/') ? ` (to create a character card, write ${base}/character.yaml)` : ''}`;

function requireFile(r: ReturnType<typeof resolve>, path: string): void {
  if (!r.base || !isContainerBase(r.base)) throw new ToolError('the path must name a file, such as characters/<name>/description.txt');
  if (!r.container) throw new ToolError(missing(r.base));
  if (!r.rel) throw new ToolError(`${path} is a directory: list it with Glob`);
}

const isOpenCardScript = (base: string, rel: string) => {
  const open = openAvatar();
  return !!open && base === `characters/${open.replace(/\.png$/i, '')}` && rel.startsWith('scripts/');
};

/**
 * A glob as a regular expression over whole paths: * and ? stay within a path segment, ** crosses them
 * (a/**\/b matches a/b too), {x,y} is either, [abc] a character class.
 */
export function globRegExp(glob: string, flags = ''): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{' && glob.indexOf('}', i) > i) {
      const end = glob.indexOf('}', i);
      re += `(?:${glob.slice(i + 1, end).split(',').map(p => globRegExp(p).source.slice(1, -1)).join('|')})`;
      i = end;
    } else if (c === '[' && glob.indexOf(']', i + 1) > i) {
      const end = glob.indexOf(']', i + 1);
      re += glob.slice(i, end + 1).replace(/^\[!/, '[^');
      i = end;
    } else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, flags);
}
const WILD = /[*?[{]/;

/** One directory of the file tree, as a tree with each file's state and size. */
async function listDir(path: string): Promise<string> {
  const r = resolve(path);
  if (!r.base) return rootListing();
  if (!isContainerBase(r.base)) {
    const lines = await collectionListing(r.base);
    return lines.length ? `${r.base}/\n${lines.join('\n')}` : `${r.base}/ has nothing`;
  }
  if (!r.container) throw new ToolError(missing(r.base));
  const all = await r.container.files();
  if (!all.length && r.container.scope !== 'characters' && r.container.scope !== CHATS && r.container.scope !== WORKSPACE) {
    const exists = r.container.scope === 'worldbooks' ? ctx().worldNames.includes(r.container.name) : ctx().getPresetManager('openai').getAllPresets().includes(r.container.name);
    if (!exists) throw new ToolError(`${r.base} does not exist`);
  }
  const prefix = r.rel ? `${r.rel}/` : '';
  if (r.rel && !all.some(f => f.rel.startsWith(prefix))) {
    throw new ToolError(all.some(f => f.rel === r.rel) ? `${path} is a file: read it with Read` : `no such directory: ${path}`);
  }
  const inDir = all.filter(f => f.rel.startsWith(prefix));
  const unit = r.container.scope === 'worldbooks' ? 'entries' : 'files';
  const lines = [`${r.base}/${prefix} ${inDir.length} ${unit}`, ...listing(inDir, prefix, `${r.base}/${prefix}`)];
  if (!r.rel && r.container.footer) lines.push(...(await r.container.footer()));
  return lines.join('\n');
}

/** The character cards, books, presets or chats a pattern's first two segments can reach. */
function containersFor(parts: string[], wild: number): Container[] {
  if (wild === 0) return ROOTS.filter(root => root !== CHATS).flatMap(root => containersOf(root));
  const root = parts[0];
  if (!(ROOTS as readonly string[]).includes(root)) throw new ToolError(`a path starts with ${ROOTS.map(x => `${x}/`).join(', ')}`);
  if (root === WORKSPACE) {
    const r = resolve(parts.slice(0, wild).join('/'));
    return r.container ? [r.container] : [];
  }
  if (wild === 1) {
    const name = globRegExp(parts[1]);
    return containersOf(root).filter(c => name.test(c.name));
  }
  const r = resolve(parts.slice(0, 2).join('/'));
  if (!r.container) throw new ToolError(missing(r.base));
  return [r.container];
}

async function glob({ pattern, path }: { pattern?: string; path?: string }): Promise<string> {
  const full = splitPath([path, pattern].filter(Boolean).join('/')).join('/');
  if (!full || full === '*' || full === '**') return rootListing();
  const parts = full.split('/');
  const wild = parts.findIndex(p => WILD.test(p));
  // no wildcard: the directory itself
  if (wild < 0) return listDir(full);
  // the character cards, books or presets of a root, by name
  if (wild === 1 && parts.length === 2 && parts[0] !== WORKSPACE) {
    if (!(ROOTS as readonly string[]).includes(parts[0])) throw new ToolError(`a path starts with ${ROOTS.map(x => `${x}/`).join(', ')}`);
    const name = globRegExp(parts[1]);
    const lines = (await collectionListing(parts[0])).filter(l => name.test(l.slice(0, l.indexOf('/'))));
    return lines.length ? `${parts[0]}/\n${lines.join('\n')}` : `Nothing in ${parts[0]}/ matches ${full}`;
  }
  const re = globRegExp(full);
  const out: string[] = [];
  let total = 0;
  for (const c of containersFor(parts, wild)) {
    const base = baseOf(c);
    const matched = (await c.files()).filter(f => re.test(`${base}/${f.rel}`));
    if (!matched.length) continue;
    total += matched.length;
    // the listing starts below the pattern's fixed folders
    const fixed = parts.slice(base.split('/').length, wild).join('/');
    const prefix = fixed && matched.every(f => f.rel.startsWith(`${fixed}/`)) ? `${fixed}/` : '';
    out.push(`${base}/${prefix} ${matched.length} ${matched.length === 1 ? 'match' : 'matches'}`, ...listing(matched, prefix, `${base}/${prefix}`).map(l => `  ${l}`));
  }
  return total ? out.join('\n') : `No files match ${full}`;
}

const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

/** A picture of the workspace as content parts: the model sees the picture itself (web/st/tool-pictures.ts). */
async function readPicture(rel: string, path: string): Promise<Array<Record<string, unknown>>> {
  const read = ctx().workspace?.dataUrl;
  if (!read) throw new ToolError('this version of myTavern cannot show pictures to you');
  const url = await read(rel);
  if (!url) throw new ToolError(`no such file: ${path}`);
  const kb = Math.round((url.length - url.indexOf(',') - 1) * 0.75 / 1024);
  return [{ type: 'text', text: `The picture ${path} (${kb} KB) is attached below.` }, { type: 'image_url', image_url: { url } }];
}

/** Characters char_offset… of `text` (from 0), at most OUTPUT_LIMIT: for a file of few, very long lines. */
function readChars(text: string, charOffset: number, charLimit?: number): string {
  const start = Math.max(0, Math.floor(Number(charOffset)) || 0);
  if (start >= text.length) throw new ToolError(`the file has only ${text.length} characters`);
  const size = Math.min(OUTPUT_LIMIT, Math.max(1, Math.floor(Number(charLimit ?? OUTPUT_LIMIT)) || OUTPUT_LIMIT));
  const end = Math.min(text.length, start + size);
  return `(characters ${start}-${end - 1} of ${text.length})\n${text.slice(start, end)}${end < text.length ? `\n… (continue with char_offset: ${end})` : ''}`;
}

async function readFile({ file_path: path, offset, limit, char_offset, char_limit }: { file_path: string; offset?: number; limit?: number; char_offset?: number; char_limit?: number }): Promise<string | Array<Record<string, unknown>>> {
  const r = resolve(path);
  requireFile(r, path);
  if (r.container?.scope === WORKSPACE && PICTURE.test(r.rel)) return readPicture(r.rel, path);
  const cur = await current(path);
  if (!cur) throw new ToolError(`no such file: ${path}`);
  seen.set(keyOf(r.base, r.rel), cur.text);
  // an image entry: its settings and caption, and the picture itself
  const picture = cur.file.kind === 'entry' ? entryImage(cur.file.raw as WorldEntry) : null;
  if (picture) return [{ type: 'text', text: `${cur.text || '(no caption)'}\n\nThe picture of ${path} is attached below.` }, { type: 'image_url', image_url: { url: picture } }];
  if (!cur.text) return '(empty file)';
  if (char_offset !== undefined || char_limit !== undefined) return readChars(cur.text, char_offset ?? 0, char_limit);
  const ranged = offset !== undefined || limit !== undefined;
  const part = readLines(cur.text, ranged ? offset : undefined, ranged ? limit : undefined);
  if (part === null) throw new ToolError(`the file has only ${cur.text.split('\n').length} lines`);
  return part;
}


/** Files whose changes are kept in the file history: all but Lyra's own bookkeeping. */
const kept = (base: string, rel: string) => !(base === WORKSPACE && within(rel, STATE_DIR));

/**
 * Write `text` to an existing or new file; shared by Write and Edit. The text before is kept in the
 * file history first.
 */
async function save(path: string, text: string, done: string, tool: string): Promise<string> {
  const r = resolve(path);
  if (r.base.startsWith('characters/') && !r.container && r.rel === 'character.yaml') {
    const base = await createCard(r.base.slice('characters/'.length), text);
    const created = await current(`${base}/character.yaml`);
    if (created) seen.set(keyOf(base, 'character.yaml'), created.text);
    return `Created the character card ${base}/`;
  }
  requireFile(r, path);
  const before = await current(path);
  if (before?.file.readonly) throw new ToolError(`${path} is read-only`);
  // an empty file (a new character's description or greeting) has nothing to lose
  if (before?.text) {
    const known = seen.get(keyOf(r.base, r.rel));
    if (known === undefined) throw new ToolError(`read ${path} with Read before changing it — any part of it is enough, such as the lines or characters around the change (after the page reloads, the chat changes or older context is summarized, files read before must be read again)`);
    if (known !== before.text) throw new ToolError(`${path} changed since you last read it: read it again before changing it`);
  }
  const ownScript = isOpenCardScript(r.base, r.rel);
  if (ownScript) {
    const err = await syntaxError(F.splitFile(text).body, true, F.bodyLine(text) + 1);
    if (err) throw new ToolError(`this script is running in this chat; with a syntax error it is not saved: ${err}`);
  }
  if (kept(r.base, r.rel)) await remember([{ path: keyOf(r.base, r.rel), text: before ? before.text : null }], tool);
  const res = await r.container!.write(r.rel, text);
  const after = await current(`${r.base}/${res.rel}`);
  const notes: string[] = [];
  if (res.note) notes.push(res.note);
  if (after) {
    seen.set(keyOf(r.base, res.rel), after.text);
    if (after.text !== text && after.file.kind !== 'params') {
      const body = F.splitFile(after.text);
      notes.push(body.hasMeta && body.body === F.splitFile(text).body
        ? `Settings normalized (defaults left out and the like); the settings block now:\n${after.text.slice(0, after.text.length - body.body.length).trimEnd()}`
        : 'The saved text is not exactly what was written: read it again before changing it');
    }
    const issues = await checkFile({ path: `${r.base}/${res.rel}`, file: after.file });
    for (const i of issues) notes.push(`${i.level}: ${i.message}`);
  }
  if (ownScript) {
    reloadPending = true;
    notes.push('This script is running in this chat: the change takes effect after this reply');
  }
  return [`${done} ${r.base}/${res.rel}`, ...notes].join('\n');
}

async function writeFile({ file_path: path, content, append }: { file_path: string; content: string; append?: boolean }): Promise<string> {
  if (typeof content !== 'string') throw new ToolError('content is missing');
  const exists = await current(path).catch(() => null);
  if (append && exists) return save(path, exists.text + content, `Appended ${content.length} characters to`, 'Write');
  return save(path, content, exists ? 'Replaced' : 'Created', 'Write');
}

async function editFile({ file_path: path, old_string: old, new_string: next, replace_all: all }: { file_path: string; old_string: string; new_string: string; replace_all?: boolean }): Promise<string> {
  const r = resolve(path);
  requireFile(r, path);
  const cur = await current(path);
  if (!cur) throw new ToolError(`no such file: ${path}`);
  if (!old) throw new ToolError('old_string must not be empty');
  if (typeof next !== 'string') throw new ToolError('new_string is missing');
  const count = cur.text.split(old).length - 1;
  if (!count) throw new ToolError('old_string was not found: it must match the file exactly, spaces and line breaks included');
  if (count > 1 && !all) throw new ToolError(`old_string occurs ${count} times: include more surrounding text to make it unique, or set replace_all: true to replace every one`);
  const text = all ? cur.text.split(old).join(next) : cur.text.replace(old, () => next);
  const done = await save(path, text, all && count > 1 ? `Replaced ${count} occurrences in` : 'Edited', 'Edit');
  return `${done}\n${changedPart(text, cur.text.indexOf(old), next.length, count > 1 && !!all)}`;
}

/** lines of context around a change Edit shows, and the longest line shown whole */
const EDIT_CONTEXT = 3, EDIT_LINES = 30, EDIT_LINE_MAX = 300;

/** The text around a change at `at` (`size` characters), numbered as Read numbers it, to check it without reading again. */
function changedPart(text: string, at: number, size: number, more: boolean): string {
  const lines = text.split('\n');
  const first = text.slice(0, at).split('\n').length;
  const last = first + text.slice(at, at + size).split('\n').length - 1;
  const from = Math.max(1, first - EDIT_CONTEXT), to = Math.min(lines.length, last + EDIT_CONTEXT, from + EDIT_LINES - 1);
  const head = more ? 'The first change in place' : 'The change in place';
  // a line too long to show (bundled or minified code): the characters around the change instead
  if (lines.slice(from - 1, to).some(l => l.length > EDIT_LINE_MAX)) {
    const start = Math.max(0, at - 150), end = Math.min(text.length, at + Math.min(size, 1000) + 150);
    return `${head} (characters ${start}-${end - 1}):\n${text.slice(start, end)}`;
  }
  const width = String(to).length;
  const shown = lines.slice(from - 1, to).map((l, i) => numbered(from + i, l, width));
  return `${head} (lines ${from}-${to} of ${lines.length}${to < last ? `; the change goes on to line ${last}` : ''}):\n${shown.join('\n')}`;
}

async function deleteFile({ file_path: path }: { file_path: string }): Promise<string> {
  const r = resolve(path);
  requireFile(r, path);
  const cur = await current(path);
  if (!cur) throw new ToolError(`no such file: ${path}`);
  if (kept(r.base, r.rel)) await remember([{ path: keyOf(r.base, r.rel), text: cur.text }], 'Delete');
  const note = await r.container!.remove(r.rel);
  seen.delete(keyOf(r.base, r.rel));
  if (isOpenCardScript(r.base, r.rel)) reloadPending = true;
  return [`Deleted ${path}`, note].filter(Boolean).join('\n');
}

async function moveFile({ file_path: from, destination: to, before }: { file_path: string; destination?: string; before?: string }): Promise<string> {
  const r = resolve(from);
  requireFile(r, from);
  const rel = (p: string | undefined, label: string) => {
    if (!p) return undefined;
    const x = resolve(p);
    if (x.base !== r.base) throw new ToolError(`${label} must be in the same ${r.container!.scope === WORKSPACE ? 'workspace' : 'character card, worldbook or preset'} as file_path (${r.base})`);
    return x.rel;
  };
  // a picture of the workspace moves into a worldbook as an image entry
  if (r.container!.scope === WORKSPACE && PICTURE.test(r.rel) && to && resolve(to).container?.scope === 'worldbooks') {
    const target = resolve(to);
    const url = await ctx().workspace?.dataUrl?.(r.rel);
    if (!url) throw new ToolError(`no such picture: ${from}`);
    const placed = await target.container!.addImage!(target.rel, url);
    await ctx().workspace!.remove(r.rel);
    return `Moved ${from} into ${target.base}/${placed}, an image entry (its content is the caption: write one with Edit after reading it)`;
  }
  const toRel = rel(to, 'destination'), beforeRel = rel(before, 'before');
  // a worldbook folder moves with the entries in it
  let moving = [r.rel];
  if (r.container!.scope === 'worldbooks') {
    const files = await r.container!.files();
    if (!files.some(f => f.rel === r.rel)) moving = files.filter(f => f.rel.startsWith(`${r.rel}/`)).map(f => f.rel);
    if (!moving.length) throw new ToolError(`no such file or folder: ${from}`);
  } else if (!(await current(from))) throw new ToolError(`no such file: ${from}`);
  const message = await r.container!.move(r.rel, toRel, beforeRel);
  // the moved files are checked where they are now (a type follows the name)
  const notes: string[] = [];
  for (const old of toRel ? moving : []) {
    const next = `${toRel}${old.slice(r.rel.length)}`;
    const moved = await current(`${r.base}/${next}`).catch(() => null);
    if (seen.has(keyOf(r.base, old))) {
      seen.delete(keyOf(r.base, old));
      if (moved) seen.set(keyOf(r.base, next), moved.text);
    }
    if (moved) for (const i of await checkFile({ path: `${r.base}/${next}`, file: moved.file })) notes.push(`${i.level} ${r.base}/${next}: ${i.message}`);
  }
  if (isOpenCardScript(r.base, r.rel)) reloadPending = true;
  return [message, ...notes].join('\n');
}

// ---- Grep --------------------------------------------------------------------------------------

/** result lines Grep shows by default */
const GREP_LINES = 150;
/** a lazy file (a large workspace file, a chat) is read for a search up to this */
const SEARCH_FILE_MAX = 20_000_000;

/** The containers a search path covers; a whole character card brings its bound worldbook along. Chats only when named. */
async function searchScope(path: string): Promise<Array<{ container: Container; base: string; prefix: string }>> {
  const r = resolve(path);
  if (!r.base) return ROOTS.filter(root => root !== CHATS).flatMap(root => containersOf(root).map(c => ({ container: c, base: baseOf(c), prefix: '' })));
  if (!isContainerBase(r.base)) return containersOf(r.base).map(c => ({ container: c, base: baseOf(c), prefix: '' }));
  if (!r.container) throw new ToolError(`${r.base} does not exist`);
  const out = [{ container: r.container, base: r.base, prefix: r.rel }];
  if (r.container.scope === 'characters' && !r.rel) {
    const info = (await r.container.files()).find(f => f.kind === 'info');
    const world = info ? F.cardInfoFromText(info.text).worldbook : '';
    if (world && ctx().worldNames.includes(world)) {
      const book = resolve(`worldbooks/${world}`);
      out.push({ container: book.container!, base: book.base, prefix: '' });
    }
  }
  return out;
}

/** A file's text for a search: lazy files (large workspace files, chats) are read one by one. */
async function searchText(container: Container, f: FileRec): Promise<string> {
  if (f.text || !f.lazy || !container.read || f.size > SEARCH_FILE_MAX) return f.text;
  return (await container.read(f.rel).catch(() => null))?.text ?? '';
}

/** Whether a file passes Grep's glob: a glob with a slash matches the path, one without matches the file name. */
function globTest(glob?: string): (base: string, rel: string) => boolean {
  if (!glob) return () => true;
  const re = globRegExp(glob);
  return glob.includes('/') ? (base, rel) => re.test(`${base}/${rel}`) || re.test(rel) : (_base, rel) => re.test(rel.split('/').pop()!);
}

type GrepArgs = { pattern: string; path?: string; glob?: string; output_mode?: 'content' | 'files_with_matches' | 'count'; '-i'?: boolean; '-C'?: number; head_limit?: number; offset?: number };

async function grep(a: GrepArgs): Promise<string> {
  const { pattern, path = '', glob: only, offset } = a;
  const mode = a.output_mode ?? 'files_with_matches';
  if (!['content', 'files_with_matches', 'count'].includes(mode)) throw new ToolError('output_mode is content, files_with_matches or count');
  if (!pattern) throw new ToolError('pattern must not be empty');
  let find: Finder;
  try {
    find = finder(`/${pattern}/${a['-i'] ? 'i' : ''}`);
  } catch (err) {
    throw new ToolError(`pattern is not a valid regular expression: ${(err as Error).message}`);
  }
  const at = resolve(path);
  if (at.base === WORKSPACE && within(at.rel, TREE_DIR)) throw new ToolError(`${path} is a working copy: search the file tree it was exported from (the same text), or grep it with Bash`);
  const named = globTest(only);
  const skip = Math.max(0, Math.floor(Number(offset)) || 0);
  const limit = Math.max(1, Math.floor(Number(a.head_limit)) || GREP_LINES);
  const context = mode === 'content' ? Math.min(MAX_CONTEXT, Math.max(0, Math.floor(Number(a['-C'])) || 0)) : 0;
  // the result's lines, a page of them kept: a matching (or context) line with its file, or a file
  const page: Array<{ file: string; line: string; first: boolean }> = [];
  let total = 0, files = 0, rows = 0, size = 0, full = false;
  for (const { container, base, prefix } of await searchScope(path)) {
    for (const f of await container.files()) {
      if (prefix && f.rel !== prefix && !f.rel.startsWith(`${prefix}/`)) continue;
      if (!named(base, f.rel)) continue;
      const found = matchLines(await searchText(container, f), find, context);
      const inName = find(f.rel).length > 0;
      const count = found.count + (inName ? 1 : 0);
      if (!count) continue;
      files++;
      total += count;
      const file = `${base}/${f.rel}`;
      const lines = mode === 'files_with_matches' ? [file]
        : mode === 'count' ? [`${file}: ${found.count}${inName ? ' (and the file name)' : ''}`]
        : [...(inName ? ['  (the file name matches)'] : []), ...found.lines];
      lines.forEach((line, i) => {
        // a page ends at head_limit lines, or before it would pass the result's size limit
        if (rows >= skip && !full) {
          size += line.length + file.length + 14;
          if (page.length < limit && (size <= OUTPUT_LIMIT - 1000 || !page.length)) page.push({ file, line, first: i === 0 });
          else full = true;
        }
        rows++;
      });
    }
  }
  if (!total) return `No matches for ${pattern}`;
  if (skip && !page.length) throw new ToolError(`the result has only ${rows} lines: offset must be less`);
  const out: string[] = [];
  let shownFile = '';
  for (const r of page) {
    if (mode === 'content' && r.file !== shownFile) out.push(r.first ? r.file : `${r.file} (continued)`);
    shownFile = r.file;
    out.push(r.line);
  }
  const end = skip + page.length;
  const range = skip || end < rows ? ` (result lines ${skip + 1}-${end} of ${rows})` : '';
  const more = end < rows ? `\n… (continue with offset: ${end}; or narrow path or glob, or use a more specific pattern)` : '';
  const what = mode === 'content' ? '' : mode === 'count' ? ' (file: matching lines)' : '';
  return `${total} ${total === 1 ? 'match' : 'matches'} in ${files} ${files === 1 ? 'file' : 'files'}${what}${range}:\n${out.join('\n')}${more}`;
}

// ---- working copies ----------------------------------------------------------------------------

function workspace() {
  const ws = ctx().workspace;
  if (!ws) throw new ToolError('this version of myTavern has no workspace');
  return ws;
}

const isPicture = (f: FileRec) => f.kind === 'entry' && PICTURE.test(f.rel);
const inScope = (rel: string, prefix: string) => !prefix || rel === prefix || rel.startsWith(`${prefix}/`);
const shown = (items: string[], max: number) => (items.length > max ? [...items.slice(0, max), `… ${items.length - max} more`] : items);

/** A path of the file tree a copy is made of or brought back to: one character card, worldbook or preset, or a folder or file in one. */
function treeScope(path: string): string {
  let parts = splitPath(path);
  if (parts[0] === WORKSPACE && parts[1] === TREE_DIR) parts = parts.slice(2);
  else if (parts[0] === TREE_DIR) parts = parts.slice(1);
  const scope = parts.join('/');
  const r = resolve(scope);
  if (!r.base || !isContainerBase(r.base) || r.base === WORKSPACE) throw new ToolError('path is one character card, worldbook or preset, or a folder or file in one, such as worldbooks/<book> or characters/<name>/scripts');
  return scope;
}

async function exportFiles({ path, discard }: { path: string; discard?: boolean }): Promise<string> {
  const scope = treeScope(path);
  if (!resolve(scope).container) throw new ToolError(missing(resolve(scope).base));
  const ws = workspace();
  const scopes = await searchScope(scope);
  const picked: Array<{ path: string; text: string }> = [];
  let pictures = 0;
  for (const { container, base, prefix } of scopes) {
    for (const f of await container.files()) {
      if (!inScope(f.rel, prefix)) continue;
      if (isPicture(f)) pictures++;
      else picked.push({ path: `${base}/${f.rel}`, text: f.text });
    }
  }
  if (!picked.length) throw new ToolError(`${scope} has no files to export`);
  const roots = scopes.map(s => (s.prefix ? `${s.base}/${s.prefix}` : s.base));
  const manifest = await loadManifest();
  // copies from an earlier export: a change made there and never imported would be lost
  const old = Object.entries(manifest).filter(([, m]) => roots.some(root => within(m.path, root)));
  const unsaved: string[] = [];
  if (old.length && !discard) {
    const mtimes = new Map<string, number>();
    for (const root of roots) for (const f of (await ws.list({ dir: copyPathOf(root) })).files) mtimes.set(f.path, f.mtime);
    await pool(old, 8, async ([copy, m]) => {
      // an unchanged mtime spares the read; anything else (no mtime recorded, a listing that missed the
      // file) is checked by its content
      if (m.mtime !== undefined && mtimes.get(copy) === m.mtime) return;
      const text = await ws.read(copy).catch(() => null);
      if (text !== null && hashText(text) !== m.hash) unsaved.push(copy);
    });
    if (unsaved.length) {
      throw new ToolError([
        `${unsaved.length} ${unsaved.length === 1 ? 'copy has' : 'copies have'} changes that were never imported, and exporting again would overwrite them:`,
        ...shown(unsaved.sort().map(c => `- ${WORKSPACE}/${c}`), 10),
        'Bring them back with Import first, or Export with discard: true to drop them.',
      ].join('\n'));
    }
  }
  const stale = new Set(old.map(([copy]) => copy));
  for (const copy of stale) delete manifest[copy];
  const copies = assignCopyPaths(picked.map(p => p.path), Object.keys(manifest));
  await pool(picked.map((p, i) => ({ ...p, copy: copies[i] })), 8, async p => {
    await ws.write(p.copy, p.text);
    manifest[p.copy] = { path: p.path, hash: hashText(p.text) };
    stale.delete(p.copy);
  });
  for (const copy of stale) await ws.remove(copy).catch(() => false);
  for (const root of roots) for (const f of (await ws.list({ dir: copyPathOf(root) })).files) if (manifest[f.path]) manifest[f.path].mtime = f.mtime;
  await saveManifest(manifest);
  const renamed = picked.map((p, i) => [p.path, copies[i]]).filter(([p, c]) => `${TREE_DIR}/${p}` !== c);
  const lines = scopes.map((s, i) => {
    const n = picked.filter(p => within(p.path, roots[i])).length;
    const dir = copyPathOf(roots[i]);
    return `${i ? 'With its bound worldbook: exported' : 'Exported'} ${n} ${n === 1 ? 'file' : 'files'} of ${roots[i]} to ${WORKSPACE}/${dir} (in a Bash command: ${dir})`;
  });
  if (pictures) lines.push(`${pictures} image ${pictures === 1 ? 'entry was' : 'entries were'} left out: pictures are not copied`);
  if (renamed.length) {
    const [p, c] = renamed[0];
    lines.push(`${renamed.length} ${renamed.length === 1 ? 'name has' : 'names have'} characters a file name cannot hold, written full-width in the copy (such as ${p} → ${c}; the full map is ${WORKSPACE}/${MANIFEST_PATH}). Import maps them back, and a new file in such a folder goes to the folder's real name; a new file's own name is used as written.`);
  }
  lines.push('Each copy is the file\'s text (the settings block, then the body), as Read shows it without the line numbers. myTavern does not see what changes there until Import brings it back.');
  return lines.join('\n');
}

/** files of a character card or preset in the order they have to be written: the file that creates it first, greetings by number */
function writeOrder(a: string, b: string): number {
  const rank = (p: string) => (/\/(character|parameters)\.yaml$/.test(p) ? 0 : 1);
  const greeting = (p: string) => Number(p.match(/\/greetings\/(\d+)\.txt$/)?.[1] ?? NaN);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const [ga, gb] = [greeting(a), greeting(b)];
  return Number.isNaN(ga) || Number.isNaN(gb) ? 0 : ga - gb;
}

async function importFiles({ path, delete: remove, dry_run }: { path: string; delete?: boolean; dry_run?: boolean }): Promise<string> {
  const scope = treeScope(path);
  const ws = workspace();
  const manifest = await loadManifest();
  const first = resolve(scope);
  // an existing character comes with its bound worldbook, as it was exported
  const roots = first.container ? (await searchScope(scope)).map(s => (s.prefix ? `${s.base}/${s.prefix}` : s.base)) : [scope];

  const counts = { create: 0, update: 0, delete: 0, unchanged: 0 };
  const conflicts: string[] = [], failed: string[] = [], missingCopies: string[] = [], planned: string[] = [], created: string[] = [], issues: Issue[] = [];
  // copies whose text is not what myTavern has: their time is not recorded, so the next import or export reads them
  const unsynced = new Set<string>();
  let found = false;

  for (const root of roots) {
    const dir = copyPathOf(root);
    let listed = (await ws.list({ dir })).files;
    if (!listed.length) {
      // one file: under the name it was exported with, or as written
      const copy = Object.entries(manifest).find(([, m]) => m.path === root)?.[0] ?? dir;
      const text = await ws.read(copy).catch(() => null);
      if (text !== null) listed = [{ path: copy, size: text.length, mtime: -1 }];
    }
    if (!listed.length && !Object.values(manifest).some(m => within(m.path, root))) continue;
    found = true;

    const r = resolve(root);
    let container = r.container;
    let base = r.base;
    const treeFiles = new Map<string, FileRec>();
    if (container) for (const f of await container.files()) if (inScope(f.rel, r.rel) && !isPicture(f)) treeFiles.set(`${base}/${f.rel}`, f);

    // copies not touched since the export or the last import are unchanged without reading them
    const untouched = listed.filter(f => manifest[f.path]?.mtime !== undefined && manifest[f.path].mtime === f.mtime);
    const copies: CopyFile[] = [];
    await pool(listed.filter(f => !untouched.includes(f)), 8, async f => {
      try {
        const text = await ws.read(f.path);
        if (text !== null) copies.push({ copy: f.path, text });
      } catch {
        failed.push(`${WORKSPACE}/${f.path}: not a text file`);
      }
    });
    copies.sort((a, b) => a.copy.localeCompare(b.copy));
    const plan = planImport(copies, [...treeFiles].map(([p, f]) => ({ path: p, text: f.text })), manifest, root, !!remove, untouched.map(f => f.path));
    counts.unchanged += plan.unchanged;
    for (const s of plan.steps) {
      if (s.kind === 'conflict') { conflicts.push(`${s.path}: ${s.why}`); unsynced.add(s.copy); }
      else if (s.kind === 'missing') missingCopies.push(s.path);
      else planned.push(`${s.kind} ${s.path}`);
    }
    if (dry_run) continue;
    Object.assign(manifest, plan.adopt);
    await remember(plan.steps.filter(s => s.kind === 'create' || s.kind === 'update' || s.kind === 'delete').map(s => ({ path: s.path, text: treeFiles.get(s.path)?.text ?? null })), 'Import');

    const writes = plan.steps.filter((s): s is Extract<ImportStep, { kind: 'create' | 'update' }> => s.kind === 'create' || s.kind === 'update').sort((a, b) => writeOrder(a.path, b.path));
    const done: typeof writes = [];
    const fail = (s: { path: string; copy: string }, err: unknown) => {
      failed.push(`${s.path}: ${err instanceof Error ? err.message : String(err)}`);
      unsynced.add(s.copy);
    };
    // a character that does not exist yet is created by its character.yaml
    if (!container && writes.length) {
      const info = writes.find(s => s.path === `${base}/character.yaml`);
      if (!info) { for (const s of writes) fail(s, missing(base)); continue; }
      try {
        base = await createCard(base.slice('characters/'.length), info.text);
        container = resolve(base).container!;
        done.push(info);
      } catch (err) {
        for (const s of writes) fail(s, err);
        continue;
      }
    }
    const relOf = (p: string) => p.slice(r.base.length + 1);
    const ready: typeof writes = [];
    for (const s of writes) {
      if (done.includes(s)) continue;
      const rel = relOf(s.path);
      try {
        if (treeFiles.get(s.path)?.readonly) throw new ToolError('read-only');
        if (isOpenCardScript(base, rel)) {
          const err = await syntaxError(F.splitFile(s.text).body, true, F.bodyLine(s.text) + 1);
          if (err) throw new ToolError(`this script is running in this chat; with a syntax error it is not saved: ${err}`);
          reloadPending = true;
        }
        ready.push(s);
      } catch (err) {
        fail(s, err);
      }
    }
    if (container!.writeMany && ready.length > 1) {
      try {
        const results = await container!.writeMany(ready.map(s => ({ rel: relOf(s.path), text: s.text })));
        results.forEach((res, i) => (res.error ? fail(ready[i], res.error) : done.push(ready[i])));
      } catch (err) {
        for (const s of ready) fail(s, err);
      }
    } else {
      for (const s of ready) {
        try {
          await container!.write(relOf(s.path), s.text);
          done.push(s);
        } catch (err) {
          fail(s, err);
        }
      }
    }
    for (const s of plan.steps) {
      if (s.kind !== 'delete') continue;
      try {
        const rel = relOf(s.path);
        await container!.remove(rel);
        seen.delete(keyOf(base, rel));
        delete manifest[s.copy];
        if (isOpenCardScript(base, rel)) reloadPending = true;
        counts.delete++;
      } catch (err) {
        fail(s, err);
      }
    }
    // what was saved: the copy and the manifest follow it, and the quick checks run on it
    if (done.length) {
      const after = new Map((await container!.files()).map(f => [f.rel, f]));
      for (const s of done) {
        const rel = relOf(s.path);
        const saved = after.get(rel);
        counts[s.kind]++;
        if (s.kind === 'create') created.push(`${base}/${saved?.rel ?? rel}`);
        if (!saved) continue;
        seen.set(keyOf(base, rel), saved.text);
        if (saved.text !== s.text) await ws.write(s.copy, saved.text).catch(() => {});
        manifest[s.copy] = { path: `${base}/${rel}`, hash: hashText(saved.text) };
        issues.push(...(await checkFile({ path: `${base}/${rel}`, file: saved })));
      }
    }
    for (const f of (await ws.list({ dir })).files) {
      if (!manifest[f.path]) continue;
      if (unsynced.has(f.path)) delete manifest[f.path].mtime;
      else manifest[f.path].mtime = f.mtime;
    }
  }
  if (!found) throw new ToolError(`there is no copy at ${WORKSPACE}/${copyPathOf(scope)}: Export ${scope} first, or write new files there`);
  if (!dry_run) await saveManifest(manifest);

  const lines: string[] = [];
  if (dry_run) {
    lines.push(`Nothing was changed (dry_run). Importing ${WORKSPACE}/${copyPathOf(scope)} would: ${planned.length ? '' : 'change nothing'}`, ...shown(planned.map(p => `- ${p}`), 60), `${counts.unchanged} unchanged`);
  } else {
    lines.push(`Imported ${WORKSPACE}/${copyPathOf(scope)} into ${roots.join(' and ')}: ${counts.create} created, ${counts.update} updated, ${counts.delete} deleted, ${counts.unchanged} unchanged`);
    if (created.length) lines.push('[Created]', ...shown(created.map(p => `- ${p}`), 30));
  }
  if (conflicts.length) {
    lines.push(`[Not imported: ${conflicts.length} ${conflicts.length === 1 ? 'conflict' : 'conflicts'}]`, ...shown(conflicts.map(c => `- ${c}`), 30),
      'For each: to keep myTavern\'s text, export it again with discard: true; to keep the copy\'s change, read the file and make the change with Edit.');
  }
  if (failed.length) lines.push(`[Failed: ${failed.length}]`, ...shown(failed.map(f => `- ${f}`), 30));
  if (missingCopies.length) lines.push(`[Gone from the copy: ${missingCopies.length}] These were exported and are no longer in the copy; they were left as they are in myTavern (delete: true deletes them there too):`, ...shown(missingCopies.map(p => `- ${p}`), 20));
  if (issues.length) {
    issues.sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
    const errors = issues.filter(i => i.level === 'error').length;
    lines.push(`[Checks: ${errors} errors, ${issues.length - errors} warnings]`, ...shown(issues.map(i => `${i.level} ${i.path}: ${i.message}`), 40));
  }
  return lines.join('\n');
}

// ---- task list ---------------------------------------------------------------------------------

type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed' };
const TODO_PROMPT = 'lyra-todo';
const MARK = { completed: '[x]', in_progress: '[>]', pending: '[ ]' } as const;
const renderTodos = (todos: Todo[]) => todos.map(t => `${MARK[t.status]} ${t.content}`).join('\n');

function showTodos(todos: Todo[]): void {
  if (todos.some(t => t.status !== 'completed')) {
    g.injectPrompts([{ id: TODO_PROMPT, position: 'in_chat', depth: 0, role: 'system', should_scan: false,
      content: `Your task list ([x] done, [>] in progress, [ ] to do; update it with TodoWrite):\n${renderTodos(todos)}` }]);
  } else g.uninjectPrompts([TODO_PROMPT]);
}
let todosPending = false;
/** a reply is being generated (held-back changes wait for its end) */
let generating = false;
const storedTodos = (): Todo[] => {
  const list = g.getVariables({ type: 'chat' })?.Lyra?.todo;
  return Array.isArray(list) ? list : [];
};

async function todo({ todos }: { todos: Todo[] }): Promise<string> {
  if (!Array.isArray(todos)) throw new ToolError('todos must be a list');
  for (const t of todos) {
    if (!t || typeof t.content !== 'string' || !t.content.trim()) throw new ToolError('every item needs content');
    if (!(t.status in MARK)) throw new ToolError('status must be pending, in_progress or completed');
  }
  const list = todos.map(t => ({ content: t.content.trim(), status: t.status }));
  const before = storedTodos();
  const finished = list.filter(t => t.status === 'completed' && !before.some(b => b.content === t.content && b.status === 'completed'));
  await g.updateVariablesWith(vars => ({ ...vars, Lyra: { ...vars.Lyra, todo: list } }), { type: 'chat' });
  // The injection sits before the reply in progress, so changing it now would break the prompt cache
  // of every step already sent; the reply ends with the list in this result, the next one gets the injection.
  if (generating) todosPending = true;
  else showTodos(list);
  const doing = list.filter(t => t.status === 'in_progress').length;
  const open = list.some(t => t.status !== 'completed');
  return [
    list.length ? renderTodos(list) : '(the list is empty)',
    ...(doing > 1 ? ['Note: keep one item in progress at a time'] : []),
    ...(finished.length ? [`Just marked done: ${finished.map(t => `"${t.content}"`).join(', ')}. Compare what each item says (contents, counts) with what exists — Glob shows files and sizes. Set anything not done back to in_progress, or report the gap.`] : []),
    ...(open ? ['The list is updated; this is not the end of the reply: go on with the item in progress (or start the next one), and stop only when the user has to decide something.'] : []),
  ].join('\n');
}

// ---- memory ------------------------------------------------------------------------------------

/** the index of workspace/memory/, which Lyra keeps with the file tools */
export const MEMORY_INDEX = 'memory/MEMORY.md';
const MEMORY_PROMPT = 'lyra-memory';
const MEMORY_MAX = 8000;

/** Text that is sent as written: a macro or an EJS tag in it would run. */
const inert = (text: string) => text.replaceAll('{{', '{ {').replaceAll('<%', '< %');

/**
 * Puts the memory index before the chat's first message. It is read when the chat opens and stays as it
 * was while the chat goes on, whatever Lyra saves meanwhile: a prompt that changed mid-chat would lose
 * the prompt cache of everything after it.
 */
async function showMemory(): Promise<void> {
  const ws = ctx().workspace;
  if (!ws) return;
  const text = ((await ws.read(MEMORY_INDEX).catch(() => null)) ?? '').trim();
  const body = text.length > MEMORY_MAX ? `${text.slice(0, MEMORY_MAX)}\n… (the index is ${text.length} characters; the rest is in ${WORKSPACE}/${MEMORY_INDEX})` : text;
  g.injectPrompts([{ id: MEMORY_PROMPT, position: 'in_chat', depth: 9999, role: 'system', should_scan: false, content: [
    '<memory-index>',
    `${WORKSPACE}/${MEMORY_INDEX}, the index of what you saved in earlier chats, as it was when this chat opened:`,
    inert(body) || '(nothing saved yet)',
    '</memory-index>',
  ].join('\n') }]);
}

// ---- registration ------------------------------------------------------------------------------

const path = (description: string) => ({ type: 'string', description });
const lines = (...parts: string[]) => parts.join('\n');

export const TOOLS = [
  {
    name: 'Read', run: readFile, readOnly: true,
    format: (a: any) => `Read ${a.file_path ?? ''}`,
    description: lines(
      'Reads a file of the file tree. myTavern\'s character cards, worldbooks, presets and chats are read and written as files:',
      '- characters/<name>/: character.yaml (name (read-only), creator, version, worldbook = the bound book), description.txt, creator_notes.txt (shown to players, not sent to the AI), greetings/0.txt… (0 is the first message, 1 on are alternate greetings), regex/<name>.txt, scripts/[<folder>/]<name>.js (Tavern Helper scripts), variables.yaml (character variables), legacy/ (personality, scenario and other old fields; read-only)',
      '- worldbooks/<book>/[<folder>/…/]<entry>.<type>: folders nest and only organize the book (they change nothing about activation or order of insertion). The extension is the entry\'s type, part of its name as in a file manager: .txt (plain text; left out of the name), .md, .json, .yaml, .html, .xml tell what the content is (it is sent as text all the same). .png, .jpg, .webp, .gif are image entries: they activate like any entry and their picture goes with the user message where they are placed; their content is the caption, Read shows the picture, and a picture the user put in workspace/ becomes one with Move to worldbooks/<book>/<name>.png',
      '- presets/<preset>/parameters.yaml (request parameters) and <prompt>.txt (markers such as chatHistory can only be reordered and switched on or off)',
      '- chats/<name>/<chat>.txt (each message under a "----- #n name (role) -----" line) and <chat>.variables.yaml (the chat\'s variables and those of its latest message that has any): the saved chats of a character card, read-only',
      '- workspace/: your own folder of plain files (scripts, notes, plans), a real folder on the user\'s computer, where Bash commands start. workspace/memory/ is what you keep across chats; workspace/tree/ holds the working copies Export makes; workspace/.lyra/history/<tree path>/ holds the earlier versions of every file the file tools changed.',
      'Entries, regexes, scripts and preset prompts start with a settings block — YAML between two --- lines, in Tavern Helper\'s object shapes, listing only values that differ from the defaults — and the body follows. The shapes: the docs page Lyra/File format.md. myTavern\'s docs are worldbooks/Lyra/; their index is in your context.',
      '',
      'Usage:',
      '- Each line comes back as its number, a tab, and the line, as cat -n shows it. The numbers are not part of the file: leave them out of old_string and of anything you write.',
      '- Edit and Write refuse to change an existing file you have not read, or that changed since. Any part counts as read: a range of lines or characters is enough. After the page reloads, the chat changes or older context is summarized, read it again.',
      '- One read returns at most 20000 characters, with or without limit; the rest comes back as a note: continue with offset (the first line, from 1) and limit (lines). When you know which part you need, read only that part.',
      '- A file of few, very long lines (a bundled script, minified code) is read by characters instead: char_offset (from 0) and char_limit. Grep shows where a match is in such a line as [char N].',
      '- A tool result over 20000 characters is saved to workspace/tool-results/; read it here with offset/limit, or Grep it.',
      '- A picture in workspace/ (png, jpg, webp, gif) comes back as the picture itself, for you to look at: a screenshot you took with mt-eval --shot, or a picture the user put there. Each picture costs about 1-1.6k tokens.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file, such as characters/<name>/description.txt'), offset: { type: 'integer', description: 'First line to read, from 1' }, limit: { type: 'integer', description: 'Number of lines' }, char_offset: { type: 'integer', description: 'Read by characters instead of lines: the first character, from 0' }, char_limit: { type: 'integer', description: 'Number of characters; default and at most 20000' } }, required: ['file_path'] },
  },
  {
    name: 'Write', run: writeFile,
    format: (a: any) => `Write ${a.file_path ?? ''}`,
    description: lines(
      'Creates a file, or replaces a whole file.',
      '',
      'When to use: a new file, or rewriting most of one. To change part of a file, use Edit.',
      '',
      'Usage:',
      '- Replacing an existing file requires having read it (any part), unchanged since; otherwise the write is refused.',
      '- The path decides what is created: characters/<name>/character.yaml creates a character card; worldbooks/<book>/[<folder>/…]<entry>.<type> creates an entry of that type (and its folders, and the book when it does not exist); greetings/<n>.txt must follow the last number; workspace/<path> is a plain file with no settings block. chats/ is read-only.',
      '- Entries, regexes, scripts and preset prompts must start with a settings block (two --- lines, even with nothing between them). Write only values that differ from the defaults; the result shows the settings as saved. Shapes: the docs page Lyra/File format.md.',
      '- One reply can only output so much: write a long file (a large UI, a long script) in parts with append: true, each part a complete unit (a function, a CSS block, a component). A file cut off mid-way is broken.',
      '- Checks run on what was saved (regexes compile, scripts and EJS parse, entries can activate, UI regexes will render) and their errors and warnings come back with the result: fix errors before moving on. They do not show what the AI does or how a UI looks: try that with Bash and mt-eval.',
      '- The version before each change is kept under workspace/.lyra/history/<the file\'s tree path>/; to take a change back, Read a version there and Write it back.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file'), content: { type: 'string', description: 'The whole file; with append, the part to add to the end' }, append: { type: 'boolean', description: 'Add content to the end of the existing file' } }, required: ['file_path', 'content'] },
  },
  {
    name: 'Edit', run: editFile,
    format: (a: any) => `Edit ${a.file_path ?? ''}`,
    description: lines(
      'Replaces old_string with new_string in a file, and returns the lines around the change, numbered as Read numbers them, so you can check it without reading the file again.',
      '',
      'Usage:',
      '- old_string must match the file exactly, spaces and line breaks included (without Read\'s line numbers), and occur once; otherwise the edit fails. Include more surrounding text to make it unique, or set replace_all: true to replace every occurrence.',
      '- You must have read the file, unchanged since, or the edit is refused. Any part of it is enough: a large file (a bundled script of a megabyte) needs no full read — find the place with Grep (a match in a long line shows [char N]), read around it with offset or char_offset, and edit.',
      '- Settings blocks are edited the same way. The same checks as Write run on what was saved.',
      '- To rewrite most of a file, use Write instead of copying the whole old text into old_string.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file'), old_string: { type: 'string', description: 'The exact text to replace' }, new_string: { type: 'string', description: 'The text to put in its place' }, replace_all: { type: 'boolean', description: 'Replace every occurrence' } }, required: ['file_path', 'old_string', 'new_string'] },
  },
  {
    name: 'Delete', run: deleteFile,
    format: (a: any) => `Delete ${a.file_path ?? ''}`,
    description: lines(
      'Deletes one file: an entry, regex, script, greeting, preset prompt, variables.yaml or a workspace file. Whole character cards, worldbooks and presets cannot be deleted with tools.',
      '',
      '- Deleting what the user wrote needs their agreement first.',
      '- Deleting a greeting renumbers the ones after it.',
      '- The deleted text is kept under workspace/.lyra/history/<the file\'s tree path>/.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file') }, required: ['file_path'] },
  },
  {
    name: 'Move', run: moveFile,
    format: (a: any) => `Move ${a.file_path ?? ''}${a.destination ? ` → ${a.destination}` : ''}`,
    description: lines(
      'Renames or moves a file (destination), or moves it in its list (before: in front of that file or folder; neither: to the end of its folder).',
      '',
      '- List order matters for regexes, scripts and preset prompts (they run or are sent in that order) and greetings (it is their numbering). A worldbook entry\'s insertion order is position.order in its settings, not its place in the list.',
      '- Moves stay within one character card, worldbook or preset; scripts can move into and out of folders. Workspace files can be renamed to any path in workspace/.',
      '- A worldbook folder moves (or is renamed) with every entry in it: file_path is the folder, destination its new path. An entry moves to another folder with a destination in that folder; before must be in the folder it moves to.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file (or worldbook folder) to move'), destination: path('Its new path'), before: path('Move it in front of this file or folder') }, required: ['file_path'] },
  },
  {
    name: 'Glob', run: glob, readOnly: true,
    format: (a: any) => `Glob ${[a.path, a.pattern].filter(Boolean).join('/') || '/'}`,
    description: lines(
      'Lists the files of the file tree whose paths match a glob pattern, as a tree with each file\'s state and size.',
      '',
      'Usage:',
      '- * matches within one path segment, ** across segments, ? one character, {a,b} either, [abc] one of them: worldbooks/<book>/**/*.md, characters/*, presets/<preset>/*.txt, chats/<name>/*.txt, workspace/.lyra/history/worldbooks/<book>/**.',
      '- A pattern without wildcards lists that directory, such as characters/<name> or worldbooks/<book>/<folder>. No pattern lists the roots.',
      '- path is put in front of pattern.',
      '- A listing over 400 lines shows one level only: narrow the pattern.',
      '- To find text inside files, use Grep; to read a file, Read.',
    ),
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'The glob pattern, such as worldbooks/<book>/**/*.md' }, path: path('A directory to search in, put in front of pattern') } },
  },
  {
    name: 'Grep', run: grep, readOnly: true,
    format: (a: any) => `Grep ${a.pattern}${a.path ? ` in ${a.path}` : ''}`,
    description: lines(
      'Searches file contents with a regular expression (JavaScript syntax), line by line.',
      '',
      'When to use: finding where a variable, tag, entry or phrase is used; looking something up in the docs (path: worldbooks/Lyra) or in the chats (path: chats/<name>). For counting, cross-checking or anything beyond finding lines, Export and use Bash.',
      '',
      'Usage:',
      '- output_mode: files_with_matches (the default) lists the matching files; content shows the matching lines with their numbers; count gives the number of matching lines in each file.',
      '- -i ignores case. -C adds that many lines of context before and after each match (content only; shown as "12- text", a match as "12: text").',
      '- path narrows it: worldbooks/<book>, characters/<name> (with its bound worldbook), characters/<name>/regex, chats/<name>, one file, a root, or workspace. Without path everything but the chats is searched, which is slow. glob filters the files: *.md, scripts/*.js.',
      '- A line over 300 characters is not shown whole: each match comes with the text around it, as "12 [char N]: …text…", N being where that text starts in the file. Read more around it with char_offset.',
      '- At most head_limit result lines (150 by default, and 20000 characters) come back at a time; the result says where to continue with offset. A narrower search is usually better than paging through a broad one.',
    ),
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'The regular expression to search for' }, path: path('Where to search'), glob: { type: 'string', description: 'Only files matching this glob, such as *.md' }, output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'], description: 'What to show; default files_with_matches' }, '-i': { type: 'boolean', description: 'Ignore case' }, '-C': { type: 'integer', description: `Lines of context around each match, 0-${MAX_CONTEXT} (content only)` }, head_limit: { type: 'integer', description: 'Result lines to show; default 150' }, offset: { type: 'integer', description: 'Result lines to skip, to continue a long result' } }, required: ['pattern'] },
  },
  {
    name: 'Export', run: exportFiles,
    format: (a: any) => `Export ${a.path ?? ''}`,
    description: lines(
      'Copies a character card, worldbook or preset (or a folder or file in one) out of the file tree into workspace/tree/, as real files Bash commands can work on: characters/<name>/scripts/x.js becomes workspace/tree/characters/<name>/scripts/x.js (tree/characters/… in a command). Each copy is the file\'s text, as Read shows it without the line numbers. A whole character card is exported with its bound worldbook.',
      '',
      'When to use: work a command or a script does better than one tool call a file — grep, counting and cross-checking over a whole book; reading a large bundled script with your own code; changing many files by rule; generating many entries from data with a script. For a few files, Read and Edit are simpler.',
      '',
      'Usage:',
      '- The copies are not live: myTavern sees a change only after Import, and a copy does not follow later changes in myTavern. Export again to refresh it.',
      '- Exporting over copies you changed and did not import is refused, to keep the changes: Import them first, or pass discard: true to drop them.',
      '- Image entries are left out. Characters a file name cannot hold (< > : " | ? * \\) are written full-width in the copy (D1| becomes D1｜); Import maps them back.',
    ),
    parameters: { type: 'object', properties: { path: path('What to export: characters/<name>, worldbooks/<book>, presets/<preset>, or a folder or file in one'), discard: { type: 'boolean', description: 'Overwrite copies that have changes never imported' } }, required: ['path'] },
  },
  {
    name: 'Import', run: importFiles,
    format: (a: any) => `Import ${a.path ?? ''}${a.dry_run ? ' (dry run)' : ''}`,
    description: lines(
      'Brings a working copy under workspace/tree/ back into the file tree: files changed in the copy are saved, new files are created, through the same saving and checks as Write. path is the tree path (worldbooks/<book>, characters/<name>/scripts, one file), as given to Export.',
      '',
      'Usage:',
      '- Only what differs from the export is written; unchanged files are not touched. A worldbook is saved once for all its files.',
      '- A file that changed in myTavern after the export is a conflict and is not written: the result says which, and what to do.',
      '- New files need not be exported first: write them under workspace/tree/<path> in the file format (entries, regexes, scripts and preset prompts start with a settings block) and import. worldbooks/<new book>/… creates the book; characters/<new name>/character.yaml creates the character card.',
      '- A new file placed in an exported folder whose name was written full-width (tree/…/D1｜/) goes to that folder\'s real name (D1|); a new folder\'s name and a new file\'s own name are used as written. The result lists every file created, by its path in myTavern; rename one with Move.',
      '- Files deleted from the copy stay in myTavern unless delete: true; deleting what the user wrote needs their agreement first.',
      '- dry_run reports what would be created, updated and deleted without changing anything: use it before a large import.',
      '- The result lists the checks\' errors and warnings for what was saved: fix errors before moving on.',
    ),
    parameters: { type: 'object', properties: { path: path('The tree path to bring back, such as worldbooks/<book>'), delete: { type: 'boolean', description: 'Also delete from myTavern the exported files that are gone from the copy' }, dry_run: { type: 'boolean', description: 'Report what would change, change nothing' } }, required: ['path'] },
  },
  {
    name: 'TodoWrite', run: todo,
    format: () => 'TodoWrite',
    description: lines(
      'Keeps a task list for work of several steps or turns; skip it for simple tasks.',
      '',
      '- Pass the whole list each time; it replaces the old one.',
      '- Write each item as a result you can check when it is done (which files, how many), not a direction.',
      '- One item in_progress at a time. Mark it completed as soon as it is done, and only then: an item marked completed tells the user it is done.',
      '- While items are open, the list is added to the end of your context in every request.',
    ),
    parameters: {
      type: 'object',
      properties: { todos: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }, activeForm: { type: 'string', description: 'The item as what is being done, such as "Writing the entries"' } }, required: ['content', 'status'] } } },
      required: ['todos'],
    },
  },
] as const;

export function install(): void {
  const st = ctx();
  for (const t of [...TOOLS, ...SLASH_TOOLS, ...SHELL_TOOLS, ...EVAL_TOOLS, ...AGENT_TOOLS, ...WEB_TOOLS]) {
    st.registerFunctionTool({
      name: t.name,
      description: t.description,
      parameters: t.parameters as unknown as Record<string, unknown>,
      formatMessage: (args: any) => t.format(args ?? {}),
      // calls that only read run together when the model makes several in one step
      readOnly: 'readOnly' in t ? t.readOnly : undefined,
      action: async (args: any) => {
        try {
          const out = await (t.run as (a: any) => Promise<unknown>)(args ?? {});
          // Read keeps itself under the limit and is how a spilled result is read back
          if (typeof out !== 'string' || t.name === 'Read') return out;
          const ws = st.workspace;
          return await spill(t.name, out, ws ? (path, text) => ws.write(path, text) : undefined);
        } catch (err) {
          return `Failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      },
    });
  }
  showTodos(storedTodos());
  void showMemory();
  g.eventOn(g.tavern_events.CHAT_CHANGED, () => {
    seen.clear();
    todosPending = false;
    showTodos(storedTodos());
    void showMemory();
  });
  // older messages were replaced by a summary: the file texts read there are no longer in the context
  g.eventOn('mytavern_context_compacted', () => seen.clear());
  // changes held back while a reply runs
  const afterReply = () => {
    generating = false;
    if (todosPending) {
      todosPending = false;
      showTodos(storedTodos());
    }
    if (!reloadPending) return;
    reloadPending = false;
    // the scripts as the tools saved them, which Tavern Helper then runs anew
    void openCardScripts().then(trees => g.replaceScriptTrees(trees ?? g.getScriptTrees({ type: 'character' }), { type: 'character' }));
  };
  g.eventOn(g.tavern_events.GENERATION_STARTED, () => { generating = true; });
  // Prompt Template runs every message it is sent as a template, tool results too: what the tools read (a character's
  // EJS source) is turned into EJS literals before it runs, so the model gets the source as it is
  g.eventMakeFirst(g.tavern_events.CHAT_COMPLETION_SETTINGS_READY, (data: { messages?: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }> }) => {
    const pt = ctx().extensionSettings.EjsTemplate;
    if (!g.EjsTemplate || pt?.enabled === false || pt?.generate_enabled === false) return;
    const literal = (text: string) => text.replaceAll('<%', '<%%');
    for (const m of data.messages ?? []) {
      if (m.role !== 'tool') continue;
      if (typeof m.content === 'string') m.content = literal(m.content);
      else if (Array.isArray(m.content)) for (const part of m.content) if (part.type === 'text' && typeof part.text === 'string') part.text = literal(part.text);
    }
  });
  g.eventOn(g.tavern_events.GENERATION_ENDED, afterReply);
  g.eventOn(g.tavern_events.GENERATION_STOPPED, afterReply);
}
