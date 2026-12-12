/**
 * The local side of a sync: the user's folder, read with content hashes, and changed so that nothing is lost
 * and an interrupted run leaves no half-written file.
 *
 * - A new version is written to a temporary file beside the target and renamed over it: a file is the old
 *   version or the new one, never part of either. Temporary files are never sent, and the next run removes them.
 * - Before a file is overwritten its old version is linked (or copied) into the run's folder under
 *   `backups/sync/<run>/files/`; a deleted file is moved there. The run's journal (`journal.jsonl` beside them)
 *   says, before each change, what it is about to do; undo reads it backwards.
 * - A file that changed since the run read it is left for the next run (a page saved it meanwhile).
 *
 * The run folders are kept 30 days (pruneSyncBackups).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { resolveSyncPath, scanFolder, tempNameFor, type SyncOptions } from './paths';
import type { FileEntry } from './merge';
import type { SyncStore } from './state';

export const KEEP_DAYS = 30;
const DAY = 86400000;

export const sha256 = (data: Buffer | string): string => crypto.createHash('sha256').update(data).digest('hex');

export async function hashFile(full: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(full), hash);
  return hash.digest('hex');
}

/** A new run's folder name: its UTC time and a few random letters (`2026-12-12_10-30-00_k3x9`). */
export function newRunId(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
  return `${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

/** The time a run's folder name says, or NaN. */
export function runTime(id: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})_/.exec(id);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}

/** Rename, retrying a moment when Windows holds the target (an antivirus scan, a reader). */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fsp.rename(from, to);
    } catch (err) {
      if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      await new Promise(resolve => setTimeout(resolve, 10 * 1.5 ** attempt));
    }
  }
}

/** Keep a copy of `full` at `target`: a hard link costs nothing and survives the rename over `full`. */
async function keepCopy(full: string, target: string): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.rm(target, { force: true });
  try {
    await fsp.link(full, target);
  } catch {
    await fsp.copyFile(full, target);
  }
}

export type JournalOp = 'create' | 'overwrite' | 'delete';
export interface JournalEntry { op: JournalOp; path: string; at: number }

/** What a run changed in the folder, for the pages and the server's own copies (manager.ts notify). */
export interface LocalChange { path: string; type: 'create' | 'save' | 'delete' }

/** The user's folder as a sync reads and changes it. */
export class LocalFolder {
  /** the files of the set as last scanned */
  stats = new Map<string, { size: number; mtimeMs: number }>();
  private hashes: Map<string, [number, number, string]>;
  /** what this run changed here, in order */
  readonly changes: LocalChange[] = [];
  private journalStarted = false;

  constructor(readonly root: string, private store: SyncStore, readonly options: SyncOptions, readonly runId: string) {
    this.hashes = store.hashes();
  }

  get runDir(): string { return path.join(this.root, 'backups', 'sync', this.runId); }

  /** Every file of the set with its hash (hashing only what changed since the cache). */
  async scan(): Promise<Map<string, FileEntry>> {
    this.stats = await scanFolder(this.root, this.options);
    const out = new Map<string, FileEntry>();
    for (const [rel, stat] of this.stats) {
      const known = this.hashes.get(rel);
      let hash = known && known[0] === stat.mtimeMs && known[1] === stat.size ? known[2] : '';
      if (!hash) {
        try {
          hash = await hashFile(path.join(this.root, ...rel.split('/')));
        } catch {
          continue;
        }
        this.hashes.set(rel, [stat.mtimeMs, stat.size, hash]);
      }
      out.set(rel, { hash, size: stat.size, mtime: stat.mtimeMs });
    }
    // what is gone from the folder leaves the cache
    for (const rel of [...this.hashes.keys()]) if (!this.stats.has(rel) && this.inScope(rel)) this.hashes.delete(rel);
    return out;
  }

  private inScope(rel: string): boolean {
    return !(!this.options.secrets && (rel === 'secrets.json' || rel === 'script-secrets.json')) && !(!this.options.extensions && rel.startsWith('extensions/'));
  }

  async saveHashes(): Promise<void> {
    await this.store.saveHashes(this.hashes);
  }

  async read(rel: string): Promise<Buffer> {
    return fsp.readFile(await resolveSyncPath(this.root, rel, this.options));
  }

  /** Whether the file is as the scan found it (or still missing, when it was). */
  async unchanged(rel: string): Promise<boolean> {
    const known = this.stats.get(rel);
    const stat = await fsp.lstat(path.join(this.root, ...rel.split('/'))).catch(() => null);
    if (!known) return !stat;
    return !!stat && stat.isFile() && stat.size === known.size && stat.mtimeMs === known.mtimeMs;
  }

  exists(rel: string): boolean {
    return this.stats.has(rel) || fs.existsSync(path.join(this.root, ...rel.split('/')));
  }

  private async journal(op: JournalOp, rel: string): Promise<void> {
    if (!this.journalStarted) {
      await fsp.mkdir(this.runDir, { recursive: true });
      this.journalStarted = true;
    }
    const entry: JournalEntry = { op, path: rel, at: Date.now() };
    await fsp.appendFile(path.join(this.runDir, 'journal.jsonl'), `${JSON.stringify(entry)}\n`);
  }

  /** Whether this run changed anything here (and so has a folder undo can use). */
  get touched(): boolean { return this.journalStarted; }

  /**
   * Write `data` as `rel`, with `mtime` as its time (the other side's, on this clock). False when the file
   * changed since the scan, and is left for the next run.
   */
  async write(rel: string, data: Buffer, mtime: number, opts: { force?: boolean } = {}): Promise<boolean> {
    const full = await resolveSyncPath(this.root, rel, this.options);
    if (!opts.force && !(await this.unchanged(rel))) return false;
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const tmp = tempNameFor(full, crypto.randomBytes(6).toString('hex'));
    const existed = fs.existsSync(full);
    try {
      await fsp.writeFile(tmp, data);
      const when = new Date(Math.max(0, mtime));
      await fsp.utimes(tmp, when, when).catch(() => {});
      await this.journal(existed ? 'overwrite' : 'create', rel);
      if (existed) await keepCopy(full, path.join(this.runDir, 'files', ...rel.split('/')));
      await renameOver(tmp, full);
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
    const stat = await fsp.stat(full);
    this.stats.set(rel, { size: stat.size, mtimeMs: stat.mtimeMs });
    this.hashes.set(rel, [stat.mtimeMs, stat.size, sha256(data)]);
    this.changes.push({ path: rel, type: existed ? 'save' : 'create' });
    return true;
  }

  /** Delete `rel` (moved into the run's folder). False when it changed since the scan. */
  async remove(rel: string, opts: { force?: boolean } = {}): Promise<boolean> {
    const full = await resolveSyncPath(this.root, rel, this.options);
    if (!opts.force && !(await this.unchanged(rel))) return false;
    if (!fs.existsSync(full)) return true;
    await this.journal('delete', rel);
    const target = path.join(this.runDir, 'files', ...rel.split('/'));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.rm(target, { force: true });
    await renameOver(full, target);
    this.stats.delete(rel);
    this.hashes.delete(rel);
    this.changes.push({ path: rel, type: 'delete' });
    return true;
  }

  /** Keep the other side's losing version of a conflict here (a bucket keeps no copy of its own). */
  async keepOtherSide(rel: string, data: Buffer): Promise<void> {
    if (!this.journalStarted) {
      await fsp.mkdir(this.runDir, { recursive: true });
      this.journalStarted = true;
    }
    const target = path.join(this.runDir, 'other-side', ...rel.split('/'));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data);
  }
}

/**
 * Undo a run: each file it overwrote or deleted comes back, each it created goes; what is there now is moved
 * into a new run folder first, so the undo loses nothing either. The restored files get the current time: they
 * are the newest versions, and the next sync carries them to the other side. Returns the changes made and the
 * undo's own folder.
 */
export async function undoRun(root: string, runId: string): Promise<{ changes: LocalChange[]; run: string }> {
  const dir = path.join(root, 'backups', 'sync', runId);
  const text = await fsp.readFile(path.join(dir, 'journal.jsonl'), 'utf8').catch(() => '');
  const entries = text.split('\n').filter(Boolean).flatMap(line => {
    try {
      return [JSON.parse(line) as JournalEntry];
    } catch {
      return [];
    }
  });
  const undoId = newRunId();
  const undoDir = path.join(root, 'backups', 'sync', undoId);
  const changes: LocalChange[] = [];
  const done = new Set<string>();
  // the earliest entry of a path says what it was before the run
  const firsts = new Map<string, JournalEntry>();
  for (const e of entries) if (!firsts.has(e.path)) firsts.set(e.path, e);
  let journal = '';
  const now = new Date();
  for (const e of [...firsts.values()].reverse()) {
    if (done.has(e.path)) continue;
    done.add(e.path);
    let full: string;
    try {
      // the journal names only paths the run's set had; the widest set lets each through
      full = await resolveSyncPath(root, e.path, { secrets: true, extensions: true });
    } catch {
      continue;
    }
    const current = fs.existsSync(full);
    if (current) {
      const target = path.join(undoDir, 'files', ...e.path.split('/'));
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await renameOver(full, target);
    }
    if (e.op === 'create') {
      if (current) {
        journal += `${JSON.stringify({ op: 'delete', path: e.path, at: Date.now() })}\n`;
        changes.push({ path: e.path, type: 'delete' });
      }
      continue;
    }
    const kept = path.join(dir, 'files', ...e.path.split('/'));
    if (!fs.existsSync(kept)) continue;
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const tmp = tempNameFor(full, crypto.randomBytes(6).toString('hex'));
    await fsp.copyFile(kept, tmp);
    await fsp.utimes(tmp, now, now).catch(() => {});
    await renameOver(tmp, full);
    journal += `${JSON.stringify({ op: current ? 'overwrite' : 'create', path: e.path, at: Date.now() })}\n`;
    changes.push({ path: e.path, type: current ? 'save' : 'create' });
  }
  if (journal) {
    await fsp.mkdir(undoDir, { recursive: true });
    await fsp.writeFile(path.join(undoDir, 'journal.jsonl'), journal);
  }
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, 'undone'), undoId);
  return { changes, run: undoId };
}

/** Remove the sync's run folders and the import's copies older than KEEP_DAYS. Best effort. */
export async function pruneSyncBackups(root: string, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  const syncDir = path.join(root, 'backups', 'sync');
  for (const name of await fsp.readdir(syncDir).catch(() => [] as string[])) {
    const time = runTime(name);
    if (!(time < now - KEEP_DAYS * DAY)) continue;
    try {
      await fsp.rm(path.join(syncDir, name), { recursive: true, force: true, maxRetries: 2 });
      removed.push(path.join(syncDir, name));
    } catch { /* best effort */ }
  }
  const importDir = path.join(root, 'backups', 'import');
  for (const name of await fsp.readdir(importDir).catch(() => [] as string[])) {
    const m = /(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/.exec(name);
    const time = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
    if (!(time < now - KEEP_DAYS * DAY)) continue;
    try {
      await fsp.rm(path.join(importDir, name), { force: true });
      removed.push(path.join(importDir, name));
    } catch { /* best effort */ }
  }
  return removed;
}

