/**
 * A bucket as a sync remote. The bucket holds, under the remote's prefix:
 *
 * - `mytavern-sync.json`: the header, the only unencrypted object (crypto.ts: the key's salt and parameters,
 *   and a check value).
 * - `manifest`: the encrypted map of every synced path to its content hash, size, time (on the bucket's clock)
 *   and the device that wrote it, with the devices' names.
 * - `objects/<name>`: one encrypted object per distinct content, named by HMAC of its hash. An object is never
 *   overwritten with other content; a new version of a file is a new object.
 *
 * Two devices syncing at once: the manifest is written with a conditional write (If-Match on the ETag it was
 * read with, If-None-Match: * for the first), so one of them fails, reads the manifest again and settles the
 * rest (engine.ts). A service that ignores those conditions would let one device's work silently replace the
 * other's: it is detected when the remote is set up (checkConditionalWrites) and refused.
 *
 * Objects no manifest names any more are deleted once they are older than a day (at most one sweep a day per
 * device): an upload is always named by the manifest written right after it, long before a day is over.
 */
import crypto from 'node:crypto';
import { CorruptBucketError, newHeader, objectName, open, openHeader, seal, type BucketKeys } from './crypto';
import { S3Bucket, type S3Settings } from './s3';
import { sha256 } from './local';
import { clockOffset, type FileEntry } from './merge';
import type { RemoteDriver, RemoteSession } from './engine';
import type { RunResult, SyncStore } from './state';
import type { SyncOptions } from './paths';

export const HEADER_KEY = 'mytavern-sync.json';
export const MANIFEST_KEY = 'manifest';
const DAY = 86400000;

export interface Manifest {
  v: 1;
  files: Record<string, { h: string; s: number; m: number; d: string }>;
  devices: Record<string, string>;
  updated: number;
}

const emptyManifest = (): Manifest => ({ v: 1, files: {}, devices: {}, updated: 0 });

/** Keys derived from a passphrase, kept while the server runs (scrypt takes a moment each time). */
const keyCache = new Map<string, BucketKeys>();
async function keysFor(header: unknown, passphrase: string): Promise<BucketKeys> {
  const id = crypto.createHash('sha256').update(JSON.stringify(header)).update('\0').update(passphrase).digest('hex');
  let keys = keyCache.get(id);
  if (!keys) {
    keys = await openHeader(header, passphrase);
    keyCache.set(id, keys);
  }
  return keys;
}

async function readHeader(bucket: S3Bucket): Promise<unknown | null> {
  const got = await bucket.get(HEADER_KEY);
  if (!got) return null;
  try {
    return JSON.parse(got.body.toString('utf8'));
  } catch {
    throw new Error('The bucket has a header object that is not one myTavern wrote.');
  }
}

/**
 * Whether the service honours conditional writes: a probe object written with If-None-Match: * twice (the
 * second must fail) and with If-Match on a wrong ETag (must fail), then deleted. Throws with a plain message
 * when it does not.
 */
export async function checkConditionalWrites(bucket: S3Bucket): Promise<void> {
  const key = `mytavern-probe-${crypto.randomBytes(6).toString('hex')}`;
  try {
    const first = await bucket.put(key, Buffer.from('probe'), { ifNoneMatch: true });
    if (first === null) throw new Error('The test write failed.');
    const second = await bucket.put(key, Buffer.from('probe 2'), { ifNoneMatch: true });
    const third = await bucket.put(key, Buffer.from('probe 3'), { ifMatch: '"0000000000000000000000000000000a"' });
    if (second !== null || third !== null) {
      throw new Error('This storage service does not support conditional writes (If-None-Match / If-Match on PutObject). myTavern needs them so that two devices syncing at the same time cannot overwrite each other\'s changes, so it cannot sync with this service.');
    }
  } finally {
    await bucket.delete(key).catch(() => {});
  }
}

/**
 * Check a bucket for use: conditional writes work, and the passphrase opens the data already there (or there is
 * none yet). `create`: write the header when there is none (setting the remote up).
 */
export async function prepareBucket(bucket: S3Bucket, passphrase: string, create: boolean): Promise<{ existing: boolean }> {
  if (!passphrase) throw new Error('A passphrase is needed: everything is encrypted with a key made from it.');
  await checkConditionalWrites(bucket);
  const header = await readHeader(bucket);
  if (header) {
    await keysFor(header, passphrase);
    return { existing: true };
  }
  if (create) {
    const made = await newHeader(passphrase);
    // two devices setting the same bucket up at once: only one header is written, the other then reads it
    const written = await bucket.put(HEADER_KEY, Buffer.from(JSON.stringify(made.header, null, 2)), { ifNoneMatch: true });
    if (written === null) {
      await keysFor(await readHeader(bucket), passphrase);
      return { existing: true };
    }
  }
  return { existing: false };
}

export interface S3DriverOptions {
  id: string;
  settings: S3Settings;
  passphrase: string;
  allowPrivate: boolean;
  store: SyncStore;
  device: { id: string; name: string };
  options: SyncOptions;
}

