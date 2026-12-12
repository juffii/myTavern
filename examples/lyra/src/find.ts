/** Searching a file's text: the matches of a pattern as grep-like lines, long lines cut around each match. */

/** where a pattern matches in a line: [start, end) of each match, the first 20 */
export type Finder = (line: string) => Array<[number, number]>;

const PER_LINE = 20;
/** a line over this is shown as windows around its matches, not whole */
export const LONG_LINE = 300;
/** characters shown on each side of a match in a long line */
const AROUND = 120;
/** windows shown of one long line */
const WINDOWS = 3;
/** a context line is cut to this */
const CONTEXT_WIDTH = 240;
export const MAX_CONTEXT = 5;

/**
 * A regular expression that starts with ripgrep's flag group, `(?i)`, `(?s)`, `(?is)` …: the rest of it
 * and the flags as JavaScript's. JavaScript has no such group and rejects it; models write it from habit.
 */
export function leadingFlags(pattern: string): { pattern: string; flags: string } {
  const group = pattern.match(/^\(\?([ims]+)\)(?=.)/s);
  return group ? { pattern: pattern.slice(group[0].length), flags: [...new Set(group[1])].join('') } : { pattern, flags: '' };
}

/** `pattern` is text (case-insensitive) or /regex/flags; an invalid regex throws. */
export function finder(pattern: string): Finder {
  const re = pattern.match(/^\/(.+)\/([a-z]*)$/is);
  if (re) {
    const regex = new RegExp(re[1], [...new Set(`${re[2].replace(/[gy]/g, '')}g`)].join(''));
    return line => {
      const out: Array<[number, number]> = [];
      regex.lastIndex = 0;
      for (let m: RegExpExecArray | null; out.length < PER_LINE && (m = regex.exec(line));) {
        out.push([m.index, m.index + m[0].length]);
        if (!m[0].length) regex.lastIndex++;
      }
      return out;
    };
  }
  const needle = pattern.toLowerCase();
  return line => {
    const low = line.toLowerCase();
    const out: Array<[number, number]> = [];
    for (let at = low.indexOf(needle); at >= 0 && out.length < PER_LINE; at = low.indexOf(needle, at + needle.length)) out.push([at, at + needle.length]);
    return out;
  };
}

const clip = (line: string, max: number) => (line.length > max ? `${line.slice(0, max)}…` : line);

/** A long line as windows around its matches; `start` is the line's first character in the file. */
function windows(n: number, line: string, spans: Array<[number, number]>, start: number): string[] {
  const merged: Array<[number, number]> = [];
  for (const [a, b] of spans) {
    const from = Math.max(0, a - AROUND), to = Math.min(line.length, b + AROUND);
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const out = merged.slice(0, WINDOWS).map(([from, to]) => `  ${n} [char ${start + from}]: ${from > 0 ? '…' : ''}${line.slice(from, Math.min(to, from + AROUND * 6))}${to < line.length ? '…' : ''}`);
  if (merged.length > WINDOWS) out.push(`  ${n}: … more matches further along this line (${line.length} characters)`);
  return out;
}

/**
 * The matches in `text`: `count` matching lines, and `lines` to show — "  12: text" for a match,
 * "  11- text" for a context line, "  --" between groups, and for a line over LONG_LINE characters
 * "  12 [char N]: …window…" around each match, N being where the window starts in the file (Read's
 * char_offset).
 */
export function matchLines(text: string, find: Finder, context = 0): { count: number; lines: string[] } {
  const all = text.split('\n');
  const starts: number[] = [];
  const hits = new Map<number, Array<[number, number]>>();
  let offset = 0;
  all.forEach((line, i) => {
    starts.push(offset);
    offset += line.length + 1;
    const spans = find(line);
    if (spans.length) hits.set(i, spans);
  });
  const around = Math.max(0, Math.min(MAX_CONTEXT, Math.floor(context) || 0));
  const lines: string[] = [];
  let shown = -1;
  for (const i of hits.keys()) {
    const from = Math.max(shown + 1, i - around);
    if (around && shown >= 0 && from > shown + 1) lines.push('  --');
    for (let k = from; k < i; k++) lines.push(`  ${k + 1}- ${clip(all[k], CONTEXT_WIDTH)}`);
    const line = all[i];
    if (line.length > LONG_LINE) lines.push(...windows(i + 1, line, hits.get(i)!, starts[i]));
    else lines.push(`  ${i + 1}: ${line}`);
    shown = i;
    for (let k = i + 1; k <= Math.min(all.length - 1, i + around) && !hits.has(k); k++) {
      lines.push(`  ${k + 1}- ${clip(all[k], CONTEXT_WIDTH)}`);
      shown = k;
    }
  }
  return { count: hits.size, lines };
}
