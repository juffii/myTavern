/**
 * The sync's routes.
 *
 * Before the site password and the login wall (registerSyncRemoteRoutes, index.ts registers it ahead of both):
 * /api/sync/remote/*, which another myTavern calls. `pair` takes a pairing code; every other route takes only
 * the pairing's key (`Authorization: Bearer mts1.<handle>.<pairing>.<secret>`): it opens nothing else (the key
 * is checked nowhere but here, so on any other route it is refused like no credential at all), it acts as the
 * user that made the pairing code, and each path it names is checked against that user's sync set (paths.ts:
 * in the set, inside the folder, no link on the way). Failed keys and codes are limited per address, and each
 * key's requests per minute.
 *
 * After the wall (registerSyncRoutes): /api/sync/*, the user's own panel (src/web/ui/backup-sync.tsx).
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import type { Context, Hono } from 'hono';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';
import type { ServerConfig } from '../config';
import type { UserStore } from '../users';
import { normalizeIp, rateLimitKey } from '../users';
import { currentUser, DEFAULT_USER_HANDLE, type UserContext } from '../user-context';
import { decodeFrames, encodeFrames } from './frames';
import { hashFile, LocalFolder, newRunId, sha256, type LocalChange } from './local';
import { notifyChanges } from './manager';
import { hostIsPrivate, PrivateAddressError } from './net';
import { normalizeRemoteUrl, pairWith, PROTOCOL, unpairRemote } from './remote-mytavern';
import { prepareBucket } from './remote-s3';
import { S3Bucket } from './s3';
import { resolveSyncPath, SyncPathError, type SyncOptions } from './paths';
import { roomLeft, storageChanged } from './quota';
import { importBackup, ImportError } from './import';
import type { Peer, Remote, S3Remote } from './state';
import type { IncomingMessage } from 'node:http';

export interface SyncRouteDeps {
  config: ServerConfig;
  accounts: boolean;
  store: UserStore;
  openUser(handle: string): Promise<UserContext>;
  /** the port the server listens on (config.port may be 0: a free one) */
  listenPort(): number;
}

/** how long a pairing code works (MYTAVERN_SYNC_CODE_MS: the tests' short one) */
const codeMs = () => Number(process.env.MYTAVERN_SYNC_CODE_MS) || 10 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** pairing codes: code (no dash, upper case) → the user that made it */
const codes = new Map<string, { handle: string; expires: number; used: boolean }>();

const socketIp = (c: Context): string => normalizeIp((c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket?.remoteAddress);
const cleanCode = (code: unknown) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function newCode(handle: string): { code: string; expires: number } {
  for (const [code, entry] of codes) if (entry.expires < Date.now() - codeMs()) codes.delete(code);
  let code = '';
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  const expires = Date.now() + codeMs();
  codes.set(code, { handle, expires, used: false });
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires };
}

