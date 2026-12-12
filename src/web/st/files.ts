/**
 * Files on this computer for AI tools (`SillyTavern.getContext().files`; the server reads and writes them:
 * server/files.ts), and the folders of a chat:
 *
 * - its working directory and extra directories (`chat_metadata.mytavern_cwd` / `mytavern_dirs`), which
 *   the user opens for the chat, as Claude Code's working directory and /add-dir: opening them allows the
 *   chat's tools to read and change them; a change is shown as a diff when the tool's app asks to (its
 *   policy: st/permissions.ts);
 * - its scratch folder (data/default-user/scratch/<chat id>/) and the tools' own storage (data/default-user/storage/<name>/):
 *   read and written without asking;
 * - anywhere else: reading and changing are asked about, by folder, unless the tool's app is allowed.
 *
 * Paths are absolute (either slash). Outside the tools' own folders and the chat's folders, only a tool
 * call may read or change files (the chat's scripts may change its folders, as when Lyra rewinds them). Files outside the tools' own folders need "allowShell" in
 * config.json, as commands do.
 */
import type { ChatSession } from '@core/session';
import { isWithinFolder } from '@core/agent/permissions';
import type { ChangeItem } from '@core/agent/review';
import type { PermissionTarget } from '@core/st/types';
import { api, checkAccess, reviewChanges, type FileEntry, type FileStat, type GitInfo, type GlobResult, type GrepOptions, type GrepResult } from '../api';
import { st } from './state';
import { uuidv4 } from './util';
import { eventSource } from './bus';

export type { FileEntry, FileStat, GitInfo, GlobResult, GrepOptions, GrepResult };

/** where a chat keeps its working directory and extra directories */
export const CWD_KEY = 'mytavern_cwd';
export const DIRS_KEY = 'mytavern_dirs';
/** emitted on the event bus when the open chat's folders change, so tools can tell their model anew */
export const FOLDERS_CHANGED = 'mytavern_folders_changed';

const slash = (p: string) => {
  const s = p.replaceAll('\\', '/').replace(/\/+$/, '').replace(/^([a-z]):/, (_, d: string) => `${d.toUpperCase()}:`);
  // a drive's or the system's root keeps its slash
  return !s ? '/' : /^[A-Z]:$/.test(s) ? `${s}/` : s;
};

/** The chat's working directory (null: none, as Claude Code started nowhere in particular) and extra directories. */
export function chatFolders(session: ChatSession | null = st.session): { cwd: string | null; dirs: string[] } {
  const meta = session?.header.chat_metadata ?? {};
  const cwd = typeof meta[CWD_KEY] === 'string' && meta[CWD_KEY] ? slash(meta[CWD_KEY]) : null;
  const dirs = Array.isArray(meta[DIRS_KEY]) ? (meta[DIRS_KEY] as unknown[]).filter((d): d is string => typeof d === 'string' && !!d).map(slash) : [];
  return { cwd, dirs };
}

const changed = (session: ChatSession) => {
  session.touch();
  if (st.session === session) void eventSource.emit(FOLDERS_CHANGED, chatFolders(session));
};

/**
 * Whether the chat has nothing of the user's yet (its greetings at most): its working directory can still
 * change; a chat under way keeps its own, and another folder opens in a new chat.
 */
export function isFreshChat(session: ChatSession): boolean {
  return !session.messages.some(m => m.is_user);
}

/** Open `dir` as the chat's working directory (null: none). The chat is saved. */
export function setWorkingDirectory(session: ChatSession, dir: string | null): void {
  if (dir) session.header.chat_metadata[CWD_KEY] = slash(dir);
  else delete session.header.chat_metadata[CWD_KEY];
  const { dirs } = chatFolders(session);
  if (dir && dirs.includes(slash(dir))) session.header.chat_metadata[DIRS_KEY] = dirs.filter(d => d !== slash(dir));
  changed(session);
}

/** Add an extra directory to the chat (/add-dir). */
export function addDirectory(session: ChatSession, dir: string): void {
  const { cwd, dirs } = chatFolders(session);
  const d = slash(dir);
  if (d === cwd || dirs.includes(d)) return;
  session.header.chat_metadata[DIRS_KEY] = [...dirs, d];
  changed(session);
}

/** Take an extra directory off the chat. */
export function removeDirectory(session: ChatSession, dir: string): void {
  const { dirs } = chatFolders(session);
  const rest = dirs.filter(d => d !== slash(dir));
  if (rest.length) session.header.chat_metadata[DIRS_KEY] = rest;
  else delete session.header.chat_metadata[DIRS_KEY];
  changed(session);
}

