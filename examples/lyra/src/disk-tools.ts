/**
 * The file tools on files on disk (disk.ts says which paths those are): Read, Write, Edit, Delete, Move,
 * Glob and Grep as Claude Code has them, by absolute path. The same rules as on the file tree: a file is
 * read before it is changed, and its text before each change is kept in the file history.
 */
import { disk, joinEnds, normalize, onDisk, splitEnds, textOf, within, workingDirectory, type Ends } from './disk';
import { leadingFlags } from './find';
import { remember } from './history';
import { keepChange } from './rewind';
import { OUTPUT_LIMIT, readChars, readLines } from './limits';
import { seen } from './reads';
import { ToolError } from './store';

export const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

/** line ends of each file as last read, to write it back with the same */
const endsOf = new Map<string, Ends>();

/** A picture as content parts: the model sees the picture itself (web/st/tool-pictures.ts). */
export async function readPicture(path: string): Promise<Array<Record<string, unknown>>> {
  const url = await onDisk(() => disk().dataUrl(path));
  if (!url) throw new ToolError(`no such file: ${path}`);
  const kb = Math.round((url.length - url.indexOf(',') - 1) * 0.75 / 1024);
  return [{ type: 'text', text: `The picture ${path} (${kb} KB) is attached below.` }, { type: 'image_url', image_url: { url } }];
}

/** A file's text with \n line ends, null when there is none. */
export async function diskText(path: string): Promise<string | null> {
  const raw = await textOf(path);
  if (raw === null) return null;
  const { text, ends } = splitEnds(raw);
  endsOf.set(path, ends);
  return text;
}

// ---- instructions in subfolders ---------------------------------------------------------------

/** the LYRA.md files of subfolders already in the context */
const shownInstructions = new Set<string>();
export const forgetInstructions = (): void => shownInstructions.clear();

/**
 * The LYRA.md files in the folders between the working directory and a file read there, not yet in the
 * context, as Claude Code adds a subfolder's CLAUDE.md when it reads a file in it. The working
 * directory's own is in the context from the start.
 */
async function nestedInstructions(path: string): Promise<string> {
  const cwd = workingDirectory();
  if (!cwd || !within(path, cwd)) return '';
  const out: string[] = [];
  const parts = path.slice(cwd.length + 1).split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const file = `${cwd}/${parts.slice(0, i).join('/')}/LYRA.md`;
    if (shownInstructions.has(file)) continue;
    shownInstructions.add(file);
    const text = await disk().read(file).catch(() => null);
    if (text?.trim()) out.push(`<system-reminder>\nInstructions from ${file}, for the files in its folder (follow them there):\n${text.trim()}\n</system-reminder>`);
  }
  return out.length ? `\n\n${out.join('\n\n')}` : '';
}

// ---- Read, Write, Edit, Delete, Move ------------------------------------------------------------

export async function readDisk(path: string, a: { offset?: number; limit?: number; char_offset?: number; char_limit?: number }): Promise<string | Array<Record<string, unknown>>> {
  if (PICTURE.test(path)) return readPicture(path);
  const text = await diskText(path);
  if (text === null) throw new ToolError(`no such file: ${path}`);
  seen.set(path, text);
  const more = await nestedInstructions(path);
  if (!text) return `(empty file)${more}`;
  if (a.char_offset !== undefined || a.char_limit !== undefined) {
    try {
      return readChars(text, a.char_offset ?? 0, a.char_limit) + more;
    } catch (err) {
      throw new ToolError((err as Error).message);
    }
  }
  const ranged = a.offset !== undefined || a.limit !== undefined;
  const part = readLines(text, ranged ? a.offset : undefined, ranged ? a.limit : undefined);
  if (part === null) throw new ToolError(`the file has only ${text.split('\n').length} lines`);
  return part + more;
}

const NOT_READ = (path: string) => `read ${path} with Read before changing it — any part of it is enough, such as the lines or characters around the change (after the page reloads, the chat changes or older context is summarized, files read before must be read again)`;

