/**
 * Lyra's tools: the file tools (Read, Write, Edit, Delete, Move, Glob, Grep, Export, Import) on the file tree
 * (store.ts) and on files on disk (disk.ts, disk-tools.ts), and the task list.
 */
import { ctx, g } from './env';
import * as F from './format';
import type { WorldEntry } from '@core/st/types';
import { entryImage } from '@core/worldinfo/file-types';
import { checkFile, syntaxError, type Issue } from './checks';
import { baseOf, CHATS, collectionListing, containersOf, current, createCard, isContainerBase, openAvatar, openCardScripts, resolve, rootListing, ROOTS, splitPath, ToolError, type Container, type FileRec } from './store';
import { SLASH_TOOLS } from './slash';
import { SHELL_TOOLS } from './shell';
import { EVAL_TOOLS } from './eval';
import { installInit } from './init';
import { installPermissions, PLAN_TOOLS } from './permissions';
import { installRewind, keepChange } from './rewind';
import { installStrings } from './ui';
import { AGENT_TOOLS } from './agent';
import { WEB_TOOLS } from './web';
import { numbered, OUTPUT_LIMIT, listing, readChars, readLines, spill } from './limits';
import { finder, leadingFlags, matchLines, MAX_CONTEXT, type Finder } from './find';
import { assignCopyPaths, copyPathOf, hashText, MANIFEST_DIR, planImport, pool, TREE_DIR, within, type CopyFile, type ImportStep, type Manifest } from './copies';
import { disk, diskPath, home, isAbsolute, memoryDir, moveOldFolders, normalize, onDisk, scratch, slugOf, workingDirectory } from './disk';
import { deleteDisk, diskText, forgetInstructions, globDisk, grepDisk, moveDisk, PICTURE, readDisk, saveDisk, splitPattern } from './disk-tools';
import { inert, showContext } from './context';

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
  if (!all.length && r.container.scope !== 'characters' && r.container.scope !== CHATS) {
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
  if (wild === 1) {
    const name = globRegExp(parts[1]);
    return containersOf(root).filter(c => name.test(c.name));
  }
  const r = resolve(parts.slice(0, 2).join('/'));
  if (!r.container) throw new ToolError(missing(r.base));
  return [r.container];
}

/** whether a relative path (or pattern) starts with a root of the file tree */
const inTree = (p: string) => (ROOTS as readonly string[]).includes(splitPath(p)[0] ?? '');

/** The roots of the file tree, and the chat's folders on disk. */
async function topListing(): Promise<string> {
  const lines = [await rootListing()];
  const cwd = workingDirectory();
  if (cwd) lines.push(`Working directory: ${cwd} (a pattern that does not start with a root above is matched there, such as **/*.js)`);
  return lines.join('\n');
}