/** The key a pairing hands out: it names the user and the pairing, the secret is kept only as a hash. */
const KEY = /^mts1\.([a-z0-9][a-z0-9_-]*)\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{40,})$/;
const hashSecret = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex');
const sameHex = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The routes another myTavern calls. Registered before the site password and the login wall. */
export function registerSyncRemoteRoutes(app: Hono, deps: SyncRouteDeps): void {
  const failures = new RateLimiterMemory({ points: 10, duration: 60 });
  const perKey = new RateLimiterMemory({ points: 3000, duration: 60 });
  const ipKey = (c: Context) => rateLimitKey(socketIp(c), n => c.req.header(n), deps.config.rateLimiting.preferRealIpHeader);
  const tooMany = (c: Context, error: RateLimiterRes) => {
    c.header('Retry-After', String(Math.ceil((error.msBeforeNext ?? 0) / 1000)));
    return c.json({ error: 'Too many attempts. Try again in a minute.' }, 429);
  };
  /** Count a failed attempt; a 429 once the address has failed too often. */
  const failed = async (c: Context, status: 401 | 403, error: string): Promise<Response> => {
    try {
      await failures.consume(ipKey(c));
    } catch (e) {
      if (e instanceof RateLimiterRes) return tooMany(c, e);
    }
    return c.json({ error }, status);
  };
  const lockedOut = async (c: Context): Promise<Response | null> => {
    const limit = await failures.get(ipKey(c));
    return limit && limit.consumedPoints >= failures.points ? tooMany(c, limit) : null;
  };

  /** The user and pairing a request's key is for, or the refusal. */
  const authorize = async (c: Context): Promise<{ user: UserContext; peer: Peer } | Response> => {
    const locked = await lockedOut(c);
    if (locked) return locked;
    const m = KEY.exec((c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, ''));
    if (!m || !/^Bearer\s/i.test(c.req.header('authorization') ?? '')) return failed(c, 401, 'A pairing key is needed');
    const [, handle, peerId, secret] = m;
    if (deps.accounts ? !(await deps.store.get(handle))?.enabled : handle !== DEFAULT_USER_HANDLE) return failed(c, 401, 'This pairing is not valid');
    const user = await deps.openUser(handle);
    const peer = user.sync.config().peers.find(p => p.id === peerId);
    if (!peer || !sameHex(peer.keyHash, hashSecret(secret))) return failed(c, 401, 'This pairing is not valid (it may have been removed on this side)');
    try {
      await perKey.consume(`${handle}:${peerId}`);
    } catch (e) {
      if (e instanceof RateLimiterRes) return tooMany(c, e);
      throw e;
    }
    return { user, peer };
  };
  const withPeer = (route: (c: Context, user: UserContext, peer: Peer) => Promise<Response>) => async (c: Context): Promise<Response> => {
    const auth = await authorize(c);
    if (auth instanceof Response) return auth;
    try {
      return await route(c, auth.user, auth.peer);
    } catch (err) {
      if (err instanceof SyncPathError) return c.json({ error: err.message }, 403);
      console.error('[sync] remote route:', err);
      return c.json({ error: (err as Error).message }, 500);
    }
  };
  /** this side's options: what its user lets travel, and no more than the caller asks for */
  const optionsOf = (user: UserContext, c?: Context): SyncOptions => {
    const own = user.sync.config().options;
    const ask = (k: string) => (c ? c.req.query(k) === '1' : true);
    return { secrets: own.secrets && ask('secrets'), extensions: own.extensions && ask('extensions') };
  };
  /** the run folder of each caller's run here (what it overwrote and deleted), kept for an hour */
  const runs = new Map<string, { local: LocalFolder; used: number }>();
  const runFolder = (user: UserContext, peer: Peer, run: string): LocalFolder => {
    for (const [key, r] of runs) if (Date.now() - r.used > 3600_000) runs.delete(key);
    const key = `${user.handle}:${peer.id}:${String(run).slice(0, 64)}`;
    let entry = runs.get(key);
    if (!entry || entry.local.root !== user.root) {
      entry = { local: new LocalFolder(user.root, user.sync.store, optionsOf(user), newRunId()), used: Date.now() };
      runs.set(key, entry);
    }
    entry.used = Date.now();
    return entry.local;
  };
  const currentHash = async (full: string): Promise<string | null> => {
    try {
      return await hashFile(full);
    } catch {
      return null;
    }
  };

  app.post('/api/sync/remote/pair', async c => {
    const locked = await lockedOut(c);
    if (locked) return locked;
    const body = await c.req.json<{ code?: unknown; device?: { id?: unknown; name?: unknown } }>().catch(() => null);
    const code = cleanCode(body?.code);
    const entry = codes.get(code);
    if (!entry) return failed(c, 403, 'This pairing code is not valid. Check it, or make a new one on the other device.');
    if (entry.used) return failed(c, 403, 'This pairing code was used already. Make a new one on the other device.');
    if (entry.expires < Date.now()) return failed(c, 403, 'This pairing code has expired (a code is valid for 10 minutes). Make a new one on the other device.');
    entry.used = true;
    if (deps.accounts && !(await deps.store.get(entry.handle))?.enabled) return c.json({ error: 'The account that made this code is disabled.' }, 403);
    const user = await deps.openUser(entry.handle);
    const secret = crypto.randomBytes(32).toString('base64url');
    const peer: Peer = {
      id: crypto.randomUUID(),
      name: String(body?.device?.name ?? 'other device').slice(0, 60) || 'other device',
      device: String(body?.device?.id ?? '').slice(0, 64),
      keyHash: hashSecret(secret),
      created: Date.now(),
    };
    const config = await user.sync.updateConfig(cfg => { cfg.peers.push(peer); });
    return c.json({ key: `mts1.${user.handle}.${peer.id}.${secret}`, peer: peer.id, device: config.device, protocol: PROTOCOL });
  });

  app.get('/api/sync/remote/hello', withPeer(async (c, user) => {
    const config = user.sync.config();
    return c.json({ now: Date.now(), device: config.device, options: { secrets: config.options.secrets, extensions: config.options.extensions }, room: await roomLeft(user), protocol: PROTOCOL });
  }));

  app.get('/api/sync/remote/files', withPeer(async (c, user) => {
    const local = new LocalFolder(user.root, user.sync.store, optionsOf(user, c), 'listing');
    const files = await local.scan();
    await local.saveHashes();
    return c.json({ now: Date.now(), files: [...files].map(([p, e]) => [p, e.hash, e.size, Math.round(e.mtime)]), busy: [...user.sync.busyPaths()] });
  }));

  app.post('/api/sync/remote/read', withPeer(async (c, user) => {
    const body = await c.req.json<{ paths?: unknown }>().catch(() => null);
    const paths = Array.isArray(body?.paths) ? body!.paths.slice(0, 5000) : [];
    const options = optionsOf(user);
    const frames = [];
    let bytes = 0;
    for (const rel of paths) {
      const full = await resolveSyncPath(user.root, rel, options);
      let data: Buffer;
      try {
        data = await fsp.readFile(full);
      } catch {
        frames.push({ header: { path: String(rel), missing: true } });
        continue;
      }
      bytes += data.length;
      // a caller asking for far more than a batch gets the start; the rest is missing for it to ask again
      if (bytes > 64 * 1024 * 1024 && frames.length) break;
      frames.push({ header: { path: String(rel), hash: sha256(data) }, data });
    }
    return c.body(new Uint8Array(encodeFrames(frames)), 200, { 'Content-Type': 'application/octet-stream' });
  }));

  app.post('/api/sync/remote/write', withPeer(async (c, user, peer) => {
    const frames = decodeFrames<{ path: string; hash: string; mtime: number; expect: string | null; size?: number }>(Buffer.from(await c.req.arrayBuffer()));
    const options = optionsOf(user);
    for (const f of frames) await resolveSyncPath(user.root, f.header.path, options);
    const room = await roomLeft(user);
    const incoming = frames.reduce((n, f) => n + (f.data?.length ?? 0), 0);
    if (room !== null && incoming > room) return c.json({ error: 'This would take the account on the other side over its storage quota. Nothing was written.' }, 507);
    const local = runFolder(user, peer, c.req.query('run') ?? '');
    const busy = user.sync.busyPaths();
    const results: Array<{ path: string; ok: boolean; reason?: string }> = [];
    const before = local.changes.length;
    for (const { header, data } of frames) {
      const full = await resolveSyncPath(user.root, header.path, options);
      if (!data || sha256(data) !== header.hash) results.push({ path: header.path, ok: false, reason: 'damaged' });
      else if (busy.has(header.path)) results.push({ path: header.path, ok: false, reason: 'busy' });
      else if ((await currentHash(full)) !== (header.expect ?? null)) results.push({ path: header.path, ok: false, reason: 'changed' });
      else {
        await local.write(header.path, Buffer.from(data), Number(header.mtime) || Date.now(), { force: true });
        results.push({ path: header.path, ok: true });
      }
    }
    await local.saveHashes();
    const changes = local.changes.slice(before);
    if (changes.length) {
      await notifyChanges(user, changes);
      storageChanged(user);
    }
    return c.json({ results });
  }));

  app.post('/api/sync/remote/delete', withPeer(async (c, user, peer) => {
    const body = await c.req.json<{ items?: Array<{ path?: unknown; expect?: unknown }> }>().catch(() => null);
    const items = Array.isArray(body?.items) ? body!.items.slice(0, 5000) : [];
    const options = optionsOf(user);
    for (const item of items) await resolveSyncPath(user.root, item?.path, options);
    const local = runFolder(user, peer, c.req.query('run') ?? '');
    const busy = user.sync.busyPaths();
    const results: Array<{ path: string; ok: boolean; reason?: string }> = [];
    const before = local.changes.length;
    for (const item of items) {
      const rel = String(item.path);
      const full = await resolveSyncPath(user.root, rel, options);
      const now = await currentHash(full);
      if (busy.has(rel)) results.push({ path: rel, ok: false, reason: 'busy' });
      else if (now === null) results.push({ path: rel, ok: true });
      else if (now !== item.expect) results.push({ path: rel, ok: false, reason: 'changed' });
      else results.push({ path: rel, ok: await local.remove(rel, { force: true }) });
    }
    await local.saveHashes();
    const changes: LocalChange[] = local.changes.slice(before);
    if (changes.length) await notifyChanges(user, changes);
    return c.json({ results });
  }));

  app.post('/api/sync/remote/finish', withPeer(async (c, user, peer) => {
    const body = await c.req.json<{ received?: unknown; sent?: unknown; deleted?: unknown }>().catch(() => ({} as Record<string, unknown>));
    const n = (v: unknown) => (Number.isSafeInteger(Number(v)) ? Number(v) : 0);
    await user.sync.updateConfig(cfg => {
      const p = cfg.peers.find(x => x.id === peer.id);
      if (p) p.last = { time: Date.now(), received: n(body?.received), sent: n(body?.sent), deleted: n(body?.deleted) };
    });
    return c.json({ ok: true });
  }));

  app.post('/api/sync/remote/unpair', withPeer(async (c, user, peer) => {
    await user.sync.updateConfig(cfg => { cfg.peers = cfg.peers.filter(p => p.id !== peer.id); });
    return c.json({ ok: true });
  }));

  // anything else under the prefix: not a route (and not the app page)
  app.all('/api/sync/remote/*', c => c.json({ error: 'unknown sync route' }, 404));
}

