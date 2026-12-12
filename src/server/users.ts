/**
 * SillyTavern's user accounts (ST's src/users.js and the account parts of its endpoints): the user records in
 * `<data>/_storage` (node-persist, as ST keeps them), their passwords (scrypt with a salt), the default user,
 * handles made from names, the users' pictures, and the session cookie that says who is signed in.
 *
 * A record is ST's: `{ handle, name, created, password, salt, enabled, admin }`, under the key `user:<handle>`,
 * its picture (a data URL) under `avatar:<handle>`. A handle is the name of the user's folder in the data
 * folder (user-context.ts), so it can't be one of the names myTavern's own data uses there.
 *
 * The session is ST's cookie-session one, kept in the cookie: `{ handle, version, touch }`, signed with the
 * secret in `<data>/cookie-secret.txt`. `version` is made from the handle, password hash and salt, so changing
 * the password ends every other session of the user.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import storage from 'node-persist';
import ipMatching from 'ip-matching';
import mime from 'mime-types';
import sanitize from 'sanitize-filename';
import { deburr } from 'lodash-es';
import writeFileAtomic from 'write-file-atomic';
import { DEFAULT_USER } from './plugins';
import { DEFAULT_USER_HANDLE, OLD_USER_ITEMS } from './user-migration';

export const KEY_PREFIX = 'user:';
const AVATAR_PREFIX = 'avatar:';
/** what a user without a picture of its own shows (myTavern's default persona picture) */
export const PUBLIC_USER_AVATAR = '/img/user-default.png';
const COOKIE_SECRET_PATH = 'cookie-secret.txt';

/** ST's User record, and what myTavern keeps beside ST's fields. */
export interface User {
  handle: string;
  name: string;
  created: number;
  /** scrypt hash of the password, base64; '' when the user has none */
  password: string;
  salt: string;
  enabled: boolean;
  admin: boolean;
  /** the user's own storage quota in MB (quota.ts); 0 no limit; missing: the default for users who are not admins */
  quotaMb?: number;
  /** the GitHub and Discord accounts that sign the user in (oauth.ts) */
  oauth?: Partial<Record<OAuthProvider, OAuthLink>>;
  /**
   * made by a sign-in with GitHub or Discord, and without a password since: such an account is entered through its
   * provider only, never as a passwordless one (the login page, /api/users/login, the auto-login). Setting a
   * password ends it.
   */
  providerOnly?: boolean;
}

export type OAuthProvider = 'github' | 'discord';
export const OAUTH_PROVIDERS: readonly OAuthProvider[] = ['github', 'discord'];
/** A provider's account linked to a user: its id there, and its name there when it was linked. */
export interface OAuthLink { id: string; name: string; linked: number }

/** Whether nobody may enter the account without a password (or its provider): ST's passwordless users may be. */
export const isProtected = (user: Pick<User, 'password' | 'providerOnly'>): boolean => !!user.password || !!user.providerOnly;

/** What a request's code sees of its user (UserContext.profile): the record without the password and salt. */
export type UserProfile = {
  handle: string;
  name: string;
  created: number;
  enabled: boolean;
  admin: boolean;
};

export const profileOf = (user: User): UserProfile => ({ handle: user.handle, name: user.name, created: user.created, enabled: user.enabled, admin: user.admin });

/** A handle: letters, digits and dashes, as slugify makes them (and `_`, as ST's folders may have). */
export const HANDLE = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * Names in the data folder that are myTavern's own (shared caches, extensions, plugins, the headless browser's
 * profile) or that an earlier version kept there, which the start-up move (user-migration.ts) would carry into
 * the default user's folder: no user may have one as its handle.
 */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  '_cache', '_storage', '_extensions', '_uploads', 'plugins', 'browser', 'library', 'workspace',
  ...OLD_USER_ITEMS.filter(item => !item.includes('.')),
]);

export const toKey = (handle: string) => `${KEY_PREFIX}${handle}`;
export const toAvatarKey = (handle: string) => `${AVATAR_PREFIX}${handle}`;

/** ST's getPasswordSalt: 16 random bytes, base64. */
export function getPasswordSalt(): string {
  return crypto.randomBytes(16).toString('base64');
}

/** ST's getPasswordHash: scrypt of the normalized password, 64 bytes, base64. */
export function getPasswordHash(password: string, salt: string): string {
  return crypto.scryptSync(String(password ?? '').normalize(), salt, 64).toString('base64');
}

