/**
 * Extensions for the myTavern page, kept in myTavern's own folder (data/extensions) and independent
 * of SillyTavern's: discovery (every folder with a manifest.json), and installing, updating and
 * deleting them from Git as SillyTavern's extension manager does.
 *
 * Third-party extensions import SillyTavern's modules by relative path (`../../../../script.js`,
 * `../../../extensions.js`, `../../../popup.js` …). myTavern does not run ST's own scripts: for each
 * such module the server reads the installed ST's source for its export names and answers with a
 * module exporting the same names, bound to myTavern's implementation of them
 * (`globalThis.__myTavernModules`, src/web/st/st-modules.ts). Names myTavern does not provide still
 * link, so an extension loads and fails only where it actually uses them.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { build } from 'esbuild';
import { safeJoin, sanitizeFileName } from './stdata';
import type { ExtensionVersion } from '../core/st/extensions';

export interface DiscoveredExtension {
  /** ST's internal name, `third-party/<folder>` */
  name: string;
  folder: string;
  manifest: Record<string, unknown>;
}

async function readManifest(dir: string): Promise<Record<string, unknown> | null> {
  try {
    const manifest = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    return manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : null;
  } catch {
    return null;
  }
}

async function folders(root: string): Promise<string[]> {
  try {
    return (await fsp.readdir(root, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
  } catch {
    return [];
  }
}

/** Installed extensions: the folders of `root` with a manifest.json (served at `/scripts/extensions/third-party/<folder>/`). */
export async function discoverExtensions(root: string): Promise<DiscoveredExtension[]> {
  const out: DiscoveredExtension[] = [];
  for (const folder of await folders(root)) {
    const manifest = await readManifest(path.join(root, folder));
    if (manifest) out.push({ name: `third-party/${folder}`, folder, manifest });
  }
  return out;
}

// ---- Git (SillyTavern's install / update / version / delete) ----------------------------------------

export class ExtensionError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 500, message: string) {
    super(message);
  }
}

function git(args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: 5 * 60_000, windowsHide: true, maxBuffer: 16 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trim());
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new ExtensionError(500, 'git not found: installing extensions from Git needs Git installed and on the PATH'));
      reject(new ExtensionError(500, (String(stderr).trim() || err.message).split('\n').slice(-3).join('\n')));
    });
  });
}

const busy = new Set<string>();
async function exclusive<T>(folder: string, run: () => Promise<T>): Promise<T> {
  const key = folder.toLowerCase();
  if (busy.has(key)) throw new ExtensionError(409, `The extension ${folder} is being installed, updated or deleted`);
  busy.add(key);
  try {
    return await run();
  } finally {
    busy.delete(key);
  }
}

function extensionDir(root: string, folder: string): string {
  const dir = safeJoin(root, folder);
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) throw new ExtensionError(404, `No extension named ${folder}`);
  return dir;
}

/** The folder ST installs a repository into: its name, without `.git`. */
export function extensionFolderFromUrl(url: string): { href: string; folder: string } {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new ExtensionError(400, 'Enter a valid extension Git URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ExtensionError(400, 'Only HTTP and HTTPS Git URLs are supported');
  const base = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '').replace(/\.git$/i, '');
  const folder = base && sanitizeFileName(base);
  if (!folder || (folder === 'untitled' && base !== 'untitled')) throw new ExtensionError(400, 'Can\'t get an extension name from the URL; give a Git repository URL');
  return { href: parsed.href, folder };
}

