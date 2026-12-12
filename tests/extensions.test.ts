/**
 * Third-party extension support: activation plan (order, built-in ports, requirements), the
 * server's stand-ins for the SillyTavern modules extensions import, and installing from Git.
 */
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { extensionsToAutoUpdate, planExtensions, versionAtLeast, type ExtensionEntry } from '../src/core/st/extensions';
import { loadConfig } from '../src/server/config';
import { deleteExtension, discoverExtensions, extensionFolderFromUrl, extensionVersion, installExtension, moduleExports, shimSource, stModuleShim, updateExtension } from '../src/server/extensions';

const builtins = [
  { name: 'third-party/JS-Slash-Runner', replaces: ['JS-Slash-Runner'] },
  { name: 'regex', replaces: ['regex'] },
];
const ext = (folder: string, manifest: Record<string, unknown> = {}): ExtensionEntry => ({ name: `third-party/${folder}`, folder, manifest: { display_name: folder, ...manifest } });
const plan = (entries: ExtensionEntry[], opts: Partial<Parameters<typeof planExtensions>[1]> = {}) =>
  planExtensions(entries, { builtins, disabled: [], clientVersion: '1.19.0', ...opts }).map(p => [p.folder, p.state, p.replacedBy ?? p.reason ?? ''] as const);

