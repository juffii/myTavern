/**
 * Which files of a user's folder a sync covers, and the checks every path a remote names goes through.
 *
 * The set is a list of what may travel, not of what may not: the folders and root files below, and with the
 * options ticked the two secrets files and the extensions folder. Everything else in the folder (thumbnails,
 * vectors, backups, usage, generation jobs, logs, scratch, the sync state itself, …) never does, whatever a
 * remote asks for. A path is relative to the user's folder, with `/` between its parts.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface SyncOptions {
  /** secrets.json and script-secrets.json travel too */
  secrets: boolean;
  /** the user's extensions folder travels too */
  extensions: boolean;
}

/** The folders a sync covers by default (everything under them). */
export const SYNC_DIRS = ['characters', 'chats', 'group chats', 'groups', 'worlds', 'OpenAI Settings', 'QuickReplies', 'User Avatars', 'backgrounds', 'themes', 'user/files', 'user/images'] as const;
/** The root files a sync covers by default. */
export const SYNC_FILES = ['settings.json'] as const;
export const SECRET_FILES = ['secrets.json', 'script-secrets.json'] as const;
export const EXTENSION_DIRS = ['extensions'] as const;
/** What never travels, named for the checks and the docs (the list above leaves them out already). */
export const NEVER = ['thumbnails', 'vectors', 'backups', 'usage', 'generations', 'logs', 'scratch', 'storage', 'mt-eval', 'hidden.json', 'builtin.json', 'startup-modules.json', 'previews.json', 'sync'] as const;
/** The folder of the sync state, pairings, keys and temporary files, inside the user's folder. */
export const SYNC_STATE_DIR = 'sync';

/**
 * Files that are being written and are not data yet: stdata.ts's `<name>.<uuid>.tmp`, the sync's own
 * `.<name>.mt-sync-<random>.tmp`, settings.ts's `settings.json.tmp`. A run that finds one never sends it.
 */
const TEMP_FILE = /(\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp|\.mt-sync-[0-9a-z]+\.tmp|^settings\.json\.tmp)$/i;
export const isTempName = (name: string): boolean => TEMP_FILE.test(name);
/** The temporary name a sync writes `rel`'s new content to, beside it (same folder, so the rename is atomic). */
export const tempNameFor = (full: string, random: string): string => path.join(path.dirname(full), `.${path.basename(full)}.mt-sync-${random}.tmp`);

export class SyncPathError extends Error {}

/** The folders and files a sync with `options` covers. */
export function syncRoots(options: SyncOptions): { dirs: string[]; files: string[] } {
  return {
    dirs: [...SYNC_DIRS, ...(options.extensions ? EXTENSION_DIRS : [])],
    files: [...SYNC_FILES, ...(options.secrets ? SECRET_FILES : [])],
  };
}

/**
 * Whether `rel` is a well-formed relative path: parts joined by `/`, none empty, `.` or `..`, no backslash,
 * no NUL, not absolute, no drive letter. Says nothing about the set (inSyncSet).
 */
export function wellFormed(rel: unknown): rel is string {
  if (typeof rel !== 'string' || !rel || rel.length > 1024) return false;
  if (rel.includes('\0') || rel.includes('\\') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return false;
  return rel.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/** Whether `rel` is a file a sync with `options` covers. */
export function inSyncSet(rel: unknown, options: SyncOptions): rel is string {
  if (!wellFormed(rel)) return false;
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  if (isTempName(name)) return false;
  const { dirs, files } = syncRoots(options);
  return files.includes(rel) || dirs.some(dir => rel.startsWith(`${dir}/`));
}

/**
 * The full path of `rel` in `root`, after checking it is in the set and that nothing on the way is a link
 * (a symlink or junction would lead out of the folder). Throws SyncPathError otherwise. The file itself need
 * not exist; when it does, it must be a plain file.
 */
export async function resolveSyncPath(root: string, rel: unknown, options: SyncOptions): Promise<string> {
  if (!inSyncSet(rel, options)) throw new SyncPathError(`Not a path a sync may touch: ${String(rel).slice(0, 200)}`);
  const base = path.resolve(root);
  const full = path.resolve(base, ...rel.split('/'));
  if (!full.startsWith(base + path.sep)) throw new SyncPathError('Path leaves the user folder');
  let at = base;
  const parts = rel.split('/');
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i]);
    const stat = await fsp.lstat(at).catch(() => null);
    if (!stat) break;
    if (stat.isSymbolicLink()) throw new SyncPathError(`A link is on the way: ${parts.slice(0, i + 1).join('/')}`);
    if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) throw new SyncPathError(`Not a ${i < parts.length - 1 ? 'folder' : 'file'}: ${parts.slice(0, i + 1).join('/')}`);
  }
  return full;
}

export interface LocalStat { size: number; mtimeMs: number }

/**
 * Every file of the set in `root`, with its size and time. Links are not followed (a link is never data a sync
 * sends), temporary files are left out.
 */
export async function scanFolder(root: string, options: SyncOptions): Promise<Map<string, LocalStat>> {
  const out = new Map<string, LocalStat>();
  const { dirs, files } = syncRoots(options);
  for (const rel of files) {
    const stat = await fsp.lstat(path.join(root, rel)).catch(() => null);
    if (stat?.isFile()) out.set(rel, { size: stat.size, mtimeMs: stat.mtimeMs });
  }
  const walk = async (rel: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(path.join(root, ...rel.split('/')), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await walk(child);
      else if (e.isFile() && !isTempName(e.name) && wellFormed(child)) {
        const stat = await fsp.lstat(path.join(root, ...child.split('/'))).catch(() => null);
        if (stat?.isFile()) out.set(child, { size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
  };
  for (const dir of dirs) {
    // a folder of the set that is itself a link is left out with all it holds
    const top = await fsp.lstat(path.join(root, ...dir.split('/'))).catch(() => null);
    if (!top?.isDirectory()) continue;
    // user/files: `user` must not be a link either
    if (dir.includes('/')) {
      const parent = await fsp.lstat(path.join(root, dir.split('/')[0])).catch(() => null);
      if (!parent?.isDirectory()) continue;
    }
    await walk(dir);
  }
  return out;
}

/** Remove the temporary files an interrupted run left in the set's folders (never anything else). */
export async function removeTempFiles(root: string, options: SyncOptions): Promise<void> {
  const { dirs } = syncRoots({ secrets: true, extensions: options.extensions });
  const sweep = async (dir: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await sweep(full);
      else if (e.isFile() && /\.mt-sync-[0-9a-z]+\.tmp$/i.test(e.name)) await fsp.rm(full, { force: true }).catch(() => {});
    }
  };
  for (const dir of dirs) await sweep(path.join(root, ...dir.split('/')));
  for (const e of await fsp.readdir(root, { withFileTypes: true }).catch(() => [] as fs.Dirent[])) {
    if (e.isFile() && /\.mt-sync-[0-9a-z]+\.tmp$/i.test(e.name)) await fsp.rm(path.join(root, e.name), { force: true }).catch(() => {});
  }
}

/** Whether `rel` is a chat file: a character's (`chats/<name>/<file>.jsonl`) or a group's (`group chats/<file>.jsonl`). */
export function isChatPath(rel: string): boolean {
  return /^chats\/[^/]+\/[^/]+\.jsonl$/.test(rel) || /^group chats\/[^/]+\.jsonl$/.test(rel);
}
