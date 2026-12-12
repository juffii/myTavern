/**
 * Who is signed in (the bootstrap's `account`), and what keeps two users of one browser apart: the keys under
 * which this page keeps a user's state in localStorage, the service worker's caches, the other tabs, and the
 * way to the login page when the server says the session is over.
 *
 * With accounts off (or for the default user) every key and cache keeps the name it always had, and nothing
 * here asks the server anything. With accounts on, a request refused at the user's storage quota shows one toast.
 */
import { t } from './i18n';

export const DEFAULT_USER_HANDLE = 'default-user';

/** The bootstrap's `account` (server/index.ts): accounts on or off, and the user the page is for. */
export interface Account {
  enabled: boolean;
  handle: string;
  name: string;
  admin: boolean;
}

let current: Account = { enabled: false, handle: DEFAULT_USER_HANDLE, name: '', admin: true };
const listeners = new Set<() => void>();

/** localStorage: the handle the last page of this browser was for (index.html's early requests read it) */
export const USER_HINT_KEY = 'mytavern:user';

export const account = (): Account => current;
export const accountsOn = (): boolean => current.enabled;
/** Whether the server lets this user do what only admins may: everyone may with accounts off. */
export const isAdminUser = (): boolean => !current.enabled || current.admin;
/** Called when the account changes (a promotion, a new name), for the panels that show it. */
export function onAccountChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * A localStorage key of the signed-in user's: the default user keeps the name it always had, any other user's
 * is its own (`mytavern:last@alice`), so the next user of the browser never reads it.
 */
export const userKey = (key: string): string => (current.handle === DEFAULT_USER_HANDLE ? key : `${key}@${current.handle}`);

/** The page's account, from the bootstrap; tells the early requests, the service worker and the other tabs. */
export function initAccount(boot: Partial<Account> | undefined): void {
  current = { ...current, ...(boot ?? {}) };
  if (!current.handle) current.handle = DEFAULT_USER_HANDLE;
  announce();
  if (current.enabled) followOtherTabs();
  for (const fn of listeners) fn();
}

/** A change to the signed-in user's name or role (read again from /api/users/me). */
export function updateAccount(change: Partial<Pick<Account, 'name' | 'admin'>>): void {
  if (Object.entries(change).every(([k, v]) => current[k as keyof Account] === v)) return;
  current = { ...current, ...change };
  for (const fn of listeners) fn();
}

/** What the rest of this browser learns of the account; nothing is sent to the server. */
function announce(): void {
  const { enabled, handle } = current;
  (window as unknown as { __mtEarly?: { account?(handle: string, enabled: boolean): void } }).__mtEarly?.account?.(handle, enabled);
  try {
    if (!enabled) localStorage.removeItem(USER_HINT_KEY);
    else if (localStorage.getItem(USER_HINT_KEY) !== handle) localStorage.setItem(USER_HINT_KEY, handle);
  } catch { /* storage unavailable */ }
  tellServiceWorker({ enabled, handle });
}

/** public/sw.js keeps a user's pictures and cards apart from the next user's, and with accounts on asks before showing the page. */
export function tellServiceWorker(state: { enabled: boolean; handle: string | null }): void {
  told = state;
  try {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    if (workers.controller) workers.controller.postMessage({ type: 'mt-account', ...told });
    // a worker installed while this page is open takes it over later: it is told then
    else if (!waiting) {
      waiting = true;
      workers.addEventListener('controllerchange', () => workers.controller?.postMessage({ type: 'mt-account', ...told }));
    }
  } catch { /* no worker */ }
}
let told: { enabled: boolean; handle: string | null } = { enabled: false, handle: DEFAULT_USER_HANDLE };
let waiting = false;

let leaving = false;
/** The session is over (or the user signs out): the login page, which keeps the query. */
export function toLogin(query = location.search): void {
  if (leaving) return;
  leaving = true;
  location.href = `/login${query}`;
}

/** Whether a request was to this server (the login wall's refusals are this server's). */
const ownUrl = (input: RequestInfo | URL): boolean => {
  try {
    return new URL(input instanceof Request ? input.url : String(input), location.href).origin === location.origin;
  } catch {
    return false;
  }
};

let checking: Promise<void> | null = null;
/**
 * Asks the server whether this page's session is still there, and goes to the login page when it is not. The
 * login wall answers 403 `Forbidden` to a request without a user, and so do the admin routes to a user who is
 * not an admin: /api/users/me tells the two apart (it answers every signed-in user).
 */
