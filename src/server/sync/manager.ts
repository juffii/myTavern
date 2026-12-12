/**
 * A user's sync, as the user's context holds it (user-context.ts `sync`): the remotes and options, the runs
 * (one at a time per user, whichever remote), the timers, and what the user's pages and the server's own
 * copies are told after a run changed files.
 *
 * The timers are the server's, not a page's: with the automatic option on and a remote set up, every remote is
 * synced a while after the user's last change (MYTAVERN_SYNC_DELAY_MS, 60 s) and checked for the other side's
 * changes every so often (MYTAVERN_SYNC_INTERVAL_MS, 5 minutes). They stop when the context closes.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { UserContext } from '../user-context';
import { runSync, type RemoteDriver } from './engine';
import { pruneSyncBackups, undoRun, type LocalChange } from './local';
import { myTavernDriver } from './remote-mytavern';
import { s3Driver } from './remote-s3';
import { privateAllowed, type AddressRules } from './net';
import { roomLeft, storageChanged } from './quota';
import { SyncStore, type Remote, type RunResult, type SyncConfig } from './state';

/** What the deployment gives the sync (index.ts configureSync). */
export interface SyncDeps extends AddressRules {
  /** whether the user is an admin, from its record (a timer's run has no request to read it from) */
  isAdmin(handle: string): Promise<boolean>;
}

let deps: SyncDeps = { accounts: false, allowPrivateAddressesForUsers: false, isAdmin: async () => true };

export function configureSync(d: SyncDeps): void {
  deps = d;
}

export const syncDeps = (): SyncDeps => deps;

const DELAY_MS = () => Number(process.env.MYTAVERN_SYNC_DELAY_MS) || 60_000;
const INTERVAL_MS = () => Number(process.env.MYTAVERN_SYNC_INTERVAL_MS) || 300_000;

export class SyncManager {
  readonly store: SyncStore;
  /** the run going on now (one per user), and its remote */
  private running: Promise<unknown> | null = null;
  private runningRemote: string | null = null;
  private changeTimer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private closed = false;
  /** serializes changes to config.json */
  private configQueue: Promise<unknown> = Promise.resolve();

  constructor(private user: UserContext) {
    this.store = new SyncStore(user.root);
  }

  /** config.json as last read or written (this manager is its only writer; touched() reads it on every change) */
  private cachedConfig: SyncConfig | null = null;

  config(): SyncConfig {
    return (this.cachedConfig ??= this.store.config());
  }

  /** Change config.json, one change at a time. */
  updateConfig(change: (config: SyncConfig) => void): Promise<SyncConfig> {
    const next = this.configQueue.then(async () => {
      const config = await this.store.updateConfig(change);
      this.cachedConfig = config;
      return config;
    });
    this.configQueue = next.catch(() => {});
    return next;
  }

  /** The context opened: the periodic check starts when there is anything to sync with. */
  start(): void {
    this.closed = false;
    this.schedule();
    void pruneSyncBackups(this.user.root).catch(() => {});
  }

  /** (Re)arm the periodic check after the remotes or options changed. */
  schedule(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    if (this.closed) return;
    const config = this.config();
    if (!config.options.auto || !config.remotes.length) {
      if (this.changeTimer) clearTimeout(this.changeTimer);
      this.changeTimer = null;
      return;
    }
    this.interval = setInterval(() => void this.runAll('timer'), INTERVAL_MS());
    this.interval.unref?.();
  }

