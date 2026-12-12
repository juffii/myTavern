/**
 * A remote for the engine's tests: another user folder on this disk, behaving as another myTavern's sync routes
 * do (routes.ts): writes checked against the hash the caller expects, the versions it overwrites kept in its own
 * backups/sync, its clock `skew` ms off this one's.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RemoteDriver, RemoteSession } from '../src/server/sync/engine';
import { hashFile, LocalFolder, newRunId, sha256 } from '../src/server/sync/local';
import { clockOffset, type FileEntry } from '../src/server/sync/merge';
import { resolveSyncPath, type SyncOptions } from '../src/server/sync/paths';
import { SyncStore } from '../src/server/sync/state';

export interface FolderRemoteOptions {
  /** the remote's clock minus this one's */
  skew?: number;
  options?: SyncOptions;
  device?: string;
  busy?: Set<string>;
  room?: number | null;
  /** throw after this many files written there (a connection lost half way) */
  failAfterWrites?: number;
}

export function folderDriver(id: string, root: string, o: FolderRemoteOptions = {}): RemoteDriver & { writes: number } {
  const skew = o.skew ?? 0;
  const options = o.options ?? { secrets: false, extensions: false };
  const driver = {
    id,
    writes: 0,
    async open(): Promise<RemoteSession> {
      const store = new SyncStore(root);
      const scanner = new LocalFolder(root, store, options, 'listing');
      const listed = await scanner.scan();
      // as remote-mytavern.ts measures it: the remote's time, halfway through the request
      const sent = Date.now();
      const offset = clockOffset(sent, Date.now(), Date.now() + skew);
      const files = new Map<string, FileEntry>();
      // the remote reports times on its clock (real time + skew); the session gives them on this one
      for (const [p, e] of listed) files.set(p, { ...e, mtime: e.mtime + skew - offset });
      const local = new LocalFolder(root, store, options, newRunId());
      const current = async (rel: string) => hashFile(await resolveSyncPath(root, rel, options)).catch(() => null);
      return {
        offset, options, files, busy: o.busy ?? new Set(), room: o.room ?? null, keepsOwnBackups: true,
        deviceOf: () => o.device ?? 'Desktop',
        async read(items) {
          const out = new Map<string, Buffer>();
          for (const { path: rel, entry } of items) {
            const data = await fsp.readFile(await resolveSyncPath(root, rel, options)).catch(() => null);
            if (data && sha256(data) === entry.hash) out.set(rel, data);
          }
          return out;
        },
        async write(items) {
          const done = new Set<string>();
          for (const item of items) {
            if (o.failAfterWrites !== undefined && driver.writes >= o.failAfterWrites) throw new Error('connection lost');
            if ((await current(item.path)) !== item.expect) continue;
            await local.write(item.path, item.data, item.entry.mtime, { force: true });
            driver.writes++;
            done.add(item.path);
          }
          return done;
        },
        async remove(items) {
          const done = new Set<string>();
          for (const item of items) {
            if ((await current(item.path)) !== item.expect) continue;
            if (await local.remove(item.path, { force: true })) done.add(item.path);
          }
          return done;
        },
        async commit() { return true; },
        async finish() {},
      };
    },
  };
  return driver;
}

/** A temporary user folder with files, by path. */
export function folder(files: Record<string, string | Buffer> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-sync-'));
  for (const [rel, data] of Object.entries(files)) put(root, rel, data);
  return root;
}

export function put(root: string, rel: string, data: string | Buffer, mtime?: number): void {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, data);
  if (mtime !== undefined) fs.utimesSync(full, new Date(mtime), new Date(mtime));
}

export const read = (root: string, rel: string): string | null => {
  try {
    return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
  } catch {
    return null;
  }
};

/** The files of the sync set in a folder, with their contents. */
export function contents(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (rel === '' && ['backups', 'sync'].includes(e.name)) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out[r] = fs.readFileSync(path.join(dir, e.name), 'utf8');
    }
  };
  walk(root, '');
  return out;
}

/** The files under a folder's backups/sync, by path below the run folder's `files/`. */
export function syncBackups(root: string): string[] {
  const dir = path.join(root, 'backups', 'sync');
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const run of fs.readdirSync(dir)) {
    const files = path.join(dir, run, 'files');
    if (!fs.existsSync(files)) continue;
    for (const e of fs.readdirSync(files, { recursive: true, withFileTypes: true })) {
      if (e.isFile()) out.push(path.relative(files, path.join(e.parentPath, e.name)).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

export const chatFile = (...messages: string[]) => [JSON.stringify({ user_name: 'U', character_name: 'C', chat_metadata: {} }), ...messages.map((mes, i) => JSON.stringify({ name: i % 2 ? 'U' : 'C', is_user: !!(i % 2), mes, send_date: i }))].join('\n');