describe('auto-update at startup (ST extensions.autoUpdate)', () => {
  const items = [
    { folder: 'On', status: 'loading', manifest: { auto_update: true } },
    { folder: 'Off', status: 'disabled', manifest: { auto_update: true } },
    { folder: 'Ported', status: 'replaced', manifest: { auto_update: true } },
    { folder: 'Blocked', status: 'blocked', manifest: { auto_update: true } },
    { folder: 'Manual', status: 'loading', manifest: {} },
  ];
  it('updates the extensions not disabled that ask for it, once the client version changed', () => {
    expect(extensionsToAutoUpdate(items, { enabled: true, lastVersion: '1.18.0', version: '1.19.0' }).map(i => i.folder)).toEqual(['On', 'Blocked']);
    // a first start has no version yet: as in ST, that counts as a change
    expect(extensionsToAutoUpdate(items, { enabled: true, version: '1.19.0' }).map(i => i.folder)).toEqual(['On', 'Blocked']);
  });
  it('does nothing on the same version or with the switch off', () => {
    expect(extensionsToAutoUpdate(items, { enabled: true, lastVersion: '1.19.0', version: '1.19.0' })).toEqual([]);
    expect(extensionsToAutoUpdate(items, { enabled: false, lastVersion: '1.18.0', version: '1.19.0' })).toEqual([]);
  });
  it('reads extensions.autoUpdate from config.json, on unless set to false', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-config-'));
    const saved = process.env.MYTAVERN_DATA_DIR;
    try {
      process.env.MYTAVERN_DATA_DIR = path.join(dir, 'data');
      const read = (json: object) => {
        fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(json));
        return loadConfig(path.join(dir, 'config.json')).extensions.autoUpdate;
      };
      expect(read({})).toBe(true);
      expect(read({ extensions: { autoUpdate: false } })).toBe(false);
      expect(read({ extensions: { autoUpdate: true } })).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.MYTAVERN_DATA_DIR; else process.env.MYTAVERN_DATA_DIR = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('planExtensions', () => {
  it('orders by loading_order then name and leaves installed copies of built-in ports alone', () => {
    expect(plan([
      ext('Zeta', { loading_order: 1 }),
      ext('Alpha', { loading_order: 10 }),
      ext('Beta'),
      ext('Fork', { homePage: 'https://github.com/someone/JS-Slash-Runner.git' }),
      ext('regex'),
    ])).toEqual([
      ['Beta', 'load', ''],
      ['Fork', 'replaced', 'third-party/JS-Slash-Runner'],
      ['regex', 'replaced', 'regex'],
      ['Zeta', 'load', ''],
      ['Alpha', 'load', ''],
    ]);
  });

  it('honours the disabled list (prefix, case and accents optional), safe mode and requirements', () => {
    const entries = [ext('Off'), ext('Old', { minimum_client_version: '1.20.0' }), ext('Extras', { requires: ['caption'] }), ext('Fine', { requires: [], minimum_client_version: '1.12.13' })];
    expect(plan(entries, { disabled: ['OFF'] })).toEqual([
      ['Extras', 'blocked', expect.stringContaining('caption')],
      ['Fine', 'load', ''],
      ['Off', 'disabled', ''],
      ['Old', 'blocked', expect.stringContaining('1.20.0')],
    ]);
    expect(plan([ext('Off'), ext('On')], { disabled: ['third-party/Off'], safeMode: true }).map(p => p[1])).toEqual(['disabled', 'safe-mode']);
    // what safe mode is told to keep still loads, by folder or homePage repository; disabled stays disabled
    const kept = plan([ext('Kept'), ext('renamed', { homePage: 'https://github.com/someone/Repo.git' }), ext('Other'), ext('Off')], {
      disabled: ['Off'], safeMode: true, safeModeKeeps: ['kept', 'Repo', 'Off'],
    });
    expect(Object.fromEntries(kept.map(p => [p[0], p[1]]))).toEqual({ Kept: 'load', renamed: 'load', Other: 'safe-mode', Off: 'disabled' });
  });

  it('resolves dependencies against built-ins and loadable extensions, transitively', () => {
    const entries = [
      ext('NeedsHelper', { dependencies: ['third-party/JS-Slash-Runner'] }),
      ext('NeedsRegex', { dependencies: ['regex'] }),
      ext('NeedsOff', { dependencies: ['third-party/Off'] }),
      ext('NeedsNeedsOff', { dependencies: ['NeedsOff'] }),
      ext('NeedsMemory', { dependencies: ['memory'] }),
      ext('Off'),
    ];
    const result = Object.fromEntries(plan(entries, { disabled: ['regex', 'third-party/Off'] }).map(([folder, state]) => [folder, state]));
    expect(result).toMatchObject({ NeedsHelper: 'load', NeedsRegex: 'blocked', NeedsOff: 'blocked', NeedsNeedsOff: 'blocked', NeedsMemory: 'blocked' });
  });

  it('compares versions like ST', () => {
    expect(versionAtLeast('1.19.0', '1.12.13')).toBe(true);
    expect(versionAtLeast('1.9.0', '1.12.0')).toBe(false);
    expect(versionAtLeast('1.12.0', '1.12.0')).toBe(true);
  });
});

describe('SillyTavern module shims', () => {
  const source = `
    import { x } from './other.js';
    export let chat = [];
    export const A = 1, B = { nested: [1, 2] };
    export function fn() {}
    export async function afn() {}
    export class Klass {}
    function local() {}
    class LocalClass {}
    const value = 3;
    export { local as renamed, LocalClass, value };
    export * from './star.js';
    export default fn;
  `;

  it('lists every export with its kind', async () => {
    const exports = await moduleExports(source);
    expect(exports.names.sort()).toEqual(['A', 'B', 'Klass', 'LocalClass', 'afn', 'chat', 'default', 'fn', 'renamed', 'value']);
    expect(exports.kinds).toMatchObject({ fn: 'f', afn: 'f', renamed: 'f', Klass: 'c', LocalClass: 'c', chat: 'v', A: 'v', value: 'v' });
    expect(exports.star).toEqual(['./star.js']);
  });

  it('serves valid exports with live bindings, skipping names that cannot be bound', async () => {
    const code = shimSource('scripts/test.js', { names: ['chat', 'fn', 'default', 'missing', 'class', 'with-dash'], kinds: { chat: 'v', fn: 'f', default: 'f', missing: 'f' }, star: [] });
    let chat = ['first'];
    const syncers: Array<() => void> = [];
    (globalThis as any).__myTavernModules = {
      bind(key: string, setters: Record<string, (v: unknown) => void>, kinds: Record<string, string>) {
        expect(key).toBe('scripts/test.js');
        expect(kinds.missing).toBe('f');
        syncers.push(() => setters.chat(chat));
        return { chat, fn: () => 'impl', default: 'default value', missing: () => 'stub' };
      },
    };
    try {
      const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
      expect(Object.keys(mod).sort()).toEqual(['chat', 'default', 'fn', 'missing']);
      expect(mod.chat).toEqual(['first']);
      expect(mod.fn()).toBe('impl');
      expect(mod.missing()).toBe('stub');
      expect(mod.default).toBe('default value');
      chat = ['second'];
      for (const sync of syncers) sync();
      expect(mod.chat).toEqual(['second']);
    } finally {
      delete (globalThis as any).__myTavernModules;
    }
  });

  it("covers SillyTavern's script.js and extensions.js, and serves constants.js as it is", async () => {
    for (const [key, expected] of [['script.js', ['chat', 'eventSource', 'saveSettingsDebounced', 'this_chid']], ['scripts/extensions.js', ['extension_settings', 'getContext', 'renderExtensionTemplateAsync']]] as const) {
      expect((await moduleExports(stModuleShim(key)!)).names).toEqual(expect.arrayContaining([...expected]));
    }
    expect(stModuleShim('scripts/constants.js')).not.toContain('__myTavernModules');
    expect(stModuleShim('scripts/no-such-module.js')).toBeNull();
  });
});

describe('installed extensions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-extensions-'));
  afterAll(async () => {
    await new Promise(resolve => server?.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  });
  const write = (file: string, content: unknown) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  };
  const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe' }).toString().trim();
  const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

  // Repositories served over plain HTTP (git's "dumb" protocol, which cannot clone shallowly).
  let server: http.Server | undefined;
  let base = '';
  const repos = path.join(tmp, 'served');
  async function serve(): Promise<void> {
    server = http.createServer((req, res) => {
      const file = path.join(repos, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
      fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200); res.end(err ? '' : data); });
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }
  function publish(name: string, files: Record<string, unknown>): string {
    const work = path.join(tmp, 'work', name);
    for (const [file, content] of Object.entries(files)) write(path.join(work, file), content);
    if (!fs.existsSync(path.join(work, '.git'))) run(work, 'init');
    run(work, 'add', '-A');
    run(work, 'commit', '-m', `update ${Date.now()}`);
    const bare = path.join(repos, `${name}.git`);
    if (!fs.existsSync(bare)) run(tmp, 'clone', '--bare', work, bare);
    else run(work, 'push', bare, 'main');
    run(bare, 'update-server-info');
    return run(work, 'rev-parse', '--short', 'HEAD');
  }

  it('lists folders with a manifest.json', async () => {
    const root = path.join(tmp, 'list');
    write(path.join(root, 'Good', 'manifest.json'), { display_name: 'Good' });
    write(path.join(root, 'Broken', 'manifest.json'), '{ not json');
    fs.mkdirSync(path.join(root, 'NoManifest'), { recursive: true });
    expect((await discoverExtensions(root)).map(e => [e.name, e.folder, e.manifest.display_name])).toEqual([['third-party/Good', 'Good', 'Good']]);
    expect(await discoverExtensions(path.join(tmp, 'missing'))).toEqual([]);
  });

  it('rejects addresses and branch names it cannot install from', async () => {
    const root = path.join(tmp, 'invalid');
    await expect(installExtension(root, 'file:///etc/repo.git')).rejects.toMatchObject({ status: 400 });
    await expect(installExtension(root, 'not a url')).rejects.toMatchObject({ status: 400 });
    await expect(installExtension(root, 'https://example.com/')).rejects.toMatchObject({ status: 400 });
    await expect(installExtension(root, 'https://example.com/a/Repo.git', '--upload-pack=evil')).rejects.toMatchObject({ status: 400 });
    expect(extensionFolderFromUrl('https://github.com/someone/My-Extension.git/')).toEqual({ href: 'https://github.com/someone/My-Extension.git/', folder: 'My-Extension' });
    await expect(deleteExtension(root, '..')).rejects.toThrow();
  });

  it.skipIf(!hasGit)('installs from Git, reports versions, updates and deletes like ST', async () => {
    await serve();
    const root = path.join(tmp, 'extensions');
    const first = publish('GitExt', { 'manifest.json': { display_name: 'Git Extension', version: '1.0.0', js: 'index.js' }, 'index.js': 'export {};' });
    const installed = await installExtension(root, `${base}/GitExt.git`);
    expect(installed).toEqual({ name: 'third-party/GitExt', folder: 'GitExt', manifest: { display_name: 'Git Extension', version: '1.0.0', js: 'index.js' } });
    await expect(installExtension(root, `${base}/GitExt.git`)).rejects.toMatchObject({ status: 409 });
    expect(await extensionVersion(root, 'GitExt')).toEqual({ git: true, branch: 'main', commit: first, remoteUrl: `${base}/GitExt.git` });
    expect(await updateExtension(root, 'GitExt')).toMatchObject({ isUpToDate: true, commit: first });

    const second = publish('GitExt', { 'manifest.json': { display_name: 'Git Extension', version: '1.1.0', js: 'index.js' } });
    expect(await extensionVersion(root, 'GitExt', true)).toMatchObject({ commit: first, behind: 1 });
    expect(await updateExtension(root, 'GitExt')).toMatchObject({ isUpToDate: false, commit: second, behind: 0 });
    expect((await discoverExtensions(root))[0].manifest.version).toBe('1.1.0');

    // not an extension: nothing is left behind
    publish('NotAnExtension', { 'README.md': 'hello' });
    await expect(installExtension(root, `${base}/NotAnExtension.git`)).rejects.toMatchObject({ status: 400 });
    await expect(installExtension(root, `${base}/Missing.git`)).rejects.toMatchObject({ status: 500 });
    expect(fs.readdirSync(root)).toEqual(['GitExt']);

    await deleteExtension(root, 'GitExt');
    expect(fs.existsSync(path.join(root, 'GitExt'))).toBe(false);
    await expect(deleteExtension(root, 'GitExt')).rejects.toMatchObject({ status: 404 });
    // some twenty git processes, slow to start on Windows (about 2 s alone, more in a full run)
  }, 30000);

  it.skipIf(!hasGit)('treats a copied folder as not updatable, even inside another repository', async () => {
    const outer = path.join(tmp, 'outer');
    fs.mkdirSync(outer, { recursive: true });
    run(outer, 'init');
    const root = path.join(outer, 'data', 'extensions');
    write(path.join(root, 'Copied', 'manifest.json'), { display_name: 'Copied' });
    expect(await extensionVersion(root, 'Copied')).toEqual({ git: false });
    await expect(updateExtension(root, 'Copied')).rejects.toMatchObject({ status: 400 });
  });
});