  /** The user changed something (index.ts, after each request that writes): sync a while after the last one. */
  touched(): void {
    if (this.closed) return;
    const config = this.config();
    if (!config.options.auto || !config.remotes.length) return;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      void this.runAll('change');
    }, DELAY_MS());
    this.changeTimer.unref?.();
  }

  /** The context closes: no timer runs again; a run going on is waited for. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    if (this.interval) clearInterval(this.interval);
    this.changeTimer = null;
    this.interval = null;
    await this.running?.catch(() => {});
  }

  get busy(): string | null { return this.runningRemote; }
  get isClosed(): boolean { return this.closed; }

  /** Chats a reply is being written into now, as paths. */
  busyPaths(): Set<string> {
    const out = new Set<string>();
    for (const job of this.user.generations.active()) {
      const m = /^(char|group):(.*)\/([^/]*)$/.exec(job.chat);
      if (!m) continue;
      if (m[1] === 'char') out.add(`chats/${m[2].replace(/\.png$/i, '')}/${m[3]}.jsonl`);
      else out.add(`group chats/${m[3]}.jsonl`);
    }
    return out;
  }

  /** Whether the user may reach private addresses (net.ts). */
  async allowPrivate(): Promise<boolean> {
    return privateAllowed(deps, deps.accounts ? await deps.isAdmin(this.user.handle) : true);
  }

  /** One at a time: wait for the run going on, then run `work`. */
  private exclusive<T>(remote: string, work: () => Promise<T>): Promise<T> {
    const previous = this.running ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      this.runningRemote = remote;
      try {
        return await work();
      } finally {
        this.runningRemote = null;
      }
    });
    // what is kept to wait on never rejects: a failed run is its caller's to report, not an unhandled rejection
    const tracked: Promise<unknown> = next.then(() => {}, () => {}).finally(() => {
      if (this.running === tracked) this.running = null;
    });
    this.running = tracked;
    return next;
  }

  private async driver(remote: Remote, config: SyncConfig): Promise<RemoteDriver> {
    const secrets = this.store.secrets(remote.id);
    const allowPrivate = await this.allowPrivate();
    if (remote.kind === 'mytavern') {
      if (!secrets.key) throw new Error('The key of this pairing is missing. Remove this remote and pair again.');
      return myTavernDriver(remote, secrets.key, config.options, allowPrivate);
    }
    if (!secrets.secretAccessKey || !secrets.passphrase) throw new Error('The secret access key or the passphrase of this bucket is missing. Remove this remote and add it again.');
    return s3Driver({
      id: remote.id, allowPrivate, store: this.store, device: config.device, options: config.options, passphrase: secrets.passphrase,
      settings: { endpoint: remote.endpoint, region: remote.region, bucket: remote.bucket, prefix: remote.prefix, pathStyle: remote.pathStyle, accessKeyId: remote.accessKeyId, secretAccessKey: secrets.secretAccessKey },
    });
  }

  /** Sync with one remote now. */
  run(remoteId: string): Promise<RunResult> {
    return this.exclusive(remoteId, async () => {
      const config = this.config();
      const remote = config.remotes.find(r => r.id === remoteId);
      if (!remote) throw new Error('No such remote');
      let outcome: { result: RunResult; changes: LocalChange[] };
      try {
        outcome = await runSync({
          root: this.user.root, store: this.store, driver: await this.driver(remote, config), options: config.options,
          busy: () => this.busyPaths(), room: () => roomLeft(this.user),
        });
      } catch (err) {
        outcome = { result: { time: Date.now(), ok: false, error: (err as Error).message, received: 0, sent: 0, deletedHere: 0, deletedThere: 0, conflicts: 0, skipped: 0 }, changes: [] };
      }
      await this.updateConfig(c => {
        const r = c.remotes.find(x => x.id === remoteId);
        if (!r) return;
        r.last = outcome.result;
        if (outcome.result.run) r.undoable = outcome.result.run;
      });
      if (outcome.changes.length) {
        await notifyChanges(this.user, outcome.changes);
        storageChanged(this.user);
      }
      void pruneSyncBackups(this.user.root).catch(() => {});
      return outcome.result;
    });
  }

  /** Sync with every remote (the timers). */
  async runAll(why: 'timer' | 'change'): Promise<void> {
    if (this.closed) return;
    // a timer does not queue behind a run going on: the next tick comes soon enough
    if (why === 'timer' && this.running) return;
    for (const remote of this.config().remotes) {
      if (this.closed) return;
      await this.run(remote.id).catch(err => console.warn(`[sync] ${this.user.handle} → ${remote.name}:`, (err as Error).message));
    }
  }

  /** Undo the last run of a remote that changed files here. */
  undo(remoteId: string): Promise<RunResult> {
    return this.exclusive(remoteId, async () => {
      const remote = this.config().remotes.find(r => r.id === remoteId);
      if (!remote) throw new Error('No such remote');
      if (!remote.undoable) throw new Error('There is no sync to undo.');
      const runDir = path.join(this.user.root, 'backups', 'sync', remote.undoable);
      if (!fs.existsSync(runDir)) throw new Error('The files of that sync are no longer kept (after 30 days they are deleted).');
      if (fs.existsSync(path.join(runDir, 'undone'))) throw new Error('That sync was undone already.');
      const { changes, run } = await undoRun(this.user.root, remote.undoable);
      const result: RunResult = { time: Date.now(), ok: true, undo: true, received: 0, sent: 0, deletedHere: changes.filter(c => c.type === 'delete').length, deletedThere: 0, conflicts: 0, skipped: 0, run };
      result.received = changes.length - result.deletedHere;
      await this.updateConfig(c => {
        const r = c.remotes.find(x => x.id === remoteId);
        if (!r) return;
        r.last = result;
        delete r.undoable;
      });
      if (changes.length) await notifyChanges(this.user, changes);
      // the restored files are the newest now: they go to the other side with the next sync
      this.touched();
      return result;
    });
  }
}