export async function installExtension(root: string, url: string, branch = ''): Promise<DiscoveredExtension> {
  const { href, folder } = extensionFolderFromUrl(url);
  if (branch && (!/^[\w./-]+$/.test(branch) || branch.startsWith('-') || branch.includes('..'))) throw new ExtensionError(400, `Invalid branch or tag name: ${branch}`);
  return exclusive(folder, async () => {
    const dir = safeJoin(root, folder);
    if (fs.existsSync(dir)) throw new ExtensionError(409, `An extension folder with this name exists: ${folder}`);
    await fsp.mkdir(root, { recursive: true });
    const clone = (shallow: boolean) => git(['clone', ...(shallow ? ['--depth', '1'] : []), ...(branch ? ['--branch', branch] : []), '--', href, dir]);
    try {
      try {
        await clone(true);
      } catch (err) {
        // servers without shallow-clone support (dumb HTTP) get a full clone
        if (!/shallow/i.test((err as Error).message)) throw err;
        await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 });
        await clone(false);
      }
      const manifest = await readManifest(dir);
      if (!manifest) throw new ExtensionError(400, 'The repository root has no valid manifest.json; not a SillyTavern extension');
      return { name: `third-party/${folder}`, folder, manifest };
    } catch (err) {
      await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 });
      throw err;
    }
  });
}

async function version(dir: string, fetchRemote: boolean): Promise<ExtensionVersion> {
  // the extension folder lies inside myTavern's own working tree: only its own .git counts
  if (!fs.existsSync(path.join(dir, '.git'))) return { git: false };
  const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
  const commit = await git(['rev-parse', '--short', 'HEAD'], dir);
  const remoteUrl = await git(['remote', 'get-url', 'origin'], dir).catch(() => '');
  if (!fetchRemote || !remoteUrl || branch === 'HEAD') return { git: true, branch, commit, remoteUrl };
  await git(['fetch', 'origin'], dir);
  const behind = Number(await git(['rev-list', '--count', `HEAD..origin/${branch}`], dir)) || 0;
  return { git: true, branch, commit, remoteUrl, behind };
}

export async function extensionVersion(root: string, folder: string, fetchRemote = false): Promise<ExtensionVersion> {
  return version(extensionDir(root, folder), fetchRemote);
}

/** Fetch and fast-forward to the remote branch (ST pulls). */
export async function updateExtension(root: string, folder: string): Promise<ExtensionVersion & { isUpToDate: boolean }> {
  const dir = extensionDir(root, folder);
  return exclusive(folder, async () => {
    const current = await version(dir, true);
    if (!current.git) throw new ExtensionError(400, `${folder} is not a Git repository and can't be updated`);
    if (!current.remoteUrl) throw new ExtensionError(400, `${folder} has no remote URL and can't be updated`);
    if (current.branch === 'HEAD') throw new ExtensionError(400, `${folder} has a tag or pinned commit checked out and can't be updated`);
    if (!current.behind) return { ...current, isUpToDate: true };
    await git(['merge', '--ff-only', `origin/${current.branch}`], dir);
    return { ...current, commit: await git(['rev-parse', '--short', 'HEAD'], dir), behind: 0, isUpToDate: false };
  });
}

export async function deleteExtension(root: string, folder: string): Promise<void> {
  const dir = extensionDir(root, folder);
  await exclusive(folder, () => fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }));
}

// ---- ST module shims ------------------------------------------------------------------------------

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** Names that cannot be bound with `let` in module code. */
const RESERVED = new Set(('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval').split(' '));

export type ExportKind = 'f' | 'c' | 'v';

export interface ModuleExports {
  names: string[];
  /** function / class / other value, so that missing names become matching stubs */
  kinds: Record<string, ExportKind>;
  /** `export * from '…'` specifiers */
  star: string[];
}