/** Whether `password` is the user's: any is, when the user has none (ST's checks). */
export function passwordMatches(user: Pick<User, 'password' | 'salt'>, password: unknown): boolean {
  if (!user.password) return true;
  const given = Buffer.from(getPasswordHash(String(password ?? ''), user.salt));
  const kept = Buffer.from(user.password);
  return given.length === kept.length && crypto.timingSafeEqual(given, kept);
}

/** ST's getAccountVersion: what a session keeps of the user, which a new password changes. */
export function getAccountVersion(user: Pick<User, 'handle' | 'password' | 'salt'>): string {
  return crypto.createHash('shake256', { outputLength: 8 }).update(JSON.stringify([user.handle, user.password, user.salt])).digest('hex');
}

/** ST's slugify (users-admin.js): lower case, diacritics off, anything else a dash, no dashes at the ends. */
export function slugify(text: unknown): string {
  return deburr(String(text ?? '').toLowerCase().trim()).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** A user's record as ST's /api/users/create makes it. */
export function newUser(handle: string, name: string, password: string, admin: boolean): User {
  const salt = getPasswordSalt();
  return { handle, name: name || 'Anonymous', created: Date.now(), password: password ? getPasswordHash(password, salt) : '', salt, admin, enabled: true };
}

// ---- the sign-in settings an admin edits (the admin panel's "Sign-in & limits") --------------------------

export interface ProviderSettings {
  enabled: boolean;
  clientId: string;
  /** never sent back to the page once saved (signInSettingsView) */
  clientSecret: string;
  /** a sign-in by an account linked to nobody makes a new user; off: only linked accounts sign in */
  createAccounts: boolean;
}
export interface DiscordSettings extends ProviderSettings {
  /** a Discord user must be in one of these servers (none: any Discord user) */
  allowedGuildIds: string[];
  /** and, when any are listed, hold one of these roles in that server */
  requiredRoleIds: string[];
}
/**
 * Kept with the user records (`<data>/_storage`), not in config.json: the admin of a hosted instance has the admin
 * panel, not the server's files. Read on each use.
 */
export interface SignInSettings {
  /** the login page offers "Create account" */
  allowRegistration: boolean;
  /** accounts one address may create in an hour (0: no limit) */
  registrationsPerHour: number;
  /** the shortest password registration takes (accounts an admin makes may have any) */
  minPasswordLength: number;
  /** the storage quota of users who are not admins and have none of their own, in MB (0: no limit) */
  defaultQuotaMb: number;
  github: ProviderSettings;
  discord: DiscordSettings;
}

export const DEFAULT_SIGN_IN_SETTINGS: SignInSettings = {
  allowRegistration: false,
  registrationsPerHour: 3,
  minPasswordLength: 8,
  defaultQuotaMb: 0,
  github: { enabled: false, clientId: '', clientSecret: '', createAccounts: false },
  discord: { enabled: false, clientId: '', clientSecret: '', createAccounts: false, allowedGuildIds: [], requiredRoleIds: [] },
};

const SIGN_IN_SETTINGS_KEY = 'settings:sign-in';

const count = (value: unknown, fallback: number, max = 1_000_000): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.floor(n))) : fallback;
};
/** Discord ids (snowflakes): digits only, from a list or text with commas, spaces or new lines. */
const ids = (value: unknown): string[] => [...new Set((Array.isArray(value) ? value.map(String) : String(value ?? '').split(/[\s,]+/)).map(s => s.trim()).filter(s => /^\d{1,30}$/.test(s)))];

/** Settings as kept: `raw` over the defaults, every field of its type. */
export function normalizeSignInSettings(raw: unknown): SignInSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const d = DEFAULT_SIGN_IN_SETTINGS;
  const provider = (p: Record<string, any> | undefined, base: ProviderSettings): ProviderSettings => ({
    enabled: typeof p?.enabled === 'boolean' ? p.enabled : base.enabled,
    clientId: typeof p?.clientId === 'string' ? p.clientId.trim() : base.clientId,
    clientSecret: typeof p?.clientSecret === 'string' ? p.clientSecret.trim() : base.clientSecret,
    createAccounts: typeof p?.createAccounts === 'boolean' ? p.createAccounts : base.createAccounts,
  });
  return {
    allowRegistration: typeof r.allowRegistration === 'boolean' ? r.allowRegistration : d.allowRegistration,
    registrationsPerHour: count(r.registrationsPerHour, d.registrationsPerHour),
    minPasswordLength: Math.max(1, count(r.minPasswordLength, d.minPasswordLength, 1024)),
    defaultQuotaMb: count(r.defaultQuotaMb, d.defaultQuotaMb),
    github: provider(r.github, d.github),
    discord: { ...provider(r.discord, d.discord), allowedGuildIds: r.discord?.allowedGuildIds !== undefined ? ids(r.discord.allowedGuildIds) : [], requiredRoleIds: r.discord?.requiredRoleIds !== undefined ? ids(r.discord.requiredRoleIds) : [] },
  };
}

