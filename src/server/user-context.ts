/**
 * Everything the server keeps for one user, in one object: the user's folder (`data/<handle>`, a SillyTavern
 * user directory) and what the server reads and writes there — the library, settings and keys, usage ledger,
 * generation log, the pages' sync events, background replies and tasks, previews, vector indexes, sprites —
 * and what it holds in memory for that user (the cache rules compiled from its settings, which world books
 * have folders). `openUser` opens a user's context once; the first opening installs what a new user gets
 * (ST's default preset, ComfyUI workflows, the built-in characters).
 *
 * Each request runs as one user (`runAs`, by a middleware in index.ts), and the code it runs finds that
 * user with `currentUser()`. Work a request starts keeps the user after the response has gone: promises,
 * timers and async generators carry it along (AsyncLocalStorage), and the long-lived pieces (a background
 * reply, a shell task) hold their own context's objects. Code outside any request (startup, global timers)
 * gets the default user while there are no accounts; with accounts on, `currentUser()` refuses there.
 *
 * With accounts (users.ts) a context's profile is its user record's (index.ts sets it at every request), and a
 * user that is deleted, reset or disabled has its context closed (`closeUser`): its timers stop, its pages'
 * streams end, its running replies and tasks are stopped. Each context has a random token, made when it opens
 * and never written anywhere, by which the server's own clients (the headless browser's pages, commands it
 * runs for the user) are that user without a session (index.ts says which requests take it).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ServerConfig } from './config';
import { Library } from './library';
import { SettingsStore } from './settings';
import { STSecrets } from './st-secrets';
import { UsageLedger } from './usage';
import { GenerationLog } from './log';
import { Live } from './live';
import { Generations } from './generations';
import { Tasks, taskNotice } from './shell';
import { Previews } from './preview';
import type { HeadlessBrowser } from './browser';
import { VectorIndexes } from './vectors';
import { SpriteStore } from './sprites';
import { DEFAULT_USER, userDirectories, type STRequestUser, type UserDirectories } from './plugins';
import { builtinDir, installBuiltins, trustBuiltins, type InstalledBuiltin } from './builtin';
import { stDefaultPreset } from './st';
import { compileCacheRules, type UserCacheRules } from '../core/context/cache-rules';
import { DEFAULT_USER_HANDLE } from './user-migration';
import { SyncManager } from './sync/manager';
import type { UserProfile } from './users';

export { DEFAULT_USER_HANDLE };

export interface UserDeps {
  config: ServerConfig;
  /** the server's headless browser, which every user's screenshots share */
  browser: HeadlessBrowser;
  /** where the built-in bundles are (dist/builtin) */
  builtins?: string;
  /** accounts are on: code outside a request has no user (currentUser throws) */
  accounts?: boolean;
}

/** A handle is a folder name in the data folder: letters, digits, `-` and `_`, as ST's handles. */
const HANDLE = /^[a-z0-9][a-z0-9_-]*$/;

export class UserContext {
  readonly root: string;
  /** ST's request.user.directories: the user's folder as an ST user directory */
  readonly directories: UserDirectories;
  /** ST's request.user.profile: with accounts, the user's record without its password (index.ts keeps it current) */
  profile: STRequestUser['profile'] & Partial<UserProfile>;
  /** the server's own clients' credential for this user (never written to disk; index.ts) */
  readonly token = crypto.randomBytes(32).toString('base64url');
  readonly library: Library;
  readonly settings: SettingsStore;
  readonly stSecrets: STSecrets;
  readonly usageLedger: UsageLedger;
  /** null when config.json turns the generation log off */
  readonly genLog: GenerationLog | null;
  /** this user's pages: what one changes, the others hear of */
  readonly live = new Live();
  readonly generations: Generations;
  readonly tasks: Tasks;
  readonly previews: Previews;
  readonly vectors: VectorIndexes;
  readonly sprites: SpriteStore;
  /** which world books have folders (index.ts /api/world-folders), by book name */
  readonly worldFolders = new Map<string, { stamp: string; folders: boolean }>();
  /** the prompt-cache rules of this user's settings, compiled */
  cacheRules: UserCacheRules = compileCacheRules([]);
  /** the built-in cards the opening installed or updated */
  builtins: InstalledBuiltin[] = [];
  /** backup sync with other devices and buckets: its remotes, runs and timers (sync/manager.ts) */
  readonly sync: SyncManager;