async function glob({ pattern, path }: { pattern?: string; path?: string }): Promise<string> {
  const pat = String(pattern ?? '').trim();
  // files on disk: a folder on disk as path, an absolute pattern, or a pattern of the working directory
  const base = diskPath(path);
  if (base) return globDisk(base, pat);
  if (!String(path ?? '').trim()) {
    if (isAbsolute(pat)) {
      const { base: from, rest } = splitPattern(pat);
      return globDisk(from, rest);
    }
    const cwd = workingDirectory();
    if (cwd && pat && !inTree(pat)) return globDisk(cwd, pat);
  }
  const full = splitPath([path, pattern].filter(Boolean).join('/')).join('/');
  if (!full || full === '*' || full === '**') return topListing();
  const parts = full.split('/');
  const wild = parts.findIndex(p => WILD.test(p));
  // no wildcard: the directory itself
  if (wild < 0) return listDir(full);
  // the character cards, books or presets of a root, by name
  if (wild === 1 && parts.length === 2) {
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

async function readFile({ file_path: path, offset, limit, char_offset, char_limit }: { file_path: string; offset?: number; limit?: number; char_offset?: number; char_limit?: number }): Promise<string | Array<Record<string, unknown>>> {
  const d = diskPath(path);
  if (d) return readDisk(d, { offset, limit, char_offset, char_limit });
  const r = resolve(path);
  requireFile(r, path);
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
  await remember([{ path: keyOf(r.base, r.rel), text: before ? before.text : null }], tool);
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
  const d = diskPath(path);
  if (d) {
    const was = append ? await diskText(d) : null;
    if (was !== null) return saveDisk(d, was + content, `Appended ${content.length} characters to`, 'Write');
    return saveDisk(d, content, 'Replaced', 'Write');
  }
  const exists = await current(path).catch(() => null);
  if (append && exists) return save(path, exists.text + content, `Appended ${content.length} characters to`, 'Write');
  return save(path, content, exists ? 'Replaced' : 'Created', 'Write');
}

async function editFile({ file_path: path, old_string: old, new_string: next, replace_all: all }: { file_path: string; old_string: string; new_string: string; replace_all?: boolean }): Promise<string> {
  const d = diskPath(path);
  let cur: { text: string } | null;
  if (d) cur = await diskText(d).then(text => (text === null ? null : { text }));
  else {
    requireFile(resolve(path), path);
    cur = await current(path);
  }
  if (!cur) throw new ToolError(`no such file: ${path}`);
  if (!old) throw new ToolError('old_string must not be empty');
  if (typeof next !== 'string') throw new ToolError('new_string is missing');
  const count = cur.text.split(old).length - 1;
  if (!count) throw new ToolError('old_string was not found: it must match the file exactly, spaces and line breaks included');
  if (count > 1 && !all) throw new ToolError(`old_string occurs ${count} times: include more surrounding text to make it unique, or set replace_all: true to replace every one`);
  const text = all ? cur.text.split(old).join(next) : cur.text.replace(old, () => next);
  const what = all && count > 1 ? `Replaced ${count} occurrences in` : 'Edited';
  const done = d ? await saveDisk(d, text, what, 'Edit') : await save(path, text, what, 'Edit');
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
  const d = diskPath(path);
  if (d) return deleteDisk(d);
  const r = resolve(path);
  requireFile(r, path);
  const cur = await current(path);
  if (!cur) throw new ToolError(`no such file: ${path}`);
  await remember([{ path: keyOf(r.base, r.rel), text: cur.text }], 'Delete');
  const note = await r.container!.remove(r.rel);
  seen.delete(keyOf(r.base, r.rel));
  if (isOpenCardScript(r.base, r.rel)) reloadPending = true;
  return [`Deleted ${path}`, note].filter(Boolean).join('\n');
}

async function moveFile({ file_path: from, destination: to, before }: { file_path: string; destination?: string; before?: string }): Promise<string> {
  const d = diskPath(from);
  if (d) {
    if (!to) throw new ToolError('a file on disk has no place in a list: give Move a destination');
    const target = diskPath(to);
    if (target) return moveDisk(d, target);
    // a picture on disk moves into a worldbook as an image entry
    const t = resolve(to);
    if (PICTURE.test(d) && t.container?.scope === 'worldbooks') {
      const url = await onDisk(() => disk().dataUrl(d));
      if (!url) throw new ToolError(`no such picture: ${from}`);
      const placed = await t.container.addImage!(t.rel, url);
      await onDisk(() => disk().remove(d));
      return `Moved ${from} into ${t.base}/${placed}, an image entry (its content is the caption: write one with Edit after reading it)`;
    }
    throw new ToolError('a file on disk moves to another path on disk; into the file tree, Write it there or Import a working copy');
  }
  if (to && diskPath(to)) throw new ToolError('a file of the file tree moves within its character card, worldbook or preset; to copy it out to disk, use Export');
  const r = resolve(from);
  requireFile(r, from);
  const rel = (p: string | undefined, label: string) => {
    if (!p) return undefined;
    const x = resolve(p);
    if (x.base !== r.base) throw new ToolError(`${label} must be in the same character card, worldbook or preset as file_path (${r.base})`);
    return x.rel;
  };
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
/** a lazy file (a chat) is read for a search up to this */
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

/** A file's text for a search: lazy files (chats) are read one by one. */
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

type GrepArgs = {
  pattern: string; path?: string; glob?: string; output_mode?: 'content' | 'files_with_matches' | 'count'; '-i'?: boolean; '-C'?: number; head_limit?: number; offset?: number;
  /** files on disk only */
  type?: string; multiline?: boolean; '-A'?: number; '-B'?: number;
};

async function grep(a: GrepArgs): Promise<string> {
  const { pattern, path = '', glob: only, offset } = a;
  const mode = a.output_mode ?? 'files_with_matches';
  if (!['content', 'files_with_matches', 'count'].includes(mode)) throw new ToolError('output_mode is content, files_with_matches or count');
  if (!pattern) throw new ToolError('pattern must not be empty');
  // files on disk: a path on disk, or the working directory when no path is given
  const onDiskPath = diskPath(path) ?? (!path.trim() ? workingDirectory() : null);
  if (onDiskPath) return grepDisk(onDiskPath, { ...a, output_mode: mode }, GREP_LINES);
  let find: Finder;
  try {
    const lead = leadingFlags(pattern);
    find = finder(`/${lead.pattern}/${lead.flags}${a['-i'] ? 'i' : ''}`);
  } catch (err) {
    throw new ToolError(`pattern is not a valid regular expression: ${(err as Error).message}`);
  }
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

const isPicture = (f: FileRec) => f.kind === 'entry' && PICTURE.test(f.rel);
const inScope = (rel: string, prefix: string) => !prefix || rel === prefix || rel.startsWith(`${prefix}/`);
const shown = (items: string[], max: number) => (items.length > max ? [...items.slice(0, max), `… ${items.length - max} more`] : items);

/** A path of the file tree a copy is made of or brought back to: one character card, worldbook or preset, or a folder or file in one. */
function treeScope(path: string): string {
  const scope = splitPath(path).join('/');
  if (diskPath(scope)) throw new ToolError('path is the tree path the copy is made of, such as worldbooks/<book>; the folder on disk the copies are in is folder');
  const r = resolve(scope);
  if (!r.base || !isContainerBase(r.base)) throw new ToolError('path is one character card, worldbook or preset, or a folder or file in one, such as worldbooks/<book> or characters/<name>/scripts');
  return scope;
}

/** The folder copies are made in: `folder` (absolute, or in the working directory), else the chat's scratch folder's tree/. */
async function copiesFolder(folder?: string): Promise<string> {
  if (String(folder ?? '').trim()) {
    const d = diskPath(folder);
    if (!d) throw new ToolError('folder is a folder on disk: an absolute path, or one in the working directory');
    return d;
  }
  return `${await scratch()}/${TREE_DIR}`;
}

/** Where the manifest of the copies in `folder` is kept: in Lyra's home, which is never asked about. */
const manifestOf = async (folder: string) => `${await home()}/${MANIFEST_DIR}/${slugOf(folder)}.json`;

async function loadManifest(folder: string): Promise<Manifest> {
  try {
    const data = JSON.parse((await disk().read(await manifestOf(folder))) || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Manifest : {};
  } catch {
    return {};
  }
}
const saveManifest = (folder: string, m: Manifest): Promise<void> =>
  onDisk(async () => disk().write(await manifestOf(folder), JSON.stringify(m))).then(() => {});

/** The copies under `dir` (a copy path): their paths from the folder, sizes and times; none when there is no such folder. */
async function copiesIn(folder: string, dir: string): Promise<Array<{ path: string; size: number; mtime: number }>> {
  const at = `${folder}/${dir}`;
  const s = await disk().stat(at).catch(() => null);
  if (s?.type !== 'dir') return [];
  const res = await onDisk(() => disk().glob({ path: at, pattern: '**', limit: 100_000, details: true }));
  return (res.details ?? []).map(f => ({ ...f, path: f.path.slice(folder.length + 1) }));
}

/** A copy's text as the tree takes it: \n line ends (an editor on Windows may have written \r\n). */
const copyText = (raw: string) => (raw.startsWith('﻿') ? raw.slice(1) : raw).replace(/\r\n/g, '\n');

async function exportFiles({ path, folder, discard }: { path: string; folder?: string; discard?: boolean }): Promise<string> {
  const scope = treeScope(path);
  if (!resolve(scope).container) throw new ToolError(missing(resolve(scope).base));
  const into = await copiesFolder(folder);
  const fsys = disk();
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
  const manifest = await loadManifest(into);
  // copies from an earlier export: a change made there and never imported would be lost
  const old = Object.entries(manifest).filter(([, m]) => roots.some(root => within(m.path, root)));
  const unsaved: string[] = [];
  if (old.length && !discard) {
    const mtimes = new Map<string, number>();
    for (const root of roots) for (const c of await copiesIn(into, copyPathOf(root))) mtimes.set(c.path, c.mtime);
    await pool(old, 8, async ([copy, m]) => {
      // an unchanged mtime spares the read; anything else (no mtime recorded, a listing that missed the
      // file) is checked by its content
      if (m.mtime !== undefined && mtimes.get(copy) === m.mtime) return;
      const text = await fsys.read(`${into}/${copy}`).catch(() => null);
      if (text !== null && hashText(copyText(text)) !== m.hash) unsaved.push(copy);
    });
    if (unsaved.length) {
      throw new ToolError([
        `${unsaved.length} ${unsaved.length === 1 ? 'copy has' : 'copies have'} changes that were never imported, and exporting again would overwrite them:`,
        ...shown(unsaved.sort().map(c => `- ${into}/${c}`), 10),
        'Bring them back with Import first, or Export with discard: true to drop them.',
      ].join('\n'));
    }
  }
  const stale = new Set(old.map(([copy]) => copy));
  for (const copy of stale) delete manifest[copy];
  const copies = assignCopyPaths(picked.map(p => p.path), Object.keys(manifest));
  const list = picked.map((p, i) => ({ ...p, copy: copies[i] }));
  // what the files were, kept for rewinding the ones written
  const befores = new Map<string, string | null>();
  await pool(list, 8, async p => void befores.set(p.copy, await fsys.read(`${into}/${p.copy}`).catch(() => null)));
  // written together: outside Lyra's own folders, the user is asked once for all of them
  let written: Set<string>;
  if (fsys.writeMany) written = new Set(await onDisk(() => fsys.writeMany!(list.map(p => ({ path: `${into}/${p.copy}`, text: p.text })))));
  else {
    await pool(list, 8, async p => void (await onDisk(() => fsys.write(`${into}/${p.copy}`, p.text))));
    written = new Set(list.map(p => `${into}/${p.copy}`));
  }
  for (const p of list) {
    const before = befores.get(p.copy) ?? null;
    if (written.has(`${into}/${p.copy}`) && before !== p.text) await keepChange({ path: `${into}/${p.copy}`, type: 'write', before, after: p.text });
  }
  for (const p of list) {
    if (!written.has(`${into}/${p.copy}`)) continue;
    manifest[p.copy] = { path: p.path, hash: hashText(p.text) };
    stale.delete(p.copy);
  }
  for (const copy of stale) await fsys.remove(`${into}/${copy}`).catch(() => false);
  for (const root of roots) for (const c of await copiesIn(into, copyPathOf(root))) if (manifest[c.path]) manifest[c.path].mtime = c.mtime;
  await saveManifest(into, manifest);
  const renamed = list.filter(p => p.path !== p.copy);
  const lines = scopes.map((s, i) => {
    const n = list.filter(p => within(p.path, roots[i]) && written.has(`${into}/${p.copy}`)).length;
    return `${i ? 'With its bound worldbook: exported' : 'Exported'} ${n} ${n === 1 ? 'file' : 'files'} of ${roots[i]} to ${into}/${copyPathOf(roots[i])}`;
  });
  const declined = list.length - list.filter(p => written.has(`${into}/${p.copy}`)).length;
  if (declined) lines.push(`${declined} ${declined === 1 ? 'file was' : 'files were'} not written: the user did not allow them`);
  if (pictures) lines.push(`${pictures} image ${pictures === 1 ? 'entry was' : 'entries were'} left out: pictures are not copied`);
  if (renamed.length) {
    const p = renamed[0];
    lines.push(`${renamed.length} ${renamed.length === 1 ? 'name has' : 'names have'} characters a file name cannot hold, written full-width in the copy (such as ${p.path} → ${p.copy}; the full map is ${await manifestOf(into)}). Import maps them back, and a new file in such a folder goes to the folder's real name; a new file's own name is used as written.`);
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

async function importFiles({ path, folder, delete: remove, dry_run }: { path: string; folder?: string; delete?: boolean; dry_run?: boolean }): Promise<string> {
  const scope = treeScope(path);
  const from = await copiesFolder(folder);
  const fsys = disk();
  const manifest = await loadManifest(from);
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
    let listed = await copiesIn(from, dir);
    if (!listed.length) {
      // one file: under the name it was exported with, or as written
      const copy = Object.entries(manifest).find(([, m]) => m.path === root)?.[0] ?? dir;
      const text = await fsys.read(`${from}/${copy}`).catch(() => null);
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
        const text = await fsys.read(`${from}/${f.path}`);
        if (text !== null) copies.push({ copy: f.path, text: copyText(text) });
      } catch {
        failed.push(`${from}/${f.path}: not a text file`);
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
        if (saved.text !== s.text) await fsys.write(`${from}/${s.copy}`, saved.text).catch(() => {});
        manifest[s.copy] = { path: `${base}/${rel}`, hash: hashText(saved.text) };
        issues.push(...(await checkFile({ path: `${base}/${rel}`, file: saved })));
      }
    }
    for (const f of await copiesIn(from, dir)) {
      if (!manifest[f.path]) continue;
      if (unsynced.has(f.path)) delete manifest[f.path].mtime;
      else manifest[f.path].mtime = f.mtime;
    }
  }
  if (!found) throw new ToolError(`there is no copy at ${from}/${copyPathOf(scope)}: Export ${scope} first, or write new files there`);
  if (!dry_run) await saveManifest(from, manifest);

  const lines: string[] = [];
  if (dry_run) {
    lines.push(`Nothing was changed (dry_run). Importing ${from}/${copyPathOf(scope)} would: ${planned.length ? '' : 'change nothing'}`, ...shown(planned.map(p => `- ${p}`), 60), `${counts.unchanged} unchanged`);
  } else {
    lines.push(`Imported ${from}/${copyPathOf(scope)} into ${roots.join(' and ')}: ${counts.create} created, ${counts.update} updated, ${counts.delete} deleted, ${counts.unchanged} unchanged`);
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

/** the index of Lyra's memory, in its folder (disk.ts memoryDir), which she keeps with the file tools */
const MEMORY_FILE = 'MEMORY.md';
const MEMORY_PROMPT = 'lyra-memory';
const MEMORY_MAX = 8000;

/**
 * Puts the memory index before the chat's first message: Lyra's own, or that of the chat's working
 * directory. It is read when the chat opens and stays as it was while the chat goes on, whatever Lyra
 * saves meanwhile: a prompt that changed mid-chat would lose the prompt cache of everything after it.
 */
async function showMemory(): Promise<void> {
  if (!ctx().files) return;
  let index: string;
  try {
    index = `${await memoryDir()}/${MEMORY_FILE}`;
  } catch {
    return;
  }
  const text = ((await disk().read(index).catch(() => null)) ?? '').trim();
  const body = text.length > MEMORY_MAX ? `${text.slice(0, MEMORY_MAX)}\n… (the index is ${text.length} characters; the rest is in ${index})` : text;
  const cwd = workingDirectory();
  g.injectPrompts([{ id: MEMORY_PROMPT, position: 'in_chat', depth: 9999, role: 'system', should_scan: false, content: [
    '<memory-index>',
    `${index}, the index of what you saved in earlier chats${cwd ? ` working in ${cwd}` : ''}, as it was when this chat opened:`,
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
      'Reads a file: a file of myTavern\'s file tree, or a file on this computer.',
      '',
      'The file tree holds myTavern\'s character cards, worldbooks, presets and chats, read and written as files:',
      '- characters/<name>/: character.yaml (name (read-only), creator, version, worldbook = the bound book), description.txt, creator_notes.txt (shown to players, not sent to the AI), greetings/0.txt… (0 is the first message, 1 on are alternate greetings), regex/<name>.txt, scripts/[<folder>/]<name>.js (Tavern Helper scripts), variables.yaml (character variables), legacy/ (personality, scenario and other old fields; read-only)',
      '- worldbooks/<book>/[<folder>/…/]<entry>.<type>: folders nest and only organize the book (they change nothing about activation or order of insertion). The extension is the entry\'s type, part of its name as in a file manager: .txt (plain text; left out of the name), .md, .json, .yaml, .html, .xml tell what the content is (it is sent as text all the same). .png, .jpg, .webp, .gif are image entries: they activate like any entry and their picture goes with the user message where they are placed; their content is the caption, Read shows the picture, and a picture on disk becomes one with Move to worldbooks/<book>/<name>.png',
      '- presets/<preset>/parameters.yaml (request parameters) and <prompt>.txt (markers such as chatHistory can only be reordered and switched on or off)',
      '- chats/<name>/<chat>.txt (each message under a "----- #n name (role) -----" line) and <chat>.variables.yaml (the chat\'s variables and those of its latest message that has any): the saved chats of a character card, read-only',
      'Entries, regexes, scripts and preset prompts start with a settings block — YAML between two --- lines, in Tavern Helper\'s object shapes, listing only values that differ from the defaults — and the body follows. The shapes: the docs page Lyra/File format.md. myTavern\'s docs are worldbooks/Lyra/; their index is in your context.',
      '',
      'A file on this computer is named by its absolute path (D:/games/snake/index.html, /home/me/notes.md). When the chat has a working directory, a relative path that does not start with characters/, worldbooks/, presets/ or chats/ is taken from it (./characters/… names a folder of that name there). The chat\'s folders (its working directory, the directories added to it, its scratch folder) and your home are read without asking; anywhere else the user is asked first.',
      '',
      'Usage:',
      '- Each line comes back as its number, a tab, and the line, as cat -n shows it. The numbers are not part of the file: leave them out of old_string and of anything you write.',
      '- Edit and Write refuse to change an existing file you have not read, or that changed since. Any part counts as read: a range of lines or characters is enough. After the page reloads, the chat changes or older context is summarized, read it again.',
      '- One read returns at most 20000 characters, with or without limit; the rest comes back as a note: continue with offset (the first line, from 1) and limit (lines). When you know which part you need, read only that part.',
      '- A file of few, very long lines (a bundled script, minified code) is read by characters instead: char_offset (from 0) and char_limit. Grep shows where a match is in such a line as [char N].',
      '- A picture on disk (png, jpg, webp, gif) comes back as the picture itself, for you to look at: a screenshot you took with mt-eval --shot, or one the user has. Each picture costs about 1-1.6k tokens.',
      '- The first file you read in a subfolder of the working directory brings that subfolder\'s LYRA.md along, if it has one: instructions for the files there.',
      '- A tool result over 20000 characters is saved to the chat\'s scratch folder; read it here with offset/limit, or Grep it.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file: a tree path such as characters/<name>/description.txt, or a path on disk'), offset: { type: 'integer', description: 'First line to read, from 1' }, limit: { type: 'integer', description: 'Number of lines' }, char_offset: { type: 'integer', description: 'Read by characters instead of lines: the first character, from 0' }, char_limit: { type: 'integer', description: 'Number of characters; default and at most 20000' } }, required: ['file_path'] },
  },
  {
    name: 'Write', run: writeFile,
    format: (a: any) => `Write ${a.file_path ?? ''}`,
    description: lines(
      'Creates a file, or replaces a whole file: in the file tree or on disk.',
      '',
      'When to use: a new file, or rewriting most of one. To change part of a file, use Edit.',
      '',
      'Usage:',
      '- Replacing an existing file requires having read it (any part), unchanged since; otherwise the write is refused.',
      '- In the file tree, the path decides what is created: characters/<name>/character.yaml creates a character card; worldbooks/<book>/[<folder>/…]<entry>.<type> creates an entry of that type (and its folders, and the book when it does not exist); greetings/<n>.txt must follow the last number. chats/ is read-only. A path on disk is a plain file; missing folders are made.',
      '- Entries, regexes, scripts and preset prompts must start with a settings block (two --- lines, even with nothing between them). Write only values that differ from the defaults; the result shows the settings as saved. Shapes: the docs page Lyra/File format.md.',
      '- One reply can only output so much: write a long file (a large UI, a long script, a game\'s code) in parts with append: true, each part a complete unit (a function, a CSS block, a component). A file cut off mid-way is broken.',
      '- Checks run on what was saved in the file tree (regexes compile, scripts and EJS parse, entries can activate, UI regexes will render) and their errors and warnings come back with the result: fix errors before moving on. They do not show what the AI does or how a UI looks: try that with Eval.',
      '- A file on disk keeps its line ends (\\r\\n stays \\r\\n). Outside your own folders the user may be shown the change and asked first; when they decline, the result says so.',
      '- The version before each change is kept in the file history: history/ in your home, under the file\'s tree path (history/worldbooks/<book>/…) or its path on disk (history/files/D/games/…). To take a change back, Read a version there and Write it back.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file'), content: { type: 'string', description: 'The whole file; with append, the part to add to the end' }, append: { type: 'boolean', description: 'Add content to the end of the existing file' } }, required: ['file_path', 'content'] },
  },
  {
    name: 'Edit', run: editFile,
    format: (a: any) => `Edit ${a.file_path ?? ''}`,
    description: lines(
      'Replaces old_string with new_string in a file (in the file tree or on disk), and returns the lines around the change, numbered as Read numbers them, so you can check it without reading the file again.',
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
      'Deletes one file: an entry, regex, script, greeting, preset prompt or variables.yaml, or a file on disk. Whole character cards, worldbooks and presets cannot be deleted with tools.',
      '',
      '- Deleting what the user wrote needs their agreement first.',
      '- Deleting a greeting renumbers the ones after it.',
      '- The deleted text is kept in the file history (history/ in your home).',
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
      '- In the file tree, moves stay within one character card, worldbook or preset; scripts can move into and out of folders.',
      '- A worldbook folder moves (or is renamed) with every entry in it: file_path is the folder, destination its new path. An entry moves to another folder with a destination in that folder; before must be in the folder it moves to.',
      '- A file or folder on disk moves to another path on disk. A picture on disk moves into a worldbook as an image entry: destination worldbooks/<book>/<name>.png.',
    ),
    parameters: { type: 'object', properties: { file_path: path('The file (or folder) to move'), destination: path('Its new path'), before: path('Move it in front of this file or folder') }, required: ['file_path'] },
  },
  {
    name: 'Glob', run: glob, readOnly: true,
    format: (a: any) => `Glob ${[a.path, a.pattern].filter(Boolean).join('/') || '/'}`,
    description: lines(
      'Lists the files whose paths match a glob pattern: in the file tree, as a tree with each file\'s state and size; on disk, their paths, newest first.',
      '',
      'Usage:',
      '- * matches within one path segment, ** across segments, ? one character, {a,b} either, [abc] one of them.',
      '- In the file tree: worldbooks/<book>/**/*.md, characters/*, presets/<preset>/*.txt, chats/<name>/*.txt. A pattern without wildcards lists that directory, such as characters/<name> or worldbooks/<book>/<folder>. No pattern lists the roots. path is put in front of pattern. A listing over 400 lines shows one level only: narrow the pattern.',
      '- On disk: path is a folder and pattern is matched under it (**/*.js), or the pattern is absolute (D:/games/snake/src/**/*.ts). When the chat has a working directory, a pattern that does not start with a root of the file tree is matched there. At most 100 paths come back; what a .gitignore leaves out, .git and node_modules are skipped (unless the pattern names node_modules). A folder without a pattern lists its entries.',
      '- To find text inside files, use Grep; to read a file, Read.',
    ),
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'The glob pattern, such as worldbooks/<book>/**/*.md or **/*.js' }, path: path('A directory to search in: of the file tree (put in front of pattern) or on disk') } },
  },
  {
    name: 'Grep', run: grep, readOnly: true,
    format: (a: any) => `Grep ${a.pattern}${a.path ? ` in ${a.path}` : ''}`,
    description: lines(
      'Searches file contents with a regular expression (JavaScript syntax), line by line: in the file tree or on disk.',
      '',
      'When to use: finding where a variable, tag, entry, function or phrase is used; looking something up in the docs (path: worldbooks/Lyra) or in the chats (path: chats/<name>). For counting, cross-checking or anything beyond finding lines, use Bash (on the file tree, after Export).',
      '',
      'Usage:',
      '- output_mode: files_with_matches (the default) lists the matching files; content shows the matching lines with their numbers; count gives the number of matches in each file.',
      '- -i ignores case. -C adds that many lines of context before and after each match (content only).',
      '- path narrows it: worldbooks/<book>, characters/<name> (with its bound worldbook), characters/<name>/regex, chats/<name>, one file or a root of the file tree; or a folder or file on disk. Without path: the working directory when the chat has one, else the whole file tree but the chats, which is slow. glob filters the files: *.md, scripts/*.js.',
      '- In the file tree, a match shows as "12: text" and context as "12- text"; a line over 300 characters is not shown whole: each match comes with the text around it, as "12 [char N]: …text…", N being where that text starts in the file. Read more around it with char_offset.',
      '- On disk the search is as ripgrep\'s: files newest first, lines as path:12:text (context path-12-text, groups apart by --), a long line as [char N] and the text around its first match. There, type (js, ts, py, css, html, md, json…) narrows by language, -A and -B give context after and before only, and multiline lets a match span lines (. matches newlines). What a .gitignore leaves out, .git and node_modules are skipped.',
      '- At most head_limit result lines (150 by default, and 20000 characters) come back at a time; the result says where to continue with offset. A narrower search is usually better than paging through a broad one.',
    ),
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'The regular expression to search for' }, path: path('Where to search'),
        glob: { type: 'string', description: 'Only files matching this glob, such as *.md' },
        output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'], description: 'What to show; default files_with_matches' },
        '-i': { type: 'boolean', description: 'Ignore case' }, '-C': { type: 'integer', description: `Lines of context around each match, 0-${MAX_CONTEXT} (content only)` },
        '-A': { type: 'integer', description: 'Lines of context after each match (on disk, content only)' }, '-B': { type: 'integer', description: 'Lines of context before each match (on disk, content only)' },
        type: { type: 'string', description: 'Only files of this language, such as js, ts, py, css (on disk)' },
        multiline: { type: 'boolean', description: 'Let a match span lines (on disk)' },
        head_limit: { type: 'integer', description: 'Result lines to show; default 150' }, offset: { type: 'integer', description: 'Result lines to skip, to continue a long result' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'Export', run: exportFiles,
    format: (a: any) => `Export ${a.path ?? ''}${a.folder ? ` → ${a.folder}` : ''}`,
    description: lines(
      'Copies a character card, worldbook or preset (or a folder or file in one) out of the file tree into a folder on disk, as real files commands, scripts and editors can work on: characters/<name>/scripts/x.js becomes <folder>/characters/<name>/scripts/x.js. Each copy is the file\'s text, as Read shows it without the line numbers. A whole character card is exported with its bound worldbook.',
      '',
      'When to use: work a command or a script does better than one tool call a file — grep, counting and cross-checking over a whole book; reading a large bundled script with your own code; changing many files by rule; generating many entries from data with a script; keeping a character card as files in a folder of the user\'s (a git repository). For a few files, Read and Edit are simpler.',
      '',
      'Usage:',
      '- folder is where the copies go: the chat\'s scratch folder\'s tree/ unless you give one (absolute, or in the working directory). Import takes the same folder. Which copy is which file is kept in your home, so the folder holds only the copies.',
      '- The copies are not live: myTavern sees a change only after Import, and a copy does not follow later changes in myTavern. Export again to refresh it.',
      '- Exporting over copies you changed and did not import is refused, to keep the changes: Import them first, or pass discard: true to drop them.',
      '- Image entries are left out. Characters a file name cannot hold (< > : " | ? * \\) are written full-width in the copy (D1| becomes D1｜); Import maps them back.',
      '- Outside your own folders the user may be shown the files and asked first, once for all of them.',
    ),
    parameters: { type: 'object', properties: { path: path('What to export: characters/<name>, worldbooks/<book>, presets/<preset>, or a folder or file in one'), folder: path('The folder on disk to copy into; default the chat\'s scratch folder\'s tree/'), discard: { type: 'boolean', description: 'Overwrite copies that have changes never imported' } }, required: ['path'] },
  },
  {
    name: 'Import', run: importFiles,
    format: (a: any) => `Import ${a.path ?? ''}${a.folder ? ` ← ${a.folder}` : ''}${a.dry_run ? ' (dry run)' : ''}`,
    description: lines(
      'Brings a working copy back from its folder on disk into the file tree: files changed in the copy are saved, new files are created, through the same saving and checks as Write. path is the tree path (worldbooks/<book>, characters/<name>/scripts, one file), as given to Export; folder the folder given to Export (by default the chat\'s scratch folder\'s tree/).',
      '',
      'Usage:',
      '- Only what differs from the export is written; unchanged files are not touched. A worldbook is saved once for all its files.',
      '- A file that changed in myTavern after the export is a conflict and is not written: the result says which, and what to do.',
      '- New files need not be exported first: write them under <folder>/<tree path> in the file format (entries, regexes, scripts and preset prompts start with a settings block) and import. worldbooks/<new book>/… creates the book; characters/<new name>/character.yaml creates the character card.',
      '- A new file placed in an exported folder whose name was written full-width (…/D1｜/) goes to that folder\'s real name (D1|); a new folder\'s name and a new file\'s own name are used as written. The result lists every file created, by its path in myTavern; rename one with Move.',
      '- Files deleted from the copy stay in myTavern unless delete: true; deleting what the user wrote needs their agreement first.',
      '- dry_run reports what would be created, updated and deleted without changing anything: use it before a large import.',
      '- The result lists the checks\' errors and warnings for what was saved: fix errors before moving on.',
    ),
    parameters: { type: 'object', properties: { path: path('The tree path to bring back, such as worldbooks/<book>'), folder: path('The folder on disk the copy is in; default the chat\'s scratch folder\'s tree/'), delete: { type: 'boolean', description: 'Also delete from myTavern the exported files that are gone from the copy' }, dry_run: { type: 'boolean', description: 'Report what would change, change nothing' } }, required: ['path'] },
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
  const all = [...TOOLS, ...SLASH_TOOLS, ...SHELL_TOOLS, ...EVAL_TOOLS, ...AGENT_TOOLS, ...WEB_TOOLS, ...PLAN_TOOLS];
  installStrings();
  // the tools are the page's, not the script's: when the script stops (another character opened, the script
  // turned off) they go with it, or other chats would be offered tools that can no longer run
  window.addEventListener('pagehide', () => {
    for (const t of all) st.unregisterFunctionTool(t.name);
  });
  for (const t of all) {
    st.registerFunctionTool({
      name: t.name,
      description: t.description,
      parameters: t.parameters as unknown as Record<string, unknown>,
      formatMessage: (args: any) => t.format(args ?? {}),
      // calls that only read run together when the model makes several in one step
      readOnly: 'readOnly' in t ? t.readOnly : undefined,
      ...('shouldRegister' in t ? { shouldRegister: t.shouldRegister } : {}),
      action: async (args: any) => {
        try {
          const out = await (t.run as (a: any) => Promise<unknown>)(args ?? {});
          // Read keeps itself under the limit and is how a spilled result is read back
          if (typeof out !== 'string' || t.name === 'Read') return out;
          return await spill(t.name, out, st.files ? async (name, text) => {
            const where = `${await scratch()}/${name}`;
            await disk().write(where, text);
            return where;
          } : undefined);
        } catch (err) {
          return `Failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      },
    });
  }
  installInit();
  installPermissions();
  installRewind();
  showTodos(storedTodos());
  void moveOldFolders().then(() => Promise.all([showMemory(), showContext()]));
  g.eventOn(g.tavern_events.CHAT_CHANGED, () => {
    seen.clear();
    forgetInstructions();
    todosPending = false;
    showTodos(storedTodos());
    void showMemory();
    void showContext();
  });
  // the user opened another folder for the chat, or added one: the environment and memory follow
  g.eventOn('mytavern_folders_changed', () => {
    forgetInstructions();
    void showMemory();
    void showContext();
  });
  // older messages were replaced by a summary: the file texts read there are no longer in the context
  g.eventOn('mytavern_context_compacted', () => {
    seen.clear();
    forgetInstructions();
  });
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
