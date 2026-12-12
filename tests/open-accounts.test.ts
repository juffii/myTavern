import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  DEFAULT_SIGN_IN_SETTINGS, UserStore, encodeSession, freeHandle, getPasswordHash, getPasswordSalt, mergeSignInSettings, newUser, normalizeSignInSettings,
  signInSettingsView, verifySecuritySettings, type User,
} from '../src/server/users';
import { registerPublicAccountRoutes, sessionMiddleware, userMiddleware, type AccountsDeps } from '../src/server/accounts';
import { decodeState, encodeState, providerScopes, type OAuthState } from '../src/server/oauth';
import { StorageMeter } from '../src/server/quota';
import type { ServerConfig } from '../src/server/config';
import type { UserContext } from '../src/server/user-context';

const config = {
  dataDir: '', enableUserAccounts: true, enableDiscreetLogin: false, sessionTimeout: -1, perUserBasicAuth: false,
  sso: { autheliaAuth: false, authentikAuth: false, trustedProxies: ['::1', '127.0.0.1'] },
  rateLimiting: { preferRealIpHeader: false, basicAuthMaxAttempts: 5, accountsLoginMaxAttempts: 50, accountsRecoverMaxAttempts: 5, accountsResetMaxAttempts: 5 },
  backups: { allowFullDataBackup: true },
} as unknown as ServerConfig;

/** A server of the public account routes over a fresh data folder. */
async function server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-open-'));
  const store = new UserStore(dir);
  await store.init();
  const opened: string[] = [];
  const deps: AccountsDeps = {
    config: { ...config, dataDir: dir }, store, secret: 'unit',
    openUser: async handle => { opened.push(handle); fs.mkdirSync(path.join(dir, handle), { recursive: true }); return { handle, profile: { handle, name: handle } } as UserContext; },
    closeUser: async () => {}, openedUser: () => undefined, userByToken: () => undefined, resetUser: async () => {},
    loginPage: () => null, publicFile: () => false, meter: new StorageMeter(dir),
  };
  const app = new Hono();
  app.use('*', sessionMiddleware(deps));
  app.use('*', userMiddleware(deps));
  registerPublicAccountRoutes(app, deps);
  app.get('/whoami', c => c.json({ user: c.get('user')?.handle ?? null }));
  const env = (ip: string) => ({ incoming: { socket: { remoteAddress: ip } } });
  const post = (url: string, body: unknown, ip = '10.1.0.1') => app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env(ip));
  const get = (url: string, ip = '10.1.0.1') => app.request(url, {}, env(ip));
  return { dir, store, deps, app, post, get, opened };
}

describe('the sign-in settings', () => {
  it('default to everything off, with ST-like limits', () => {
    expect(normalizeSignInSettings(undefined)).toEqual(DEFAULT_SIGN_IN_SETTINGS);
    expect(DEFAULT_SIGN_IN_SETTINGS).toMatchObject({ allowRegistration: false, registrationsPerHour: 3, minPasswordLength: 8, defaultQuotaMb: 0 });
  });

  it('never hand a client secret back, keep it when the page sends none, and remove it on null', () => {
    let s = mergeSignInSettings(DEFAULT_SIGN_IN_SETTINGS, { github: { enabled: true, clientId: ' id ', clientSecret: 'secret-1' }, discord: { allowedGuildIds: '123, 456\n789 x', requiredRoleIds: ['42'] } });
    expect(s.github).toEqual({ enabled: true, clientId: 'id', clientSecret: 'secret-1', createAccounts: false });
    expect(s.discord.allowedGuildIds).toEqual(['123', '456', '789']);
    const view = signInSettingsView(s);
    expect(JSON.stringify(view)).not.toContain('secret-1');
    expect(view.github.hasClientSecret).toBe(true);
    expect(view.discord.hasClientSecret).toBe(false);
    s = mergeSignInSettings(s, { github: { clientId: 'id2', clientSecret: '' }, minPasswordLength: '12', defaultQuotaMb: -5 });
    expect(s.github.clientSecret).toBe('secret-1');
    expect(s.github.clientId).toBe('id2');
    expect(s.minPasswordLength).toBe(12);
    expect(s.defaultQuotaMb).toBe(0);
    expect(mergeSignInSettings(s, { github: { clientSecret: null } }).github.clientSecret).toBe('');
  });

  it('ask Discord only for what the checks need', () => {
    expect(providerScopes('github', DEFAULT_SIGN_IN_SETTINGS)).toBe('');
    expect(providerScopes('discord', DEFAULT_SIGN_IN_SETTINGS)).toBe('identify');
    expect(providerScopes('discord', { ...DEFAULT_SIGN_IN_SETTINGS, discord: { ...DEFAULT_SIGN_IN_SETTINGS.discord, allowedGuildIds: ['1'] } })).toBe('identify guilds.members.read');
  });
});