/** What the admin panel is sent: the settings without the client secrets, and whether each is set. */
export function signInSettingsView(s: SignInSettings) {
  const hide = <T extends ProviderSettings>({ clientSecret, ...rest }: T) => ({ ...rest, hasClientSecret: !!clientSecret });
  return { ...s, github: hide(s.github), discord: hide(s.discord) };
}

/**
 * The settings an admin saved over `current`: a client secret that is missing or empty stays as it was (the page
 * never has it), `null` removes it.
 */
export function mergeSignInSettings(current: SignInSettings, change: unknown): SignInSettings {
  const c = (change && typeof change === 'object' ? change : {}) as Record<string, any>;
  const secret = (p: OAuthProvider) => {
    const given = c[p]?.clientSecret;
    return given === null ? '' : typeof given === 'string' && given.trim() ? given.trim() : current[p].clientSecret;
  };
  const next = normalizeSignInSettings({ ...current, ...c, github: { ...current.github, ...c.github }, discord: { ...current.discord, ...c.discord } });
  next.github.clientSecret = secret('github');
  next.discord.clientSecret = secret('discord');
  return next;
}

/** The users' records, in `<dataDir>/_storage` as ST keeps them. */
export class UserStore {
  private storage: ReturnType<typeof storage.create>;

  constructor(readonly dataDir: string) {
    this.storage = storage.create({ dir: path.join(dataDir, '_storage'), ttl: false, expiredInterval: 0 } as storage.InitOptions);
  }

  /** ST's initUserStorage: open the storage, and give it the default user when it has no users. */
  async init(): Promise<void> {
    await this.storage.init();
    if (!(await this.handles()).length) await this.storage.setItem(toKey(DEFAULT_USER_HANDLE), { ...DEFAULT_USER });
  }

  /** ST's getAllUserHandles. */
  async handles(): Promise<string[]> {
    const keys = await this.storage.keys();
    return keys.filter(key => key.startsWith(KEY_PREFIX)).map(key => key.slice(KEY_PREFIX.length));
  }

  async get(handle: string): Promise<User | undefined> {
    if (typeof handle !== 'string' || !handle) return undefined;
    const user = await this.storage.getItem(toKey(handle));
    return user && typeof user === 'object' ? user as User : undefined;
  }

  async set(user: User): Promise<void> {
    await this.storage.setItem(toKey(user.handle), user);
  }

  async remove(handle: string): Promise<void> {
    await this.storage.removeItem(toKey(handle));
    await this.storage.removeItem(toAvatarKey(handle));
  }

  /** Every user record (ST's storage.values with the user key prefix). */
  async all(): Promise<User[]> {
    const data = await (this.storage as unknown as { data(): Promise<Array<{ key: string; value: unknown }>> }).data();
    return data.filter(d => d.key.startsWith(KEY_PREFIX) && d.value && typeof d.value === 'object').map(d => d.value as User);
  }

  async setAvatar(handle: string, avatar: string): Promise<void> {
    await this.storage.setItem(toAvatarKey(handle), avatar);
  }

  /** The sign-in settings (read on each use: an admin's change counts from the next request). */
  async signInSettings(): Promise<SignInSettings> {
    return normalizeSignInSettings(await this.storage.getItem(SIGN_IN_SETTINGS_KEY));
  }

  async setSignInSettings(settings: SignInSettings): Promise<void> {
    await this.storage.setItem(SIGN_IN_SETTINGS_KEY, normalizeSignInSettings(settings));
  }

  /** The user a provider's account is linked to. */
  async byProvider(provider: OAuthProvider, id: string): Promise<User | undefined> {
    return (await this.all()).find(u => u.oauth?.[provider]?.id === id);
  }

  /**
   * ST's getUserAvatar: the picture the user set, else its default persona's picture as a data URL, else the
   * default picture.
   */
  async avatar(handle: string): Promise<string> {
    try {
      const own = await this.storage.getItem(toAvatarKey(handle));
      if (typeof own === 'string' && own) return own;
      const root = path.join(this.dataDir, handle);
      const settingsFile = path.join(root, 'settings.json');
      const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
      // myTavern's settings.json keeps ST's power_user as powerUser, and user_avatar as personaAvatar
      const file = settings?.powerUser?.default_persona || settings?.personaAvatar;
      if (!file || typeof file !== 'string') return PUBLIC_USER_AVATAR;
      const picture = path.join(root, 'User Avatars', sanitize(file));
      if (!fs.existsSync(picture)) return PUBLIC_USER_AVATAR;
      return `data:${mime.lookup(picture) || 'application/octet-stream'};base64,${fs.readFileSync(picture, 'base64')}`;
    } catch {
      return PUBLIC_USER_AVATAR;
    }
  }
}

