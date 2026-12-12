/**
 * How much of a tool result goes into the context. Each tool keeps its own output under OUTPUT_LIMIT
 * (pages, folds, caps); spill() is the net under them all: a result still over the limit is saved whole
 * to the chat's scratch folder, and the context gets its start and where the rest is.
 */
import type { FileRec } from './store';

/** characters of a tool result in the context (Chinese text is about a token a character) */
export const OUTPUT_LIMIT = 20000;
/** lines of a Glob listing before it folds to one level */
export const LIST_LINES = 400;
/** what a spilled result shows of its start */
const PREVIEW = 2000;
export const SPILL_DIR = 'tool-results';
let spills = 0;

/** `text` cut to `max` characters at a line end where there is one in the second half. */
export function headOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf('\n', max);
  return text.slice(0, cut > max / 2 ? cut : max);
}

/**
 * A result over OUTPUT_LIMIT: saved whole through `save` (given a name such as tool-results/x.txt, it
 * returns where the file is), replaced by a note and its start. Without `save`, its start only.
 */
export async function spill(tool: string, text: string, save?: (name: string, text: string) => Promise<string>): Promise<string> {
  if (text.length <= OUTPUT_LIMIT) return text;
  const size = `The result is ${text.length} characters, over the ${OUTPUT_LIMIT} a tool result may take.`;
  if (save) {
    // calls running together may spill in the same millisecond
    const name = `${SPILL_DIR}/${tool}-${Date.now()}-${++spills}.txt`;
    try {
      const where = await save(name, text);
      return `${size} The whole result is saved to ${where}: read the part you need with Read offset/limit, or Grep it.\nIts start:\n${headOf(text, PREVIEW)}\n…`;
    } catch { /* fall through to the start only */ }
  }
  return `${headOf(text, OUTPUT_LIMIT)}\n… (${size} The rest is not shown: narrow the call.)`;
}

/** Characters char_offset… of `text` (from 0), at most OUTPUT_LIMIT: for a file of few, very long lines. */
export function readChars(text: string, charOffset: number, charLimit?: number): string {
  const start = Math.max(0, Math.floor(Number(charOffset)) || 0);
  if (start >= text.length) throw new Error(`the file has only ${text.length} characters`);
  const size = Math.min(OUTPUT_LIMIT, Math.max(1, Math.floor(Number(charLimit ?? OUTPUT_LIMIT)) || OUTPUT_LIMIT));
  const end = Math.min(text.length, start + size);
  return `(characters ${start}-${end - 1} of ${text.length})\n${text.slice(start, end)}${end < text.length ? `\n… (continue with char_offset: ${end})` : ''}`;
}

/** A line as Read shows it: its number (padded to `width`), a tab, the text — as cat -n does. */
export const numbered = (n: number, line: string, width: number) => `${String(n).padStart(width)}\t${line}`;

/**
 * Lines offset..offset+limit-1 of `text` (from 1; default all), numbered, at most OUTPUT_LIMIT characters
 * of them, with where to go on; null when offset is past the end. A line longer than the whole budget
 * shows its start.
 */
export function readLines(text: string, offset?: number, limit?: number): string | null {
  const lines = text.split('\n');
  const ranged = offset !== undefined || limit !== undefined;
  const start = Math.max(1, Math.floor(offset ?? 1));
  if (start > lines.length) return null;
  const end = Math.min(lines.length, start - 1 + Math.max(1, Math.floor(limit ?? lines.length)));
  const width = String(end).length;
  const out: string[] = [];
  let used = 0, n = start;
  while (n <= end && used + width + lines[n - 1].length + 2 <= OUTPUT_LIMIT) { out.push(numbered(n, lines[n - 1], width)); used += width + lines[n - 1].length + 2; n++; }
  let note = '';
  if (!out.length) {
    // one line over the whole budget (minified code, a long paragraph)
    const line = lines[start - 1];
    const head = headOf(line, OUTPUT_LIMIT);
    out.push(numbered(start, head, width));
    n = start + 1;
    note = `\n… (line ${start} is ${line.length} characters; its first ${head.length} are shown: Grep gives where a match is in such a line (char N); read around it with char_offset)`;
  }
  const last = n - 1;
  if (last < end) note += `\n… (lines ${last + 1}-${end} not shown: a read returns at most ${OUTPUT_LIMIT} characters; continue with offset: ${last + 1})`;
  else if (ranged && end < lines.length) note += `\n… (lines ${end + 1}-${lines.length} not read: continue with offset: ${end + 1})`;
  const head = ranged || last < lines.length ? `(lines ${start}-${last} of ${lines.length}, ${text.length} characters)\n` : '';
  return `${head}${out.join('\n')}${note}`;
}

/** The files under `prefix` as an indented tree, folders with their file counts. */
export function tree(files: FileRec[], prefix: string): string[] {
  const lines: string[] = [];
  const counts = new Map<string, number>();
  for (const f of files) {
    const parts = f.rel.slice(prefix.length).split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      counts.set(dir, (counts.get(dir) ?? 0) + 1);
    }
  }
  let dirs: string[] = [];
  for (const f of files) {
    const parts = f.rel.slice(prefix.length).split('/');
    const name = parts.pop()!;
    let depth = 0;
    while (depth < parts.length && dirs[depth] === parts[depth]) depth++;
    for (let i = depth; i < parts.length; i++) lines.push(`${'  '.repeat(i)}${parts[i]}/ ${counts.get(parts.slice(0, i + 1).join('/'))}`);
    dirs = parts;
    lines.push(`${'  '.repeat(parts.length)}${name}${fileLabel(f)}`);
  }
  return lines;
}

const fileLabel = (f: FileRec) => `${f.flags.length ? ` ${f.flags.join(' ')}` : ''}${f.kind === 'info' ? '' : ` ${f.size} chars`}`;

/**
 * A listing within LIST_LINES: the whole tree; over it, one level (the files here and each folder with
 * its count), and over that too, the first LIST_LINES of that level. `dir` is the listed path, for the hint.
 */
export function listing(files: FileRec[], prefix: string, dir: string): string[] {
  const full = tree(files, prefix);
  if (full.length <= LIST_LINES) return full;
  const level: string[] = [];
  const folders = new Map<string, number>();
  for (const f of files) {
    const rest = f.rel.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash < 0) { level.push(`${rest}${fileLabel(f)}`); continue; }
    const name = rest.slice(0, slash);
    if (!folders.has(name)) level.push(name);
    folders.set(name, (folders.get(name) ?? 0) + 1);
  }
  const lines = level.map(l => (folders.has(l) ? `${l}/ ${folders.get(l)}` : l));
  const first = [...folders.keys()][0];
  const how = first ? `list a folder, such as ${dir.replace(/\/$/, '')}/${first}, or narrow the pattern` : 'narrow the pattern';
  const shown = lines.slice(0, LIST_LINES);
  const out = [`(${full.length} lines in full, over the ${LIST_LINES} a listing shows: one level is shown; ${how})`, ...shown];
  if (lines.length > shown.length) out.push(`… ${lines.length - shown.length} more not shown: ${how}`);
  return out;
}