/**
 * After a sync changed files here: the server's own copy of the settings is read again (the other caches are
 * keyed by file time and size and see the new files themselves), and the user's open pages are told, with the
 * events they take another page's writes with (live.ts: `settings`, `write`) and `sync` for the rest (new and
 * deleted cards, chats, groups: src/web/st/sync-live.ts).
 */
export async function notifyChanges(user: UserContext, changes: LocalChange[]): Promise<void> {
  if (changes.some(c => c.path === 'settings.json')) {
    const before = user.settings.data as unknown as Record<string, unknown>;
    const old = new Map(Object.entries(before).map(([k, v]) => [k, JSON.stringify(v)]));
    await user.loadSettings();
    const now = user.settings.data as unknown as Record<string, unknown>;
    const keys = [...new Set([...old.keys(), ...Object.keys(now)])].filter(k => old.get(k) !== JSON.stringify(now[k]));
    if (keys.length) user.live.publish('settings', { keys });
  }
  for (const c of changes) {
    const type = c.type === 'delete' ? 'delete' : 'save';
    let m: RegExpExecArray | null;
    if ((m = /^worlds\/([^/]+)\.json$/.exec(c.path))) user.live.publish('write', { type, kind: 'world', name: m[1] });
    else if ((m = /^OpenAI Settings\/([^/]+)\.json$/.exec(c.path))) user.live.publish('write', { type, kind: 'preset', name: m[1] });
    else if ((m = /^characters\/([^/]+\.png)$/i.exec(c.path)) && c.type === 'save') user.live.publish('write', { type: 'save', kind: 'character', name: m[1] });
  }
  const LIMIT = 500;
  user.live.publish('sync', { changes: changes.slice(0, LIMIT), ...(changes.length > LIMIT ? { truncated: true } : {}) });
}


/**
 * Open the contexts of the users whose automatic sync is on (index.ts, at start): the timers are the contexts',
 * and a user who does not come back would otherwise never be synced.
 */
export async function startSyncForUsers(handles: () => Promise<string[]>, open: (handle: string) => Promise<UserContext>, dataDir: string): Promise<void> {
  for (const handle of await handles().catch(() => [] as string[])) {
    const config = new SyncStore(path.join(dataDir, handle)).config();
    if (config.options.auto && config.remotes.length) await open(handle).catch(err => console.warn(`[sync] ${handle}:`, (err as Error).message));
  }
}
