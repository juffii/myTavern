/**
 * Importing a backup zip: it replaces the user's data, as the backup download (/api/users/backup) made it or
 * as SillyTavern's own user backup makes it (the same layout).
 *
 * 1. The zip is saved under sync/tmp and read: an entry that would leave the folder (`..`, an absolute path,
 *    a drive letter) refuses the whole zip, links are left out, and with a storage quota the zip must fit.
 * 2. What it holds is unpacked beside the folder, so a damaged zip changes nothing.
 * 3. The user's context closes (its pages are told to reload once it is back; requests wait meanwhile), the
 *    folder as it was is zipped into backups/import/ (kept 30 days), and the unpacked files take its place.
 *    What stays: `backups` (the zip's own backups join it), the sync state and pairings (`sync`), the secrets
 *    files unless the box is ticked, and myTavern's settings when the zip's settings.json is SillyTavern's:
 *    those are run through the import of SillyTavern's settings (st-import.ts) instead.
 * 4. The context opens again on the new files.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import archiver from 'archiver';
import { holdUser, type UserContext } from '../user-context';
import { applySTImport, planSTImport } from '../st-import';
import { extractEntry, readZipEntries, ZipError, type ZipEntry } from './zip';
import { roomLeft, storageChanged } from './quota';
import { pruneSyncBackups } from './local';

export class ImportError extends Error {}

/** Names that, at the top of a zip, show it is a user folder (and not one wrapped in a folder of its own). */
const USER_FOLDER_NAMES = ['characters', 'chats', 'worlds', 'settings.json', 'OpenAI Settings', 'groups', 'User Avatars'];
/** The secrets files, as the backup download leaves them out (accounts.ts BACKUP_SECRETS). */
const isSecret = (rel: string) => rel === 'secrets.json' || rel === 'script-secrets.json' || /^backups\/secrets_migration_[^/]*\.json$/.test(rel) || rel.startsWith('backups/before-key-migration/');

/** Whether a settings.json is SillyTavern's (power_user, oai_settings…) rather than myTavern's. */
export function isSTSettings(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const s = raw as Record<string, unknown>;
  if (s.version === 2 && Array.isArray(s.profiles)) return false;
  return 'power_user' in s || 'oai_settings' in s || 'world_info_settings' in s || 'extension_settings' in s;
}

const MB = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
const stamp = (now = new Date()) => now.toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');

export interface ImportPlan {
  /** entries to unpack, by path in the user folder */
  files: Array<{ rel: string; entry: ZipEntry }>;
  /** what was left out, and why */
  skipped: Array<{ name: string; why: string }>;
  bytes: number;
}

/** Check a zip's entries and pick what an import takes. Throws ImportError for a zip that must be refused. */
export function planImport(entries: ZipEntry[], opts: { secrets: boolean }): ImportPlan {
  const names = entries.map(e => e.name.replace(/\\/g, '/'));
  for (const name of names) {
    const parts = name.replace(/\/+$/, '').split('/');
    if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.includes('\0') || parts.some(p => p === '..')) {
      throw new ImportError(`The zip has an entry that leads out of the folder (${name.slice(0, 120)}); it was not imported.`);
    }
  }
  // a user folder zipped with its folder: the folder's name is left off
  const tops = new Set(names.map(n => n.split('/')[0]));
  let strip = '';
  if (!USER_FOLDER_NAMES.some(n => tops.has(n)) && tops.size === 1) {
    const only = [...tops][0];
    if (names.some(n => USER_FOLDER_NAMES.includes(n.split('/')[1] ?? ''))) strip = `${only}/`;
  }
  const files: ImportPlan['files'] = [];
  const skipped: ImportPlan['skipped'] = [];
  let bytes = 0;
  entries.forEach((entry, i) => {
    const name = names[i];
    if (entry.directory) return;
    const rel = name.slice(strip.length).split('/').filter(p => p !== '.' && p !== '').join('/');
    if (!rel) return;
    if (entry.symlink) return skipped.push({ name: rel, why: 'link' });
    if (rel === 'sync' || rel.startsWith('sync/')) return skipped.push({ name: rel, why: 'sync state' });
    if (rel.startsWith('backups/sync/') || rel.startsWith('backups/import/')) return skipped.push({ name: rel, why: 'another device\'s safety copies' });
    if (isSecret(rel) && !opts.secrets) return skipped.push({ name: rel, why: 'secrets not ticked' });
    files.push({ rel, entry });
    bytes += entry.size;
  });
  if (!files.length) throw new ImportError('The zip holds no files of a user folder.');
  return { files, skipped, bytes };
}

export interface ImportResult {
  ok: true;
  files: number;
  /** the zip's settings were SillyTavern's and went through its settings import */
  stSettings: boolean;
  /** connection profiles that import added */
  profiles: string[];
  secrets: boolean;
  /** the copy of the folder as it was, under backups/import */
  backup: string;
}

/**
 * Import the backup zip `body` (the request's) as `user`'s data. `openUser` opens the context again after the
 * files changed.
 */