/**
 * Why a new user can't have `handle`, or null when it can: the folder `data/<handle>` must be free, as a handle
 * names the folder (a folder that is there and belongs to no user is someone's data, or the server's).
 */
export function handleUnavailable(dataDir: string, handle: string): string | null {
  if (RESERVED_HANDLES.has(handle)) return `"${handle}" is the name of one of myTavern's own folders in the data folder: choose another handle`;
  if (fs.existsSync(path.join(dataDir, handle))) return `The data folder already has a folder named "${handle}" that belongs to no user: choose another handle, or move that folder away first`;
  return null;
}

/**
 * A handle no user has and that /api/users/create would take, made from `text` (a provider's user name) by the
 * slug rule, with -2, -3, … after it when taken; `fallback` when the name has no letters the rule keeps.
 */
export async function freeHandle(store: UserStore, dataDir: string, text: string, fallback: string): Promise<string> {
  const base = slugify(text) || slugify(fallback) || 'user';
  const handles = new Set(await store.handles());
  for (let n = 1; ; n++) {
    const handle = n === 1 ? base : `${base}-${n}`;
    if (!handles.has(handle) && !handleUnavailable(dataDir, handle)) return handle;
  }
}

// ---- the session cookie -------------------------------------------------------------------------------

/** ST's getCookieSecret: the secret in `<data>/cookie-secret.txt`, made (64 random bytes, base64) when missing. */
export function getCookieSecret(dataDir: string): string {
  const file = path.join(dataDir, COOKIE_SECRET_PATH);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return fs.readFileSync(file, 'utf8');
  console.warn('Cookie secret is missing from data root. Generating a new one...');
  const secret = crypto.randomBytes(64).toString('base64');
  writeFileAtomic.sync(file, secret, { encoding: 'utf8' });
  return secret;
}

/** ST's getCookieSessionName: `session-` and a hash of this computer's name. */
export function getCookieSessionName(): string {
  const suffix = crypto.createHash('sha256').update(os.hostname() || 'localhost').digest('hex').slice(0, 8);
  return `session-${suffix}`;
}

/**
 * ST's getSessionCookieAge, from sessionTimeout (seconds): positive is that long, negative "no expiry" (400 days,
 * the longest a browser keeps a cookie), 0 a cookie that goes with the browser session (undefined).
 */
export function getSessionCookieAge(sessionTimeout: number): number | undefined {
  if (sessionTimeout > 0) return sessionTimeout * 1000;
  if (sessionTimeout < 0) return 400 * 24 * 60 * 60 * 1000;
  return undefined;
}

/** What the session cookie holds (ST's request.session). */
export interface Session {
  handle?: string | null;
  version?: string | null;
  touch?: number;
  /**
   * which sign-in this is (myTavern's): the version is the same for all of a user's sessions, so a new password
   * tells the session that set it from the others by this
   */
  sid?: string;
}

/** A new session's id (Session.sid). */
export const newSessionId = (): string => crypto.randomBytes(12).toString('base64url');

const sign = (value: string, secret: string) => crypto.createHmac('sha256', secret).update(value).digest('base64url');

/**
 * The cookie's value for `session`: the session as base64url JSON, and its signature. `expires` (ms) is kept in
 * the signed part when the cookie has an age: the server refuses it after then, as the browser drops it.
 */
