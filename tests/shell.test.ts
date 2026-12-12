/**
 * Commands for AI tools (server/shell.ts): output, exit codes, timeouts that kill the process tree,
 * clipping, the folder a command ends in; and files on this computer (server/files.ts): absolute paths,
 * reading and writing, and finding files and text as ripgrep does.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clipOutput, findShell, runCommand } from '../src/server/shell';
import { absolute, FileError, glob, grep, isWithin, listDir, moveFile, readText, removeFile, slashPath, writeText } from '../src/server/files';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mt-shell-'));
const bash = findShell().name === 'bash';

describe('runCommand', () => {
  it.runIf(bash)('returns both streams, the exit code and the environment', async () => {
    const r = await runCommand('echo "out $MT_X"; echo err >&2; pwd; exit 3', { cwd: tmp(), env: { MT_X: '中文' } });
    expect(r.shell).toBe('bash');
    expect(r.code).toBe(3);
    expect(r.stdout).toContain('out 中文');
    expect(r.stderr.trim()).toBe('err');
    expect(r.timedOut).toBe(false);
  });

  it.runIf(bash)('kills a command that runs too long, children included', { timeout: 20000 }, async () => {
    const dir = tmp();
    const started = Date.now();
    const r = await runCommand('(sleep 4; echo late > late.txt) & sleep 30', { cwd: dir, timeout: 1500 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(8000);
    await new Promise(resolve => setTimeout(resolve, 5000));
    expect(fs.existsSync(path.join(dir, 'late.txt'))).toBe(false);
  });

  it.runIf(bash)('returns once the shell exits, though a background process keeps running', { timeout: 20000 }, async () => {
    const started = Date.now();
    const r = await runCommand('echo started; sleep 8 &', { cwd: tmp() });
    expect(r.stdout.trim()).toBe('started');
    expect(r.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(6000);
  });

  it.runIf(bash)('stops when the request is aborted', async () => {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 500);
    const r = await runCommand('sleep 30', { cwd: tmp(), signal: ctrl.signal });
    expect(r.aborted).toBe(true);
  });

  it('reports a shell that cannot start', async () => {
    const r = await runCommand('echo hi', { cwd: tmp(), shellPath: path.join(tmp(), 'no-such-shell') });
    expect(r.code).toBeNull();
    expect(r.stderr).toMatch(/ENOENT|not found|spawn/i);
  });

  it('keeps the start and the end of long output', () => {
    const s = `${'a'.repeat(50)}${'b'.repeat(200)}${'c'.repeat(50)}`;
    const clipped = clipOutput(s, 100);
    expect(clipped.startsWith('a'.repeat(20))).toBe(true);
    expect(clipped.endsWith('c'.repeat(50))).toBe(true);
    expect(clipped).toContain('200 characters omitted');
    expect(clipOutput('short', 100)).toBe('short');
  });
});

describe('the working directory', () => {
  it.runIf(bash)('reports the folder a command ended in, and leaves it out of the output', async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, 'sub'));
    const r = await runCommand('echo hi; cd sub', { cwd: root, trackCwd: true });
    expect(r.stdout.trim()).toBe('hi');
    expect(r.cwd?.toLowerCase()).toBe(slashPath(fs.realpathSync.native(path.join(root, 'sub'))).toLowerCase());
    expect(r.code).toBe(0);
    // its own exit code is kept; a command that exits the shell has no folder to report
    expect((await runCommand('false', { cwd: root, trackCwd: true })).code).toBe(1);
    const exited = await runCommand('exit 4', { cwd: root, trackCwd: true });
    expect([exited.code, exited.cwd]).toEqual([4, undefined]);
  });
});

describe('files on this computer', () => {
  it('takes absolute paths only', () => {
    expect(() => absolute('a/b.js')).toThrow(FileError);
    expect(() => absolute('')).toThrow(FileError);
    const root = tmp();
    expect(absolute(path.join(root, 'a', '..', 'b.js'))).toBe(slashPath(path.join(root, 'b.js')));
    expect(isWithin(slashPath(path.join(root, 'x', 'y')), slashPath(root))).toBe(true);
    expect(isWithin(slashPath(root) + '-other', slashPath(root))).toBe(false);
  });

  it('writes, reads, moves, removes and lists', async () => {
    const root = slashPath(tmp());
    expect(await writeText(`${root}/a/notes.md`, '计划')).toEqual({ created: true });
    expect(await writeText(`${root}/a/notes.md`, '计划二')).toEqual({ created: false });
    expect(await readText(`${root}/a/notes.md`)).toBe('计划二');
    expect(await readText(`${root}/missing.md`)).toBeNull();
    fs.writeFileSync(`${root}/shot.png`, Buffer.from([0x89, 0x50, 0x00, 0x01]));
    await expect(readText(`${root}/shot.png`)).rejects.toThrow(/not a text file/);
    await moveFile(`${root}/a/notes.md`, `${root}/b/notes.md`);
    await expect(moveFile(`${root}/shot.png`, `${root}/b/notes.md`)).rejects.toThrow(/already exists/);
    expect((await listDir(root)).map(e => `${e.type}:${e.name}`)).toEqual(['dir:a', 'dir:b', 'file:shot.png']);
    expect(await removeFile(`${root}/b/notes.md`)).toBe(true);
    expect(await removeFile(`${root}/b/notes.md`)).toBe(false);
  });

  it('finds files and text as ripgrep does, leaving out what .gitignore leaves out', async () => {
    const root = slashPath(tmp());
    const nl = '\n';
    await writeText(`${root}/.gitignore`, ['dist/', '*.log', ''].join(nl));
    await writeText(`${root}/src/game.js`, ['const score = 0;', 'function tick() {', '  score++;', '}', ''].join(nl));
    await writeText(`${root}/src/ui/hud.ts`, `export const SCORE_LABEL = "Score";${nl}`);
    await writeText(`${root}/dist/game.js`, 'const score = 0;');
    await writeText(`${root}/debug.log`, 'score');
    await writeText(`${root}/node_modules/lib/index.js`, 'score');
    await writeText(`${root}/sub/.gitignore`, `secret.txt${nl}`);
    await writeText(`${root}/sub/secret.txt`, 'score');
    await writeText(`${root}/sub/open.txt`, 'score');
    const rel = (f: string) => f.slice(root.length + 1);
    expect((await glob(root, '**/*.{js,ts,txt}')).files.map(rel).sort()).toEqual(['src/game.js', 'src/ui/hud.ts', 'sub/open.txt']);
    expect((await glob(root, 'node_modules/**/*.js')).files.map(rel)).toEqual(['node_modules/lib/index.js']);
    expect((await grep({ pattern: 'score', path: root, ignoreCase: true })).files!.map(rel).sort()).toEqual(['src/game.js', 'src/ui/hud.ts', 'sub/open.txt']);
    expect((await grep({ pattern: 'score', path: root, type: 'js' })).files!.map(rel)).toEqual(['src/game.js']);
    expect((await grep({ pattern: 'score', path: root, glob: '*.ts', ignoreCase: true })).files!.map(rel)).toEqual(['src/ui/hud.ts']);
    expect((await grep({ pattern: 'score', path: `${root}/src/game.js`, output: 'count' })).counts).toEqual([{ path: `${root}/src/game.js`, count: 2 }]);
    const content = await grep({ pattern: 'tick', path: root, output: 'content', after: 1 });
    expect(content.lines).toEqual([
      { path: `${root}/src/game.js`, line: 2, text: 'function tick() {', match: true },
      { path: `${root}/src/game.js`, line: 3, text: '  score++;', match: false },
    ]);
    const spanning = await grep({ pattern: String.raw`tick\(\) \{\n\s+score`, path: root, output: 'content', multiline: true });
    expect(spanning.lines!.map(l => ('line' in l ? l.line : 0))).toEqual([2, 3]);
    await expect(grep({ pattern: '(', path: root })).rejects.toThrow(FileError);
  });
});