describe('registration', () => {
  let s: Awaited<ReturnType<typeof server>>;
  beforeEach(async () => { s = await server(); });

  it('is closed by default, and says so on the login page', async () => {
    const res = await s.post('/api/users/register', { name: 'Zoe', handle: 'zoe', password: 'long-enough' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Registration is closed' });
    expect(await (await s.get('/api/users/sign-in-options')).json()).toEqual({ registration: false, minPasswordLength: 8, providers: [] });
    expect((await s.post('/api/users/register-slugify', { text: 'Zoe' })).status).toBe(403);
  });

  it('when open: makes an enabled user who is not an admin, with a password of the minimum length, and signs it in', async () => {
    await s.store.setSignInSettings({ ...DEFAULT_SIGN_IN_SETTINGS, allowRegistration: true, minPasswordLength: 10 });
    expect(await (await s.post('/api/users/register-slugify', { text: 'Zoë Smith' })).text()).toBe('zoe-smith');
    let res = await s.post('/api/users/register', { name: 'Zoë', handle: 'Zoë Smith', password: 'too-short' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'The password must be at least 10 characters long' });
    expect((await s.post('/api/users/register', { name: 'Zoë', handle: 'zoe', password: '' })).status).toBe(400);
    res = await s.post('/api/users/register', { name: 'Zoë', handle: 'Zoë Smith', password: 'long-enough' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ handle: 'zoe-smith' });
    const user = (await s.store.get('zoe-smith'))!;
    expect(user).toMatchObject({ name: 'Zoë', enabled: true, admin: false });
    expect(user.quotaMb).toBeUndefined();
    expect(user.password).toBe(getPasswordHash('long-enough', user.salt));
    expect(s.opened).toContain('zoe-smith');
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    expect(await (await s.app.request('/whoami', { headers: { Cookie: cookie } }, { incoming: { socket: { remoteAddress: '10.1.0.1' } } })).json()).toEqual({ user: 'zoe-smith' });
  });

  it('refuses the handles the admin create route refuses', async () => {
    await s.store.setSignInSettings({ ...DEFAULT_SIGN_IN_SETTINGS, allowRegistration: true, registrationsPerHour: 0 });
    const register = (handle: string) => s.post('/api/users/register', { name: 'X', handle, password: 'long-enough' });
    expect((await register('!!!')).status).toBe(400);
    expect(await (await register('default-user')).json()).toEqual({ error: 'User already exists' });
    expect((await register('plugins')).status).toBe(409);
    fs.mkdirSync(path.join(s.dir, 'stray'));
    expect(await (await register('stray')).json()).toMatchObject({ error: expect.stringMatching(/belongs to no user/) });
    expect((await s.post('/api/users/register', { handle: 'nameless', password: 'long-enough' })).status).toBe(400);
  });

  it('lets one address make registrationsPerHour accounts, counting only the ones made', async () => {
    await s.store.setSignInSettings({ ...DEFAULT_SIGN_IN_SETTINGS, allowRegistration: true, registrationsPerHour: 2 });
    const register = (handle: string, ip = '10.2.0.1') => s.post('/api/users/register', { name: handle, handle, password: 'long-enough' }, ip);
    expect((await register('!!!')).status).toBe(400);
    expect((await register('one')).status).toBe(200);
    expect((await register('two')).status).toBe(200);
    const limited = await register('three');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'Too many accounts were created from this address. Try again later.' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await register('three', '10.2.0.2')).status).toBe(200);
  });
});

