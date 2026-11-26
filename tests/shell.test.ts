/**
 * Commands and the workspace for AI tools (server/shell.ts): output, exit codes, timeouts that kill
 * the process tree, clipping, and workspace paths that cannot leave the folder.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PathError } from '../src/server/stdata';
import { clipOutput, findShell, listWorkspace, moveWorkspaceFile, NotText, readWorkspaceFile, removeWorkspaceFile, runCommand, workspacePath, writeWorkspaceFile } from '../src/server/shell';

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

describe('workspace', () => {
  it('keeps paths inside the folder', () => {
    const root = tmp();
    expect(workspacePath(root, 'a/b.js')).toBe(path.join(root, 'a', 'b.js'));
    expect(workspacePath(root, 'a\\b.js')).toBe(path.join(root, 'a', 'b.js'));
    for (const bad of ['', '../x', 'a/../../x', 'a/<b>.js']) expect(() => workspacePath(root, bad)).toThrow(PathError);
  });

  it('writes, lists, reads, moves and removes files', async () => {
    const root = path.join(tmp(), 'workspace');
    await writeWorkspaceFile(root, 'tools/count.js', 'console.log(1)');
    await writeWorkspaceFile(root, 'notes.md', '计划');
    fs.mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', 'x', 'index.js'), '');
    fs.writeFileSync(path.join(root, 'shot.png'), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    expect((await listWorkspace(root)).map(f => f.path)).toEqual(['notes.md', 'shot.png', 'tools/count.js']);
    // one folder, and the whole without some folders; a folder that is not there is empty
    await writeWorkspaceFile(root, 'tree/worldbooks/B/a.txt', 'A');
    await writeWorkspaceFile(root, 'tree/worldbooks/B/dir/b.md', 'B');
    expect((await listWorkspace(root, { dir: 'tree/worldbooks/B' })).map(f => f.path)).toEqual(['tree/worldbooks/B/a.txt', 'tree/worldbooks/B/dir/b.md']);
    expect((await listWorkspace(root, { dir: 'tree/worldbooks/B/a.txt' }))).toEqual([]);
    expect((await listWorkspace(root, { dir: 'tree/none' }))).toEqual([]);
    expect((await listWorkspace(root, { skip: ['tree'] })).map(f => f.path)).toEqual(['notes.md', 'shot.png', 'tools/count.js']);
    await expect(listWorkspace(root, { dir: '../x' })).rejects.toBeInstanceOf(PathError);
    expect(await readWorkspaceFile(root, 'notes.md')).toBe('计划');
    expect(await readWorkspaceFile(root, 'missing.md')).toBeNull();
    await expect(readWorkspaceFile(root, 'shot.png')).rejects.toBeInstanceOf(NotText);
    await moveWorkspaceFile(root, 'notes.md', 'old/notes.md');
    await expect(moveWorkspaceFile(root, 'tools/count.js', 'old/notes.md')).rejects.toBeInstanceOf(PathError);
    expect(await removeWorkspaceFile(root, 'old/notes.md')).toBe(true);
    expect(await removeWorkspaceFile(root, 'old/notes.md')).toBe(false);
  });
});
