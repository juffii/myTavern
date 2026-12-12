/**
 * Commands on this computer for AI tools. Off unless config.json sets "allowShell": true: scripts in the
 * page (a card's included) can reach the server like the app does, so the server cannot tell the app's
 * requests from theirs; the page asks the user before a tool call runs one (web/st/shell.ts). A command
 * starts in the folder the page gives (the chat's working directory, else its scratch folder), and the
 * folder it ended in comes back, so the next command can go on from there.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PathError } from './stdata';

export interface ShellResult {
  shell: string;
  /** the folder the command ended in (absent when it exited the shell itself) */
  cwd?: string;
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
  /** report the folder the command ends in (ShellResult.cwd) */
  trackCwd?: boolean;
  env?: Record<string, string | undefined>;
  timeout?: number;
  signal?: AbortSignal;
  shellPath?: string;
}

const CWD_MARK = '__MYTAVERN_CWD__';

/** The command, then a line with the folder it ended in; its own exit code kept. A command that exits the shell skips it. */
function withCwd(shell: string, command: string): string {
  if (shell === 'powershell') return `${command}\n$__mt = $LASTEXITCODE\nWrite-Output "\`n${CWD_MARK}$((Get-Location).ProviderPath)"\nexit $__mt`;
  // Git Bash's pwd -W is the Windows form (D:/a/b)
  return `${command}\n__mt=$?\nprintf '\\n${CWD_MARK}%s\\n' "$(pwd -W 2>/dev/null || pwd)"\nexit $__mt`;
}

/** The output without the folder line, and the folder. */
function takeCwd(stdout: string): { stdout: string; cwd?: string } {
  const at = stdout.lastIndexOf(CWD_MARK);
  if (at < 0) return { stdout };
  const cwd = stdout.slice(at + CWD_MARK.length).split(/\r?\n/)[0].trim().replaceAll('\\', '/');
  return { stdout: stdout.slice(0, at).replace(/\r?\n$/, ''), cwd: cwd || undefined };
}

/** Run `command` in a shell, collecting both streams; a timeout or abort kills the whole process tree. */
export function runCommand(command: string, o: RunOptions): Promise<ShellResult> {
  const sh = findShell(o.shellPath);
  if (o.trackCwd) command = withCwd(sh.name, command);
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
      const taken = o.trackCwd ? takeCwd(out.stdout) : { stdout: out.stdout };
      resolve({
        shell: sh.name,
        ...(taken.cwd ? { cwd: taken.cwd } : {}),
        code,
        stdout: clipOutput(taken.stdout),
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

// ---- background tasks ---------------------------------------------------------------------------

/** A command left running (Bash run_in_background): its output goes to a file the model reads. */
export interface TaskInfo {
  id: string;
  command: string;
  description?: string;
  cwd: string;
  /** the chat it belongs to (its integrity id) */
  chat: string;
  avatar?: string;
  file?: string;
  /** what the chat is sent when it ends (the app's text, with {id} {status} {code} {output} {summary} filled in); none: nothing */
  notify?: string;
  output: string;
  started: number;
  status: 'running' | 'completed' | 'failed' | 'killed';
  code?: number | null;
  ended?: number;
  /** its end was handed to the chat */
  notified: boolean;
}

const taskId = () => `b${Math.random().toString(36).slice(2, 10)}`;

/**
 * What the chat is sent when a background task ends: the text the app gave when starting it, with
 * {id}, {status}, {code}, {output} (the output file) and {summary} ("Background command "…" completed
 * (exit code 0)") filled in; undefined when it gave none.
 */
export function taskNotice(t: TaskInfo): string | undefined {
  if (!t.notify) return undefined;
  const what = t.description || t.command.split('\n')[0].slice(0, 80);
  const how = t.status === 'killed' ? 'was stopped' : t.status === 'completed' ? `completed (exit code ${t.code ?? 0})` : `failed with exit code ${t.code ?? 'none'}`;
  const values: Record<string, string> = { id: t.id, status: t.status, code: String(t.code ?? ''), output: t.output, summary: `Background command "${what}" ${how}` };
  return t.notify.replace(/\{(id|status|code|output|summary)\}/g, (_, k: string) => values[k]);
}

export class Tasks {
  private running = new Map<string, { info: TaskInfo; pid?: number; stopped: boolean }>();
  private done = new Map<string, TaskInfo>();

  private readonly killAll = () => { for (const t of this.running.values()) killTree(t.pid); };

  constructor(private ended: (t: TaskInfo) => void) {
    // a server that goes takes its tasks with it
    process.once('exit', this.killAll);
  }

  /** The user is closed (deleted, reset, disabled): its running tasks are stopped. */
  close(): void {
    for (const t of this.running.values()) t.stopped = true;
    this.killAll();
    process.off('exit', this.killAll);
  }

  start(command: string, o: Omit<RunOptions, 'timeout' | 'signal' | 'trackCwd'> & { scratch: string; chat: string; avatar?: string; file?: string; description?: string; notify?: string }): TaskInfo {
    const sh = findShell(o.shellPath);
    const id = taskId();
    const output = `${o.scratch.replace(/\/+$/, '')}/tasks/${id}.output`;
    fs.mkdirSync(path.dirname(output), { recursive: true });
    const fd = fs.openSync(output, 'a');
    const info: TaskInfo = { id, command, description: o.description, cwd: o.cwd, chat: o.chat, avatar: o.avatar, file: o.file, ...(o.notify ? { notify: o.notify } : {}), output, started: Date.now(), status: 'running', notified: false };
    let child;
    try {
      child = spawn(sh.file, sh.args(command), { cwd: o.cwd, env: { ...process.env, ...o.env }, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', fd, fd] });
    } finally {
      fs.closeSync(fd);
    }
    const entry = { info, pid: child.pid, stopped: false };
    this.running.set(id, entry);
    const finish = (code: number | null, error?: Error) => {
      if (!this.running.has(id)) return;
      this.running.delete(id);
      if (error) fs.appendFileSync(output, `\n${error.message}\n`);
      Object.assign(info, { code, ended: Date.now(), status: entry.stopped ? 'killed' : code === 0 ? 'completed' : 'failed' });
      this.done.set(id, info);
      this.ended(info);
    };
    child.on('error', err => finish(null, err));
    child.on('exit', code => finish(code));
    return info;
  }

  stop(id: string): boolean {
    const t = this.running.get(id);
    if (!t) return false;
    t.stopped = true;
    killTree(t.pid);
    return true;
  }

  get(id: string): TaskInfo | undefined {
    return this.running.get(id)?.info ?? this.done.get(id);
  }

  /** A chat's tasks, running and ended. */
  list(chat?: string): TaskInfo[] {
    return [...[...this.running.values()].map(t => t.info), ...this.done.values()].filter(t => !chat || t.chat === chat).sort((a, b) => a.started - b.started);
  }

  /** The first page (or run) that takes an ended task's notice gets true; the others false. */
  claim(id: string): boolean {
    const t = this.done.get(id);
    if (!t || t.notified) return false;
    t.notified = true;
    return true;
  }
}