export function encodeSession(session: Session, secret: string, expires?: number): string {
  const body = Buffer.from(JSON.stringify(expires ? { ...session, exp: expires } : session)).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

/** The session in a cookie's value; null when there is none, it is not signed with `secret`, or it has expired. */
export function decodeSession(value: string | undefined, secret: string, now = Date.now()): Session | null {
  if (!value) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(body, secret));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let parsed: (Session & { exp?: unknown }) | null;
  try { parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (typeof parsed.exp === 'number' && parsed.exp < now) return null;
  const { exp: _exp, ...session } = parsed;
  return session;
}

// ---- who is asking ------------------------------------------------------------------------------------

/** ST's getIpFromRequest: the socket's address, an IPv4 address mapped into IPv6 as plain IPv4. */
export function normalizeIp(address: string | undefined): string {
  if (!address) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped ? mapped[1] : address;
}

/** Whether the address is this computer's own (127.0.0.0/8, ::1). */
export function isLoopback(ip: string): boolean {
  return ip === '::1' || /^127\.\d+\.\d+\.\d+$/.test(ip);
}

/**
 * ST's getRealOrForwardedIp with its default forwardedHeaders (X-Real-IP, then X-Forwarded-For's first address;
 * not CF-Connecting-IP).
 */
export function forwardedIp(header: (name: string) => string | undefined): string | undefined {
  const real = header('x-real-ip');
  if (real) return real;
  const forwarded = header('x-forwarded-for');
  return forwarded ? forwarded.split(',')[0].trim() : undefined;
}

/** ST's getIpAddress: the key rate limits count by. */
export function rateLimitKey(socketIp: string, header: (name: string) => string | undefined, preferRealIpHeader: boolean): string {
  const forwarded = preferRealIpHeader ? forwardedIp(header) : undefined;
  return forwarded ? `${socketIp} (forwarded: ${forwarded})` : socketIp;
}

/** ST's filterValidIpPatterns: the trusted proxy entries ip-matching reads (with a warning for the others). */
export function validIpPatterns(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  return entries.map(String).filter(entry => {
    if (entry === '*') return true;
    try {
      ipMatching.getMatch(entry);
      return true;
    } catch (err) {
      console.warn(`Warning: Ignoring invalid sso.trustedProxies entry ${entry} - ${(err as Error).message}`);
      return false;
    }
  });
}

/** ST's isRequestFromTrustedProxy: whether SSO headers from `ip` are believed. */
export function isTrustedProxy(ip: string, trusted: string[]): boolean {
  if (trusted.length === 1 && trusted[0] === '*') return true;
  if (!ip || ip === 'unknown') return false;
  for (const entry of trusted) {
    try {
      if (ipMatching.matches(ip, ipMatching.getMatch(entry))) return true;
    } catch { /* not a valid entry */ }
  }
  return false;
}

/** The handle and password of an `Authorization: Basic …` header (ST splits at the first colon). */
export function basicCredentials(header: string | undefined): { username: string; password: string } | null {
  if (!header) return null;
  const [scheme, credentials] = header.split(' ');
  if (scheme !== 'Basic' || !credentials) return null;
  const [username, ...rest] = Buffer.from(credentials, 'base64').toString('utf8').split(':');
  return { username, password: rest.join(':') };
}

// ---- the start-up check ---------------------------------------------------------------------------------

export interface SecurityCheck {
  /** why the server must not start (empty: it may) */
  errors: string[];
  warnings: string[];
}

/**
 * ST's verifySecuritySettings, for a server that other computers can reach (`listen`): without the site password
 * (`basicAuth`) it needs accounts, and then every enabled admin needs a password; an enabled user without one is
 * a warning. With the site password, the users without passwords are only a warning.
 */
export function verifySecuritySettings(o: { listen: boolean; host: string; basicAuth: boolean; accounts: boolean; perUserBasicAuth: boolean; users: User[] }): SecurityCheck {
  const errors: string[] = [], warnings: string[] = [];
  if (o.basicAuth && o.perUserBasicAuth && !o.accounts) warnings.push('Per-user basic authentication is enabled, but user accounts are disabled. This configuration may be insecure.');
  if (!o.listen) return { errors, warnings };
  if (!o.accounts) {
    if (!o.basicAuth) errors.push(`myTavern is set to listen on "${o.host}", which lets other devices reach myTavern, but no password is set.
Add "auth": { "username": "...", "password": "..." } to config.json (in a container: set MYTAVERN_PASSWORD), turn on user accounts ("enableUserAccounts": true), or set "host" back to "127.0.0.1".`);
    return { errors, warnings };
  }
  // an account a provider made is entered through the provider only
  const unprotected = o.users.filter(u => u.enabled && !isProtected(u));
  const admins = unprotected.filter(u => u.admin);
  const others = unprotected.filter(u => !u.admin);
  const recover = (handle: string) => `npm run recover -- ${handle} <password>`;
  if (admins.length && !o.basicAuth) {
    errors.push(`myTavern is set to listen on "${o.host}" with user accounts, but these admins have no password: ${admins.map(u => u.handle).join(', ')}.
Anyone who reaches myTavern could sign in as them. Set a password for each with ${recover(admins[0].handle)} (with myTavern stopped), or set "host" back to "127.0.0.1".`);
  } else if (admins.length) {
    warnings.push(`These admins have no password: ${admins.map(u => u.handle).join(', ')}. Set one with ${recover(admins[0].handle)}.`);
  }
  if (others.length) warnings.push(`These users have no password: ${others.map(u => u.handle).join(', ')}. Set one in the admin panel, or with ${recover(others[0].handle)}.`);
  return { errors, warnings };
}