/** Export names of an ES module's source (esbuild), with each name's declaration kind. */
export async function moduleExports(source: string): Promise<ModuleExports> {
  const result = await build({ stdin: { contents: source, loader: 'js' }, write: false, metafile: true, format: 'esm', bundle: false, outfile: 'module.js', logLevel: 'silent' });
  const names = Object.values(result.metafile.outputs)[0]?.exports ?? [];
  const kinds: Record<string, ExportKind> = {};
  const declared = (local: string): ExportKind | undefined => {
    const name = local.replace(/\$/g, '\\$');
    if (new RegExp(`(?:^|[\\s;}])(?:async\\s+)?function\\s*\\*?\\s*${name}\\s*\\(`).test(source)) return 'f';
    if (new RegExp(`(?:^|[\\s;}])class\\s+${name}\\b`).test(source)) return 'c';
    return undefined;
  };
  for (const m of source.matchAll(/export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g)) kinds[m[1]] = 'f';
  for (const m of source.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)/g)) kinds[m[1]] = 'c';
  for (const m of source.matchAll(/export\s*\{([^}]*)\}(?!\s*from)/g)) {
    for (const part of m[1].replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').split(',')) {
      const [local, exported = local] = part.trim().split(/\s+as\s+/).map(s => s.trim());
      if (IDENTIFIER.test(local) && IDENTIFIER.test(exported) && !kinds[exported]) {
        const kind = declared(local);
        if (kind) kinds[exported] = kind;
      }
    }
  }
  const star = [...source.matchAll(/export\s*\*\s*from\s*(['"])([^'"]+)\1/g)].map(m => m[2]);
  for (const name of names) kinds[name] ??= 'v';
  return { names, kinds, star };
}

/** The module served in place of ST module `key` (path under ST's public folder, e.g. `scripts/popup.js`). */
export function shimSource(key: string, exports: ModuleExports): string {
  const names = exports.names.filter(n => n !== 'default' && IDENTIFIER.test(n) && !RESERVED.has(n));
  const lines = [
    `// SillyTavern module "${key}", provided by myTavern (export names read from the installed SillyTavern)`,
    `const registry = globalThis.__myTavernModules;`,
    `if (!registry) throw new Error('myTavern has not installed its SillyTavern modules');`,
    `const $ = registry.bind(${JSON.stringify(key)}, {${names.map(n => ` ${n}: v => { ${n} = v; }`).join(',')} }, ${JSON.stringify(Object.fromEntries(exports.names.map(n => [n, exports.kinds[n] ?? 'v'])))});`,
  ];
  if (names.length) lines.push(`export let ${names.map(n => `${n} = $.${n}`).join(', ')};`);
  if (exports.names.includes('default')) lines.push('export default $.default;');
  for (const spec of exports.star) lines.push(`export * from ${JSON.stringify(spec)};`);
  return lines.join('\n') + '\n';
}

const shimCache = new Map<string, { mtimeMs: number; code: string }>();

/**
 * ST modules that import nothing and only declare values (constants, enums): the installed file is
 * served as it is, so extensions get every export with the values of their SillyTavern version.
 */
const SELF_CONTAINED = new Set(['scripts/constants.js']);

/** Shim for ST source file `file`, or null when there is no such file. */
export async function stModuleShim(file: string, key: string): Promise<string | null> {
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const cached = shimCache.get(file);
  if (cached?.mtimeMs === stat.mtimeMs) return cached.code;
  const source = await fsp.readFile(file, 'utf8');
  const code = SELF_CONTAINED.has(key) && !/^\s*import\b/m.test(source) ? source : shimSource(key, await moduleExports(source));
  shimCache.set(file, { mtimeMs: stat.mtimeMs, code });
  return code;
}

/**
 * ST's `/lib.js`: the installed SillyTavern builds its library bundle with webpack into
 * `<data root>/_webpack/<version>/output/lib.js` (`dist/_webpack` in Docker). It is self-contained,
 * so it is served as it is; the newest build wins.
 */
export async function findLibBundle(dirs: string[]): Promise<string | null> {
  let best: { file: string; mtime: number } | null = null;
  for (const dir of dirs) {
    if (!dir) continue;
    for (const version of await folders(dir)) {
      const file = path.join(dir, version, 'output', 'lib.js');
      try {
        const stat = await fsp.stat(file);
        if (stat.isFile() && (!best || stat.mtimeMs > best.mtime)) best = { file, mtime: stat.mtimeMs };
      } catch { /* not built */ }
    }
  }
  return best?.file ?? null;
}