// ---- the user's own routes (after the wall) ------------------------------------------------------------

const publicRemote = (r: Remote) => (r.kind === 's3'
  ? { id: r.id, kind: r.kind, name: r.name, created: r.created, last: r.last, undoable: !!r.undoable, endpoint: r.endpoint, region: r.region, bucket: r.bucket, prefix: r.prefix, pathStyle: r.pathStyle, accessKeyId: r.accessKeyId }
  : { id: r.id, kind: r.kind, name: r.name, created: r.created, last: r.last, undoable: !!r.undoable, url: r.url, device: r.device });

/** The addresses this server can be reached at, for the pairing code's dialog. */
function addresses(c: Context, deps: SyncRouteDeps): string[] {
  const out = new Set<string>();
  const proto = (c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '')).split(',')[0].trim();
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host');
  if (host) out.add(`${proto}://${host}`);
  const port = deps.listenPort();
  const bind = deps.config.host;
  if (['0.0.0.0', '::', ''].includes(bind)) {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list ?? []) if (!a.internal && a.family === 'IPv4') out.add(`http://${a.address}:${port}`);
    }
  } else if (!['127.0.0.1', 'localhost', '::1'].includes(bind)) out.add(`http://${bind.includes(':') ? `[${bind}]` : bind}:${port}`);
  return [...out];
}

