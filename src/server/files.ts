/**
 * Files on this computer, by absolute path, for AI tools (src/web/st/files.ts asks the user first, by
 * folder) and the app: read, write, move, delete, list a folder, and find files (glob) and text in them
 * (grep) as ripgrep does, leaving out what .gitignore leaves out. Like commands on this computer it is
 * off unless config.json sets "allowShell": true: a script in the page could call these as the app does.
 *
 * Also the folders the app keeps for tools, in the user's folder: each chat's scratch folder
 * (data/default-user/scratch/<chat id>/) and each tool's own storage (data/default-user/storage/<name>/).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import ignore, { type Ignore } from 'ignore';
import picomatch from 'picomatch';
import { contentTypeFor } from './stdata';

export class FileError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 413 | 415 = 400) { super(message); }
}

/** forward slashes, a drive letter in upper case: the form paths are shown and compared in */
export const slashPath = (p: string) => p.replaceAll('\\', '/').replace(/^([a-z]):/, (_, d: string) => `${d.toUpperCase()}:`);

/** An absolute path as given (either slash, `~` for the home folder), normalized; relative paths are refused. */
export function absolute(p: unknown): string {
  let s = String(p ?? '').trim();
  if (!s) throw new FileError('a path is required');
  if (s.includes('\0')) throw new FileError('invalid path');
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(process.env.USERPROFILE || process.env.HOME || '', s.slice(1));
  if (!path.isAbsolute(s) || (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]|^\\\\/.test(s))) throw new FileError(`not an absolute path: ${s}`);
  return slashPath(path.resolve(s));
}

/** text files up to this size are read whole */
const MAX_TEXT = 20 * 1024 * 1024;
/** grep leaves larger files out */
const MAX_GREP_FILE = 5 * 1024 * 1024;
const isBinary = (buf: Buffer) => buf.subarray(0, 8192).includes(0);