/** Write `text` (with \n line ends) to a file on disk; shared by Write and Edit. */
export async function saveDisk(path: string, text: string, done: string, tool: string): Promise<string> {
  const before = await diskText(path);
  if (before) {
    const known = seen.get(path);
    if (known === undefined) throw new ToolError(NOT_READ(path));
    if (known !== before) throw new ToolError(`${path} changed since you last read it: read it again before changing it`);
  }
  const ends = before === null ? null : endsOf.get(path) ?? null;
  await remember([{ path, text: before === null ? null : joinEnds(before, ends) }], tool);
  const { created } = await onDisk(() => disk().write(path, joinEnds(text, ends)));
  await keepChange({ path, type: 'write', before: before === null ? null : joinEnds(before, ends), after: joinEnds(text, ends) });
  seen.set(path, text);
  return `${created ? 'Created' : done} ${path}`;
}

export async function deleteDisk(path: string): Promise<string> {
  const text = await diskText(path);
  if (text === null) throw new ToolError(`no such file: ${path}`);
  await remember([{ path, text: joinEnds(text, endsOf.get(path) ?? null) }], 'Delete');
  if (!(await onDisk(() => disk().remove(path)))) throw new ToolError(`no such file: ${path}`);
  await keepChange({ path, type: 'remove', before: joinEnds(text, endsOf.get(path) ?? null), after: null });
  seen.delete(path);
  return `Deleted ${path}`;
}

export async function moveDisk(from: string, to: string): Promise<string> {
  const f = disk();
  const s = await onDisk(() => f.stat(from));
  if (!s) throw new ToolError(`no such file or folder: ${from}`);
  const raw = s.type === 'file' ? await diskText(from).then(text => (text === null ? null : joinEnds(text, endsOf.get(from) ?? null)), () => null) : null;
  if (raw !== null) await remember([{ path: from, text: raw }, { path: to, text: null }], 'Move');
  await onDisk(() => f.move(from, to));
  // a file moved is one deleted and one made; a folder is moved back as a whole
  if (raw !== null) {
    await keepChange({ path: from, type: 'remove', before: raw, after: null });
    await keepChange({ path: to, type: 'write', before: null, after: raw });
  } else if (s.type === 'dir') await keepChange({ path: from, type: 'move', before: null, after: null, to });
  const known = seen.get(from);
  seen.delete(from);
  if (known !== undefined) seen.set(to, known);
  return `Moved ${from} to ${to}`;
}

// ---- Glob ---------------------------------------------------------------------------------------

