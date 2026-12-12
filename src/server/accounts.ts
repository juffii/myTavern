/**
 * SillyTavern's accounts in front of the app (ST's server-main.js order, users.js middleware and its three
 * routers users-public.js, users-private.js and users-admin.js): the session cookie, the user each request is
 * for, the login page and the auto-logins, the wall every other request meets without a user, and the routes
 * under /api/users with ST's shapes, statuses and messages.
 *
 * index.ts puts the pieces in this order: basic auth, the origin check, `sessionMiddleware`, `userMiddleware`,
 * `registerPublicAccountRoutes` (the login page, the routes the login page calls), `loginWall` (from here on
 * every request has a user, and runs as it), then `registerAccountRoutes` with the rest of the app.
 *
 * With accounts off nothing of this asks anything: every request is the default user's, and /api/users answers
 * for it as ST does.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import archiver from 'archiver';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';
import type { ServerConfig } from './config';
import { TOKEN_HEADER } from './browser';
import { runAs, type UserContext } from './user-context';
import { DEFAULT_USER_HANDLE } from './user-migration';
import {
  HANDLE, OAUTH_PROVIDERS, basicCredentials, decodeSession, encodeSession, getAccountVersion, getCookieSessionName, getPasswordHash, getPasswordSalt,
  getSessionCookieAge, handleUnavailable, isLoopback, isProtected, isTrustedProxy, mergeSignInSettings, newSessionId, newUser, normalizeIp, passwordMatches,
  profileOf, rateLimitKey, signInSettingsView, slugify, validIpPatterns, type Session, type User, type UserStore,
} from './users';
import { quotaBytes, type StorageMeter } from './quota';
import { PROVIDER_NAMES, isProvider, providerReady, registerOAuthRoutes } from './oauth';

/** What the accounts work with (index.ts gives it). */
export interface AccountsDeps {
  config: ServerConfig;
  store: UserStore;
  /** the session cookie's secret (users.ts getCookieSecret); '' with accounts off */
  secret: string;
  openUser(handle: string): Promise<UserContext>;
  closeUser(handle: string): Promise<void>;
  /** the context of `handle` if it is open (opening one would give a missing folder a new user's files) */
  openedUser(handle: string): UserContext | undefined;
  userByToken(token: string | undefined): UserContext | undefined;
  /** the user's folder wiped and given what a new user gets, its context opened again (reset-step2) */
  resetUser(handle: string): Promise<void>;
  /** the login page's file, if there is one */
  loginPage(): string | null;
  /** whether a request without a user may have this file: what the login page loads (its script, styles, images) */
  publicFile(urlPath: string): boolean;
  /** each user's measured storage (quota.ts) */
  meter: StorageMeter;
}

declare module 'hono' {
  interface ContextVariableMap {
    /** the request's session (sessionMiddleware); null to end it */
    session: Session | null;
    /** the request's user (userMiddleware); null: nobody signed in */
    user: UserContext | null;
  }
}
type C = Context;

const FORBIDDEN = (c: Context) => c.text('Forbidden', 403);
const INTERNAL_ERROR = (c: Context) => c.text('Internal Server Error', 500);
/** ST's six-digit recovery and reset codes */
const sixDigits = () => Array.from({ length: 6 }, () => crypto.randomInt(0, 10)).join('');

/** ST's Cache: values that last `ttl` ms (the recovery and reset codes, five minutes). */
class Cache {
  private map = new Map<string, { value: string; expiry: number }>();
  constructor(private ttl: number) {}
  get(key: string): string | null {
    const hit = this.map.get(key);
    if (hit && hit.expiry > Date.now()) return hit.value;
    this.map.delete(key);
    return null;
  }
  set(key: string, value: string): void { this.map.set(key, { value, expiry: Date.now() + this.ttl }); }
  remove(key: string): void { this.map.delete(key); }
}

/** ST's limiter for `points` attempts per `duration` seconds; 0 or less: no limit. */
const limiter = (points: number, duration: number) => new RateLimiterMemory({ points: points > 0 ? points : Number.MAX_SAFE_INTEGER, duration });

/** The socket address of a request (ST's getIpFromRequest). */
export const socketIp = (c: Context): string => normalizeIp((c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket?.remoteAddress);

/** Headers a proxy in front adds: a request with any came through one, wherever the socket says it is from. */
const FORWARDING_HEADERS = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'forwarded', 'x-forwarded-host'];

/**
 * Whether a request may use an internal token: it comes from this computer itself (a loopback socket) and not
 * through a proxy running here (a tunnel or reverse proxy forwards others' requests from loopback, and says so
 * in these headers).
 */
export function tokenAllowed(ip: string, header: (name: string) => string | undefined): boolean {
  return isLoopback(ip) && !FORWARDING_HEADERS.some(name => header(name) !== undefined);
}

/** The user an internal token is for, when the request may use one. */
export function tokenUser(deps: Pick<AccountsDeps, 'userByToken'>, ip: string, header: (name: string) => string | undefined): UserContext | undefined {
  const token = header(TOKEN_HEADER);
  return token && tokenAllowed(ip, header) ? deps.userByToken(token) : undefined;
}

/** ST's retryAfter: a 429 says when to try again. */
function tooMany(c: Context, error: RateLimiterRes, message: string): Response {
  c.header('Retry-After', String(Math.ceil((error.msBeforeNext ?? 0) / 1000)));
  return c.json({ error: message }, 429);
}

// ---- the session ------------------------------------------------------------------------------------

/**
 * ST's cookie-session: the session is read from its signed cookie, and written back after the request when the
 * request changed it (logged in, out, touched) or cleared when it was set to null. A cookie with an age is
 * refused after it, as a browser drops it then.
 */