  constructor(readonly handle: string, dataDir: string, private deps: UserDeps) {
    const { config } = deps;
    this.root = path.join(dataDir, handle);
    this.directories = userDirectories(this.root);
    const { password: _password, salt: _salt, ...profile } = DEFAULT_USER;
    this.profile = handle === DEFAULT_USER_HANDLE ? { ...profile } : { ...profile, handle, name: handle, admin: false };
    // SillyTavern's characters, world books and presets show through, read-only, as before users: the machine
    // owner's folder, which only the default user sees
    const stDataDir = handle === DEFAULT_USER_HANDLE ? config.stDataDir : '';
    this.library = new Library(this.root, this.backupsDir, stDataDir);
    this.settings = new SettingsStore(this.root);
    this.stSecrets = new STSecrets(this.settings, config);
    this.usageLedger = new UsageLedger(path.join(this.root, 'usage'));
    this.genLog = config.logGenerations === 'off' ? null : new GenerationLog(config.logGenerations, this.genLogDir);
    this.generations = new Generations(path.join(this.root, 'generations'), {
      publish: (event, job) => this.live.publish('generation', { id: job.id, chat: job.chat, state: event }),
      live: page => this.live.has(page),
    });
    this.live.onLeave = page => this.generations.pageLeft(page);
    // when a background task ends, the chat is sent its notice through the pages that have it open (st/tasks.ts)
    this.tasks = new Tasks(task => {
      const notice = taskNotice(task);
      this.live.publish('task', { ...task, ...(notice ? { notice } : {}) });
    });
    this.previews = new Previews(deps.browser, this.root, this.token);
    this.vectors = new VectorIndexes(path.join(this.root, 'vectors'));
    this.sprites = new SpriteStore(this.library.dir('characters'), stDataDir ? this.library.source.dir('characters') : undefined);
    this.sync = new SyncManager(this);
  }

  get backupsDir(): string { return path.join(this.root, 'backups'); }
  get chatBackupDir(): string { return path.join(this.backupsDir, 'chats'); }
  get extensionsDir(): string { return path.join(this.root, 'extensions'); }
  get genLogDir(): string { return path.join(this.root, 'logs', 'generations'); }
  get startupModulesFile(): string { return path.join(this.root, 'startup-modules.json'); }

  /** ST's request.user */
  get stUser(): STRequestUser { return { profile: this.profile, directories: this.directories }; }

  /** Compile the cache rules of the settings again (after they changed). */
  updateCacheRules(): void {
    this.cacheRules = compileCacheRules(this.settings.data.cacheRules);
  }

  /** Read the user's settings and give a new user what ST's first start gives (once per server start). */
  async open(): Promise<void> {
    // a library without presets (a new user without SillyTavern) gets ST's default one, as ST's first start does
    if (!(await this.library.listPresets()).length) await this.library.savePreset('Default', stDefaultPreset());
    this.builtins = await installBuiltins(this.library, this.root, this.deps.builtins ?? builtinDir);
    await this.loadSettings();
    // ST gives a new user its ComfyUI workflows
    const workflows = this.directories.comfyWorkflows;
    if (!fs.existsSync(workflows)) {
      fs.mkdirSync(workflows, { recursive: true });
      const defaults = path.resolve('src/server/st/workflows');
      for (const file of fs.existsSync(defaults) ? fs.readdirSync(defaults) : []) fs.copyFileSync(path.join(defaults, file), path.join(workflows, file));
    }
    fs.mkdirSync(this.extensionsDir, { recursive: true });
    this.generations.load();
    this.sync.start();
  }

  /** The user's settings from its settings.json (defaults when there is none), the built-ins trusted. */
  async loadSettings(): Promise<void> {
    await this.settings.load(this.library.source);
    const trusted = trustBuiltins(this.settings.data, this.builtins);
    if (trusted) this.settings.update(trusted);
    this.updateCacheRules();
  }

  /**
   * Stop what runs for the user (closeUser): its pages' streams end, its replies and background tasks stop, its
   * screenshot pages close, the generation log is written out. Requests still running keep this object; the
   * user's next request opens a new one.
   */
  async close(): Promise<void> {
    this.live.end();
    this.tasks.close();
    await Promise.all([this.generations.close(), this.previews.shots.closeAll(), this.genLog?.flush(), this.sync.close()]);
  }
}