export async function stat(p: string): Promise<{ path: string; type: 'file' | 'dir'; size: number; mtime: number } | null> {
  try {
    const s = await fsp.stat(p);
    return { path: p, type: s.isDirectory() ? 'dir' : 'file', size: s.size, mtime: s.mtimeMs };
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

export async function readText(p: string): Promise<string | null> {
  let buf: Buffer;
  try {
    const s = await fsp.stat(p);
    if (s.isDirectory()) throw new FileError(`${p} is a folder`, 409);
    if (s.size > MAX_TEXT) throw new FileError(`${p} is ${s.size} bytes, too large to read whole`, 413);
    buf = await fsp.readFile(p);
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
  if (isBinary(buf)) throw new FileError(`${p} is not a text file (${buf.length} bytes)`, 415);
  return buf.toString('utf8');
}

export async function writeText(p: string, text: string): Promise<{ created: boolean }> {
  const before = await stat(p);
  if (before?.type === 'dir') throw new FileError(`${p} is a folder`, 409);
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p, text, 'utf8');
  return { created: !before };
}

/** A folder (and the folders above it); an existing one is fine, a file there is not. */
export async function makeFolder(p: string): Promise<{ created: boolean }> {
  const before = await stat(p);
  if (before?.type === 'file') throw new FileError(`${p} is a file`, 409);
  if (!before) await fsp.mkdir(p, { recursive: true });
  return { created: !before };
}

/** A file copied over `to` (any content), its folders made. */
export async function copyFile(from: string, to: string): Promise<void> {
  const s = await stat(from);
  if (!s) throw new FileError(`no such file: ${from}`, 404);
  if (s.type === 'dir') throw new FileError(`${from} is a folder`, 409);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.copyFile(from, to);
}

/** Delete a file; a folder (with what is in it) only when `folder` says so (the user's explorer). */
export async function removeFile(p: string, folder = false): Promise<boolean> {
  const s = await stat(p);
  if (!s) return false;
  if (s.type === 'dir' && !folder) throw new FileError(`${p} is a folder: only files are deleted`, 409);
  await fsp.rm(p, { recursive: s.type === 'dir' });
  return true;
}

export async function moveFile(from: string, to: string): Promise<void> {
  if (!(await stat(from))) throw new FileError(`no such file: ${from}`, 404);
  if (await stat(to)) throw new FileError(`${to} already exists`, 409);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.rename(from, to);
}

/** One folder's entries, folders first. */
export async function listDir(p: string): Promise<Array<{ name: string; type: 'file' | 'dir'; size: number; mtime: number }>> {
  let entries: fs.Dirent[];
  try { entries = await fsp.readdir(p, { withFileTypes: true }); } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') throw new FileError(`no such folder: ${p}`, 404);
    throw err;
  }
  const out = await Promise.all(entries.map(async d => {
    const s = await fsp.stat(path.join(p, d.name)).catch(() => null);
    return s ? { name: d.name, type: s.isDirectory() ? 'dir' as const : 'file' as const, size: s.size, mtime: s.mtimeMs } : null;
  }));
  return out.filter(x => !!x).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

/** The drives of this computer (Windows), or the root: where browsing for a folder starts. */
export function roots(): string[] {
  if (process.platform !== 'win32') return ['/'];
  const found: string[] = [];
  for (let c = 67; c <= 90; c++) {
    const d = `${String.fromCharCode(c)}:/`;
    try { fs.accessSync(d); found.push(d); } catch { /* none */ }
  }
  return found;
}

// ---- walking a folder as ripgrep does -------------------------------------------------------------

/** never walked into */
const ALWAYS_SKIP = new Set(['.git']);
/** walked into only when the pattern names them */
const BULKY = new Set(['node_modules']);
const MAX_WALK = 200_000;

/**
 * Every file under `root` (absolute slash paths), leaving out what the .gitignore files on the way leave
 * out (and .git; node_modules unless `bulky`).
 */
async function walk(root: string, opts: { bulky?: boolean; signal?: AbortSignal } = {}): Promise<string[]> {
  const files: string[] = [];
  const visit = async (dir: string, rules: Array<{ base: string; ig: Ignore }>) => {
    if (files.length >= MAX_WALK || opts.signal?.aborted) return;
    let entries: fs.Dirent[];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    const own = entries.find(e => e.isFile() && e.name === '.gitignore')
      ? await fsp.readFile(path.join(dir, '.gitignore'), 'utf8').then(t => [...rules, { base: dir, ig: ignore().add(t) }], () => rules)
      : rules;
    const ignored = (full: string, isDir: boolean) => own.some(r => {
      const rel = path.relative(r.base, full).replaceAll('\\', '/');
      return !!rel && !rel.startsWith('..') && r.ig.ignores(isDir ? `${rel}/` : rel);
    });
    for (const e of entries) {
      const full = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (ALWAYS_SKIP.has(e.name) || (BULKY.has(e.name) && !opts.bulky) || ignored(full, true)) continue;
        await visit(full, own);
      } else if (e.isFile() && !ignored(full, false)) files.push(full);
    }
  };
  await visit(root.replace(/\/$/, ''), []);
  return files;
}

/**
 * Files under `dir` matching a glob (`**\/*.ts`), newest first, as Claude Code's Glob; `details` adds
 * each file's size and modification time.
 */
export async function glob(dir: string, pattern: string, limit = 100, details = false): Promise<{ files: string[]; truncated: boolean; details?: Array<{ path: string; size: number; mtime: number }> }> {
  const s = await stat(dir);
  if (!s || s.type !== 'dir') throw new FileError(`no such folder: ${dir}`, 404);
  const isMatch = picomatch(pattern.replaceAll('\\', '/'), { dot: true });
  const all = await walk(dir, { bulky: pattern.includes('node_modules') });
  const base = dir.replace(/\/$/, '');
  const hits = all.filter(f => isMatch(f.slice(base.length + 1)));
  const withTimes = await Promise.all(hits.map(async f => {
    const s = await fsp.stat(f).catch(() => null);
    return { f, t: s?.mtimeMs ?? 0, size: s?.size ?? 0 };
  }));
  withTimes.sort((a, b) => b.t - a.t);
  const kept = withTimes.slice(0, limit);
  return {
    files: kept.map(x => x.f), truncated: withTimes.length > limit,
    ...(details ? { details: kept.map(x => ({ path: x.f, size: x.size, mtime: x.t })) } : {}),
  };
}

/** ripgrep's --type names the tools use most, by extension */
const TYPES: Record<string, string[]> = {
  js: ['js', 'mjs', 'cjs', 'jsx'], ts: ['ts', 'mts', 'cts', 'tsx'], py: ['py'], json: ['json'], md: ['md', 'markdown'],
  css: ['css', 'scss', 'less'], html: ['html', 'htm'], yaml: ['yml', 'yaml'], go: ['go'], rust: ['rs'], java: ['java'],
  c: ['c', 'h'], cpp: ['cpp', 'cc', 'cxx', 'hpp', 'hh'], cs: ['cs'], sh: ['sh', 'bash'], vue: ['vue'], txt: ['txt'],
};

export interface GrepOptions {
  pattern: string;
  path: string;
  glob?: string;
  type?: string;
  output?: 'files_with_matches' | 'content' | 'count';
  ignoreCase?: boolean;
  multiline?: boolean;
  before?: number;
  after?: number;
  /** most results (files, or lines of content) */
  limit?: number;
  offset?: number;
}
export interface GrepResult {
  mode: NonNullable<GrepOptions['output']>;
  files?: string[];
  counts?: Array<{ path: string; count: number }>;
  /** lines with matches and their context; `match` false for context lines, a gap between groups */
  lines?: Array<{ path: string; line: number; text: string; match: boolean } | { gap: true }>;
  truncated: boolean;
}

/** Text in files, as Claude Code's Grep (ripgrep): a JavaScript regular expression. */
export async function grep(o: GrepOptions, signal?: AbortSignal): Promise<GrepResult> {
  let re: RegExp;
  try { re = new RegExp(o.pattern, `g${o.ignoreCase ? 'i' : ''}${o.multiline ? 'ms' : ''}u`); } catch (err) {
    throw new FileError(`invalid regular expression: ${(err as Error).message}`);
  }
  const s = await stat(o.path);
  if (!s) throw new FileError(`no such file or folder: ${o.path}`, 404);
  let files = s.type === 'file' ? [o.path] : await walk(o.path, { bulky: !!o.glob?.includes('node_modules'), signal });
  if (o.glob && s.type === 'dir') {
    const base = o.path.replace(/\/$/, '');
    const isMatch = picomatch(o.glob, { dot: true, basename: !o.glob.includes('/') });
    files = files.filter(f => isMatch(o.glob!.includes('/') ? f.slice(base.length + 1) : path.posix.basename(f)));
  }
  if (o.type) {
    const exts = TYPES[o.type] ?? [o.type];
    files = files.filter(f => exts.includes(path.posix.extname(f).slice(1).toLowerCase()));
  }
  const mode = o.output ?? 'files_with_matches';
  const limit = o.limit && o.limit > 0 ? o.limit : Infinity;
  const offset = Math.max(0, o.offset ?? 0);
  const matched: Array<{ path: string; mtime: number; count: number; lines: number[]; text: string[] }> = [];
  for (const f of files) {
    if (signal?.aborted) break;
    const st = await fsp.stat(f).catch(() => null);
    if (!st || st.size > MAX_GREP_FILE) continue;
    const buf = await fsp.readFile(f).catch(() => null);
    if (!buf || isBinary(buf)) continue;
    const text = buf.toString('utf8');
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    const lines = text.split(/\r?\n/);
    const hit: number[] = [];
    let count = 0;
    if (o.multiline) {
      // a match spanning lines marks each of them
      const starts = [0];
      for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
      const lineAt = (pos: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo; };
      re.lastIndex = 0;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        count++;
        const a = lineAt(m.index), b = lineAt(m.index + Math.max(0, m[0].length - 1));
        for (let i = a; i <= b; i++) if (!hit.includes(i)) hit.push(i);
        if (!m[0].length) re.lastIndex++;
      }
    } else {
      lines.forEach((line, i) => {
        re.lastIndex = 0;
        const n = line.match(re)?.length ?? 0;
        if (n) { hit.push(i); count += n; }
      });
    }
    matched.push({ path: f, mtime: st.mtimeMs, count, lines: hit.sort((a, b) => a - b), text: lines });
  }
  if (mode === 'files_with_matches') {
    matched.sort((a, b) => b.mtime - a.mtime);
    const all = matched.map(m => m.path);
    return { mode, files: all.slice(offset, offset + limit), truncated: all.length > offset + limit };
  }
  if (mode === 'count') {
    const all = matched.map(m => ({ path: m.path, count: m.count }));
    return { mode, counts: all.slice(offset, offset + limit), truncated: all.length > offset + limit };
  }
  const out: NonNullable<GrepResult['lines']> = [];
  const before = Math.max(0, o.before ?? 0), after = Math.max(0, o.after ?? 0);
  for (const m of matched) {
    let shownTo = -1;
    for (const i of m.lines) {
      const from = Math.max(0, i - before, shownTo + 1), to = Math.min(m.text.length - 1, i + after);
      if (shownTo >= 0 && from > shownTo + 1 && (before || after)) out.push({ gap: true });
      for (let k = from; k <= to; k++) out.push({ path: m.path, line: k + 1, text: m.text[k], match: m.lines.includes(k) });
      shownTo = Math.max(shownTo, to);
    }
    if (before || after) out.push({ gap: true });
  }
  if (out.at(-1) && 'gap' in out.at(-1)!) out.pop();
  return { mode, lines: out.slice(offset, offset + limit), truncated: out.length > offset + limit };
}

