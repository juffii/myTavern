/**
 * Signing in with GitHub or Discord (OAuth 2.0 authorization code flow), with accounts on and the provider set up
 * in the admin panel's "Sign-in & limits" (users.ts SignInSettings).
 *
 * GET /api/users/oauth/<provider> sends the browser to the provider with a `state` that a short-lived signed
 * cookie binds to this browser; the provider sends it back to GET /api/users/oauth/callback/<provider>, where the
 * code is exchanged for a token, the provider's user id and name are read (Discord: the user's membership and
 * roles in the servers the admin listed), and then: the user linked to that id is signed in; or, with account
 * creation on, a new user is made for it and signed in; or the login page says why not. With `?intent=link` a
 * signed-in user links the provider's account to its own instead. Every failure comes back to the page as a
 * short code (`?oauth=<code>`) that the page words; the provider's own errors go to the server's log only.
 *
 * Endpoints and scopes: GitHub's authorize page, token exchange and `GET /user`, with no scope (a user's public
 * profile needs none); Discord's authorize page, token exchange, `GET /users/@me` with `identify`, and, when
 * servers are listed, `GET /users/@me/guilds/<id>/member` with `guilds.members.read`, which tells membership and
 * roles in the listed servers only (`guilds` would list every server the user is in).
 */
import crypto from 'node:crypto';
import type { Context, Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Dispatcher } from 'undici';
import { serverDispatcher } from './private-address';
import {
  OAUTH_PROVIDERS, decodeSession, encodeSession, freeHandle, getAccountVersion, newSessionId, newUser,
  type OAuthProvider, type ProviderSettings, type SignInSettings, type User, type UserStore,
} from './users';

export const PROVIDER_NAMES: Record<OAuthProvider, string> = { github: 'GitHub', discord: 'Discord' };

export const isProvider = (value: unknown): value is OAuthProvider => (OAUTH_PROVIDERS as readonly unknown[]).includes(value);

/** A provider the admin turned on and gave its client id and secret. */
export const providerReady = (s: ProviderSettings): boolean => s.enabled && !!s.clientId && !!s.clientSecret;

/**
 * Where each provider is. MYTAVERN_OAUTH_GITHUB_BASE and MYTAVERN_OAUTH_DISCORD_BASE point a provider at another
 * address: they are for the tests only, which run a mock provider (the tests cannot reach GitHub or Discord), and
 * are not a setting for anyone running myTavern.
 */
export function providerEndpoints(provider: OAuthProvider): { authorize: string; token: string; api: string } {
  if (provider === 'github') {
    const base = process.env.MYTAVERN_OAUTH_GITHUB_BASE?.replace(/\/+$/, '');
    return base
      ? { authorize: `${base}/login/oauth/authorize`, token: `${base}/login/oauth/access_token`, api: `${base}/api/v3` }
      : { authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', api: 'https://api.github.com' };
  }
  const base = process.env.MYTAVERN_OAUTH_DISCORD_BASE?.replace(/\/+$/, '') || 'https://discord.com';
  return { authorize: `${base}/oauth2/authorize`, token: `${base}/api/v10/oauth2/token`, api: `${base}/api/v10` };
}

/** The scopes asked for: the least that let the checks be made. */
export function providerScopes(provider: OAuthProvider, settings: SignInSettings): string {
  if (provider === 'github') return '';
  return settings.discord.allowedGuildIds.length ? 'identify guilds.members.read' : 'identify';
}

// ---- the state cookie ---------------------------------------------------------------------------------------

export const STATE_COOKIE = 'mt-oauth-state';
const STATE_PATH = '/api/users/oauth';
const STATE_TTL = 10 * 60_000;

/** What the state cookie holds: the nonce the provider sends back, the provider, the intent, who links, the callback. */
export interface OAuthState {
  n: string;
  p: OAuthProvider;
  i: 'signin' | 'link';
  h?: string;
  r: string;
}

/** The state cookie's key: the session's secret, set apart from it, so neither cookie passes for the other. */
const stateSecret = (secret: string) => crypto.createHmac('sha256', secret).update('mytavern-oauth-state').digest('base64');

export const encodeState = (state: OAuthState, secret: string, now = Date.now()): string => encodeSession(state as never, stateSecret(secret), now + STATE_TTL);

/** The state in a cookie's value; null when missing, not signed with `secret`, expired or of the wrong shape. */
export function decodeState(value: string | undefined, secret: string, now = Date.now()): OAuthState | null {
  const s = decodeSession(value, stateSecret(secret), now) as unknown as Partial<OAuthState> | null;
  if (!s || typeof s.n !== 'string' || !s.n || !isProvider(s.p) || (s.i !== 'signin' && s.i !== 'link') || typeof s.r !== 'string') return null;
  if (s.i === 'link' && typeof s.h !== 'string') return null;
  return s as OAuthState;
}

const sameText = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * The address the provider sends the browser back to, from the address the browser used (a proxy in front says
 * the outside one in X-Forwarded-Proto and X-Forwarded-Host). The admin registers the same with the provider.
 */
export function callbackUrl(c: Context, provider: OAuthProvider): string {
  const url = new URL(c.req.url);
  const first = (name: string) => c.req.header(name)?.split(',')[0].trim();
  const proto = first('x-forwarded-proto') || url.protocol.replace(/:$/, '');
  const host = first('x-forwarded-host') || c.req.header('host') || url.host;
  return `${proto}://${host}/api/users/oauth/callback/${provider}`;
}

// ---- the provider's side --------------------------------------------------------------------------------------

/** Who signed in at the provider, and whether the admin's checks (Discord's servers and roles) let them in. */
export interface ProviderIdentity { id: string; login: string; displayName: string; allowed: boolean }

class ProviderError extends Error {}

/** A request to the provider: its address is the server's, not a user's, so the key alone decides the filter. */
async function call(url: string, init: RequestInit = {}): Promise<any> {
  const dispatcher = serverDispatcher();
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000), ...(dispatcher ? { dispatcher } : {}) } as RequestInit & { dispatcher?: Dispatcher });
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) throw new ProviderError(`${url} answered ${res.status}: ${text.slice(0, 200)}`);
  return body;
}

