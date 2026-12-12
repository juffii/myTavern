/**
 * What the sync keeps in a user's folder, under `sync/` (a folder no sync ever sends and an import never
 * replaces):
 *
 * - `config.json`: this device's id and name, the three options, the remotes this user syncs with (another
 *   myTavern or a bucket, without their secrets) and the devices paired to sync with this one.
 * - `secrets.json`: the keys: a remote myTavern's key, a bucket's secret access key and passphrase. Never sent
 *   to a page, and left out of the backup download (accounts.ts BACKUP_SECRETS). It is a file of its own rather
 *   than the user's secrets.json because that file can itself be synced, and a conflict over it would lose a key.
 * - `state/<remote>.json`: the base of a remote: the files both sides had at the end of the last sync.
 * - `hashes.json`: the content hashes of the folder's files, by path, with the time and size they were read
 *   at, so a run hashes only what changed since.
 * - `tmp/`: files on their way in (an upload, an import).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import writeFileAtomic from 'write-file-atomic';
import type { BaseEntry } from './merge';
import type { SyncOptions } from './paths';

export interface RunResult {
  /** when the run ended (ms) */
  time: number;
  ok: boolean;
  /** why it failed or stopped */
  error?: string;
  /** files brought here, sent there */
  received: number;
  sent: number;
  /** files deleted here, there */
  deletedHere: number;
  deletedThere: number;
  /** files changed on both sides whose other version was kept (a forked chat, the older version of a file) */
  conflicts: number;
  /** paths left for the next run (a reply being written, a file that changed while the run read it) */
  skipped: number;
  /** the run's folder under backups/sync, when it changed files here (what "undo" restores) */
  run?: string;
  /** an undo, not a sync */
  undo?: boolean;
}

interface RemoteBase {
  id: string;
  name: string;
  created: number;
  last?: RunResult;
  /** the latest run that changed files here and was not undone */
  undoable?: string;
}

/** Another myTavern this user syncs with (this side calls it). */
export interface MyTavernRemote extends RemoteBase {
  kind: 'mytavern';
  url: string;
  /** the id the other side gave this pairing */
  peer: string;
  /** the other side's device */
  device: { id: string; name: string };
}

/** A bucket this user syncs with. */
export interface S3Remote extends RemoteBase {
  kind: 's3';
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  accessKeyId: string;
}

export type Remote = MyTavernRemote | S3Remote;

/** A device paired to sync with this one (it calls this side, with a key whose hash is kept here). */
export interface Peer {
  id: string;
  name: string;
  device: string;
  /** SHA-256 of the key's secret part, hex */
  keyHash: string;
  created: number;
  last?: { time: number; received: number; sent: number; deleted: number };
}

export interface SyncConfig {
  device: { id: string; name: string };
  options: SyncOptions & { auto: boolean };
  remotes: Remote[];
  peers: Peer[];
}

export interface RemoteSecrets {
  /** a remote myTavern's key */
  key?: string;
  secretAccessKey?: string;
  passphrase?: string;
}

export interface RemoteState {
  base: Record<string, BaseEntry>;
  /** when this device last swept the bucket's unused objects */
  lastSweep?: number;
}

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};

/** The sync files of one user's folder. */
export class SyncStore {
  readonly dir: string;

  constructor(readonly root: string) {
    this.dir = path.join(root, 'sync');
  }

  get tmpDir(): string { return path.join(this.dir, 'tmp'); }

  private async write(file: string, value: unknown): Promise<void> {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, JSON.stringify(value, null, 2));
  }

  config(): SyncConfig {
    const saved = readJson<Partial<SyncConfig>>(path.join(this.dir, 'config.json'), {});
    return {
      device: saved.device?.id ? saved.device : { id: crypto.randomUUID(), name: os.hostname() || 'myTavern' },
      options: { auto: saved.options?.auto !== false, secrets: saved.options?.secrets === true, extensions: saved.options?.extensions === true },
      remotes: Array.isArray(saved.remotes) ? saved.remotes : [],
      peers: Array.isArray(saved.peers) ? saved.peers : [],
    };
  }

  async saveConfig(config: SyncConfig): Promise<void> {
    await this.write(path.join(this.dir, 'config.json'), config);
  }

  /** Change the config under one read and write (callers are serialized by the manager). */
  async updateConfig(change: (config: SyncConfig) => void): Promise<SyncConfig> {
    const config = this.config();
    change(config);
    await this.saveConfig(config);
    return config;
  }

  secrets(id: string): RemoteSecrets {
    return readJson<Record<string, RemoteSecrets>>(path.join(this.dir, 'secrets.json'), {})[id] ?? {};
  }

  async setSecrets(id: string, value: RemoteSecrets | null): Promise<void> {
    const file = path.join(this.dir, 'secrets.json');
    const all = readJson<Record<string, RemoteSecrets>>(file, {});
    if (value) all[id] = value;
    else delete all[id];
    await this.write(file, all);
  }

  state(id: string): RemoteState {
    const state = readJson<Partial<RemoteState>>(this.stateFile(id), {});
    return { base: state.base && typeof state.base === 'object' ? state.base : {}, ...(state.lastSweep ? { lastSweep: state.lastSweep } : {}) };
  }

  async saveState(id: string, state: RemoteState): Promise<void> {
    await this.write(this.stateFile(id), state);
  }

  async removeState(id: string): Promise<void> {
    await fsp.rm(this.stateFile(id), { force: true });
  }

  private stateFile(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error('bad remote id');
    return path.join(this.dir, 'state', `${id}.json`);
  }

  /** The hash cache: path → [mtimeMs, size, hash]. */
  hashes(): Map<string, [number, number, string]> {
    const saved = readJson<Record<string, [number, number, string]>>(path.join(this.dir, 'hashes.json'), {});
    return new Map(Object.entries(saved).filter(([, v]) => Array.isArray(v) && v.length === 3));
  }

  async saveHashes(hashes: Map<string, [number, number, string]>): Promise<void> {
    await this.write(path.join(this.dir, 'hashes.json'), Object.fromEntries(hashes));
  }
}