/** The chat's own id, which names its scratch folder (ST's chat integrity id; a branch gets its own). */
export function chatId(session: ChatSession): string {
  const meta = session.header.chat_metadata;
  if (typeof meta.integrity !== 'string' || !meta.integrity) {
    meta.integrity = uuidv4();
    session.touch();
  }
  return meta.integrity as string;
}

const scratchCache = new Map<string, Promise<string>>();
const storageCache = new Map<string, Promise<string>>();

/** The chat's scratch folder (made when first asked for). */
export function scratchOf(session: ChatSession): Promise<string> {
  const id = chatId(session);
  let p = scratchCache.get(id);
  if (!p) {
    p = api.fileFolders({ chat: id }).then(f => slash(f.scratch!));
    p.catch(() => scratchCache.delete(id));
    scratchCache.set(id, p);
  }
  return p;
}

/** A tool's own folder, kept across chats (made when first asked for). */
export function storageOf(name: string): Promise<string> {
  let p = storageCache.get(name);
  if (!p) {
    p = api.fileFolders({ storage: name }).then(f => slash(f.storage!));
    p.catch(() => storageCache.delete(name));
    storageCache.set(name, p);
  }
  return p;
}

/** data/default-user/storage/ itself: every tool's own folder is in it */
let storageRoot: Promise<string> | null = null;
const storageRootOf = () => {
  if (!storageRoot) {
    storageRoot = api.fileFolders({}).then(f => slash(f.roots.storage));
    storageRoot.catch(() => { storageRoot = null; });
  }
  return storageRoot;
};

type Zone = 'own' | 'inside' | 'outside';

/** Whose `path` is: the tools' own (the chat's scratch folder, a tool's storage), the chat's folders, or elsewhere. */
async function zoneOf(path: string, session: ChatSession | null): Promise<Zone> {
  if (session && isWithinFolder(path, await scratchOf(session))) return 'own';
  if (isWithinFolder(path, await storageRootOf())) return 'own';
  const { cwd, dirs } = chatFolders(session);
  return [cwd, ...dirs].some(d => d && isWithinFolder(path, d)) ? 'inside' : 'outside';
}

const folderOf = (path: string) => path.replace(/\/[^/]*$/, '') || path;
const target = (folder: string): PermissionTarget => ({ kind: 'files', name: folder });

function absolute(path: string): string {
  const p = slash(String(path ?? '').trim());
  if (!/^([A-Z]:\/|\/)/.test(p)) throw new Error(`not an absolute path: ${path}`);
  return p;
}

function needToolCall(what: string): void {
  if (!st.session?.activeToolCall) throw new Error(`${what}: only an AI tool call may, after the user allows it`);
}

/** Reading a file or folder: outside the chat's folders, asked about. */
async function mayRead(path: string, folder = folderOf(path)): Promise<void> {
  const zone = await zoneOf(path, st.session);
  if (zone === 'own') return;
  // the chat's folders are the user's to read outside tool calls; in one, the tool's app may still refuse it
  if (zone === 'inside') return st.session?.activeToolCall ? checkAccess(target(folder), 'read', path, { granted: true }) : undefined;
  needToolCall(`reading ${path}`);
  await checkAccess(target(folder), 'read', path);
}

/** Changing a file: outside the tools' own folders, the change is shown as a whole when it is asked about. */
async function mayWrite(path: string, change: ChangeItem['change'], after: string): Promise<void> {
  const zone = await zoneOf(path, st.session);
  if (zone === 'own' || (zone === 'inside' && !st.session?.activeToolCall)) return;
  needToolCall(`changing ${path}`);
  let before = '';
  if (change !== 'add') before = (await api.fileRead(path).catch(() => null)) ?? '';
  await reviewChanges(target(folderOf(path)), [{ id: 'whole', label: path, group: '', change, before, after: change === 'remove' ? '' : after }], true, { granted: zone === 'inside' });
}

/** The folder every path is in. */
function commonFolder(paths: string[]): string {
  let common = folderOf(paths[0]);
  for (const p of paths) while (!isWithinFolder(p, common) && common.includes('/')) common = folderOf(common);
  return common;
}