// ---- git ------------------------------------------------------------------------------------------

export interface GitInfo { root: string; branch: string; main?: string; status: string; commits: string }

const git = (cwd: string, args: string[]) => new Promise<string | null>(resolve => {
  execFile('git', args, { cwd, timeout: 10_000, maxBuffer: 4_000_000, windowsHide: true }, (err, out) => resolve(err ? null : String(out)));
});

/** The repository `dir` is in: its branch, the main branch, `git status --short` and the last commits. */
export async function gitInfo(dir: string): Promise<GitInfo | null> {
  const s = await stat(dir);
  if (!s || s.type !== 'dir') throw new FileError(`no such folder: ${dir}`, 404);
  const root = (await git(dir, ['rev-parse', '--show-toplevel']))?.trim();
  if (!root) return null;
  const [branch, status, commits, head] = await Promise.all([
    git(dir, ['branch', '--show-current']),
    git(dir, ['status', '--short']),
    git(dir, ['log', '--oneline', '-n', '5']),
    git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
  ]);
  const lines = (status ?? '').split('\n').filter(Boolean);
  return {
    root: slashPath(root), branch: branch?.trim() || '(detached)',
    ...(head?.trim() ? { main: head.trim().replace(/^origin\//, '') } : {}),
    status: lines.length > 40 ? [...lines.slice(0, 40), `… ${lines.length - 40} more`].join('\n') : lines.join('\n'),
    commits: (commits ?? '').trim(),
  };
}

/** a file's git state, as the explorer marks it: modified, added, deleted, renamed, untracked, conflicted, ignored */
export type GitMark = 'M' | 'A' | 'D' | 'R' | 'U' | 'C' | 'I';
export interface GitMarks { root: string; marks: Record<string, GitMark> }

/**
 * The git state of each changed, untracked and ignored path of the repository `dir` is in, by absolute
 * path (an untracked or ignored folder as itself, not its files); null when it is not in one.
 */
export async function gitMarks(dir: string): Promise<GitMarks | null> {
  const root = (await git(dir, ['rev-parse', '--show-toplevel']))?.trim();
  if (!root) return null;
  const out = await git(root, ['status', '--porcelain=v1', '-z', '--ignored=matching']);
  const marks: Record<string, GitMark> = {};
  const parts = (out ?? '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const rel = entry.slice(3).replace(/\/$/, '');
    // a rename is followed by the path it had
    if (xy[0] === 'R' || xy[0] === 'C') i++;
    const mark: GitMark = xy === '??' ? 'U' : xy === '!!' ? 'I' : /U|AA|DD/.test(xy) ? 'C'
      : xy.includes('D') ? 'D' : xy[0] === 'R' ? 'R' : xy[0] === 'A' ? 'A' : 'M';
    marks[`${slashPath(root)}/${rel}`] = mark;
  }
  return { root: slashPath(root), marks };
}

// ---- watching folders --------------------------------------------------------------------------------

const WATCH_GAP = 150;

/**
 * Watch `dirs` (and what is under them) until `signal` aborts: `send` gets the changed paths, a few at a
 * time. A change inside a .git folder is sent as that folder (the git state may have changed).
 */
export function watchFolders(dirs: string[], signal: AbortSignal, send: (paths: string[]) => void): string[] {
  const failed: string[] = [];
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    timer = null;
    const paths = [...pending];
    pending = new Set();
    if (paths.length) send(paths);
  };
  for (const dir of dirs) {
    try {
      const watcher = fs.watch(dir, { recursive: true }, (_event, name) => {
        if (!name) return;
        let rel = String(name).replaceAll('\\', '/');
        const git = rel.split('/').indexOf('.git');
        if (git >= 0) rel = rel.split('/').slice(0, git + 1).join('/');
        pending.add(`${dir.replace(/\/+$/, '')}/${rel}`);
        if (!timer) timer = setTimeout(flush, WATCH_GAP);
      });
      watcher.on('error', () => watcher.close());
      signal.addEventListener('abort', () => watcher.close(), { once: true });
    } catch {
      failed.push(dir);
    }
  }
  signal.addEventListener('abort', () => { if (timer) clearTimeout(timer); }, { once: true });
  return failed;
}

// ---- the folders the app keeps for tools ----------------------------------------------------------

/** a chat's id as a folder name (its integrity uuid), or a tool's name */
const folderName = (s: string) => {
  const name = String(s ?? '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '_').slice(0, 120);
  if (!name) throw new FileError('a name is required');
  return name;
};

/** A chat's scratch folder in the user's folder `userRoot`. */
export function scratchDir(userRoot: string, chatId: string): string {
  return slashPath(path.resolve(userRoot, 'scratch', folderName(chatId)));
}
/** A tool's storage folder in the user's folder `userRoot`. */
export function storageDir(userRoot: string, name: string): string {
  return slashPath(path.resolve(userRoot, 'storage', folderName(name)));
}

// ---- routes ---------------------------------------------------------------------------------------

/** Whether `p` is `dir` or inside it (slash paths; Windows compares without case). */
export function isWithin(p: string, dir: string): boolean {
  const norm = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s).replace(/\/+$/, '');
  const a = norm(p), b = norm(dir);
  return a === b || a.startsWith(`${b}/`);
}

/**
 * The tools' folders get a package.json that names no module type: without it Node takes the type from
 * the nearest one above (myTavern's "type": "module") and a script using require fails; with none named,
 * Node tells from the syntax.
 */
async function prepareToolFolders(userRoot: string): Promise<void> {
  for (const name of ['scratch', 'storage']) {
    const dir = path.join(userRoot, name);
    await fsp.mkdir(dir, { recursive: true });
    const pkg = path.join(dir, 'package.json');
    if (!fs.existsSync(pkg)) await fsp.writeFile(pkg, `${JSON.stringify({ private: true, description: 'Folders of AI tools. No "type" here: Node runs scripts with require and with import alike.' }, null, 2)}\n`);
  }
}

/**
 * What myTavern 0.x kept in data/workspace/ (the tools' folder before scratch and storage folders) moves
 * to the default user's storage/workspace/, where a tool that used it finds its files.
 */
export async function moveOldWorkspace(dataDir: string, userRoot: string): Promise<void> {
  const old = path.join(dataDir, 'workspace');
  const to = path.join(userRoot, 'storage', 'workspace');
  if (!fs.existsSync(old) || fs.existsSync(to)) return;
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.rename(old, to).catch(err => console.warn(`[files] could not move ${old} to ${to}: ${(err as Error).message}`));
}

/** `root`: the requesting user's folder, which holds the tools' folders. */
export function registerFileRoutes(app: Hono, opts: {
  root: () => string;
  allowed: () => boolean;
  /** a user who is not an admin, with accounts on: git stays off even in the tools' own folders */
  restricted?: () => boolean;
  /** what turns on what `allowed` refuses, for the message (by default: allowShell in config.json) */
  how?: () => string;
}): void {
  const how = () => opts.how?.() ?? 'set "allowShell": true in config.json and restart myTavern';
  const toolRoots = () => [slashPath(path.resolve(opts.root(), 'scratch')), slashPath(path.resolve(opts.root(), 'storage'))];
  /** a path the request may touch: any with allowShell (an admin's, with accounts), else only the tools' own folders */
  const open = (p: string) => {
    if (opts.allowed() || toolRoots().some(r => isWithin(p, r))) return p;
    throw new FileError(`files outside the tools' own folders are off: ${how()} (${p})`, 403);
  };
  /** each user's tool folders, prepared once (again after the user's folder was reset) */
  const prepared = new Map<string, Promise<void>>();
  const ready = (root: string) => {
    if (prepared.has(root) && !fs.existsSync(path.join(root, 'scratch'))) prepared.delete(root);
    let done = prepared.get(root);
    if (!done) prepared.set(root, done = prepareToolFolders(root).catch(err => console.warn('[files]', err)));
    return done;
  };
  const guard = async (c: Context, run: () => Promise<Response>) => {
    await ready(opts.root());
    try { return await run(); } catch (err) {
      if (err instanceof FileError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  };
  const at = (p: unknown) => open(absolute(p));
  // the tools' own folders: made when asked for
  app.get('/api/files/folders', c => guard(c, async () => {
    const chat = c.req.query('chat'), tool = c.req.query('storage');
    const out: Record<string, unknown> = { roots: { scratch: toolRoots()[0], storage: toolRoots()[1] } };
    if (chat) { out.scratch = scratchDir(opts.root(), chat); await fsp.mkdir(out.scratch as string, { recursive: true }); }
    if (tool) { out.storage = storageDir(opts.root(), tool); await fsp.mkdir(out.storage as string, { recursive: true }); }
    return c.json(out);
  }));
  app.get('/api/files/roots', c => guard(c, async () => {
    if (!opts.allowed()) throw new FileError(`files on this computer are off: ${how()}`, 403);
    return c.json({ roots: roots(), home: slashPath(process.env.USERPROFILE || process.env.HOME || '/') });
  }));
  app.get('/api/files/stat', c => guard(c, async () => {
    const s = await stat(at(c.req.query('path')));
    return s ? c.json(s) : c.json({ error: 'not found' }, 404);
  }));
  app.get('/api/files/read', c => guard(c, async () => {
    const p = at(c.req.query('path'));
    if (c.req.query('raw')) {
      const buf = await fsp.readFile(p).catch((err: any) => { if (err?.code === 'ENOENT') return null; throw err; });
      if (!buf) return c.json({ error: 'not found' }, 404);
      return c.body(new Uint8Array(buf), 200, { 'Content-Type': contentTypeFor(p), 'Cache-Control': 'no-cache' });
    }
    const text = await readText(p);
    return text === null ? c.json({ error: 'not found' }, 404) : c.text(text);
  }));
  app.put('/api/files/write', c => guard(c, async () => c.json(await writeText(at(c.req.query('path')), await c.req.text()))));
  app.delete('/api/files', c => guard(c, async () => c.json({ ok: await removeFile(at(c.req.query('path')), c.req.query('folder') === '1') })));
  app.post('/api/files/move', c => guard(c, async () => {
    const body = await c.req.json<{ from?: string; to?: string }>();
    await moveFile(at(body.from), at(body.to));
    return c.json({ ok: true });
  }));
  app.post('/api/files/copy', c => guard(c, async () => {
    const body = await c.req.json<{ from?: string; to?: string }>();
    await copyFile(at(body.from), at(body.to));
    return c.json({ ok: true });
  }));
  app.post('/api/files/mkdir', c => guard(c, async () => c.json(await makeFolder(at((await c.req.json<{ path?: string }>()).path)))));
  app.get('/api/files/list', c => guard(c, async () => c.json({ path: at(c.req.query('path')), entries: await listDir(at(c.req.query('path'))) })));
  app.post('/api/files/glob', c => guard(c, async () => {
    const body = await c.req.json<{ path?: string; pattern?: string; limit?: number; details?: boolean }>();
    if (!body.pattern) throw new FileError('pattern is required');
    return c.json(await glob(at(body.path), body.pattern, Math.min(Math.max(Number(body.limit) || 100, 1), 100_000), !!body.details));
  }));
  // git reads a repository's own config, which can name commands it runs (core.fsmonitor, filters): a user who
  // may not run commands may not run git on folders it writes either
  const gitAt = (p: unknown) => {
    if (opts.restricted?.()) throw new FileError(`git is off: ${how()}`, 403);
    return at(p);
  };
  // the git state of a folder, as Claude Code's environment shows it: null when it is not in a repository
  app.get('/api/files/git', c => guard(c, async () => c.json(await gitInfo(gitAt(c.req.query('path'))))));
  // each changed, untracked and ignored path's git state, for the explorer
  app.get('/api/files/git-marks', c => guard(c, async () => c.json(await gitMarks(gitAt(c.req.query('path'))))));
  // what changes under some folders, as it happens (SSE): { paths } events
  app.get('/api/files/watch', c => guard(c, async () => {
    const dirs = c.req.queries('path')?.map(p => at(p)) ?? [];
    if (!dirs.length) throw new FileError('path is required');
    return streamSSE(c, async stream => {
      const signal = c.req.raw.signal;
      const failed = watchFolders(dirs, signal, paths => void stream.writeSSE({ event: 'change', data: JSON.stringify({ paths }) }).catch(() => {}));
      await stream.writeSSE({ event: 'ready', data: JSON.stringify({ failed }) });
      // a comment now and then keeps proxies from closing a quiet stream
      while (!signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 20_000));
        if (!signal.aborted) await stream.write(': keepalive\n\n').catch(() => {});
      }
    });
  }));
  app.post('/api/files/grep', c => guard(c, async () => {
    const body = await c.req.json<GrepOptions>();
    if (!body.pattern) throw new FileError('pattern is required');
    return c.json(await grep({ ...body, path: at(body.path) }, c.req.raw.signal));
  }));
}
