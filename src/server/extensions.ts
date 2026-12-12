/**
 * Extensions for the myTavern page, kept in the user's own folder (data/default-user/extensions) and,
 * for every user, in data/_extensions, independent of SillyTavern's: discovery (every folder with a
 * manifest.json), and installing, updating and deleting them from Git as SillyTavern's extension
 * manager does.
 *
 * Third-party extensions import SillyTavern's modules by relative path (`../../../../script.js`,
 * `../../../extensions.js`, `../../../popup.js` …). myTavern does not run ST's own scripts: for each
 * such module the server answers with a module exporting the names it has in the SillyTavern
 * version myTavern follows (src/server/st/modules.json, written by scripts/sync-st.ts), bound to
 * myTavern's implementation of them (`globalThis.__myTavernModules`, src/web/st/st-modules.ts).
 * Names myTavern does not provide still
 * link, so an extension loads and fails only where it actually uses them.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { build } from 'esbuild';
import { safeJoin, sanitizeFileName } from './stdata';
import type { ExtensionVersion } from '../core/st/extensions';
import { stConstantsSource, stModuleExports } from './st';
import { checkedAddress, restrictedRequest } from './private-address';

export interface DiscoveredExtension {
  /** ST's internal name, `third-party/<folder>` */
  name: string;
  folder: string;
  manifest: Record<string, unknown>;
  /** one of the extensions every user has (ST's global type): only an admin may update or delete it */
  global?: boolean;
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

/**
 * Installed extensions: the folders of `root` with a manifest.json (served at `/scripts/extensions/third-party/<folder>/`).
 * `global`: the extensions every user has (ST's global extensions), listed after the user's own; one with the
 * name of the user's own is the user's, as ST serves the user's folder first.
 */
export async function discoverExtensions(root: string, global?: string): Promise<DiscoveredExtension[]> {
  const out: DiscoveredExtension[] = [];
  for (const dir of global ? [root, global] : [root]) {
    for (const folder of await folders(dir)) {
      if (out.some(e => e.folder === folder)) continue;
      const manifest = await readManifest(path.join(dir, folder));
      if (manifest) out.push({ name: `third-party/${folder}`, folder, manifest, ...(dir === global ? { global: true } : {}) });
    }
  }
  return out;
}

// ---- Git (SillyTavern's install / update / version / delete) ----------------------------------------

export class ExtensionError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 500, message: string) {
    super(message);
  }
}

/**
 * Git's options for reaching `remote` while serving a user who is not an admin (private-address.ts): Git connects
 * by itself, so its host is checked here first, Git is pinned to the address that was checked (curl's resolve
 * list), follows no redirect, and speaks HTTP(S) only (submodules included). None for an admin or the server.
 */
