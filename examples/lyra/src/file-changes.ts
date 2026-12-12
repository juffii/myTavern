/**
 * Rewinding files on this computer, as Claude Code's checkpoints: before one of Lyra's tools writes,
 * deletes or moves a file, a copy of the file as it was is kept in the chat's scratch folder (none when it
 * did not exist), and the change is recorded in the chat (rewind.ts) with the user message it was made
 * after and a hash of what the file became. Rewinding to a message restores, file by file, what each file
 * was before the first change made from there on. A file that is no longer what the last change made of
 * it was changed since (by hand, a command, another chat): a conflict, left alone unless forced. Changes
 * made by commands are not recorded.
 */

/** the hash of a file that does not exist */
export const ABSENT = '-';

/** A change one of the tools made to a file on this computer, as needed to rewind it. */
export interface FileChange {
  id: string;
  /** when it was made */
  at: number;
  /** the user message it was made after: its index, and its send_date (the same message still) */
  turn: number;
  turnDate: string;
  /** the file (an absolute slash path); for a move, where it was */
  path: string;
  /** write: written (made or changed); remove: deleted; move: a folder moved to `to` */
  type: 'write' | 'remove' | 'move';
  /** the copy of the file as it was (in the chat's scratch folder); null when it did not exist */
  before: string | null;
  /** a hash of the file as it was ('-' none, '?' not text) */
  beforeHash?: string;
  /** a hash of what it became ('-' deleted) */
  after: string;
  to?: string;
}

let lastAt = 0;
/** A change with its id and time; changes are ordered by time. */
export function newFileChange(change: Omit<FileChange, 'id' | 'at'>): FileChange {
  lastAt = Math.max(Date.now(), lastAt + 1);
  return { id: `${lastAt.toString(36)}${Math.random().toString(36).slice(2, 8)}`, at: lastAt, ...change };
}

/** The user message a change made now comes after: the last of the chat's (index, send_date). */
export function currentTurn(messages: Array<{ is_user?: boolean; send_date?: unknown }>): { turn: number; turnDate: string } {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.is_user) return { turn: i, turnDate: String(messages[i].send_date ?? '') };
  return { turn: -1, turnDate: '' };
}

/**
 * The changes made from message `index` on, oldest first: those recorded after a user message there that
 * is still in the chat (one deleted or replaced took its changes' turn with it).
 */
export function changesFrom(records: FileChange[], messages: Array<{ send_date?: unknown }>, index: number): FileChange[] {
  return records
    .filter(c => c.turn >= index && c.turn < messages.length && String(messages[c.turn]?.send_date ?? '') === c.turnDate)
    .sort((a, b) => a.at - b.at);
}

const key = (p: string) => (/^[a-zA-Z]:/.test(p) ? p.toLowerCase() : p);

export interface FileRestore {
  path: string;
  /** the copy to put back; null: the file did not exist, and is deleted */
  from: string | null;
  /** what the last change made of it, and what it is now (ABSENT, a hash, or '?' unreadable) */
  expected: string;
  current: string;
  /** it changed since the last change: restored only when forced */
  conflict: boolean;
  /** it is already as it was: nothing to do */
  done: boolean;
}

export interface FolderMove { from: string; to: string }

/**
 * What rewinding `changes` (oldest first) does: each file put back as it was before its first change,
 * and folders moved back (newest first, after the files). `current` gives a file's hash now.
 */
export function planFileRewind(changes: FileChange[], current: (path: string) => string): { files: FileRestore[]; folders: FolderMove[] } {
  const byPath = new Map<string, FileChange[]>();
  const folders: FolderMove[] = [];
  for (const c of changes) {
    if (c.type === 'move') { folders.push({ from: c.to!, to: c.path }); continue; }
    const list = byPath.get(key(c.path)) ?? [];
    list.push(c);
    byPath.set(key(c.path), list);
  }
  const files = [...byPath.values()].map(list => {
    const first = list[0], last = list.at(-1)!;
    const now = current(first.path);
    const was = first.beforeHash ?? (first.before ? '?' : ABSENT);
    return { path: first.path, from: first.before, expected: last.after, current: now, conflict: now !== last.after && now !== was, done: now === was && was !== '?' };
  });
  return { files, folders: folders.reverse() };
}