export function sessionMiddleware(deps: AccountsDeps): MiddlewareHandler {
  const name = getCookieSessionName();
  const maxAge = getSessionCookieAge(deps.config.sessionTimeout);
  return async (c, next) => {
    if (!deps.config.enableUserAccounts) {
      // sessions mean nothing without accounts: a session to write to that is never kept
      c.set('session', {});
      return next();
    }
    const raw = getCookie(c, name);
    const read = decodeSession(raw, deps.secret);
    const before = JSON.stringify(read ?? {});
    c.set('session', read ?? {});
    await next();
    const session = c.get('session');
    if (session === null) {
      if (raw !== undefined) deleteCookie(c, name, { path: '/' });
      return;
    }
    if (JSON.stringify(session) === before) return;
    const value = encodeSession(session, deps.secret, maxAge ? Date.now() + maxAge : undefined);
    setCookie(c, name, value, {
      path: '/', httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:',
      ...(maxAge ? { maxAge: Math.floor(maxAge / 1000), expires: new Date(Date.now() + maxAge) } : {}),
    });
  };
}

/** The account version check of ST's setUserDataMiddleware, for a session and the user it names. */
function sessionUser(session: Session, user: User | undefined): 'none' | 'stale' | User {
  if (!user || !user.enabled) return 'none';
  if (Object.hasOwn(session, 'version') && session.version !== getAccountVersion(user)) return 'stale';
  return user;
}

/**
 * ST's setUserDataMiddleware: the user of the request. Without accounts the default user. With accounts the
 * user an internal token names (tokenUser), else the session's, while its record is there, enabled, and of the
 * session's account version: a session from before a password change is ended (403). The context's profile is
 * the record's, read anew for every request, so a change to the record counts from the next request.
 */
export function userMiddleware(deps: AccountsDeps): MiddlewareHandler {
  return async (c, next) => {
    c.set('user', null);
    if (!deps.config.enableUserAccounts) {
      c.set('user', await deps.openUser(DEFAULT_USER_HANDLE));
      return next();
    }
    const header = (n: string) => c.req.header(n);
    const byToken = tokenUser(deps, socketIp(c), header);
    if (byToken) {
      const record = await deps.store.get(byToken.handle);
      if (record?.enabled) {
        byToken.profile = profileOf(record);
        c.set('user', byToken);
      }
      return next();
    }
    const session = c.get('session');
    const handle = session?.handle;
    if (!session || !handle) return next();
    const found = HANDLE.test(handle) ? sessionUser(session, await deps.store.get(handle)) : 'none';
    if (found === 'none') {
      console.error('User not found or disabled:', handle);
      return next();
    }
    if (found === 'stale') {
      console.warn('User data has changed since the session was created. Invalidating session for user:', handle);
      c.set('session', null);
      return FORBIDDEN(c);
    }
    // a session from before account versions gets one
    if (!Object.hasOwn(session, 'version')) session.version = getAccountVersion(found);
    session.sid ??= newSessionId();
    const user = await deps.openUser(handle);
    user.profile = profileOf(found);
    c.set('user', user);
    // the home page's load keeps the session alive
    if (c.req.method === 'GET' && c.req.path === '/') session.touch = Date.now();
    return next();
  };
}

/** ST's tryAutoLogin: with accounts on and nobody signed in, and no `?noauto`: the ways in that ask nothing. */
async function tryAutoLogin(c: C, deps: AccountsDeps, trustedProxies: string[]): Promise<boolean> {
  const session = c.get('session');
  if (!deps.config.enableUserAccounts || c.get('user') || !session) return false;
  // ST reads `noauto` as Express does: any non-empty value
  if (c.req.query('noauto')) return false;
  const signIn = (user: User) => {
    session.handle = user.handle;
    session.version = getAccountVersion(user);
    session.sid = newSessionId();
    return true;
  };
  // the only user, without a password (an account a provider made has none, but is entered through the provider)
  const handles = await deps.store.handles();
  if (handles.length === 1) {
    const user = await deps.store.get(handles[0]);
    if (user && !isProtected(user)) return signIn(user);
  }
  // a trusted proxy's single sign-on header; SSO never makes an account
  for (const [on, header] of [[deps.config.sso.autheliaAuth, 'Remote-User'], [deps.config.sso.authentikAuth, 'X-Authentik-Username']] as const) {
    if (!on) continue;
    const remoteUser = c.req.header(header);
    if (!remoteUser) continue;
    const ip = socketIp(c);
    if (!isTrustedProxy(ip, trustedProxies)) {
      console.warn(`Received ${header} header from untrusted IP ${ip}. Ignoring for auto-login.`);
      continue;
    }
    const handle = handles.find(h => h === remoteUser.toLowerCase());
    const user = handle ? await deps.store.get(handle) : undefined;
    if (user?.enabled) return signIn(user);
  }
  // the basic-auth login, which is a user's own with perUserBasicAuth
  if (deps.config.auth && deps.config.perUserBasicAuth) {
    const credentials = basicCredentials(c.req.header('authorization'));
    const user = credentials && handles.includes(credentials.username) ? await deps.store.get(credentials.username) : undefined;
    if (user?.enabled && user.password && passwordMatches(user, credentials!.password)) return signIn(user);
  }
  return false;
}

/**
 * ST's basicAuthMiddleware (index.ts runs it first when `auth` is set): the site's password, or with
 * perUserBasicAuth and accounts a user's handle and password; failed attempts per IP are limited
 * (basicAuthMaxAttempts a minute). A request with a valid internal token passes: it is the server's own client.
 */