export function checkSession(fetchImpl: typeof fetch = nativeFetch): Promise<void> {
  checking ??= fetchImpl.call(window, '/api/users/me', { cache: 'no-store' })
    .then(res => { if (res.status === 403) toLogin(); })
    .catch(() => { /* the server is unreachable: that is not the session's end */ })
    .finally(() => { checking = null; });
  return checking;
}

let nativeFetch: typeof fetch = typeof window !== 'undefined' ? window.fetch : (undefined as never);

/**
 * Every request of the page, the app's and the extensions', is watched for the login wall's 403: a session
 * ended on the server (a new password elsewhere, the user disabled, the session expired) sends the page to the
 * login page at once instead of leaving each part to fail on its own. A refusal of another kind (JSON
 * `{ error }`, or a text other than `Forbidden`) is the route's answer and stays the caller's.
 */
function watchSession(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const prior = window.fetch;
  nativeFetch = prior;
  window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    const pending = prior.call(this ?? window, input, init);
    void pending.then(res => {
      if (res.status === 413 && current.enabled && ownUrl(input)) {
        // at once, before the caller reads the answer and reports it its own way
        quotaSeenAt = Date.now();
        quietQuotaEchoes();
        void res.clone().json().then(body => { if (typeof body?.error === 'string' && body.error.startsWith(QUOTA_PREFIX)) quotaRefused(body.error); }, () => {});
        return;
      }
      if (res.status !== 403 || !/^text\/plain/i.test(res.headers.get('content-type') ?? '') || !ownUrl(input)) return;
      // read from a copy, taken before the caller starts on the body
      const copy = res.clone();
      void copy.text().then(text => {
        if (text.trim() !== 'Forbidden') return;
        // the bootstrap has no admin-only answer: without it the page cannot start
        const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
        if (path === '/api/bootstrap') toLogin();
        else void checkSession(prior);
      }, () => {});
    }, () => {});
    return pending;
  } as typeof fetch;
}
/** What the server's refusal at a user's storage quota starts with (server/quota.ts quotaMessage). */
const QUOTA_PREFIX = 'Storage quota exceeded:';
const QUOTA_QUIET_MS = 10_000;
/** the last 413 and the last quota toast */
let quotaSeenAt = 0;
let quotaToastAt = 0;
let quotaShownPrefix = QUOTA_PREFIX;
type Toastr = Record<'error' | 'warning' | 'info', (message?: unknown, ...rest: unknown[]) => unknown>;
let toastOriginals: Toastr | null = null;

/** Whether a toast's message is the quota refusal again, in English or in the page's language. */
const isQuotaText = (message: unknown): boolean => typeof message === 'string' && (message.includes(QUOTA_PREFIX) || message.includes(quotaShownPrefix));

/**
 * Each part of the page reports a failed save in its own toast ("Could not save the chat: …"): around a refusal
 * at the quota those repeats of its text are left out, so the quota's own toast is the one shown.
 */
function quietQuotaEchoes(): void {
  const toastr = (window as unknown as { toastr?: Toastr }).toastr;
  if (!toastr || toastOriginals) return;
  toastOriginals = { error: toastr.error.bind(toastr), warning: toastr.warning.bind(toastr), info: toastr.info.bind(toastr) };
  for (const kind of ['error', 'warning', 'info'] as const) {
    toastr[kind] = (message?: unknown, ...rest: unknown[]) => {
      if (Date.now() - quotaSeenAt < QUOTA_QUIET_MS && isQuotaText(message)) return (window as unknown as { $?: () => unknown }).$?.();
      return toastOriginals![kind](message, ...rest);
    };
  }
}

/** A request refused at the user's storage quota: one toast with the server's text, however many requests fail with it. */
function quotaRefused(text: string): void {
  if (!toastOriginals || Date.now() - quotaToastAt < QUOTA_QUIET_MS) return;
  const m = /^Storage quota exceeded: ([\d.]+) of ([\d.]+) MB used$/.exec(text);
  const shown = m ? t`Storage quota exceeded: ${m[1]} of ${m[2]} MB used` : text;
  if (m) quotaShownPrefix = shown.slice(0, shown.indexOf(m[1])).trim() || QUOTA_PREFIX;
  quotaToastAt = Date.now();
  toastOriginals.error(shown);
}

watchSession();

/**
 * Another tab of this browser signed in as someone else, or out: this page's user is no longer the browser's,
 * and what it would save next would go to the other user. It loads again as whoever the browser is now.
 */
let following = false;
function followOtherTabs(): void {
  if (following) return;
  following = true;
  addEventListener('storage', event => {
    if (event.key !== USER_HINT_KEY || !current.enabled) return;
    if (event.newValue !== current.handle) location.reload();
  });
}
