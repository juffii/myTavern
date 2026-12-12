import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  UserStore, decodeSession, encodeSession, getAccountVersion, getCookieSecret, getPasswordHash, getPasswordSalt, getSessionCookieAge,
  handleUnavailable, isTrustedProxy, newUser, normalizeIp, passwordMatches, profileOf, rateLimitKey, slugify, validIpPatterns,
  verifySecuritySettings, type User,
} from '../src/server/users';
import { registerPublicAccountRoutes, sessionMiddleware, tokenAllowed, userMiddleware, type AccountsDeps } from '../src/server/accounts';
import type { ServerConfig } from '../src/server/config';
import type { UserContext } from '../src/server/user-context';
import { StorageMeter } from '../src/server/quota';

let data: string;
let store: UserStore;

beforeAll(async () => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-accounts-'));
  store = new UserStore(data);
  await store.init();
});
afterAll(() => fs.rmSync(data, { recursive: true, force: true }));

describe('passwords', () => {
  it('hashes as ST does: scrypt of the normalized password, 64 bytes base64, a 16-byte salt', () => {
    const salt = getPasswordSalt();
    expect(Buffer.from(salt, 'base64')).toHaveLength(16);
    const hash = getPasswordHash('pässword', salt);
    expect(hash).toBe(crypto.scryptSync('pässword'.normalize(), salt, 64).toString('base64'));
    // the same password in another Unicode form is the same password
    expect(getPasswordHash('pässword', salt)).toBe(hash);
    expect(Buffer.from(hash, 'base64')).toHaveLength(64);
  });

  it('stores an empty password as empty, which any password matches', () => {
    const open = newUser('anna', 'Anna', '', false);
    expect(open.password).toBe('');
    expect(passwordMatches(open, 'whatever')).toBe(true);
    const locked = newUser('bob', 'Bob', 'secret', true);
    expect(locked.password).toBe(getPasswordHash('secret', locked.salt));
    expect(passwordMatches(locked, 'secret')).toBe(true);
    expect(passwordMatches(locked, 'Secret')).toBe(false);
    expect(passwordMatches(locked, undefined)).toBe(false);
  });

  it('changes the account version with the password, as ST\'s shake256', () => {
    const user = newUser('carol', 'Carol', 'one', false);
    const before = getAccountVersion(user);
    expect(before).toBe(crypto.createHash('shake256', { outputLength: 8 }).update(JSON.stringify([user.handle, user.password, user.salt])).digest('hex'));
    user.salt = getPasswordSalt();
    user.password = getPasswordHash('two', user.salt);
    expect(getAccountVersion(user)).not.toBe(before);
  });
});

