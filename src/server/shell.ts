/**
 * Commands on this computer for AI tools, and the workspace they start in. Off unless config.json sets
 * "allowShell": true: scripts in the page (a card's included) can reach the server like the app does,
 * so the server cannot tell the app's requests from theirs; the page asks the user before a tool call
 * runs one (web/st/shell.ts). The workspace is a folder of the tools' own files (scripts, notes); its
 * files are read and written without asking.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PathError } from './stdata';

export interface ShellResult {
  shell: string;
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  ms: number;
}

export const DEFAULT_TIMEOUT = 120_000;
export const MAX_TIMEOUT = 600_000;
/** characters of each stream a result keeps */
export const MAX_OUTPUT = 30_000;
/** what is collected of each stream before clipping, against runaway output */
const MAX_COLLECT = 4_000_000;
/** how long output may still arrive after the shell has exited */
const EXIT_GRACE = 2000;

/** Long output keeps its start and, longer, its end (where errors and results usually are). */
export function clipOutput(s: string, max = MAX_OUTPUT): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.2);
  return `${s.slice(0, head)}\n[... ${s.length - max} characters omitted ...]\n${s.slice(s.length - (max - head))}`;
}

/** bash (Git Bash on Windows) when found, else PowerShell on Windows and sh elsewhere; `configured` wins. */
export function findShell(configured?: string): { file: string; args: (command: string) => string[]; name: string } {
  const bash = (file: string) => ({ file, args: (c: string) => ['-c', c], name: 'bash' });
  if (configured) {
    return /powershell|pwsh/i.test(path.basename(configured))
      ? { file: configured, args: c => ['-NoProfile', '-NonInteractive', '-Command', c], name: 'powershell' }
      : bash(configured);
  }
  if (process.platform !== 'win32') return fs.existsSync('/bin/bash') ? bash('/bin/bash') : { file: '/bin/sh', args: c => ['-c', c], name: 'sh' };
  const found = gitBash();
  if (found) return bash(found);
  return { file: 'powershell.exe', args: c => ['-NoProfile', '-NonInteractive', '-Command', c], name: 'powershell' };
}

/** Git Bash: next to the git on PATH (Git\cmd\git.exe → Git\bin\bash.exe), else the usual places; not WSL's bash. */
function gitBash(): string | undefined {
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean);
  const candidates: string[] = [];
  for (const dir of dirs) {
    if (fs.existsSync(path.join(dir, 'git.exe'))) {
      for (const up of ['..', '../..']) candidates.push(path.resolve(dir, up, 'bin', 'bash.exe'));
    }
  }
  for (const dir of dirs) if (!/[\\/](system32|windowsapps)$/i.test(dir)) candidates.push(path.join(dir, 'bash.exe'));
  candidates.push('C:/Program Files/Git/bin/bash.exe', 'C:/Program Files (x86)/Git/bin/bash.exe');
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs/Git/bin/bash.exe'));
  return candidates.find(p => fs.existsSync(p));
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch { /* already gone */ }
}

export interface RunOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  timeout?: number;
  signal?: AbortSignal;
  shellPath?: string;
}

/** Run `command` in a shell, collecting both streams; a timeout or abort kills the whole process tree. */
export function runCommand(command: string, o: RunOptions): Promise<ShellResult> {
  const sh = findShell(o.shellPath);
  const timeout = Math.min(Math.max(Number(o.timeout) || DEFAULT_TIMEOUT, 1000), MAX_TIMEOUT);
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(sh.file, sh.args(command), {
      cwd: o.cwd,
      env: { ...process.env, ...o.env },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = { stdout: '', stderr: '' };
    const collect = (key: keyof typeof out) => (chunk: Buffer) => {
      if (out[key].length < MAX_COLLECT) out[key] += chunk.toString('utf8');
    };
    child.stdout.on('data', collect('stdout'));
    child.stderr.on('data', collect('stderr'));
    let timedOut = false, aborted = false, done = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeout);
    const onAbort = () => { aborted = true; killTree(child.pid); };
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code: number | null, error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        shell: sh.name,
        code,
        stdout: clipOutput(out.stdout),
        stderr: clipOutput(error ? `${out.stderr}${out.stderr ? '\n' : ''}${error.message}` : out.stderr),
        timedOut,
        aborted,
        ms: Date.now() - started,
      });
    };
    child.on('error', err => finish(null, err));
    child.on('close', code => finish(code));
    // a process left running in the background (`cmd &`, or not reached by a kill on Windows) keeps the
    // output open: once the shell itself has exited, what it printed is all there is to wait for
    child.on('exit', code => setTimeout(() => finish(code), EXIT_GRACE).unref());
    if (o.signal?.aborted) onAbort();
  });
}

