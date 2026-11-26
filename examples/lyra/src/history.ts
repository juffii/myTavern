/**
 * File history: every change the file tools make (Write, Edit, Delete, Move, Import) first keeps the file's
 * text as it was, so a change can be looked at and taken back without a snapshot made beforehand. Each
 * version is a plain file under workspace/.lyra/history/, at the file's tree path: the folder
 * .lyra/history/worldbooks/<book>/<entry>.md/ holds that entry's versions, named by time and the tool whose
 * change came after (2026-11-26T14-05-33-120 Edit.txt). A file that did not exist before the change is kept
 * as an empty "… (absent).txt". Glob and Read find them; restoring is writing one back. index.json lists the
 * versions for pruning.
 */
import { ctx } from './env';
import { hashText, pool, safeName, STATE_DIR } from './copies';

export const HISTORY_DIR = `${STATE_DIR}/history`;
const INDEX = `${HISTORY_DIR}/index.json`;
/** versions kept per file, and in all (by size) */
const PER_FILE = 20;
const TOTAL_BYTES = 200_000_000;

export interface Version {
  /** where it is kept, from the workspace root */
  file: string;
  /** ms since epoch */
  at: number;
  /** the tool whose change this version was taken before */
  tool: string;
  /** the file did not exist */
  absent?: boolean;
  size: number;
  hash: string;
}
type Index = Record<string, Version[]>;

/** The folder a tree path's versions are kept in, from the workspace root. */
export const historyDirOf = (path: string): string => [HISTORY_DIR, ...path.split('/').filter(Boolean).map(safeName)].join('/');

let lastAt = 0;
/** a time no earlier version has, so two versions never share a name */
const stampOf = (): number => (lastAt = Math.max(Date.now(), lastAt + 1));
const nameOf = (at: number, tool: string, absent: boolean) =>
  `${new Date(at).toISOString().replace(/:/g, '-').replace('.', '-').replace('Z', '')} ${tool}${absent ? ' (absent)' : ''}.txt`;

async function loadIndex(): Promise<Index> {
  const ws = ctx().workspace;
  if (!ws) return {};
  try {
    const parsed = JSON.parse((await ws.read(INDEX)) ?? '{}');
    if (!parsed || typeof parsed !== 'object') return {};
    // versions kept before they were named by path (an id under .lyra/history/) are dropped from the index
    for (const [p, list] of Object.entries(parsed as Index)) {
      const kept = Array.isArray(list) ? list.filter(v => v && typeof v.file === 'string') : [];
      if (kept.length) (parsed as Index)[p] = kept;
      else delete (parsed as Index)[p];
    }
    return parsed;
  } catch {
    return {};
  }
}

/** One call at a time reads and writes the index. */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(job: () => Promise<T>): Promise<T> => {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
};

/**
 * Keep each file's text from before a change (`text` null: it did not exist). A text the same as the newest
 * version kept is not kept again. Fails quietly: history must never stop a change.
 */
export function remember(files: Array<{ path: string; text: string | null }>, tool: string): Promise<void> {
  const ws = ctx().workspace;
  if (!ws || !files.length) return Promise.resolve();
  return serial(async () => {
    try {
      const index = await loadIndex();
      const fresh: Array<{ file: string; text: string }> = [];
      for (const { path, text } of files) {
        const list = (index[path] ??= []);
        const hash = text === null ? '' : hashText(text);
        const last = list.at(-1);
        if (last && (text === null ? last.absent : !last.absent && last.hash === hash)) continue;
        const at = stampOf();
        const file = `${historyDirOf(path)}/${nameOf(at, tool, text === null)}`;
        list.push({ file, at, tool, size: text?.length ?? 0, hash, ...(text === null ? { absent: true } : {}) });
        fresh.push({ file, text: text ?? '' });
      }
      await pool(fresh, 8, async v => ws.write(v.file, v.text));
      // the oldest go: past PER_FILE for a file, then past TOTAL_BYTES in all
      const drop: Version[] = [];
      for (const list of Object.values(index)) if (list.length > PER_FILE) drop.push(...list.splice(0, list.length - PER_FILE));
      const all = Object.entries(index).flatMap(([p, list]) => list.map(v => ({ p, v }))).sort((a, b) => b.v.at - a.v.at);
      let bytes = 0;
      for (const { p, v } of all) {
        bytes += v.size;
        if (bytes > TOTAL_BYTES) {
          index[p] = index[p].filter(x => x !== v);
          drop.push(v);
        }
      }
      for (const [p, list] of Object.entries(index)) if (!list.length) delete index[p];
      await ws.write(INDEX, JSON.stringify(index));
      await pool(drop, 8, async v => void (await ws.remove(v.file).catch(() => false)));
    } catch { /* history is best effort */ }
  });
}

/** The versions kept of `path`, oldest first. */
export const versionsOf = (path: string): Promise<Version[]> => serial(async () => (await loadIndex())[path] ?? []);