describe('handles', () => {
  it('slugifies as ST\'s users-admin.js', () => {
    expect(slugify('  Héllo Wörld!  ')).toBe('hello-world');
    expect(slugify('Ünïcode -- Name__2')).toBe('unicode-name-2');
    expect(slugify('---')).toBe('');
    expect(slugify('日本語')).toBe('');
    expect(slugify(undefined)).toBe('');
  });

  it('refuses the names of myTavern\'s own folders and folders that belong to no user', () => {
    for (const name of ['_cache', '_storage', '_extensions', 'plugins', 'browser', 'library', 'workspace', 'extensions', 'backups', 'scratch']) {
      expect(handleUnavailable(data, name)).toMatch(/myTavern's own folders/);
    }
    fs.mkdirSync(path.join(data, 'leftover'));
    expect(handleUnavailable(data, 'leftover')).toMatch(/belongs to no user/);
    expect(handleUnavailable(data, 'fresh')).toBeNull();
  });
});

describe('the user store', () => {
  it('starts with ST\'s default user: admin, enabled, no password', async () => {
    expect(await store.handles()).toEqual(['default-user']);
    const user = (await store.get('default-user'))!;
    expect(user).toMatchObject({ handle: 'default-user', name: 'User', admin: true, enabled: true, password: '', salt: '' });
    // ST's key layout: one file per key in _storage
    expect(fs.readdirSync(path.join(data, '_storage')).length).toBe(1);
  });

  it('keeps records and pictures under ST\'s keys, and a profile never carries the password', async () => {
    const user = newUser('dave', 'Dave', 'pw', false);
    await store.set(user);
    await store.setAvatar('dave', 'data:image/png;base64,AAAA');
    expect(await store.get('dave')).toEqual(user);
    expect((await store.all()).map(u => u.handle).sort()).toEqual(['dave', 'default-user']);
    expect(await store.avatar('dave')).toBe('data:image/png;base64,AAAA');
    expect(await store.avatar('default-user')).toBe('/img/user-default.png');
    expect(profileOf(user)).toEqual({ handle: 'dave', name: 'Dave', created: user.created, enabled: true, admin: false });
    await store.remove('dave');
    expect(await store.get('dave')).toBeUndefined();
    expect(await store.avatar('dave')).toBe('/img/user-default.png');
  });

  it('a second store over the same folder does not add another default user', async () => {
    const again = new UserStore(data);
    await again.init();
    expect(await again.handles()).toEqual(['default-user']);
  });
});

describe('the session cookie', () => {
  const secret = 'test-secret';

  it('reads back what it wrote', () => {
    const value = encodeSession({ handle: 'anna', version: 'v1', touch: 5 }, secret);
    expect(decodeSession(value, secret)).toEqual({ handle: 'anna', version: 'v1', touch: 5 });
  });

  it('refuses a tampered cookie and one signed with another secret', () => {
    const value = encodeSession({ handle: 'anna', version: 'v1' }, secret);
    const [body, sig] = value.split('.');
    const forged = Buffer.from(JSON.stringify({ handle: 'default-user', version: 'v1' })).toString('base64url');
    expect(decodeSession(`${forged}.${sig}`, secret)).toBeNull();
    expect(decodeSession(`${body}.${sig.slice(0, -2)}xx`, secret)).toBeNull();
    expect(decodeSession(value, 'other-secret')).toBeNull();
    expect(decodeSession('garbage', secret)).toBeNull();
    expect(decodeSession(undefined, secret)).toBeNull();
  });

  it('refuses an expired cookie', () => {
    const value = encodeSession({ handle: 'anna' }, secret, 1000);
    expect(decodeSession(value, secret, 999)).toEqual({ handle: 'anna' });
    expect(decodeSession(value, secret, 1001)).toBeNull();
  });

  it('takes its age from sessionTimeout as ST does', () => {
    expect(getSessionCookieAge(60)).toBe(60_000);
    expect(getSessionCookieAge(-1)).toBe(400 * 24 * 60 * 60 * 1000);
    expect(getSessionCookieAge(0)).toBeUndefined();
  });

  it('makes the cookie secret once, in cookie-secret.txt', () => {
    const first = getCookieSecret(data);
    expect(Buffer.from(first, 'base64')).toHaveLength(64);
    expect(fs.readFileSync(path.join(data, 'cookie-secret.txt'), 'utf8')).toBe(first);
    expect(getCookieSecret(data)).toBe(first);
  });
});

describe('who is asking', () => {
  it('normalizes IPv4 mapped into IPv6 and keys rate limits as ST does', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp(undefined)).toBe('unknown');
    const header = (n: string) => ({ 'x-forwarded-for': '9.9.9.9, 10.0.0.1' } as Record<string, string>)[n];
    expect(rateLimitKey('1.2.3.4', header, false)).toBe('1.2.3.4');
    expect(rateLimitKey('1.2.3.4', header, true)).toBe('1.2.3.4 (forwarded: 9.9.9.9)');
  });

  it('believes SSO headers only from trusted proxies', () => {
    const trusted = validIpPatterns(['::1', '127.0.0.1', '10.0.0.0/8', 'not an ip']);
    expect(trusted).toEqual(['::1', '127.0.0.1', '10.0.0.0/8']);
    expect(isTrustedProxy('127.0.0.1', trusted)).toBe(true);
    expect(isTrustedProxy('10.1.2.3', trusted)).toBe(true);
    expect(isTrustedProxy('8.8.8.8', trusted)).toBe(false);
    expect(isTrustedProxy('unknown', trusted)).toBe(false);
    expect(isTrustedProxy('8.8.8.8', ['*'])).toBe(true);
  });

  it('takes an internal token only from this computer, not through a proxy here', () => {
    const none = () => undefined;
    expect(tokenAllowed('127.0.0.1', none)).toBe(true);
    expect(tokenAllowed('::1', none)).toBe(true);
    expect(tokenAllowed('192.168.1.5', none)).toBe(false);
    expect(tokenAllowed('127.0.0.1', n => (n === 'cf-connecting-ip' ? '1.2.3.4' : undefined))).toBe(false);
    expect(tokenAllowed('127.0.0.1', n => (n === 'x-forwarded-for' ? '1.2.3.4' : undefined))).toBe(false);
  });
});

describe('the start-up check', () => {
  const admin = { ...newUser('default-user', 'User', '', true) };
  const plain = { ...newUser('guest', 'Guest', '', false) };
  const base = { host: '0.0.0.0', perUserBasicAuth: false };

  it('lets a loopback server start whatever its users', () => {
    expect(verifySecuritySettings({ ...base, host: '127.0.0.1', listen: false, basicAuth: false, accounts: true, users: [admin] }).errors).toEqual([]);
  });

  it('refuses a reachable server without a password or accounts', () => {
    expect(verifySecuritySettings({ ...base, listen: true, basicAuth: false, accounts: false, users: [] }).errors[0]).toMatch(/no password is set/);
    expect(verifySecuritySettings({ ...base, listen: true, basicAuth: true, accounts: false, users: [] }).errors).toEqual([]);
  });

  it('refuses a reachable server with accounts whose admin has no password, naming it and the fix', () => {
    const check = verifySecuritySettings({ ...base, listen: true, basicAuth: false, accounts: true, users: [admin] });
    expect(check.errors[0]).toMatch(/default-user/);
    expect(check.errors[0]).toMatch(/npm run recover -- default-user <password>/);
  });

  it('only warns of a user without a password, and of admins without one behind the site password', () => {
    const locked: User = { ...admin, ...(() => { const salt = getPasswordSalt(); return { salt, password: getPasswordHash('x', salt) }; })() };
    const check = verifySecuritySettings({ ...base, listen: true, basicAuth: false, accounts: true, users: [locked, plain] });
    expect(check.errors).toEqual([]);
    expect(check.warnings.join('\n')).toMatch(/guest/);
    const behind = verifySecuritySettings({ ...base, listen: true, basicAuth: true, accounts: true, users: [admin] });
    expect(behind.errors).toEqual([]);
    expect(behind.warnings.join('\n')).toMatch(/default-user/);
    // a disabled admin without a password signs nobody in
    expect(verifySecuritySettings({ ...base, listen: true, basicAuth: false, accounts: true, users: [{ ...admin, enabled: false }, locked] }).errors).toEqual([]);
  });
});

