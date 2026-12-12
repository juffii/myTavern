/**
 * The three-way decision of a sync, as pure functions: given the state both sides agreed on at the end of their
 * last sync (the base), each side's files now, and which paths are busy, what goes where.
 *
 * - Changed on one side only: the change goes to the other side (a deletion included).
 * - Deleted on one side, changed on the other: the changed file stays, and comes back to the side that deleted it.
 * - Changed on both sides to the same content (or deleted on both): nothing moves, the base takes it.
 * - Changed on both sides differently: a conflict, which the engine settles (a chat by its messages, any other
 *   file by the newer time) since that needs the contents.
 *
 * Times are compared on one clock: the remote's are corrected by the clock difference measured at the start of
 * the run before they come here.
 */

/** A file as one side has it: its content's SHA-256 (hex), size, and modification time (ms, the local clock). */
export interface FileEntry {
  hash: string;
  size: number;
  mtime: number;
  /** the device that last wrote it, when the remote knows (a bucket's manifest) */
  device?: string;
}

/** What the base keeps of a path: the content both sides had. */
export interface BaseEntry {
  hash: string;
  size: number;
}

export type Action =
  | { kind: 'pull'; path: string; remote: FileEntry }
  | { kind: 'push'; path: string; local: FileEntry }
  | { kind: 'delete-local'; path: string }
  | { kind: 'delete-remote'; path: string }
  /** both sides agree already: only the base changes (to `entry`, or the path leaves the base) */
  | { kind: 'agree'; path: string; entry: BaseEntry | null }
  | { kind: 'conflict'; path: string; local: FileEntry; remote: FileEntry };

export interface Plan {
  actions: Action[];
  /** paths left alone this run (a chat a reply is being written into) */
  skipped: string[];
}

/** The three-way plan for every path any of the three knows. */
export function planSync(
  base: ReadonlyMap<string, BaseEntry>,
  local: ReadonlyMap<string, FileEntry>,
  remote: ReadonlyMap<string, FileEntry>,
  busy: ReadonlySet<string> = new Set(),
): Plan {
  const actions: Action[] = [];
  const skipped: string[] = [];
  const paths = new Set([...base.keys(), ...local.keys(), ...remote.keys()]);
  for (const path of [...paths].sort()) {
    const b = base.get(path), l = local.get(path), r = remote.get(path);
    const localChanged = l?.hash !== b?.hash;
    const remoteChanged = r?.hash !== b?.hash;
    if (!localChanged && !remoteChanged) continue;
    if (busy.has(path)) {
      skipped.push(path);
      continue;
    }
    if (localChanged && !remoteChanged) {
      if (l) actions.push({ kind: 'push', path, local: l });
      else if (r) actions.push({ kind: 'delete-remote', path });
      else actions.push({ kind: 'agree', path, entry: null });
      continue;
    }
    if (remoteChanged && !localChanged) {
      if (r) actions.push({ kind: 'pull', path, remote: r });
      else if (l) actions.push({ kind: 'delete-local', path });
      else actions.push({ kind: 'agree', path, entry: null });
      continue;
    }
    // changed on both sides
    if (l?.hash === r?.hash) actions.push({ kind: 'agree', path, entry: l ? { hash: l.hash, size: l.size } : null });
    else if (!l) actions.push({ kind: 'pull', path, remote: r! });
    else if (!r) actions.push({ kind: 'push', path, local: l });
    else actions.push({ kind: 'conflict', path, local: l, remote: r });
  }
  return { actions, skipped };
}

/** Which version of a file changed on both sides wins by time: the newer, the local one on a tie. */
export function newer(local: FileEntry, remote: FileEntry): 'local' | 'remote' {
  return remote.mtime > local.mtime ? 'remote' : 'local';
}

/**
 * The clock difference to the remote, from a request sent at `sent` and answered at `received` (local clock)
 * whose answer said the remote's time was `remoteNow`: what to subtract from a remote time to read it on the
 * local clock. The remote's time is taken to be half way through the request.
 */
export function clockOffset(sent: number, received: number, remoteNow: number): number {
  return Math.round(remoteNow - (sent + received) / 2);
}

// ---- chats ---------------------------------------------------------------------------------------------

/** The messages of a chat file (JSONL: a header line, then one message per line), each as a stable string. */
function chatMessages(text: string): string[] | null {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return [];
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let value: unknown;
    try {
      value = JSON.parse(lines[i]);
    } catch {
      return null;
    }
    // the header is the first line that is chat metadata rather than a message
    if (i === 0 && value && typeof value === 'object' && !('mes' in value) && ('chat_metadata' in value || 'user_name' in value || 'character_name' in value)) continue;
    out.push(stable(value));
  }
  return out;
}

/** JSON with the keys of every object sorted: two writers that order keys differently give the same string. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

/**
 * How two versions of a chat relate: one's messages are the start of the other's (the longer one is the chat
 * carried on), the messages are the same (only the header differs), or they went apart (a fork). A file that
 * is not a chat's JSONL counts as a fork, so both versions are kept.
 */
export function compareChats(local: string, remote: string): 'local-longer' | 'remote-longer' | 'same-messages' | 'fork' {
  const a = chatMessages(local), b = chatMessages(remote);
  if (!a || !b) return 'fork';
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return 'fork';
  if (a.length === b.length) return 'same-messages';
  return a.length > b.length ? 'local-longer' : 'remote-longer';
}

/** A name for a date in file names: `2026-12-12 10-30` (local time). */
export function fileStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

/** A device's name as it can stand in a file name. */
export function deviceLabel(name: string): string {
  return String(name ?? '').replace(/[\\/:*?"<>|\x00-\x1f()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'other device';
}

/**
 * The path the other side's version of a forked chat is saved under: beside the chat, its name followed by the
 * other device's name and the time, made unique against `taken`.
 */
export function forkPath(rel: string, device: string, date: Date, taken: (rel: string) => boolean): string {
  const dir = rel.slice(0, rel.lastIndexOf('/') + 1);
  const name = rel.slice(dir.length).replace(/\.jsonl$/, '');
  const stem = `${name} (${deviceLabel(device)} ${fileStamp(date)})`;
  let candidate = `${dir}${stem}.jsonl`;
  for (let i = 2; taken(candidate); i++) candidate = `${dir}${stem} ${i}.jsonl`;
  return candidate;
}