export function basicAuthMiddleware(deps: AccountsDeps): MiddlewareHandler {
  const basicLimiter = limiter(deps.config.rateLimiting.basicAuthMaxAttempts, 60);
  const unauthorized = (c: Context) => c.text('Unauthorized', 401, { 'WWW-Authenticate': 'Basic realm="myTavern", charset="UTF-8"' });
  return async (c, next) => {
    const ip = socketIp(c);
    if (tokenUser(deps, ip, n => c.req.header(n))) return next();
    const key = rateLimitKey(ip, n => c.req.header(n), deps.config.rateLimiting.preferRealIpHeader);
    try {
      const credentials = basicCredentials(c.req.header('authorization'));
      if (!credentials) return unauthorized(c);
      const limit = await basicLimiter.get(key);
      if (limit !== null && limit.consumedPoints > basicLimiter.points) throw limit;
      if (await basicAuthPasses(deps, credentials)) {
        await basicLimiter.delete(key);
        return next();
      }
      await basicLimiter.consume(key);
      return unauthorized(c);
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        console.error('Basic auth failed: Rate limited from', key, c.req.method, c.req.path);
        c.header('Retry-After', String(Math.ceil((error.msBeforeNext ?? 0) / 1000)));
        return c.text('Too Many Requests', 429);
      }
      console.error('Basic auth error:', error);
      return INTERNAL_ERROR(c);
    }
  };
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** Whether basic-auth credentials pass: the site's, or with perUserBasicAuth and accounts an enabled user's with a password. */
export async function basicAuthPasses(deps: Pick<AccountsDeps, 'config' | 'store'>, credentials: { username: string; password: string } | null): Promise<boolean> {
  const auth = deps.config.auth;
  if (!auth || !credentials) return false;
  if (!(deps.config.perUserBasicAuth && deps.config.enableUserAccounts)) return safeEqual(credentials.username, auth.username) && safeEqual(credentials.password, auth.password);
  if (!(await deps.store.handles()).includes(credentials.username)) return false;
  const user = await deps.store.get(credentials.username);
  return !!user?.enabled && !!user.password && passwordMatches(user, credentials.password);
}

/**
 * The user of a request no middleware sees (a port preview's WebSocket upgrade): by its internal token, else by
 * its session cookie, as userMiddleware finds it; the default user without accounts.
 */
export async function rawRequestUser(deps: AccountsDeps, req: IncomingMessage): Promise<UserContext | undefined> {
  const header = (name: string) => { const v = req.headers[name]; return Array.isArray(v) ? v[0] : v; };
  if (!deps.config.enableUserAccounts) return deps.openUser(DEFAULT_USER_HANDLE);
  const byToken = tokenUser(deps, normalizeIp(req.socket.remoteAddress), header);
  if (byToken) return byToken;
  const name = getCookieSessionName();
  const cookie = (header('cookie') ?? '').split(';').map(p => p.trim()).find(p => p.startsWith(`${name}=`));
  const session = decodeSession(cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : undefined, deps.secret);
  const handle = session?.handle;
  if (!session || !handle || !HANDLE.test(handle)) return undefined;
  const found = sessionUser(session, await deps.store.get(handle));
  if (typeof found === 'string') return undefined;
  const user = await deps.openUser(handle);
  user.profile = profileOf(found);
  return user;
}

/** A request body as ST's body parser leaves it: the JSON object, or {} for none. */
const body = async (c: Context): Promise<Record<string, any>> => {
  const value = await c.req.json().catch(() => null);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
};

// ---- before the wall: the login page and the routes it calls ------------------------------------------

/**
 * ST's loginPageMiddleware at /login and its public router at /api/users (list, login, recover-step1,
 * recover-step2). The login page itself is the next step's (public/login.html, or the build's copy): without it
 * /login answers 404 after its redirects.
 */