/** S3 settings as the page sends them, checked. */
function s3Fields(body: Record<string, unknown>): Omit<S3Remote, 'id' | 'kind' | 'name' | 'created'> & { secretAccessKey: string; passphrase: string } {
  const text = (k: string) => String(body[k] ?? '').trim();
  const endpoint = text('endpoint').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+/i.test(endpoint)) throw new Error('The endpoint must be an address starting with https:// (or http://).');
  if (!text('bucket')) throw new Error('Enter the bucket\'s name.');
  if (!text('accessKeyId') || !text('secretAccessKey')) throw new Error('Enter the access key id and the secret access key.');
  if (!String(body.passphrase ?? '')) throw new Error('Enter a passphrase: everything is encrypted with a key made from it.');
  let prefix = text('prefix').replace(/^\/+/, '');
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  return { endpoint, region: text('region') || 'us-east-1', bucket: text('bucket'), prefix, pathStyle: body.pathStyle === true, accessKeyId: text('accessKeyId'), secretAccessKey: text('secretAccessKey'), passphrase: String(body.passphrase) };
}

/** The panel's routes, as the request's user. */
export function registerSyncRoutes(app: Hono, deps: SyncRouteDeps): void {
  const view = async (user: UserContext) => {
    const config = user.sync.config();
    return {
      device: config.device,
      options: config.options,
      remotes: config.remotes.map(publicRemote),
      peers: config.peers.map(p => ({ id: p.id, name: p.name, created: p.created, last: p.last })),
      running: user.sync.busy,
      privateAllowed: await user.sync.allowPrivate(),
    };
  };
  const fail = (c: Context, err: unknown, status: 400 | 403 | 409 | 500 = 400) => c.json({ error: (err as Error).message || String(err) }, err instanceof PrivateAddressError ? 403 : status);
  /** the private-address rule, for an address the user typed */
  const checkAddress = async (user: UserContext, url: string) => {
    if (!(await user.sync.allowPrivate()) && (await hostIsPrivate(url))) throw new PrivateAddressError(new URL(url).hostname);
  };

  app.get('/api/sync', async c => c.json(await view(currentUser())));

  app.patch('/api/sync/options', async c => {
    const user = currentUser();
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    await user.sync.updateConfig(cfg => {
      for (const k of ['auto', 'secrets', 'extensions'] as const) if (typeof body[k] === 'boolean') cfg.options[k] = body[k] as boolean;
      if (typeof body.device === 'string' && body.device.trim()) cfg.device.name = body.device.trim().slice(0, 60);
    });
    user.sync.schedule();
    return c.json(await view(user));
  });

  app.post('/api/sync/pairing-code', async c => {
    const user = currentUser();
    // the device id is made on first use: write it now, so the pairing names a device that stays
    await user.sync.updateConfig(() => {});
    const { code, expires } = newCode(user.handle);
    return c.json({ code, expires, addresses: addresses(c, deps) });
  });

  app.post('/api/sync/s3-test', async c => {
    const user = currentUser();
    try {
      const fields = s3Fields(await c.req.json<Record<string, unknown>>());
      await checkAddress(user, fields.endpoint);
      const { existing } = await prepareBucket(new S3Bucket(fields, await user.sync.allowPrivate()), fields.passphrase, false);
      return c.json({ ok: true, existing });
    } catch (err) {
      return fail(c, err);
    }
  });

  app.post('/api/sync/remotes', async c => {
    const user = currentUser();
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    try {
      const config = await user.sync.updateConfig(() => {});
      const id = crypto.randomUUID();
      let remote: Remote;
      if (body.kind === 'mytavern') {
        const url = normalizeRemoteUrl(String(body.url ?? ''));
        await checkAddress(user, url);
        const paired = await pairWith(url, String(body.code ?? ''), config.device, await user.sync.allowPrivate());
        remote = { id, kind: 'mytavern', name: String(body.name ?? '').trim().slice(0, 60) || paired.device.name || new URL(url).host, created: Date.now(), url, peer: paired.peer, device: paired.device };
        await user.sync.store.setSecrets(id, { key: paired.key });
      } else if (body.kind === 's3') {
        const fields = s3Fields(body);
        await checkAddress(user, fields.endpoint);
        await prepareBucket(new S3Bucket(fields, await user.sync.allowPrivate()), fields.passphrase, true);
        const { secretAccessKey, passphrase, ...settings } = fields;
        remote = { id, kind: 's3', name: String(body.name ?? '').trim().slice(0, 60) || `${fields.bucket}`, created: Date.now(), ...settings };
        await user.sync.store.setSecrets(id, { secretAccessKey, passphrase });
      } else return c.json({ error: 'Unknown kind of remote' }, 400);
      await user.sync.updateConfig(cfg => { cfg.remotes.push(remote); });
      user.sync.schedule();
      return c.json(await view(user));
    } catch (err) {
      return fail(c, err);
    }
  });

  app.post('/api/sync/remotes/:id/run', async c => {
    const user = currentUser();
    const id = c.req.param('id');
    if (!user.sync.config().remotes.some(r => r.id === id)) return c.json({ error: 'No such remote' }, 404);
    const run = user.sync.run(id);
    // a long first sync goes on after the answer (a tunnel cuts requests at 100 s): the page asks again
    const result = await Promise.race([run.then(r => ({ done: r }), err => ({ error: err as Error })), new Promise<null>(resolve => setTimeout(() => resolve(null), 45_000))]);
    if (result && 'error' in result) return fail(c, result.error, 500);
    return c.json({ ...(await view(user)), result: result?.done ?? null });
  });

  app.post('/api/sync/remotes/:id/undo', async c => {
    const user = currentUser();
    try {
      const result = await user.sync.undo(c.req.param('id'));
      return c.json({ ...(await view(user)), result });
    } catch (err) {
      return fail(c, err, 409);
    }
  });

  app.delete('/api/sync/remotes/:id', async c => {
    const user = currentUser();
    const remote = user.sync.config().remotes.find(r => r.id === c.req.param('id'));
    if (!remote) return c.json({ error: 'No such remote' }, 404);
    // the other side ends the pairing too, when it can be reached
    if (remote.kind === 'mytavern') {
      const key = user.sync.store.secrets(remote.id).key;
      if (key) await unpairRemote(remote, key, await user.sync.allowPrivate()).catch(err => console.warn('[sync] unpairing on the other side:', (err as Error).message));
    }
    await user.sync.updateConfig(cfg => { cfg.remotes = cfg.remotes.filter(r => r.id !== remote.id); });
    await user.sync.store.setSecrets(remote.id, null);
    await user.sync.store.removeState(remote.id);
    user.sync.schedule();
    return c.json(await view(user));
  });

  app.delete('/api/sync/peers/:id', async c => {
    const user = currentUser();
    await user.sync.updateConfig(cfg => { cfg.peers = cfg.peers.filter(p => p.id !== c.req.param('id')); });
    return c.json(await view(user));
  });

  app.post('/api/sync/import', async c => {
    const user = currentUser();
    try {
      const result = await importBackup(user, c.req.raw.body, { secrets: c.req.query('secrets') === '1', openUser: deps.openUser });
      return c.json(result);
    } catch (err) {
      return fail(c, err, err instanceof ImportError ? 400 : 500);
    }
  });
}