/** The token for `code`, then the user it is for. */
export async function identify(provider: OAuthProvider, settings: SignInSettings, code: string, redirectUri: string): Promise<ProviderIdentity> {
  const ep = providerEndpoints(provider);
  const ps = settings[provider];
  if (provider === 'github') {
    const token = await call(ep.token, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: ps.clientId, client_secret: ps.clientSecret, code, redirect_uri: redirectUri }),
    });
    if (!token?.access_token) throw new ProviderError(`GitHub gave no token: ${token?.error ?? 'no answer'}`);
    const user = await call(`${ep.api}/user`, { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token.access_token}`, 'User-Agent': 'myTavern', 'X-GitHub-Api-Version': '2022-11-28' } });
    if (user?.id === undefined || typeof user.login !== 'string') throw new ProviderError('GitHub gave no user');
    return { id: String(user.id), login: user.login, displayName: typeof user.name === 'string' && user.name.trim() ? user.name.trim() : user.login, allowed: true };
  }
  const token = await call(ep.token, {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: ps.clientId, client_secret: ps.clientSecret, grant_type: 'authorization_code', code, redirect_uri: redirectUri }).toString(),
  });
  if (!token?.access_token) throw new ProviderError(`Discord gave no token: ${token?.error ?? 'no answer'}`);
  const auth = { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' };
  const user = await call(`${ep.api}/users/@me`, { headers: auth });
  if (typeof user?.id !== 'string' || typeof user.username !== 'string') throw new ProviderError('Discord gave no user');
  const { allowedGuildIds, requiredRoleIds } = settings.discord;
  let allowed = !allowedGuildIds.length;
  for (const guild of allowedGuildIds) {
    if (allowed) break;
    // not a member: Discord answers 404 (Unknown Guild); that is a "no", not a failure
    const member = await call(`${ep.api}/users/@me/guilds/${guild}/member`, { headers: auth }).catch(err => {
      if (err instanceof ProviderError && / answered 40[34]:/.test(err.message)) return null;
      throw err;
    });
    if (!member) continue;
    const roles: string[] = Array.isArray(member.roles) ? member.roles.map(String) : [];
    allowed = !requiredRoleIds.length || roles.some(r => requiredRoleIds.includes(r));
  }
  const displayName = typeof user.global_name === 'string' && user.global_name.trim() ? user.global_name.trim() : user.username;
  return { id: user.id, login: user.username, displayName, allowed };
}

// ---- the routes ---------------------------------------------------------------------------------------------

export interface OAuthDeps {
  enabled: boolean;
  dataDir: string;
  store: UserStore;
  secret: string;
  openUser(handle: string): Promise<unknown>;
}

/**
 * The page a flow ends on, with the outcome: the login page for a sign-in (`noauto`: an auto-login must not hide
 * the message), the app for a link.
 */
const outcome = (intent: 'signin' | 'link', code: string) => (intent === 'link' ? `/?oauth=${code}` : `/login?noauto=1&oauth=${code}`);

/** Before the login wall: the start and the callback (a sign-in has no user yet; a link's user comes with its session). */
export function registerOAuthRoutes(app: Hono, deps: OAuthDeps): void {
  const { store } = deps;

  app.get('/api/users/oauth/callback/:provider', async c => {
    if (!deps.enabled) return c.redirect('/');
    const provider = c.req.param('provider');
    if (!isProvider(provider)) return c.text('Not Found', 404);
    const state = decodeState(getCookie(c, STATE_COOKIE), deps.secret);
    deleteCookie(c, STATE_COOKIE, { path: STATE_PATH });
    if (!state || state.p !== provider || !sameText(c.req.query('state') ?? '', state.n)) {
      console.warn('OAuth callback refused: missing, expired or tampered state for', provider);
      return c.redirect(outcome(state?.i === 'link' ? 'link' : 'signin', 'state'));
    }
    const intent = state.i;
    // the user cancelled at the provider
    if (c.req.query('error')) return c.redirect(outcome(intent, 'denied'));
    const code = c.req.query('code');
    if (!code) return c.redirect(outcome(intent, 'failed'));
    const settings = await store.signInSettings();
    if (!providerReady(settings[provider])) return c.redirect(outcome(intent, 'provider-off'));
    let identity: ProviderIdentity;
    try {
      identity = await identify(provider, settings, code, state.r);
    } catch (err) {
      console.error(`Signing in with ${PROVIDER_NAMES[provider]} failed:`, (err as Error).message);
      return c.redirect(outcome(intent, 'failed'));
    }
    if (!identity.allowed) {
      console.warn(`${PROVIDER_NAMES[provider]} user ${identity.login} (${identity.id}) is not in an allowed server or role`);
      return c.redirect(outcome(intent, 'guild'));
    }
    const link = { id: identity.id, name: identity.login, linked: Date.now() };
    const linked = await store.byProvider(provider, identity.id);

    if (intent === 'link') {
      const user = c.get('user');
      const record = user && user.handle === state.h ? await store.get(user.handle) : undefined;
      if (!record) return c.redirect(outcome('signin', 'state'));
      if (linked && linked.handle !== record.handle) return c.redirect(outcome('link', 'taken'));
      record.oauth = { ...record.oauth, [provider]: link };
      await store.set(record);
      console.info(`${PROVIDER_NAMES[provider]} account ${identity.login} linked to`, record.handle);
      return c.redirect(outcome('link', 'linked'));
    }

    let user: User | undefined = linked;
    if (user && !user.enabled) return c.redirect(outcome('signin', 'disabled'));
    if (!user) {
      if (!settings[provider].createAccounts) return c.redirect(outcome('signin', 'not-linked'));
      const handle = await freeHandle(store, deps.dataDir, identity.login, `${provider}-${identity.id}`);
      user = { ...newUser(handle, identity.displayName, '', false), providerOnly: true, oauth: { [provider]: link } };
      await store.set(user);
      console.info(`Creating data directories for ${handle} (first sign-in with ${PROVIDER_NAMES[provider]})`);
      await deps.openUser(handle);
    }
    const session = c.get('session');
    if (!session) return c.redirect(outcome('signin', 'failed'));
    session.handle = user.handle;
    session.version = getAccountVersion(user);
    session.sid = newSessionId();
    console.info('Login successful:', user.handle, `with ${PROVIDER_NAMES[provider]} at`, new Date().toLocaleString());
    return c.redirect('/');
  });

  app.get('/api/users/oauth/:provider', async c => {
    if (!deps.enabled) return c.redirect('/');
    const provider = c.req.param('provider');
    if (!isProvider(provider)) return c.text('Not Found', 404);
    const intent = c.req.query('intent') === 'link' ? 'link' : 'signin';
    const settings = await store.signInSettings();
    const ps = settings[provider];
    if (!providerReady(ps)) return c.redirect(outcome(intent, 'provider-off'));
    const user = c.get('user');
    if (intent === 'link' && !user) return c.redirect('/login');
    const state: OAuthState = { n: crypto.randomBytes(18).toString('base64url'), p: provider, i: intent, ...(intent === 'link' ? { h: user!.handle } : {}), r: callbackUrl(c, provider) };
    setCookie(c, STATE_COOKIE, encodeState(state, deps.secret), {
      path: STATE_PATH, httpOnly: true, sameSite: 'Lax', secure: state.r.startsWith('https:'), maxAge: STATE_TTL / 1000,
    });
    const target = new URL(providerEndpoints(provider).authorize);
    target.searchParams.set('client_id', ps.clientId);
    target.searchParams.set('redirect_uri', state.r);
    target.searchParams.set('response_type', 'code');
    target.searchParams.set('state', state.n);
    const scope = providerScopes(provider, settings);
    if (scope) target.searchParams.set('scope', scope);
    // Discord asks again only when the scopes changed
    if (provider === 'discord') target.searchParams.set('prompt', 'none');
    return c.redirect(target.href);
  });
}
