// For running the browser suite with accounts on (MYTAVERN_ACCOUNTS=1, loaded with NODE_OPTIONS="--import
// <this file>"): Node's fetch in a test signs in the way the page's browser does, by the single user's
// auto-login (GET /login), and sends that session's cookie to the test server from then on. The server's own
// process is left alone. Nothing else of a test changes, so what fails is what accounts change.
// accounts.mjs and accounts-ui.mjs keep their own cookies: they test the logins this would make for them
if (process.env.MYTAVERN_ACCOUNTS === '1' && !process.argv.some(a => /src[\\/]server[\\/]index\.ts$|accounts(-ui)?\.mjs$/.test(a))) {
  const original = globalThis.fetch;
  /** by origin: the session cookie ("name=value"), null for a server that gave none */
  const sessions = new Map();
  const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/;
  const remember = (origin, res) => {
    for (const cookie of res.headers.getSetCookie?.() ?? []) {
      const pair = cookie.split(';')[0];
      if (!/^session-[0-9a-f]{8}=/.test(pair)) continue;
      sessions.set(origin, /max-age=0/i.test(cookie) ? null : pair);
    }
  };
  const sessionOf = async origin => {
    if (!sessions.has(origin)) {
      sessions.set(origin, original(`${origin}/login`, { redirect: 'manual' }).then(res => {
        const pair = res.headers.getSetCookie?.().map(c => c.split(';')[0]).find(c => /^session-[0-9a-f]{8}=/.test(c)) ?? null;
        sessions.set(origin, pair);
        return pair;
      }, () => { sessions.delete(origin); return null; }));
    }
    return sessions.get(origin);
  };
  globalThis.fetch = async (input, init = {}) => {
    let url;
    try { url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url); } catch { return original(input, init); }
    if (!LOCAL.test(url.hostname)) return original(input, init);
    const cookie = await sessionOf(url.origin);
    if (cookie) {
      const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has('cookie')) headers.set('cookie', cookie);
      init = { ...init, headers };
    }
    const res = await original(input, init);
    remember(url.origin, res);
    return res;
  };
}