// ---- the users the server has open, and the user of the request -------------------------------------------

let deps: UserDeps | null = null;
let dataDir = '';
const opening = new Map<string, Promise<UserContext>>();
const opened = new Map<string, UserContext>();
/** users whose folder is being replaced (a backup import): their opening waits for it (holdUser) */
const held = new Map<string, Promise<void>>();
const requestStore = new AsyncLocalStorage<UserContext>();

/** Set what user contexts are made with (index.ts, once, before the first openUser). */
export function initUsers(d: UserDeps): void {
  deps = d;
  dataDir = d.config.dataDir;
}

/** The context of a user (its folder `data/<handle>`), opened once and kept. */
export function openUser(handle: string = DEFAULT_USER_HANDLE): Promise<UserContext> {
  if (!deps) throw new Error('initUsers has not been called');
  if (!HANDLE.test(handle)) return Promise.reject(new Error(`Invalid user handle: ${handle}`));
  const hold = held.get(handle);
  if (hold) return hold.then(() => openUser(handle));
  let context = opening.get(handle);
  if (!context) {
    const user = new UserContext(handle, dataDir, deps);
    context = user.open().then(() => { opened.set(handle, user); return user; });
    // a failed opening is tried again by the next request rather than kept
    context.catch(() => opening.delete(handle));
    opening.set(handle, context);
  }
  return context;
}

/** The users opened since the server started (what global timers go over). */
export function openedUsers(): UserContext[] {
  return [...opened.values()];
}

/** The open context of `handle`, if it is open. */
export function openedUser(handle: string): UserContext | undefined {
  return opened.get(handle);
}

/**
 * Close the context of `handle` (deleted, reset, disabled): what runs for it stops, and it is forgotten, so its
 * next opening starts from its folder again.
 */
export async function closeUser(handle: string): Promise<void> {
  const context = opening.get(handle);
  opening.delete(handle);
  opened.delete(handle);
  const user = await context?.catch(() => null);
  await user?.close();
}

/**
 * Close the context of `handle` and keep it closed while `work` changes its folder (a backup import): an opening
 * meanwhile (the user's requests, its pages' sync streams reconnecting) waits until `work` is done, then opens the
 * folder as `work` left it.
 */
export async function holdUser<T>(handle: string, work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  held.set(handle, hold);
  try {
    await closeUser(handle);
    return await work();
  } finally {
    held.delete(handle);
    release();
  }
}

/** The open user whose token `token` is (the server's own clients' requests: index.ts). */
export function userByToken(token: string | undefined): UserContext | undefined {
  if (!token) return undefined;
  const given = Buffer.from(token);
  for (const user of opened.values()) {
    const own = Buffer.from(user.token);
    if (own.length === given.length && crypto.timingSafeEqual(own, given)) return user;
  }
  return undefined;
}

/** Run `fn` as `user`: currentUser() in it, and in all it starts, is that user. */
export function runAs<T>(user: UserContext, fn: () => T): T {
  return requestStore.run(user, fn);
}

/** The user of the request the running code serves, if it serves one (no fallback to the default user). */
export function requestUser(): UserContext | undefined {
  return requestStore.getStore();
}

/**
 * The user the running code works for: the request's. Outside any request (startup, a global timer) it is the
 * default user while there are no accounts; with accounts that is an error, as such code must say which user.
 */
export function currentUser(): UserContext {
  const user = requestStore.getStore();
  if (user) return user;
  if (deps?.accounts) throw new Error('No user: this code runs outside a request and must name the user it works for');
  const fallback = opened.get(DEFAULT_USER_HANDLE);
  if (!fallback) throw new Error('The default user is not open yet');
  return fallback;
}

/**
 * An object that stands for `pick(currentUser())`: each property is read from, and each method called on, the
 * object of the user whose request it is. It lets code written for one library, one settings store, … serve
 * every user without passing the user along. Hand the real object (`currentUser().library`), not this, to
 * anything that runs after the request's own code, such as a stream the response pulls.
 */
export function forward<T extends object>(pick: (user: UserContext) => T): T {
  return new Proxy({} as T, {
    get(_, key) {
      const target = pick(currentUser());
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(_, key, value) { return Reflect.set(pick(currentUser()), key, value); },
    has(_, key) { return key in pick(currentUser()); },
    getPrototypeOf() { return Object.getPrototypeOf(pick(currentUser())); },
  });
}