/** The sync driver of a bucket remote. */
export function s3Driver(o: S3DriverOptions): RemoteDriver {
  const bucket = new S3Bucket(o.settings, o.allowPrivate);
  return {
    id: o.id,
    async open(): Promise<RemoteSession> {
      const header = await readHeader(bucket);
      if (!header) throw new Error('The bucket has no myTavern header any more (was it emptied?). Remove this remote and add it again.');
      const keys = await keysFor(header, o.passphrase);
      const sent = Date.now();
      const got = await bucket.get(MANIFEST_KEY);
      const received = Date.now();
      let manifest = emptyManifest();
      let etag: string | null = null;
      if (got) {
        try {
          manifest = JSON.parse(open(keys, MANIFEST_KEY, got.body).toString('utf8')) as Manifest;
        } catch {
          throw new CorruptBucketError('the manifest');
        }
        etag = got.etag;
      }
      // the bucket's clock, from its Date header (whole seconds); times in the manifest are on it
      const serverDate = Date.parse(got?.date ?? '');
      const offset = Number.isFinite(serverDate) ? clockOffset(sent, received, serverDate + 500) : 0;
      const files = new Map<string, FileEntry>();
      for (const [path, e] of Object.entries(manifest.files ?? {})) files.set(path, { hash: e.h, size: e.s, mtime: e.m - offset, device: e.d });
      const referenced = new Set(Object.values(manifest.files ?? {}).map(e => e.h));
      const staged = new Map<string, Manifest['files'][string] | null>();
      const uploaded = new Set<string>();

      const readObject = async (path: string, entry: FileEntry): Promise<Buffer | null> => {
        const name = objectName(keys, entry.hash);
        const object = await bucket.get(name);
        if (!object) return null;
        let data: Buffer;
        try {
          data = open(keys, name, object.body);
        } catch {
          throw new CorruptBucketError(`the stored version of ${path}`);
        }
        if (sha256(data) !== entry.hash) throw new CorruptBucketError(`the stored version of ${path}`);
        return data;
      };

      return {
        offset,
        options: o.options,
        files,
        busy: new Set(),
        room: null,
        keepsOwnBackups: false,
        deviceOf: path => manifest.devices?.[files.get(path)?.device ?? ''] ?? 'other device',
        async read(items) {
          const out = new Map<string, Buffer>();
          await pool(items, 6, async ({ path, entry }) => {
            const data = await readObject(path, entry);
            if (data) out.set(path, data);
          });
          return out;
        },
        async write(items) {
          const done = new Set<string>();
          await pool(items, 4, async item => {
            // content the manifest names already is in the bucket; anything else is uploaded (again, if an
            // unnamed copy is still there: that also renews its time, so the sweep leaves it)
            if (!referenced.has(item.entry.hash) && !uploaded.has(item.entry.hash)) {
              const name = objectName(keys, item.entry.hash);
              await bucket.put(name, seal(keys, name, item.data));
              uploaded.add(item.entry.hash);
            }
            staged.set(item.path, { h: item.entry.hash, s: item.entry.size, m: Math.round(item.entry.mtime + offset), d: o.device.id });
            done.add(item.path);
          });
          return done;
        },
        async remove(items) {
          for (const item of items) staged.set(item.path, null);
          return new Set(items.map(i => i.path));
        },
        async commit() {
          if (!staged.size) return true;
          const next: Manifest = { v: 1, files: { ...manifest.files }, devices: { ...manifest.devices, [o.device.id]: o.device.name }, updated: Date.now() + offset };
          for (const [path, entry] of staged) {
            if (entry) next.files[path] = entry;
            else delete next.files[path];
          }
          const written = await bucket.put(MANIFEST_KEY, seal(keys, MANIFEST_KEY, Buffer.from(JSON.stringify(next))), etag ? { ifMatch: etag } : { ifNoneMatch: true });
          if (written === null) return false;
          manifest = next;
          etag = written;
          await sweep(bucket, keys, next, o).catch(err => console.warn('[sync] sweeping the bucket:', (err as Error).message));
          return true;
        },
        async finish(_result: RunResult) { /* a bucket keeps no record of runs */ },
      };
    },
  };
}

/** Delete the objects the manifest no longer names that are older than a day (once a day per device). */
async function sweep(bucket: S3Bucket, keys: BucketKeys, manifest: Manifest, o: S3DriverOptions): Promise<void> {
  const state = o.store.state(o.id);
  if (state.lastSweep && Date.now() - state.lastSweep < DAY) return;
  const named = new Set(Object.values(manifest.files).map(e => objectName(keys, e.h)));
  for (const object of await bucket.list('objects/')) {
    if (!named.has(object.key) && object.lastModified < Date.now() - DAY) await bucket.delete(object.key);
  }
  await o.store.saveState(o.id, { ...o.store.state(o.id), lastSweep: Date.now() });
}

/** Run `fn` over `items`, `size` at a time. */
async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}