export async function remoteGuard(remote: string): Promise<string[]> {
  if (!restrictedRequest()) return [];
  let url: URL;
  try {
    url = new URL(remote);
  } catch {
    throw new ExtensionError(400, 'Enter a valid extension Git URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new ExtensionError(400, 'Only HTTP and HTTPS Git URLs are supported');
  let address: string | null;
  try {
    address = await checkedAddress(url);
  } catch (err) {
    throw new ExtensionError(403, (err as Error).message);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  const pin = address && !net.isIP(host) ? ['-c', `http.curloptResolve=${host}:${port}:${net.isIPv6(address) ? `[${address}]` : address}`] : [];
  return ['-c', 'http.followRedirects=false', '-c', 'protocol.allow=never', '-c', 'protocol.http.allow=always', '-c', 'protocol.https.allow=always', ...pin];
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

/** the extension folders being changed, by full path: two users may each have one of the same name */
const busy = new Set<string>();
async function exclusive<T>(root: string, folder: string, run: () => Promise<T>): Promise<T> {
  const key = path.resolve(root, folder).toLowerCase();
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
  const guard = await remoteGuard(href);
  return exclusive(root, folder, async () => {
    const dir = safeJoin(root, folder);
    if (fs.existsSync(dir)) throw new ExtensionError(409, `An extension folder with this name exists: ${folder}. Delete it in "Manage extensions" first (the server must be running for that to take effect), or remove the folder manually and reload the page`);
    await fsp.mkdir(root, { recursive: true });
    const clone = (shallow: boolean) => git([...guard, 'clone', ...(shallow ? ['--depth', '1'] : []), ...(branch ? ['--branch', branch] : []), '--', href, dir]);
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
  await git([...(await remoteGuard(remoteUrl)), 'fetch', 'origin'], dir);
  const behind = Number(await git(['rev-list', '--count', `HEAD..origin/${branch}`], dir)) || 0;
  return { git: true, branch, commit, remoteUrl, behind };
}

export async function extensionVersion(root: string, folder: string, fetchRemote = false): Promise<ExtensionVersion> {
  return version(extensionDir(root, folder), fetchRemote);
}

/** ST's `POST /api/extensions/version`: what an extension itself gets back when it checks for updates.
 *  ST reports Git state (`currentBranchName`, `currentCommitHash`, `isUpToDate`, `remoteUrl`), and an
 *  installed folder that is not a Git checkout answers `isUpToDate: true` — there is nothing to update. */
export async function stExtensionVersion(root: string, folder: string): Promise<{ currentBranchName: string; currentCommitHash: string; isUpToDate: boolean; remoteUrl: string }> {
  const dir = safeJoin(root, folder);
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) throw new ExtensionError(404, `Directory does not exist at ${dir}`);
  if (!fs.existsSync(path.join(dir, '.git'))) return { currentBranchName: '', currentCommitHash: '', isUpToDate: true, remoteUrl: '' };
  try {
    const v = await version(dir, true);
    return { currentBranchName: v.branch ?? '', currentCommitHash: v.commit ?? '', isUpToDate: !v.behind, remoteUrl: v.remoteUrl ?? '' };
  } catch (err) {
    // as in ST: a Git failure answering the check is a 500, the extension shows its own "unknown"
    throw new ExtensionError(500, `Getting extension version failed: ${(err as Error).message}`);
  }
}

/** Fetch and fast-forward to the remote branch (ST pulls). */
export async function updateExtension(root: string, folder: string): Promise<ExtensionVersion & { isUpToDate: boolean }> {
  const dir = extensionDir(root, folder);
  return exclusive(root, folder, async () => {
    const current = await version(dir, true);
    if (!current.git) throw new ExtensionError(400, `${folder} is not a Git repository and can't be updated`);
    if (!current.remoteUrl) throw new ExtensionError(400, `${folder} has no remote URL and can't be updated`);
    if (current.branch === 'HEAD') throw new ExtensionError(400, `${folder} has a tag or pinned commit checked out and can't be updated`);
    if (!current.behind) return { ...current, isUpToDate: true };
    await git(['merge', '--ff-only', `origin/${current.branch}`], dir);
    return { ...current, commit: await git(['rev-parse', '--short', 'HEAD'], dir), behind: 0, isUpToDate: false };
  });
}

/** A branch as ST's /api/extensions/branches lists it (simple-git's branch summary). */
export interface ExtensionBranch { current: boolean; commit: string; name: string; label: string }

/** simple-git parseBranchSummary over `git branch -v` output: the branches with their commit and subject. */
function parseBranches(stdout: string): ExtensionBranch[] {
  const out: ExtensionBranch[] = [];
  for (const line of stdout.split('\n').map(l => l.trim()).filter(Boolean)) {
    const detached = /^([*+]\s)?\((?:HEAD )?detached (?:from|at) (\S+)\)\s+([a-z0-9]+)\s(.*)$/.exec(line);
    const m = detached ?? /^([*+]\s)?(\S+)\s+([a-z0-9]+)\s?(.*)$/s.exec(line);
    if (m) out.push({ current: (m[1] ?? '').charAt(0) === '*', name: m[2], commit: m[3], label: m[4] });
  }
  return out;
}

/** A branch name Git takes as a name, never as an option or a path outside refs. */
const branchName = (branch: string) => /^[\w./-]+$/.test(branch) && !branch.startsWith('-') && !branch.includes('..');

/**
 * ST's /api/extensions/branches: the whole history fetched (a shallow clone unshallowed) and every remote
 * branch, then the local branches and origin's, as simple-git lists them.
 */
export async function extensionBranches(root: string, folder: string): Promise<ExtensionBranch[]> {
  const dir = safeJoin(root, folder);
  return exclusive(root, folder, async () => {
    const remoteUrl = await git(['remote', 'get-url', 'origin'], dir).catch(() => '');
    const guard = remoteUrl ? await remoteGuard(remoteUrl) : [];
    if ((await git(['rev-parse', '--is-shallow-repository'], dir)) === 'true') await git([...guard, 'fetch', 'origin', '--unshallow'], dir);
    await git(['remote', 'set-branches', 'origin', '*'], dir);
    await git([...guard, 'fetch', 'origin'], dir);
    return [...parseBranches(await git(['branch', '-v'], dir)), ...parseBranches(await git(['branch', '-v', '-r', '--list', 'origin/*'], dir))];
  });
}

/**
 * ST's /api/extensions/switch: check out a local branch, or `origin/<name>` as the local branch of that name
 * (made from it when there is none). 'missing' when a local branch of that name does not exist.
 */
export async function switchExtensionBranch(root: string, folder: string, branch: string): Promise<'ok' | 'missing'> {
  const dir = safeJoin(root, folder);
  if (!branchName(branch)) throw new ExtensionError(400, `Invalid branch name: ${branch}`);
  return exclusive(root, folder, async () => {
    const local = parseBranches(await git(['branch', '-v'], dir));
    if (branch.startsWith('origin/')) {
      const name = branch.replace('origin/', '');
      if (!branchName(name)) throw new ExtensionError(400, `Invalid branch name: ${branch}`);
      await git(local.some(b => b.name === name) ? ['checkout', name] : ['checkout', '-b', name, branch], dir);
      return 'ok';
    }
    if (!local.some(b => b.name === branch)) return 'missing';
    if (local.find(b => b.current)?.name !== branch) await git(['checkout', branch], dir);
    return 'ok';
  });
}

/** ST's /api/extensions/move: the extension's folder copied from one extensions folder to the other, then removed there. */
export async function moveExtension(fromRoot: string, toRoot: string, folder: string): Promise<void> {
  const from = safeJoin(fromRoot, folder), to = safeJoin(toRoot, folder);
  await exclusive(fromRoot, folder, async () => {
    await fsp.mkdir(toRoot, { recursive: true });
    await fsp.cp(from, to, { recursive: true, force: true });
    await fsp.rm(from, { recursive: true, force: true, maxRetries: 3 });
  });
}

export async function deleteExtension(root: string, folder: string): Promise<void> {
  const dir = extensionDir(root, folder);
  await exclusive(root, folder, () => fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }));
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
    `// SillyTavern module "${key}", provided by myTavern`,
    `const registry = globalThis.__myTavernModules;`,
    `if (!registry) throw new Error('myTavern has not installed its SillyTavern modules');`,
    `const $ = registry.bind(${JSON.stringify(key)}, {${names.map(n => ` ${n}: v => { ${n} = v; }`).join(',')} }, ${JSON.stringify(Object.fromEntries(exports.names.map(n => [n, exports.kinds[n] ?? 'v'])))});`,
  ];
  if (names.length) lines.push(`export let ${names.map(n => `${n} = $.${n}`).join(', ')};`);
  if (exports.names.includes('default')) lines.push('export default $.default;');
  for (const spec of exports.star) lines.push(`export * from ${JSON.stringify(spec)};`);
  return lines.join('\n') + '\n';
}

/** Shim for ST module `key` (path under ST's public folder), or null when ST has no such module. */
export function stModuleShim(key: string): string | null {
  if (key === 'scripts/constants.js') return stConstantsSource();
  const exports = stModuleExports(key);
  return exports ? shimSource(key, exports) : null;
}