describe('accounts a provider made have no password, and that opens nothing', () => {
  const providerUser = (handle: string): User => ({ ...newUser(handle, handle, '', false), providerOnly: true, oauth: { github: { id: '77', name: handle, linked: 1 } } });

  it('are listed as protected, refused by the login route, and never auto-logged in as the only user', async () => {
    const s = await server();
    // the provider's account as the only user: no auto-login (the login page's 404 here, not a redirect into the app)
    await s.store.remove('default-user');
    await s.store.set(providerUser('octo'));
    expect((await s.get('/login')).status).toBe(404);
    expect(await (await s.post('/api/users/list', {})).json()).toEqual([expect.objectContaining({ handle: 'octo', password: true })]);
    for (const password of ['', 'anything', undefined]) {
      const res = await s.post('/api/users/login', { handle: 'octo', password });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'Incorrect credentials' });
    }
    // an ordinary passwordless only user still is, as in ST
    await s.store.remove('octo');
    await s.store.set(newUser('open', 'Open', '', false));
    expect((await s.get('/login')).status).toBe(302);
  });

  it('do not count as passwordless at the start-up check, and a password makes them ordinary', async () => {
    const admin = { ...providerUser('boss'), admin: true };
    expect(verifySecuritySettings({ listen: true, host: '0.0.0.0', basicAuth: false, accounts: true, perUserBasicAuth: false, users: [admin] }).errors).toEqual([]);
    const s = await server();
    const salt = getPasswordSalt();
    const user = { ...providerUser('octo'), salt, password: getPasswordHash('now-a-password', salt) };
    delete (user as Partial<User>).providerOnly;
    await s.store.set(user);
    expect((await s.post('/api/users/login', { handle: 'octo', password: 'now-a-password' })).status).toBe(200);
    expect((await s.store.get('octo'))!.oauth?.github?.id).toBe('77');
  });

  it('get free handles from the provider\'s name', async () => {
    const s = await server();
    await s.store.set(newUser('octo-cat', 'x', '', false));
    expect(await freeHandle(s.store, s.dir, 'Octo Cat', 'github-1')).toBe('octo-cat-2');
    expect(await freeHandle(s.store, s.dir, '日本語', 'github-1')).toBe('github-1');
    expect(await freeHandle(s.store, s.dir, 'plugins', 'github-1')).toBe('plugins-2');
  });
});

describe('the OAuth state cookie', () => {
  const state: OAuthState = { n: 'nonce-1', p: 'github', i: 'signin', r: 'http://localhost/api/users/oauth/callback/github' };

  it('reads back what it wrote, for ten minutes', () => {
    const value = encodeState(state, 'secret', 1000);
    expect(decodeState(value, 'secret', 1000)).toEqual(state);
    expect(decodeState(value, 'secret', 1000 + 10 * 60_000 + 1)).toBeNull();
  });

  it('refuses a tampered cookie, another secret, a session cookie, and a link without its user', () => {
    const value = encodeState(state, 'secret');
    const [, sig] = value.split('.');
    const forged = Buffer.from(JSON.stringify({ ...state, p: 'discord' })).toString('base64url');
    expect(decodeState(`${forged}.${sig}`, 'secret')).toBeNull();
    expect(decodeState(value, 'other')).toBeNull();
    expect(decodeState(undefined, 'secret')).toBeNull();
    // a session cookie signed with the same secret is not a state, nor a state a session
    expect(decodeState(encodeSession({ ...state } as never, 'secret'), 'secret')).toBeNull();
    expect(decodeState(encodeState({ ...state, i: 'link' }, 'secret'), 'secret')).toBeNull();
    expect(decodeState(encodeState({ ...state, i: 'link', h: 'anna' }, 'secret'), 'secret')).toMatchObject({ h: 'anna' });
  });
});
