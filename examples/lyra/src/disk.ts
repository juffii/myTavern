/**
 * Files on this computer. A path the file tools get is the file tree's when its first segment is one of
 * the tree's roots (characters/, worldbooks/, presets/, chats/); an absolute path (D:/games/snake/main.js,
 * /home/me/notes.md) is a file on disk, and so is any other relative path when the chat has a working
 * directory, which it is taken from (./characters/x names a folder of that name there). myTavern asks the
 * user about files outside the chat's folders, and shows changes to the chat's folders as diffs in the ask
 * mode (src/web/st/files.ts).
 *
 * Lyra's own folders, read and written without asking:
 * - her home, data/default-user/storage/lyra/: the file history, memory, and LYRA.md (her instructions in every chat);
 * - the chat's scratch folder, data/default-user/scratch/<chat id>/: long tool results, subagent transcripts, working
 *   copies, and where commands start when the chat has no working directory.
 */
import { ctx, type FileStat } from './env';
import { ROOTS, ToolError } from './store';

const FILES_OFF = 'files on this computer outside Lyra\'s own folders are off: the user has to set "allowShell": true in config.json and restart myTavern. Tell them if you need it; do not work around it';
/** with user accounts, the server's refusal to a user who is not an admin ("…: only an admin may use them (path)") */
const FILES_NOT_ADMIN = 'files on this computer outside Lyra\'s own folders (her storage and the chat\'s scratch folder), and git, are for admins only, and the myTavern account signed in is not an admin, so this account cannot reach them. Work in your own folders; tell the user if you need other files (an admin of their myTavern can reach them); do not work around it';

/** myTavern's file API, or a ToolError when this version has none. */
export function disk(): NonNullable<ReturnType<typeof ctx>['files']> {
  const f = ctx().files;
  if (!f) throw new ToolError('this version of myTavern cannot reach files on this computer; update myTavern');
  return f;
}

/** An error from the file API as the model should read it. */
export function diskError(err: unknown): Error {
  if (err instanceof ToolError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/only an admin|for admins only/.test(msg)) return new ToolError(FILES_NOT_ADMIN);
  return new ToolError(/allowShell/.test(msg) ? FILES_OFF : msg);
}

/** `job` with the file API's errors made readable. */
export async function onDisk<T>(job: () => Promise<T>): Promise<T> {
  try {
    return await job();
  } catch (err) {
    throw diskError(err);
  }
}

const slash = (p: string) => p.replaceAll('\\', '/');
export const isAbsolute = (p: string): boolean => /^([A-Za-z]:\/|\/)/.test(slash(p));

/** `p` with forward slashes, . and .. resolved, the drive letter in capitals and no slash at the end. */
export function normalize(p: string): string {
  const s = slash(p);
  const m = s.match(/^([A-Za-z]:)?\//);
  const prefix = m ? (m[1] ? `${m[1].toUpperCase()}/` : '/') : '';
  const out: string[] = [];
  for (const seg of s.slice(m ? m[0].length : 0).split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return `${prefix}${out.join('/')}`;
}

/** The chat's working directory, or null when it has none. */
export function workingDirectory(): string | null {
  const v = ctx().chatMetadata?.mytavern_cwd;
  return typeof v === 'string' && v ? normalize(v) : null;
}

/** Where a tool's path is on disk; null for a path of the file tree (or none). */
export function diskPath(path: string | undefined): string | null {
  const p = slash(String(path ?? '').trim());
  if (!p) return null;
  if (isAbsolute(p)) return normalize(p);
  if (p === '~' || p.startsWith('~/')) throw new ToolError('~ is not expanded here: give the absolute path');
  if ((ROOTS as readonly string[]).includes(p.split('/')[0])) return null;
  const cwd = workingDirectory();
  return cwd ? normalize(`${cwd}/${p}`) : null;
}

export const within = (path: string, dir: string): boolean => {
  const a = path.toLowerCase(), b = dir.replace(/\/$/, '').toLowerCase();
  return a === b || a.startsWith(`${b}/`);
};

let homeDir: Promise<string> | null = null;
/** Lyra's home, data/default-user/storage/lyra/. */
export function home(): Promise<string> {
  if (!homeDir) {
    homeDir = onDisk(() => disk().storage('lyra')).then(normalize);
    homeDir.catch(() => { homeDir = null; });
  }
  return homeDir;
}

/** The chat's scratch folder. */
export async function scratch(): Promise<string> {
  const s = (await onDisk(() => disk().folders())).scratch;
  if (!s) throw new ToolError('no chat is open');
  return normalize(s);
}

/** A folder's path as one folder name (D:/games/snake → D--games-snake), as Claude Code names its project folders. */
export const slugOf = (dir: string): string => normalize(dir).replace(/[^A-Za-z0-9]/g, '-');

/** Where the memory of the chat's working directory is kept, or Lyra's memory without one. */
export async function memoryDir(): Promise<string> {
  const h = await home();
  const cwd = workingDirectory();
  return cwd ? `${h}/dirs/${slugOf(cwd)}/memory` : `${h}/memory`;
}

/** A file's text, null when there is none; a folder is an error. */
export async function textOf(path: string): Promise<string | null> {
  return onDisk(async () => {
    let s: FileStat | null;
    try {
      s = await disk().stat(path);
    } catch {
      s = null;
    }
    if (s?.type === 'dir') throw new ToolError(`${path} is a directory: list it with Glob`);
    return disk().read(path);
  });
}

/**
 * Line ends: the tools work on \n, and a file written with \r\n (and a byte order mark) is written back
 * with them.
 */
export interface Ends { crlf: boolean; bom: boolean }
export function splitEnds(raw: string): { text: string; ends: Ends } {
  const bom = raw.startsWith('\uFEFF');
  const body = bom ? raw.slice(1) : raw;
  const crlf = body.includes('\r\n');
  return { text: crlf ? body.replace(/\r\n/g, '\n') : body, ends: { crlf, bom } };
}
export const joinEnds = (text: string, ends: Ends | null): string =>
  `${ends?.bom ? '\uFEFF' : ''}${ends?.crlf ? text.replace(/\r?\n/g, '\r\n') : text}`;

/** Lyra's folder from before (data/default-user/storage/workspace/, once data/workspace/): her memory and file history move home. */
export async function moveOldFolders(): Promise<void> {
  const f = ctx().files;
  if (!f) return;
  try {
    const h = await home();
    const old = h.replace(/\/[^/]+$/, '/workspace');
    if (!(await f.stat(old).catch(() => null))) return;
    for (const [from, to] of [[`${old}/memory`, `${h}/memory`], [`${old}/.lyra/history`, `${h}/history`]]) {
      if ((await f.stat(from).catch(() => null)) && !(await f.stat(to).catch(() => null))) await f.move(from, to);
    }
  } catch (err) {
    console.warn('[Lyra] moving the old workspace\'s memory and history failed', err);
  }
}