export async function importBackup(user: UserContext, body: ReadableStream<Uint8Array> | null, opts: { secrets: boolean; openUser(handle: string): Promise<UserContext> }): Promise<ImportResult> {
  if (!body) throw new ImportError('No file was sent.');
  if (user.sync.busy) throw new ImportError('A sync is running for this account; import once it has finished.');
  const tmp = user.sync.store.tmpDir;
  await fsp.mkdir(tmp, { recursive: true });
  const id = crypto.randomBytes(6).toString('hex');
  const zipFile = path.join(tmp, `import-${id}.zip`);
  const staging = path.join(tmp, `import-${id}`);
  const old = path.join(tmp, `old-${id}`);
  try {
    await pipeline(Readable.fromWeb(body as import('node:stream/web').ReadableStream<Uint8Array>), fs.createWriteStream(zipFile));
    let entries: ZipEntry[];
    try {
      entries = await readZipEntries(zipFile);
    } catch (err) {
      throw new ImportError(err instanceof ZipError ? `${err.message}.` : 'The file is not a zip.');
    }
    const plan = planImport(entries, opts);
    const room = await roomLeft(user);
    if (room !== null && plan.bytes > room) {
      throw new ImportError(`The backup holds ${MB(plan.bytes)}, more than the ${MB(Math.max(0, room))} left of your storage quota (the data you have now is kept as a copy for 30 days, so it still counts). Nothing was changed.`);
    }
    // unpacked beside the folder first: a damaged zip stops here, with nothing changed
    for (const { rel, entry } of plan.files) {
      const target = path.join(staging, ...rel.split('/'));
      if (!path.resolve(target).startsWith(path.resolve(staging) + path.sep)) throw new ImportError(`The zip has an entry that leads out of the folder (${rel}).`);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      try {
        await extractEntry(zipFile, entry, target);
      } catch (err) {
        throw new ImportError(err instanceof ZipError ? `${err.message}; nothing was imported.` : (err as Error).message);
      }
    }
    await fsp.rm(zipFile, { force: true });
    // SillyTavern's settings.json (and secrets.json) are not myTavern's files: they go through the ST import
    let stSettings: unknown = null, stSecrets: unknown = null;
    const stagedSettings = path.join(staging, 'settings.json');
    if (fs.existsSync(stagedSettings)) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(await fsp.readFile(stagedSettings, 'utf8'));
      } catch { /* not JSON: imported as it is, and myTavern's loader falls back to defaults */ }
      if (isSTSettings(parsed)) {
        stSettings = parsed;
        await fsp.rm(stagedSettings, { force: true });
        const stagedSecrets = path.join(staging, 'secrets.json');
        if (fs.existsSync(stagedSecrets)) {
          try {
            stSecrets = JSON.parse(await fsp.readFile(stagedSecrets, 'utf8'));
          } catch { /* unreadable: no keys */ }
          await fsp.rm(stagedSecrets, { force: true });
        }
      }
    }
    const keep = new Set(['backups', 'sync']);
    if (stSettings) ['settings.json', 'secrets.json', 'script-secrets.json'].forEach(n => keep.add(n));
    // secrets are replaced only when ticked and the zip has them
    for (const name of ['secrets.json', 'script-secrets.json']) if (!opts.secrets || !fs.existsSync(path.join(staging, name))) keep.add(name);
    const backupName = `before-import-${stamp()}.zip`;
    const root = user.root;
    const handle = user.handle;

    // the pages reload once the context is back (src/web/st/sync-live.ts); their requests wait till then
    user.live.publish('reload', { reason: 'import' });
    await holdUser(handle, async () => {
      await zipFolder(root, path.join(root, 'backups', 'import', backupName));
      await fsp.mkdir(old, { recursive: true });
      for (const name of await fsp.readdir(root)) {
        if (keep.has(name)) continue;
        await fsp.rename(path.join(root, name), path.join(old, name));
      }
      for (const name of await fsp.readdir(staging)) {
        const from = path.join(staging, name);
        if (name === 'backups') await mergeInto(from, path.join(root, 'backups'));
        else if (!keep.has(name)) await fsp.rename(from, path.join(root, name));
      }
    });
    const fresh = await opts.openUser(handle);
    let profiles: string[] = [];
    if (stSettings) {
      const stPlan = planSTImport(stSettings, fresh.settings.data.profiles.map(p => p.name), await fresh.library.listPresets());
      const applied = applySTImport(stPlan, opts.secrets && stSecrets ? stSecrets : {});
      fresh.settings.addSecrets(applied.secrets);
      fresh.settings.update({ ...applied.patch, profiles: [...fresh.settings.data.profiles, ...applied.profiles] });
      fresh.updateCacheRules();
      profiles = applied.profiles.map(p => p.name);
    }
    storageChanged(fresh);
    void pruneSyncBackups(root).catch(() => {});
    return { ok: true, files: plan.files.length, stSettings: !!stSettings, profiles, secrets: opts.secrets, backup: `backups/import/${backupName}` };
  } finally {
    await fsp.rm(zipFile, { force: true }).catch(() => {});
    await fsp.rm(staging, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    await fsp.rm(old, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}

/** Move every file under `from` into `to`, replacing files of the same path. */
async function mergeInto(from: string, to: string): Promise<void> {
  await fsp.mkdir(to, { recursive: true });
  for (const e of await fsp.readdir(from, { withFileTypes: true })) {
    const src = path.join(from, e.name), dst = path.join(to, e.name);
    if (e.isDirectory()) await mergeInto(src, dst);
    else {
      await fsp.rm(dst, { force: true, recursive: true });
      await fsp.rename(src, dst);
    }
  }
}

/** Zip the user's folder (all but its backups and sync state) to `target`. */
async function zipFolder(root: string, target: string): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const out = fs.createWriteStream(target);
  const archive = archiver('zip');
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', () => resolve());
    out.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(out);
  archive.glob('**/*', { cwd: root, follow: false, dot: true, ignore: ['backups/**', 'sync/**'] } as never);
  await archive.finalize();
  await done;
}
