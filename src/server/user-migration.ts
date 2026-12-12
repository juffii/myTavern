/**
 * Moves the data of versions that had no user folders into the default user's folder, `data/default-user/`,
 * laid out as a SillyTavern user directory: every child of the old `data/library/`, and the per-user files and
 * folders that sat directly in `data/` (settings, keys, extensions, backups, logs, the tools' folders, …).
 *
 * It runs at every start, before anything opens a file in the data folder, and moves whatever is still at an
 * old place, so a move cut short (the server stopped, a folder was locked) finishes at the next start. Items
 * move by rename, which on one volume copies nothing. Where the target exists, two folders are merged child by
 * child; a file that is on both sides stays where it is on both, the user folder's copy being the one used,
 * and a warning names the two. Nothing is deleted or written over. A rename that fails stops the move with a
 * MigrationError, which the server reports before it exits: it never goes on with half a folder moved.
 * Everything else in the data folder is left alone.
 */
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_USER_HANDLE = 'default-user';

/** What earlier versions kept directly in the data folder and now belongs to a user (besides library/'s children). */
export const OLD_USER_ITEMS = [
  'settings.json', 'secrets.json', 'script-secrets.json', 'builtin.json', 'startup-modules.json', 'previews.json',
  'extensions', 'vectors', 'backups', 'usage', 'generations', 'logs', 'scratch', 'storage',
] as const;

export class MigrationError extends Error {}

export interface MigrationResult {
  /** the old items (`library/chats`, `settings.json`) of which something moved */
  moved: string[];
  /** files that were in both places: the user folder's is kept and used, the other left where it was */
  clashes: Array<{ kept: string; left: string }>;
}

interface Options {
  /** the rename to use (tests make it fail) */
  rename?: (from: string, to: string) => void;
  log?: Pick<Console, 'log' | 'warn'>;
}

const lstat = (p: string): fs.Stats | null => {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
};

/** Move the old layout's items of `dataDir` into `dataDir/<handle>` (see the top of this file). */
export function moveToUserFolder(dataDir: string, handle = DEFAULT_USER_HANDLE, options: Options = {}): MigrationResult {
  const rename = options.rename ?? fs.renameSync;
  const log = options.log ?? console;
  const userRoot = path.join(dataDir, handle);
  const library = path.join(dataDir, 'library');
  const result: MigrationResult = { moved: [], clashes: [] };

  const fail = (from: string, to: string, err: unknown): never => {
    throw new MigrationError(`myTavern could not move ${from} to ${to} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}) while moving the data of an earlier version into ${userRoot}.
This usually happens when another myTavern, or another program, still has a file in the data folder open. Close it and start myTavern again: the move continues where it stopped.`);
  };

  /** Move one item; true when something of it moved. */
  const move = (from: string, to: string): boolean => {
    const source = lstat(from);
    if (!source) return false;
    const target = lstat(to);
    if (!target) {
      try {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        rename(from, to);
      } catch (err) {
        fail(from, to, err);
      }
      return true;
    }
    if (source.isDirectory() && target.isDirectory()) {
      let moved = false;
      let children: string[];
      try {
        children = fs.readdirSync(from);
      } catch (err) {
        return fail(from, to, err);
      }
      for (const child of children) moved = move(path.join(from, child), path.join(to, child)) || moved;
      // the old folder goes when it is empty; one still holding a clashing file stays
      try { fs.rmdirSync(from); } catch { /* not empty, or in use: left for the next start */ }
      return moved;
    }
    result.clashes.push({ kept: to, left: from });
    log.warn(`[data] ${to} and ${from} both exist: myTavern uses ${to} and leaves ${from} where it is.`);
    return false;
  };

  const items: Array<[string, string, string]> = [];
  if (lstat(library)?.isDirectory()) {
    for (const child of fs.readdirSync(library)) items.push([`library/${child}`, path.join(library, child), path.join(userRoot, child)]);
  }
  for (const name of OLD_USER_ITEMS) items.push([name, path.join(dataDir, name), path.join(userRoot, name)]);
  for (const [label, from, to] of items) if (move(from, to)) result.moved.push(label);
  if (lstat(library)?.isDirectory()) {
    try { fs.rmdirSync(library); } catch { /* still holds a clashing item */ }
  }
  if (result.moved.length) log.log(`[data] Moved the data of an earlier version into ${userRoot}: ${result.moved.join(', ')}`);
  return result;
}