const GLOB_LIMIT = 100;
const WILD = /[*?[{]/;

/** A folder's own entries, folders first, as a listing. */
async function listFolder(dir: string): Promise<string> {
  const entries = await onDisk(() => disk().list(dir));
  if (!entries.length) return `${dir}/ is empty`;
  const shown = entries.slice(0, 400).map(e => (e.type === 'dir' ? `${e.name}/` : `${e.name} ${e.size} bytes`));
  if (entries.length > shown.length) shown.push(`… ${entries.length - shown.length} more: narrow it with a pattern`);
  return `${dir}/ ${entries.length} entries\n${shown.join('\n')}`;
}

/**
 * Files under `base` matching `pattern`, newest first, as Claude Code's Glob lists them; a pattern
 * without wildcards is that folder's listing or that file. `.gitignore` is respected.
 */
export async function globDisk(base: string, pattern: string): Promise<string> {
  const p = pattern.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!p || !WILD.test(p)) {
    const target = p ? normalize(`${base}/${p}`) : base;
    const s = await onDisk(() => disk().stat(target));
    if (!s) return `No such file or folder: ${target}`;
    return s.type === 'dir' ? listFolder(target) : `${target} ${s.size} bytes`;
  }
  const { files, truncated } = await onDisk(() => disk().glob({ path: base, pattern: p, limit: GLOB_LIMIT }));
  if (!files.length) return `No files under ${base} match ${p}`;
  return [...files, ...(truncated ? [`(Only the ${GLOB_LIMIT} newest are shown. Use a more specific path or pattern.)`] : [])].join('\n');
}

/** An absolute pattern (D:/games/**\/*.js) as the folder it starts in and the rest. */
export function splitPattern(pattern: string): { base: string; rest: string } {
  const parts = normalize(pattern).split('/');
  const wild = parts.findIndex(x => WILD.test(x));
  if (wild < 0) return { base: normalize(pattern), rest: '' };
  return { base: parts.slice(0, wild).join('/') || '/', rest: parts.slice(wild).join('/') };
}

// ---- Grep ---------------------------------------------------------------------------------------

/** a line longer than this shows the text around its matches */
const LINE_MAX = 300;

/** A matching line as Grep shows it: long ones cut around the first match, with where that text starts. */
function lineText(text: string, re: RegExp | null): string {
  if (text.length <= LINE_MAX) return text;
  const at = re ? Math.max(0, text.search(re)) : 0;
  const start = Math.max(0, at - 100);
  return `[char ${start}] ${start ? '…' : ''}${text.slice(start, start + LINE_MAX)}…`;
}

export interface DiskGrepArgs {
  pattern: string; glob?: string; type?: string; output_mode?: 'content' | 'files_with_matches' | 'count';
  '-i'?: boolean; '-C'?: number; '-A'?: number; '-B'?: number; multiline?: boolean; head_limit?: number; offset?: number;
}

/** Grep over files on disk (server/files.ts does the search, as ripgrep would). */
export async function grepDisk(path: string, a: DiskGrepArgs, defaultLimit: number): Promise<string> {
  const mode = a.output_mode ?? 'files_with_matches';
  const limit = Math.max(1, Math.floor(Number(a.head_limit)) || defaultLimit);
  const offset = Math.max(0, Math.floor(Number(a.offset)) || 0);
  const context = Math.max(0, Math.floor(Number(a['-C'])) || 0);
  // a leading (?i) or (?s), as ripgrep takes them
  const lead = leadingFlags(a.pattern), ignoreCase = !!a['-i'] || lead.flags.includes('i');
  const res = await onDisk(() => disk().grep({
    pattern: lead.pattern, path, glob: a.glob, type: a.type, output: mode, ignoreCase, multiline: !!a.multiline || lead.flags.includes('s'),
    before: Math.max(context, Math.floor(Number(a['-B'])) || 0), after: Math.max(context, Math.floor(Number(a['-A'])) || 0),
    limit, offset,
  }));
  const more = res.truncated ? `\n… (continue with offset: ${offset + limit}; or narrow path, glob or the pattern)` : '';
  if (res.mode === 'files_with_matches') {
    const files = res.files ?? [];
    if (!files.length) return offset ? 'No more files' : `No files under ${path} match ${a.pattern}`;
    return `Found ${files.length}${res.truncated ? '+' : ''} ${files.length === 1 ? 'file' : 'files'}${offset ? ` (from ${offset + 1})` : ''}\n${files.join('\n')}${more}`;
  }
  if (res.mode === 'count') {
    const counts = res.counts ?? [];
    if (!counts.length) return offset ? 'No more files' : `No matches for ${a.pattern} under ${path}`;
    return `${counts.map(c => `${c.path}:${c.count}`).join('\n')}${more}`;
  }
  const lines = res.lines ?? [];
  if (!lines.length) return offset ? 'No more lines' : `No matches for ${a.pattern} under ${path}`;
  let re: RegExp | null = null;
  try { re = new RegExp(lead.pattern, ignoreCase ? 'i' : ''); } catch { /* the server took it; a cut line starts at its beginning */ }
  const out: string[] = [];
  let size = 0;
  for (const l of lines) {
    const row = 'gap' in l ? '--' : `${l.path}${l.match ? ':' : '-'}${l.line}${l.match ? ':' : '-'}${lineText(l.text, l.match ? re : null)}`;
    size += row.length + 1;
    if (size > OUTPUT_LIMIT - 500) {
      out.push(`… (the result is over ${OUTPUT_LIMIT} characters: narrow the search, or page with head_limit and offset)`);
      break;
    }
    out.push(row);
  }
  return `${out.join('\n')}${more}`;
}