// ---- the workspace ------------------------------------------------------------------------------

export interface WorkspaceFile { path: string; size: number; mtime: number }

/** `rel` (a/b/c.js, either slash) inside `root`, or a PathError. */
export function workspacePath(root: string, rel: string): string {
  const parts = String(rel ?? '').replaceAll('\\', '/').split('/').filter(p => p && p !== '.');
  if (!parts.length) throw new PathError('a path inside the workspace is required');
  if (parts.some(p => p === '..' || p.includes('\0') || /[<>:"|?*]/.test(p))) throw new PathError(`invalid path: ${rel}`);
  const full = path.resolve(root, ...parts);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new PathError('path escapes the workspace');
  return full;
}

const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_LIST = 2000;
/** a listing of one folder: a copy of a large worldbook is a file an entry */
const MAX_LIST_DIR = 20000;

/**
 * The files of the workspace (dependency folders skipped), as slash paths from its root: all of them,
 * or those under `dir`. `skip` leaves out folders by their path (a tool's own bulky folders).
 */
export async function listWorkspace(root: string, opts: { dir?: string; skip?: string[] } = {}): Promise<WorkspaceFile[]> {
  await fsp.mkdir(root, { recursive: true });
  const files: WorkspaceFile[] = [];
  const skip = new Set((opts.skip ?? []).map(s => s.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')).filter(Boolean));
  const max = opts.dir ? MAX_LIST_DIR : MAX_LIST;
  const walk = async (dir: string, prefix: string) => {
    let list: fs.Dirent[];
    try { list = await fsp.readdir(dir, { withFileTypes: true }); } catch (err: any) { if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return; throw err; }
    for (const d of list) {
      if (files.length >= max) return;
      const rel = prefix ? `${prefix}/${d.name}` : d.name;
      if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name) && !skip.has(rel)) await walk(path.join(dir, d.name), rel); }
      else if (d.isFile()) {
        const st = await fsp.stat(path.join(dir, d.name));
        files.push({ path: rel, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  if (opts.dir) {
    const full = workspacePath(root, opts.dir);
    await walk(full, path.relative(root, full).replaceAll('\\', '/'));
  } else await walk(root, '');
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export class NotText extends Error {}

/** A text file of the workspace; NotText for binary files (a NUL byte in the first 8 KB). */
export async function readWorkspaceFile(root: string, rel: string): Promise<string | null> {
  const full = workspacePath(root, rel);
  let buf: Buffer;
  try { buf = await fsp.readFile(full); } catch (err: any) { if (err?.code === 'ENOENT') return null; throw err; }
  if (buf.subarray(0, 8192).includes(0)) throw new NotText(`${rel} is not a text file (${buf.length} bytes)`);
  return buf.toString('utf8');
}

/** A file of the workspace as it is (pictures and other binary files); null when there is none. */
export async function readWorkspaceBytes(root: string, rel: string): Promise<Buffer | null> {
  try { return await fsp.readFile(workspacePath(root, rel)); } catch (err: any) { if (err?.code === 'ENOENT') return null; throw err; }
}

export async function writeWorkspaceFile(root: string, rel: string, text: string): Promise<void> {
  const full = workspacePath(root, rel);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  await fsp.writeFile(full, text, 'utf8');
}

export async function removeWorkspaceFile(root: string, rel: string): Promise<boolean> {
  try { await fsp.unlink(workspacePath(root, rel)); return true; } catch (err: any) { if (err?.code === 'ENOENT') return false; throw err; }
}

export async function moveWorkspaceFile(root: string, from: string, to: string): Promise<void> {
  const target = workspacePath(root, to);
  if (fs.existsSync(target)) throw new PathError(`${to} already exists`);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.rename(workspacePath(root, from), target);
}