describe('login over HTTP (the public routes)', () => {
  const config = {
    dataDir: '', enableUserAccounts: true, enableDiscreetLogin: false, sessionTimeout: -1, perUserBasicAuth: false,
    sso: { autheliaAuth: false, authentikAuth: false, trustedProxies: ['::1', '127.0.0.1'] },
    rateLimiting: { preferRealIpHeader: false, basicAuthMaxAttempts: 5, accountsLoginMaxAttempts: 3, accountsRecoverMaxAttempts: 5, accountsResetMaxAttempts: 5 },
    backups: { allowFullDataBackup: true },
  } as unknown as ServerConfig;
  let app: Hono;
  const env = (ip: string) => ({ incoming: { socket: { remoteAddress: ip } } });
  const login = (handle: string, password: string, ip = '10.0.0.1') => app.request('/api/users/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle, password }) }, env(ip));

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-login-'));
    const users = new UserStore(dir);
    await users.init();
    await users.set(newUser('erin', 'Erin', 'right', false));
    const contexts = new Map<string, UserContext>();
    const deps: AccountsDeps = {
      config: { ...config, dataDir: dir }, store: users, secret: 'unit',
      openUser: async handle => { if (!contexts.has(handle)) contexts.set(handle, { handle, profile: { handle, name: handle } } as UserContext); return contexts.get(handle)!; },
      closeUser: async () => {}, openedUser: () => undefined, userByToken: () => undefined, resetUser: async () => {},
      loginPage: () => null, publicFile: () => false, meter: new StorageMeter(dir),
    };
    app = new Hono();
    app.use('*', sessionMiddleware(deps));
    app.use('*', userMiddleware(deps));
    registerPublicAccountRoutes(app, deps);
    app.get('/whoami', c => c.json({ user: c.get('user')?.handle ?? null }));
  });

  it('answers ST\'s statuses and messages, and sets the session cookie on success', async () => {
    expect(await (await app.request('/api/users/login', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }, env('10.0.0.9'))).json()).toEqual({ error: 'Missing required fields' });
    const wrong = await login('erin', 'wrong', '10.0.0.2');
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toEqual({ error: 'Incorrect credentials' });
    expect((await login('nobody', 'x', '10.0.0.2')).status).toBe(403);
    const right = await login('erin', 'right', '10.0.0.2');
    expect(right.status).toBe(200);
    expect(await right.json()).toEqual({ handle: 'erin' });
    const cookie = right.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^session-[0-9a-f]{8}=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const who = await app.request('/whoami', { headers: { Cookie: cookie.split(';')[0] } }, env('10.0.0.2'));
    expect(await who.json()).toEqual({ user: 'erin' });
  });

  it('limits failed logins per IP (429 with Retry-After), and a right one clears the count', async () => {
    for (let i = 0; i < 3; i++) expect((await login('erin', 'wrong', '10.0.0.3')).status).toBe(403);
    const limited = await login('erin', 'right', '10.0.0.3');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'Too many attempts. Try again later or recover your password.' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // another address is counted on its own
    expect((await login('erin', 'right', '10.0.0.4')).status).toBe(200);
    for (let i = 0; i < 2; i++) await login('erin', 'wrong', '10.0.0.5');
    expect((await login('erin', 'right', '10.0.0.5')).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await login('erin', 'wrong', '10.0.0.5')).status).toBe(403);
  });

  it('ends a session whose account version is old (a new password), with 403', async () => {
    const value = encodeSession({ handle: 'erin', version: 'not-the-version' }, 'unit');
    const res = await app.request('/whoami', { headers: { Cookie: `${(await login('erin', 'right', '10.0.0.6')).headers.get('set-cookie')!.split('=')[0]}=${value}` } }, env('10.0.0.6'));
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toMatch(/Max-Age=0/);
  });

  it('sees no user for a tampered cookie', async () => {
    const good = (await login('erin', 'right', '10.0.0.7')).headers.get('set-cookie')!.split(';')[0];
    const [name, value] = good.split('=');
    const forged = Buffer.from(JSON.stringify({ handle: 'default-user' })).toString('base64url') + value.slice(value.indexOf('.'));
    expect(await (await app.request('/whoami', { headers: { Cookie: `${name}=${forged}` } }, env('10.0.0.7'))).json()).toEqual({ user: null });
  });
});