export function registerPublicAccountRoutes(app: Hono, deps: AccountsDeps): void {
  const { config, store } = deps;
  const trustedProxies = validIpPatterns(config.sso.trustedProxies);
  const loginLimiter = limiter(config.rateLimiting.accountsLoginMaxAttempts, 60);
  const recoverLimiter = limiter(config.rateLimiting.accountsRecoverMaxAttempts, 300);
  const recoveryCodes = new Cache(5 * 60 * 1000);
  // accounts registered per address in the last hour; the limit is the admin's setting, read at each registration
  const registerLimiter = new RateLimiterMemory({ points: Number.MAX_SAFE_INTEGER, duration: 3600 });
  const ipKey = (c: Context) => rateLimitKey(socketIp(c), n => c.req.header(n), config.rateLimiting.preferRealIpHeader);

  app.get('/login', async c => {
    if (!config.enableUserAccounts) {
      console.log('User accounts are disabled. Redirecting to index page.');
      return c.redirect('/');
    }
    try {
      // the query goes on to the app (ST drops it): a link into the app keeps where it pointed
      const query = new URL(c.req.url).search;
      if (await tryAutoLogin(c, deps, trustedProxies)) return c.redirect(`/${query}`);
    } catch (error) {
      console.error('Error during auto-login:', error);
    }
    const page = deps.loginPage();
    if (!page) return c.text('The login page is not installed', 404);
    return c.html(await fsp.readFile(page, 'utf8'), 200, { 'Cache-Control': 'no-cache' });
  });

  app.post('/api/users/list', async c => {
    try {
      if (config.enableDiscreetLogin) return c.body(null, 204);
      const users = (await store.all()).filter(u => u.enabled);
      // an account a provider made is listed as one with a password: picking its tile asks for one, which it has not
      const views = await Promise.all(users.map(async u => ({ handle: u.handle, name: u.name, created: u.created, avatar: await store.avatar(u.handle), password: isProtected(u) })));
      views.sort((x, y) => (x.created ?? 0) - (y.created ?? 0));
      return c.json(views);
    } catch (error) {
      console.error('User list failed:', error);
      return INTERNAL_ERROR(c);
    }
  });

  /**
   * What the login page offers besides the users (myTavern's): "Create account" with its password rule, and the
   * providers that sign in. Fetched with the user list, so it costs the page no round trip.
   */
  app.get('/api/users/sign-in-options', async c => {
    if (!config.enableUserAccounts) return c.json({ registration: false, minPasswordLength: 0, providers: [] });
    const s = await store.signInSettings();
    return c.json({
      registration: s.allowRegistration,
      minPasswordLength: s.minPasswordLength,
      providers: OAUTH_PROVIDERS.filter(p => providerReady(s[p])).map(p => ({ id: p, name: PROVIDER_NAMES[p] })),
    });
  });

  /** The handle the register form shows for a name: the server's slug rule (only while registration is open). */
  app.post('/api/users/register-slugify', async c => {
    if (!config.enableUserAccounts || !(await store.signInSettings()).allowRegistration) return FORBIDDEN(c);
    const b = await body(c);
    return c.body(slugify(b.text), 200, { 'Content-Type': 'text/plain; charset=utf-8' });
  });

  /**
   * Open registration (myTavern's): with allowRegistration on, anyone may make an account for themselves: an
   * enabled user who is not an admin, with the default quota, signed in at once. The handle is refused as the admin
   * create route refuses it; a password of minPasswordLength is required; registrationsPerHour accounts per
   * address and hour.
   */
  app.post('/api/users/register', async c => {
    const b = await body(c);
    try {
      const s = config.enableUserAccounts ? await store.signInSettings() : null;
      if (!s?.allowRegistration) {
        console.warn('Register failed: Registration is closed');
        return c.json({ error: 'Registration is closed' }, 403);
      }
      const key = ipKey(c);
      const made = await registerLimiter.get(key);
      if (s.registrationsPerHour > 0 && made !== null && made.consumedPoints >= s.registrationsPerHour) {
        console.warn('Register failed: Rate limited from', key);
        c.header('Retry-After', String(Math.ceil(made.msBeforeNext / 1000)));
        return c.json({ error: 'Too many accounts were created from this address. Try again later.' }, 429);
      }
      const name = String(b.name ?? '').trim();
      if (!name || !b.handle) {
        console.warn('Register failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      const password = typeof b.password === 'string' ? b.password : '';
      if (password.length < s.minPasswordLength) {
        console.warn('Register failed: Password too short');
        return c.json({ error: `The password must be at least ${s.minPasswordLength} characters long` }, 400);
      }
      const refused = await newHandleRefusal(deps, b.handle);
      if (typeof refused !== 'string') return c.json({ error: refused.error }, refused.status);
      const user = newUser(refused, name, password, false);
      await store.set(user);
      await registerLimiter.penalty(key, 1);
      console.info('Creating data directories for', user.handle, '(registered from', key + ')');
      await deps.openUser(user.handle);
      const session = c.get('session');
      if (session) {
        session.handle = user.handle;
        session.version = getAccountVersion(user);
        session.sid = newSessionId();
      }
      return c.json({ handle: user.handle });
    } catch (error) {
      console.error('Register failed:', error);
      return INTERNAL_ERROR(c);
    }
  });

  registerOAuthRoutes(app, { enabled: config.enableUserAccounts, dataDir: config.dataDir, store, secret: deps.secret, openUser: deps.openUser });

  app.post('/api/users/login', async c => {
    const b = await body(c);
    try {
      if (!b.handle) {
        console.warn('Login failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      await loginLimiter.consume(ipKey(c));
      const user = await store.get(String(b.handle));
      if (!user) {
        console.error('Login failed: User', b.handle, 'not found');
        return c.json({ error: 'Incorrect credentials' }, 403);
      }
      if (!user.enabled) {
        console.warn('Login failed: User', user.handle, 'is disabled');
        return c.json({ error: 'User is disabled' }, 403);
      }
      // an account a provider made has no password, and no password opens it
      if (!user.password && user.providerOnly) {
        console.warn('Login failed:', user.handle, 'signs in with its provider only');
        return c.json({ error: 'Incorrect credentials' }, 403);
      }
      if (!passwordMatches(user, b.password)) {
        console.warn('Login failed: Incorrect password for', user.handle);
        return c.json({ error: 'Incorrect credentials' }, 403);
      }
      const session = c.get('session');
      if (!session) {
        console.error('Session not available');
        return INTERNAL_ERROR(c);
      }
      await loginLimiter.delete(ipKey(c));
      session.handle = user.handle;
      session.version = getAccountVersion(user);
      session.sid = newSessionId();
      console.info('Login successful:', user.handle, 'from', ipKey(c), 'at', new Date().toLocaleString());
      return c.json({ handle: user.handle });
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        console.error('Login failed: Rate limited from', ipKey(c));
        return tooMany(c, error, 'Too many attempts. Try again later or recover your password.');
      }
      console.error('Login failed:', error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/recover-step1', async c => {
    const b = await body(c);
    try {
      if (!b.handle) {
        console.warn('Recover step 1 failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      await recoverLimiter.consume(ipKey(c));
      const user = await store.get(String(b.handle));
      if (!user) {
        console.error('Recover step 1 failed: User', b.handle, 'not found');
        return c.json({ error: 'User not found' }, 404);
      }
      if (!user.enabled) {
        console.error('Recover step 1 failed: User', user.handle, 'is disabled');
        return c.json({ error: 'User is disabled' }, 403);
      }
      const code = sixDigits();
      console.log();
      console.log(`${user.name}, your password recovery code is: ${code}`);
      console.log();
      recoveryCodes.set(user.handle, code);
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        console.error('Recover step 1 failed: Rate limited from', ipKey(c));
        return tooMany(c, error, 'Too many attempts. Try again later or contact your admin.');
      }
      console.error('Recover step 1 failed:', error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/recover-step2', async c => {
    const b = await body(c);
    try {
      if (!b.handle || !b.code) {
        console.warn('Recover step 2 failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      const user = await store.get(String(b.handle));
      const key = ipKey(c);
      const limit = await recoverLimiter.get(key);
      if (limit !== null && limit.consumedPoints > recoverLimiter.points) throw limit;
      if (!user) {
        console.error('Recover step 2 failed: User', b.handle, 'not found');
        return c.json({ error: 'User not found' }, 404);
      }
      if (!user.enabled) {
        console.warn('Recover step 2 failed: User', user.handle, 'is disabled');
        return c.json({ error: 'User is disabled' }, 403);
      }
      if (b.code !== recoveryCodes.get(user.handle)) {
        await recoverLimiter.consume(key);
        console.warn('Recover step 2 failed: Incorrect code');
        return c.json({ error: 'Incorrect code' }, 403);
      }
      setPassword(user, b.newPassword);
      await store.set(user);
      const session = c.get('session');
      if (session && session.handle === user.handle) session.version = getAccountVersion(user);
      endOtherSessions(deps, user, session);
      await recoverLimiter.delete(key);
      recoveryCodes.remove(user.handle);
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        console.error('Recover step 2 failed: Rate limited from', ipKey(c));
        return tooMany(c, error, 'Too many attempts. Try again later or contact your admin.');
      }
      console.error('Recover step 2 failed:', error);
      return INTERNAL_ERROR(c);
    }
  });
}

/**
 * The handle a new user gets from `raw` (the slug rule), or why it can't: ST's create route's checks (no handle,
 * a user's handle), and a folder of the data folder's that is not free (users.ts handleUnavailable).
 */
async function newHandleRefusal(deps: Pick<AccountsDeps, 'config' | 'store'>, raw: unknown): Promise<string | { status: 400 | 409; error: string }> {
  const handle = slugify(raw);
  if (!handle) {
    console.warn('Create user failed: Invalid handle');
    return { status: 400, error: 'Invalid handle' };
  }
  if ((await deps.store.handles()).some(x => x === handle)) {
    console.warn('Create user failed: User with that handle already exists');
    return { status: 409, error: 'User already exists' };
  }
  const taken = handleUnavailable(deps.config.dataDir, handle);
  if (taken) {
    console.warn(`Create user failed: ${taken}`);
    return { status: 409, error: taken };
  }
  return handle;
}

/**
 * ST's password change: a new password with a new salt, or none (both empty). A password makes an account a
 * provider made an ordinary one (it keeps its link); removing it leaves such an account as it was.
 */
function setPassword(user: User, password: unknown): void {
  if (password) {
    user.salt = getPasswordSalt();
    user.password = getPasswordHash(String(password), user.salt);
    delete user.providerOnly;
  } else {
    user.password = '';
    user.salt = '';
  }
}

/**
 * A new password ends the user's other sessions at their next request (their version no longer matches); their
 * pages' sync streams, which make no more requests, are ended now, all but the current session's.
 */
function endOtherSessions(deps: AccountsDeps, user: User, session: Session | null): void {
  const keep = session && session.handle === user.handle && session.sid ? session.sid : '';
  deps.openedUser(user.handle)?.live.end(keep);
}

/** What a request's sync stream is tagged with (Live.stream): its session's id; none for a token's request. */
export const liveTag = (c: Context): string | undefined => (c.req.header(TOKEN_HEADER) ? undefined : (c.get('session') as Session | null)?.sid ?? undefined);

// ---- the wall -------------------------------------------------------------------------------------------

/**
 * ST's requireLoginMiddleware, with what comes before it in ST: with accounts on and nobody signed in, the files
 * the login page loads go through, the home page sends to /login (with its query, as ST), and everything else
 * is 403. A request with a user runs as that user from here on (user-context.ts runAs).
 */
export function loginWall(deps: AccountsDeps): MiddlewareHandler {
  return async (c, next) => {
    const user = c.get('user');
    if (user) return runAs(user, next);
    const method = c.req.method;
    if ((method === 'GET' || method === 'HEAD') && deps.publicFile(c.req.path)) return next();
    if (method === 'GET' && c.req.path === '/') return c.redirect(`/login${new URL(c.req.url).search}`);
    return FORBIDDEN(c);
  };
}

// ---- after the wall: the private and admin routes --------------------------------------------------------

/** The ST timestamp of a backup's name (generateTimestamp): 20240131-235959. */
function timestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/**
 * The files a backup leaves out unless allowKeysExposure: ST's secrets.json and its migration copies, and
 * myTavern's other key files (the keys under ST's names, the copies kept before the key migration, the sync's
 * pairing keys and bucket secrets).
 */
export const BACKUP_SECRETS = ['secrets.json', 'script-secrets.json', 'backups/secrets_migration_*.json', 'backups/before-key-migration/**', 'sync/secrets.json'];

/** ST's createBackupArchive: a zip of the user's folder, streamed as it is made. */
function backupArchive(c: Context, root: string, handle: string, allowKeysExposure: boolean): Response {
  console.info('Backup requested for', handle);
  const archive = archiver('zip');
  archive.on('error', err => {
    console.error('Backup failed', err);
    archive.destroy(err);
  });
  archive.on('end', () => console.info('Archive wrote %d bytes', archive.pointer()));
  archive.glob('**/*', { cwd: root, follow: false, stat: true, dot: true, ignore: allowKeysExposure ? [] : BACKUP_SECRETS } as never);
  void archive.finalize();
  return c.body(Readable.toWeb(archive) as unknown as ReadableStream, 200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${handle}-${timestamp()}.zip"`,
  });
}

/**
 * ST's private router (logout, me, change-avatar, change-password, backup, reset-settings, change-name,
 * reset-step1, reset-step2) and admin router (get, disable, enable, promote, demote, create, delete, slugify).
 * After the wall: each request has its user.
 */
export function registerAccountRoutes(app: Hono, deps: AccountsDeps): void {
  const { config, store } = deps;
  const resetLimiter = limiter(config.rateLimiting.accountsResetMaxAttempts, 300);
  const resetCodes = new Cache(5 * 60 * 1000);
  const ipKey = (c: Context) => rateLimitKey(socketIp(c), n => c.req.header(n), config.rateLimiting.preferRealIpHeader);
  const me = (c: C) => c.get('user')!;
  /** the request's user's own record (with accounts off the default user's, as ST's DEFAULT_USER) */
  const ownRecord = async (c: C): Promise<User | undefined> => store.get(me(c).handle);

  /** ST's requireAdminMiddleware */
  const admin = (route: (c: C) => Promise<Response>) => async (c: C): Promise<Response> => {
    if (!me(c).profile.admin) {
      console.warn('Unauthorized access to admin endpoint:', c.req.path);
      return FORBIDDEN(c);
    }
    return route(c);
  };
  /** a handle the request names: a user of its own, or one an admin manages */
  const mayManage = (c: C, handle: string) => handle === me(c).handle || !!me(c).profile.admin;

  app.post('/api/users/logout', async c => {
    if (!c.get('session')) {
      console.error('Session not available');
      return INTERNAL_ERROR(c);
    }
    c.set('session', null);
    return c.body(null, 204);
  });

  /**
   * With accounts on, also (myTavern's) the user's storage usage and quota in bytes (0: none), and its GitHub and
   * Discord links. `?usage=1` measures the usage when the last measurement is over 5 minutes old (the Account popup);
   * without it the usage is the last known (null: none yet), so the app's own read at startup walks no folder.
   */
  app.get('/api/users/me', async c => {
    try {
      const user = me(c);
      const record = await ownRecord(c);
      let extra = {};
      if (config.enableUserAccounts) {
        const s = await store.signInSettings();
        const quota = quotaBytes(record, s.defaultQuotaMb);
        extra = {
          usage: c.req.query('usage') === '1' ? await deps.meter.usage(user.handle) : deps.meter.known(user.handle),
          quota,
          providerOnly: !!record?.providerOnly,
          oauth: OAUTH_PROVIDERS.map(p => ({ id: p, name: PROVIDER_NAMES[p], enabled: providerReady(s[p]), linked: record?.oauth?.[p]?.name ?? null })),
        };
      }
      return c.json({
        handle: user.handle,
        name: user.profile.name,
        avatar: await store.avatar(user.handle),
        admin: !!user.profile.admin,
        password: !!record?.password,
        created: user.profile.created,
        ...extra,
      });
    } catch (error) {
      console.error(error);
      return INTERNAL_ERROR(c);
    }
  });

  /**
   * Unlink a provider's account from the user's own (linking is the sign-in flow with ?intent=link, oauth.ts). The
   * only way into an account without a password is not taken away: such an account sets a password first.
   */
  app.post('/api/users/oauth/unlink', async c => {
    const b = await body(c);
    try {
      if (!isProvider(b.provider)) return c.json({ error: 'Missing required fields' }, 400);
      const record = await ownRecord(c);
      if (!record?.oauth?.[b.provider]) return c.json({ error: 'Not linked' }, 404);
      const others = Object.keys(record.oauth).filter(p => p !== b.provider);
      if (!record.password && record.providerOnly && !others.length) {
        return c.json({ error: 'Set a password first: this is the only way to sign in to this account' }, 400);
      }
      delete record.oauth[b.provider];
      await store.set(record);
      return c.body(null, 204);
    } catch (error) {
      console.error('Unlink failed:', error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/change-avatar', async c => {
    const b = await body(c);
    try {
      if (!b.handle) {
        console.warn('Change avatar failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      if (!mayManage(c, b.handle)) {
        console.error('Change avatar failed: Unauthorized');
        return c.json({ error: 'Unauthorized' }, 403);
      }
      if (typeof b.avatar !== 'string' || (!b.avatar.startsWith('data:image/') && b.avatar !== '')) {
        console.warn('Change avatar failed: Invalid data URL');
        return c.json({ error: 'Invalid data URL' }, 400);
      }
      if (!(await store.get(String(b.handle)))) {
        console.error('Change avatar failed: User not found');
        return c.json({ error: 'User not found' }, 404);
      }
      await store.setAvatar(String(b.handle), b.avatar);
      return c.body(null, 204);
    } catch (error) {
      console.error(error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/change-password', async c => {
    const b = await body(c);
    try {
      if (!b.handle) {
        console.warn('Change password failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      if (!mayManage(c, b.handle)) {
        console.error('Change password failed: Unauthorized');
        return c.json({ error: 'Unauthorized' }, 403);
      }
      const user = await store.get(String(b.handle));
      if (!user) {
        console.error('Change password failed: User not found');
        return c.json({ error: 'User not found' }, 404);
      }
      if (!user.enabled) {
        console.error('Change password failed: User is disabled');
        return c.json({ error: 'User is disabled' }, 403);
      }
      if (!me(c).profile.admin && !passwordMatches(user, b.oldPassword)) {
        console.error('Change password failed: Incorrect password');
        return c.json({ error: 'Incorrect password' }, 403);
      }
      setPassword(user, b.newPassword);
      await store.set(user);
      // the session that changed it stays valid
      const session = c.get('session');
      if (session && session.handle === user.handle) session.version = getAccountVersion(user);
      endOtherSessions(deps, user, session);
      return c.body(null, 204);
    } catch (error) {
      console.error(error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/backup', async c => {
    const b = await body(c);
    try {
      if (!config.backups.allowFullDataBackup) {
        console.warn('Backup failed: Full data backup is disabled in configuration');
        return c.json({ error: 'Full data backup is disabled' }, 403);
      }
      const handle = b.handle;
      if (!handle) {
        console.warn('Backup failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      if (!mayManage(c, handle)) {
        console.error('Backup failed: Unauthorized');
        return c.json({ error: 'Unauthorized' }, 403);
      }
      const root = path.join(config.dataDir, String(handle));
      if (!HANDLE.test(String(handle)) || !(await store.get(String(handle))) || !fs.existsSync(root)) return c.json({ error: 'User not found' }, 404);
      return backupArchive(c, root, String(handle), !!config.allowKeysExposure);
    } catch (error) {
      console.error('Backup failed', error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/reset-settings', async c => {
    const b = await body(c);
    try {
      const record = await ownRecord(c);
      if (record && !passwordMatches(record, b.password)) {
        console.warn('Reset settings failed: Incorrect password');
        return c.json({ error: 'Incorrect password' }, 403);
      }
      // ST removes settings.json and gives the user the default one: myTavern's defaults are what load() makes
      const user = me(c);
      await fsp.rm(path.join(user.root, 'settings.json'), { force: true });
      await user.loadSettings();
      return c.body(null, 204);
    } catch (error) {
      console.error('Reset settings failed', error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/change-name', async c => {
    const b = await body(c);
    try {
      if (!b.name || !b.handle) {
        console.warn('Change name failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      if (!mayManage(c, b.handle)) {
        console.error('Change name failed: Unauthorized');
        return c.json({ error: 'Unauthorized' }, 403);
      }
      const user = await store.get(String(b.handle));
      if (!user) {
        console.warn('Change name failed: User not found');
        return c.json({ error: 'User not found' }, 404);
      }
      user.name = String(b.name);
      await store.set(user);
      return c.body(null, 204);
    } catch (error) {
      console.error('Change name failed', error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/reset-step1', async c => {
    try {
      const limit = await resetLimiter.get(ipKey(c));
      // a new code may be asked for, unless locked out
      if (limit !== null && limit.consumedPoints > resetLimiter.points) throw limit;
      const code = sixDigits();
      console.log();
      console.log(`${me(c).profile.name}, your account reset code is: ${code}`);
      console.log();
      resetCodes.set(me(c).handle, code);
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        console.error('Reset step 1 failed: Rate limited from', ipKey(c));
        return tooMany(c, error, 'Too many attempts. Try again later or contact your admin.');
      }
      console.error('Reset step 1 failed:', error);
      return INTERNAL_ERROR(c);
    }
  });

  app.post('/api/users/reset-step2', async c => {
    const b = await body(c);
    try {
      if (!b.code) {
        console.warn('Reset step 2 failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      const record = await ownRecord(c);
      if (record && !passwordMatches(record, b.password)) {
        console.warn('Reset step 2 failed: Incorrect password');
        return c.json({ error: 'Incorrect password' }, 400);
      }
      const key = ipKey(c);
      const limit = await resetLimiter.get(key);
      if (limit !== null && limit.consumedPoints > resetLimiter.points) throw limit;
      const handle = me(c).handle;
      const code = resetCodes.get(handle);
      if (!code || code !== b.code) {
        await resetLimiter.consume(key);
        console.warn('Reset step 2 failed: Incorrect code');
        return c.json({ error: 'Incorrect code' }, 400);
      }
      console.info('Resetting account data:', handle);
      await deps.resetUser(handle);
      deps.meter.forget(handle);
      await resetLimiter.delete(key);
      resetCodes.remove(handle);
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        console.error('Reset step 2 failed: Rate limited from', ipKey(c));
        return tooMany(c, error, 'Too many attempts. Try again later or contact your admin.');
      }
      console.error('Reset step 2 failed:', error);
      return INTERNAL_ERROR(c);
    }
  });

  // ---- admins ----

  /**
   * ST's user list, and myTavern's: each user's storage usage (measured at most every 5 minutes) and quota in
   * bytes, its own quota in MB (null: the default), its linked providers, and whether a provider made it.
   */
  app.post('/api/users/get', admin(async c => {
    try {
      const users = await store.all();
      const { defaultQuotaMb } = await store.signInSettings();
      const views = await Promise.all(users.map(async u => ({
        handle: u.handle, name: u.name, avatar: await store.avatar(u.handle), admin: u.admin, enabled: u.enabled, created: u.created, password: !!u.password,
        usage: HANDLE.test(u.handle) ? await deps.meter.usage(u.handle) : 0, quota: quotaBytes(u, defaultQuotaMb), quotaMb: typeof u.quotaMb === 'number' ? u.quotaMb : null,
        providers: OAUTH_PROVIDERS.filter(p => u.oauth?.[p]), providerOnly: !!u.providerOnly,
      })));
      views.sort((x, y) => (x.created ?? 0) - (y.created ?? 0));
      return c.json(views);
    } catch (error) {
      console.error('User list failed:', error);
      return INTERNAL_ERROR(c);
    }
  }));

  // the admin panel's "Sign-in & limits" (users.ts SignInSettings): the client secrets never go back to the page
  app.post('/api/users/admin/get-settings', admin(async c => c.json(signInSettingsView(await store.signInSettings()))));
  app.post('/api/users/admin/save-settings', admin(async c => {
    try {
      const next = mergeSignInSettings(await store.signInSettings(), await body(c));
      await store.setSignInSettings(next);
      return c.json(signInSettingsView(next));
    } catch (error) {
      console.error('Saving the sign-in settings failed:', error);
      return INTERNAL_ERROR(c);
    }
  }));
  /** A user's own quota in MB (0: no limit), or `null` for the default again. */
  app.post('/api/users/admin/set-quota', admin(async c => {
    const b = await body(c);
    try {
      if (!b.handle || b.quotaMb === undefined) return c.json({ error: 'Missing required fields' }, 400);
      const user = await store.get(String(b.handle));
      if (!user) return c.json({ error: 'User not found' }, 404);
      if (b.quotaMb === null || b.quotaMb === '') delete user.quotaMb;
      else {
        const mb = Number(b.quotaMb);
        if (!Number.isFinite(mb) || mb < 0 || mb > 1e7) return c.json({ error: 'Invalid quota' }, 400);
        user.quotaMb = mb;
      }
      await store.set(user);
      return c.body(null, 204);
    } catch (error) {
      console.error('Setting the quota failed:', error);
      return INTERNAL_ERROR(c);
    }
  }));

  /** an admin route that changes one field of a user named in the body */
  const toggle = (verb: string, field: 'enabled' | 'admin', value: boolean, notSelf: string | null, after?: (handle: string) => Promise<void>) => admin(async c => {
    const b = await body(c);
    try {
      if (!b.handle) {
        console.warn(`${verb} user failed: Missing required fields`);
        return c.json({ error: 'Missing required fields' }, 400);
      }
      if (notSelf && b.handle === me(c).handle) {
        console.warn(`${verb} user failed: ${notSelf}`);
        return c.json({ error: notSelf }, 400);
      }
      const user = await store.get(String(b.handle));
      if (!user) {
        console.error(`${verb} user failed: User not found`);
        return c.json({ error: 'User not found' }, 404);
      }
      user[field] = value;
      await store.set(user);
      await after?.(user.handle);
      return c.body(null, 204);
    } catch (error) {
      console.error(`User ${verb.toLowerCase()} failed:`, error);
      return INTERNAL_ERROR(c);
    }
  });
  // a disabled user's pages lose their streams and its replies and tasks stop now, not at its next request
  app.post('/api/users/disable', toggle('Disable', 'enabled', false, 'Cannot disable yourself', handle => deps.closeUser(handle)));
  app.post('/api/users/enable', toggle('Enable', 'enabled', true, null));
  app.post('/api/users/promote', toggle('Promote', 'admin', true, null));
  app.post('/api/users/demote', toggle('Demote', 'admin', false, 'Cannot demote yourself'));

  app.post('/api/users/create', admin(async c => {
    const b = await body(c);
    try {
      if (!b.handle || !b.name) {
        console.warn('Create user failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      const handle = await newHandleRefusal(deps, b.handle);
      if (typeof handle !== 'string') return c.json({ error: handle.error }, handle.status);
      const user = newUser(handle, String(b.name || ''), b.password ? String(b.password) : '', !!b.admin);
      await store.set(user);
      // the first opening gives the new user's folder what a new user gets (settings, Lyra, the default preset)
      console.info('Creating data directories for', user.handle);
      await deps.openUser(user.handle);
      return c.json({ handle: user.handle });
    } catch (error) {
      console.error('User create failed:', error);
      return INTERNAL_ERROR(c);
    }
  }));

  app.post('/api/users/delete', admin(async c => {
    const b = await body(c);
    try {
      if (!b.handle) {
        console.warn('Delete user failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      const handle = String(b.handle);
      if (handle === me(c).handle) {
        console.warn('Delete user failed: Cannot delete yourself');
        return c.json({ error: 'Cannot delete yourself' }, 400);
      }
      if (handle === DEFAULT_USER_HANDLE) {
        console.warn('Delete user failed: Cannot delete default user');
        return c.json({ error: 'Sorry, but the default user cannot be deleted. It is required as a fallback.' }, 400);
      }
      // a name that is no user's names no folder of a user's: purge never reaches the server's own folders
      if (!(await store.get(handle))) {
        console.error('Delete user failed: User not found');
        return c.json({ error: 'User not found' }, 404);
      }
      await store.remove(handle);
      await deps.closeUser(handle);
      deps.meter.forget(handle);
      if (b.purge && HANDLE.test(handle)) {
        console.info('Deleting data directories for', handle);
        await fsp.rm(path.join(config.dataDir, handle), { recursive: true, force: true, maxRetries: 3 });
      }
      return c.body(null, 204);
    } catch (error) {
      console.error('User delete failed:', error);
      return INTERNAL_ERROR(c);
    }
  }));

  app.post('/api/users/slugify', admin(async c => {
    const b = await body(c);
    try {
      if (!b.text) {
        console.warn('Slugify failed: Missing required fields');
        return c.json({ error: 'Missing required fields' }, 400);
      }
      return c.body(slugify(b.text), 200, { 'Content-Type': 'text/html; charset=utf-8' });
    } catch (error) {
      console.error('Slugify failed:', error);
      return INTERNAL_ERROR(c);
    }
  }));
}