export const files = {
  /** the open chat's folders: working directory (or null), extra directories, scratch folder */
  async folders(): Promise<{ cwd: string | null; dirs: string[]; scratch: string | null }> {
    const s = st.session;
    return { ...chatFolders(s), scratch: s ? await scratchOf(s) : null };
  },
  /** a tool's own folder, kept across chats */
  storage: (name: string): Promise<string> => storageOf(name),
  async stat(path: string): Promise<FileStat | null> {
    const p = absolute(path);
    await mayRead(p);
    return api.fileStat(p);
  },
  /** a text file; null when there is none */
  async read(path: string): Promise<string | null> {
    const p = absolute(path);
    await mayRead(p);
    return api.fileRead(p);
  },
  /** a picture (or any file) as a data URL, for a tool to return to the model; null when there is none */
  async dataUrl(path: string): Promise<string | null> {
    const p = absolute(path);
    await mayRead(p);
    return api.fileDataUrl(p);
  },
  async list(path: string): Promise<FileEntry[]> {
    const p = absolute(path);
    await mayRead(p, p);
    return (await api.fileList(p)).entries;
  },
  /**
   * files under `path` matching a glob, newest first, as ripgrep lists them (.gitignore respected);
   * `details` adds each one's size and modification time
   */
  async glob(opts: { path: string; pattern: string; limit?: number; details?: boolean }): Promise<GlobResult> {
    const p = absolute(opts.path);
    await mayRead(p, p);
    return api.fileGlob({ ...opts, path: p });
  },
  /** the git repository `path` is in (branch, status, last commits); null when there is none */
  async git(path: string): Promise<GitInfo | null> {
    const p = absolute(path);
    await mayRead(p, p);
    return api.fileGit(p);
  },
  async grep(opts: GrepOptions): Promise<GrepResult> {
    const p = absolute(opts.path);
    await mayRead(p, p);
    return api.fileGrep({ ...opts, path: p }, st.session?.generationSignal ?? undefined);
  },
  async write(path: string, text: string): Promise<{ created: boolean }> {
    const p = absolute(path);
    const exists = !!(await api.fileStat(p).catch(() => null));
    await mayWrite(p, exists ? 'edit' : 'add', String(text));
    return api.fileWrite(p, String(text));
  },
  /**
   * Several files at once (an export of many): the changes that would be asked about are shown together,
   * once, and the user may keep some of them. Returns the paths written.
   */
  async writeMany(list: Array<{ path: string; text: string }>): Promise<string[]> {
    const items = list.map(f => ({ path: absolute(f.path), text: String(f.text) }));
    if (!items.length) return [];
    const asked: ChangeItem[] = [];
    let outside = false;
    for (const f of items) {
      const zone = await zoneOf(f.path, st.session);
      if (zone === 'own' || (zone === 'inside' && !st.session?.activeToolCall)) continue;
      needToolCall(`changing ${f.path}`);
      outside ||= zone === 'outside';
      const before = await api.fileRead(f.path).catch(() => null);
      if (before === f.text) continue;
      asked.push({ id: f.path, label: f.path, group: '', change: before === null ? 'add' : 'edit', before: before ?? '', after: f.text });
    }
    const allowed = new Set(asked.length ? await reviewChanges(target(commonFolder(asked.map(i => i.id))), asked, false, { granted: !outside }) : []);
    const ok = items.filter(f => allowed.has(f.path) || !asked.some(i => i.id === f.path));
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(8, ok.length) }, async () => {
      while (next < ok.length) {
        const f = ok[next++];
        await api.fileWrite(f.path, f.text);
      }
    }));
    return ok.map(f => f.path);
  },
  async remove(path: string): Promise<boolean> {
    const p = absolute(path);
    await mayWrite(p, 'remove', '');
    return (await api.fileRemove(p)).ok;
  },
  async move(from: string, to: string): Promise<void> {
    const a = absolute(from), b = absolute(to);
    const text = (await api.fileRead(a).catch(() => null)) ?? '';
    await mayWrite(a, 'remove', '');
    await mayWrite(b, 'add', text);
    await api.fileMove(a, b);
  },
  /** a copy of a file (where a tool keeps one: its own folders or the chat's); the copy is made like a write */
  async copy(from: string, to: string): Promise<void> {
    const a = absolute(from), b = absolute(to);
    await mayRead(a);
    if ((await zoneOf(b, st.session)) !== 'own') {
      const exists = !!(await api.fileStat(b).catch(() => null));
      await mayWrite(b, exists ? 'edit' : 'add', (await api.fileRead(a).catch(() => null)) ?? '');
    }
    await api.fileCopy(a, b);
  },
};
