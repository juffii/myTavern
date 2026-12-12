/**
 * Another myTavern as a sync remote, seen from the side that runs the sync (B): its routes under
 * /api/sync/remote (routes.ts), called with the key the pairing gave (`Authorization: Bearer …`). Only this side
 * needs to reach the other; the other side checks every path it is sent (paths.ts) and keeps the versions it
 * overwrites in its own backups.
 */
import { httpRequest, type HttpResponse } from './net';
import { batches, decodeFrames, encodeFrames } from './frames';
import { sha256 } from './local';
import { clockOffset, type FileEntry } from './merge';
import type { RemoteDriver, RemoteSession } from './engine';
import type { MyTavernRemote, RunResult } from './state';
import type { SyncOptions } from './paths';

export const PROTOCOL = 1;

/** The address of a remote myTavern as given (`192.168.1.5:8000`, `https://tavern.example.com/`), cleaned. */
export function normalizeRemoteUrl(input: string): string {
  let text = String(input ?? '').trim();
  if (!text) throw new Error('Enter the address of the other myTavern.');
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  const url = new URL(text);
  if (url.username || url.password) throw new Error('Leave the user name and password out of the address.');
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

async function call(base: string, path: string, opts: { method?: string; key?: string; json?: unknown; body?: Buffer; allowPrivate: boolean }): Promise<HttpResponse> {
  const headers: Record<string, string> = {};
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  let body: Buffer | undefined = opts.body;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = Buffer.from(JSON.stringify(opts.json));
  } else if (body) headers['content-type'] = 'application/octet-stream';
  const res = await httpRequest(`${base}/api/sync/remote/${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, allowPrivate: opts.allowPrivate });
  if (res.status >= 400) {
    let message = '';
    try {
      message = JSON.parse(res.body.toString('utf8')).error ?? '';
    } catch { /* not JSON */ }
    if (res.status === 401) message ||= 'The other myTavern no longer accepts this pairing (it was removed there). Remove this remote and pair again.';
    if (res.status === 404) message ||= 'The other address is not a myTavern with sync (or not one of this version).';
    throw new Error(message || `The other myTavern answered ${res.status}`);
  }
  return res;
}

const json = <T>(res: HttpResponse): T => JSON.parse(res.body.toString('utf8')) as T;

/** Pair with the myTavern at `url` using its code: its key, its pairing id and device. */
export async function pairWith(url: string, code: string, me: { id: string; name: string }, allowPrivate: boolean): Promise<{ key: string; peer: string; device: { id: string; name: string } }> {
  const res = await call(url, 'pair', { json: { code: String(code ?? '').trim(), device: me, protocol: PROTOCOL }, allowPrivate });
  const answer = json<{ key?: string; peer?: string; device?: { id: string; name: string } }>(res);
  if (!answer.key || !answer.peer || !answer.device?.id) throw new Error('The other myTavern gave no key.');
  return { key: answer.key, peer: answer.peer, device: answer.device };
}

/** End the pairing on the other side (best effort: it may be unreachable). */
export async function unpairRemote(remote: MyTavernRemote, key: string, allowPrivate: boolean): Promise<void> {
  await call(remote.url, 'unpair', { method: 'POST', json: {}, key, allowPrivate });
}

export interface ListedFiles {
  now: number;
  files: Array<[string, string, number, number]>;
  busy: string[];
}

/** The sync driver of a myTavern remote. */
export function myTavernDriver(remote: MyTavernRemote, key: string, options: SyncOptions, allowPrivate: boolean): RemoteDriver {
  const base = remote.url;
  return {
    id: remote.id,
    async open(): Promise<RemoteSession> {
      const sent = Date.now();
      const hello = json<{ now: number; device: { id: string; name: string }; options: SyncOptions; room: number | null; protocol: number }>(await call(base, 'hello', { key, allowPrivate }));
      const offset = clockOffset(sent, Date.now(), hello.now);
      // both sides must have ticked an option for its files to travel
      const both: SyncOptions = { secrets: options.secrets && !!hello.options?.secrets, extensions: options.extensions && !!hello.options?.extensions };
      const listed = json<ListedFiles>(await call(base, `files?secrets=${both.secrets ? 1 : 0}&extensions=${both.extensions ? 1 : 0}`, { key, allowPrivate }));
      const files = new Map<string, FileEntry>();
      for (const [path, hash, size, mtime] of listed.files) files.set(path, { hash, size, mtime: mtime - offset });
      const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      return {
        offset,
        options: both,
        files,
        busy: new Set(listed.busy),
        room: hello.room ?? null,
        keepsOwnBackups: true,
        deviceOf: () => remote.name || hello.device?.name || 'other device',
        async read(items) {
          const out = new Map<string, Buffer>();
          for (const batch of batches(items, i => i.entry.size)) {
            const res = await call(base, 'read', { json: { paths: batch.map(i => i.path) }, key, allowPrivate });
            for (const frame of decodeFrames<{ path: string; hash?: string; missing?: boolean; size?: number }>(res.body)) {
              const wanted = batch.find(i => i.path === frame.header.path);
              if (!wanted || frame.header.missing || !frame.data) continue;
              // a file that changed there since it was listed is left for the next run
              if (sha256(frame.data) === wanted.entry.hash) out.set(wanted.path, Buffer.from(frame.data));
            }
          }
          return out;
        },
        async write(items) {
          const done = new Set<string>();
          for (const batch of batches(items, i => i.data.length)) {
            const body = encodeFrames(batch.map(i => ({ header: { path: i.path, hash: i.entry.hash, mtime: Math.round(i.entry.mtime + offset), expect: i.expect }, data: i.data })));
            const res = await call(base, `write?run=${run}`, { body, key, allowPrivate });
            for (const r of json<{ results: Array<{ path: string; ok: boolean }> }>(res).results) if (r.ok) done.add(r.path);
          }
          return done;
        },
        async remove(items) {
          const done = new Set<string>();
          for (let i = 0; i < items.length; i += 500) {
            const res = await call(base, `delete?run=${run}`, { json: { items: items.slice(i, i + 500) }, key, allowPrivate });
            for (const r of json<{ results: Array<{ path: string; ok: boolean }> }>(res).results) if (r.ok) done.add(r.path);
          }
          return done;
        },
        async commit() { return true; },
        async finish(result: RunResult) {
          await call(base, 'finish', { json: { run, received: result.sent, sent: result.received, deleted: result.deletedThere }, key, allowPrivate });
        },
      };
    },
  };
}

