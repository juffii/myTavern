// User accounts over HTTP, with real cookies and no browser: an isolated server with accounts on, its login,
// sessions, the admin and private routes under /api/users, what a user who is not an admin is refused, and
// that two users' data stay apart. Also discreet login and the 429 (a second server), per-user basic auth (a
// third), the start-up refusal of a reachable server whose admin has no password, and an instance open to
// strangers (a fifth): registration, the private-address filter, signing in with GitHub and Discord against a
// mock provider in this test (the real ones are never called), and storage quotas.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import JSZip from 'jszip';
const { prepareFixture } = await import('./prepare.ts');

const ROOT = path.resolve('data/browser-accounts');
const webDir = process.env.MYTAVERN_WEB_DIR || (fs.existsSync(path.join(ROOT, 'web', 'index.html')) ? path.join(ROOT, 'web') : '');

/** A fixture of its own, every user's folder and the user records started over. */
async function fixture(name) {
  fs.rmSync(path.join(ROOT, name, 'app'), { recursive: true, force: true });
  const { stDir, appDir } = await prepareFixture(path.join(ROOT, name), { builtins: true });
  return { stDir, appDir, configFile: path.join(ROOT, name, 'config.json') };
}

const servers = [];
/** A server on a random port of 127.0.0.1, its output kept (the recovery and reset codes are printed there). */
function startServer(f, env = {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, ST_DATA_DIR: f.stDir, MYTAVERN_DATA_DIR: f.appDir, MYTAVERN_CONFIG: f.configFile, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off',
      MYTAVERN_LOG: 'off', MYTAVERN_ACCOUNTS: '1', ...(webDir ? { MYTAVERN_WEB_DIR: webDir } : {}), ...env,
    },
  });
  servers.push(child);
  let output = '';
  const url = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Test server startup timed out\n${output}`)), 30000);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Test server exited: ${code}\n${output}`)); });
    const read = buffer => {
      output += buffer;
      const match = output.match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
  });
  return { child, url, output: () => output };
}

/** An HTTP client with a cookie jar (one browser). */
function client(base, extraHeaders = {}) {
  const jar = new Map();
  const request = async (p, { method = 'GET', json, headers = {}, redirect = 'manual' } = {}) => {
    const res = await fetch(base + p, {
      method, redirect,
      headers: { ...extraHeaders, ...headers, ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair, ...attrs] = cookie.split(';');
      const [name, ...value] = pair.split('=');
      if (attrs.some(a => /^\s*max-age=0\s*$/i.test(a))) jar.delete(name.trim());
      else jar.set(name.trim(), value.join('='));
    }
    return res;
  };
  return { request, jar, post: (p, json) => request(p, { method: 'POST', json: json ?? {} }) };
}

/** The six-digit code the server printed last after `label`. */
const codeFrom = (output, label) => {
  const all = [...output.matchAll(new RegExp(`${label}: (\\d{6})`, 'g'))];
  assert(all.length, `the server printed no ${label}`);
  return all.at(-1)[1];
};

/** A sync stream (/api/live): the events it hears, and whether it ended. */
async function openLive(c, page) {
  const res = await c.request(`/api/live?page=${page}`);
  assert.equal(res.status, 200, 'live stream');
  const events = [];
  const state = { ended: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    let text = '';
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true }));
      if (done) break;
      text += decoder.decode(value, { stream: true });
      for (const m of text.matchAll(/event: (\w+)\ndata: (.*)\n/g)) if (m[1] !== 'ping') events.push({ event: m[1], data: m[2] });
      text = text.slice(text.lastIndexOf('\n\n') + 2);
    }
    state.ended = true;
  })();
  return { events, state, close: () => reader.cancel().catch(() => {}) };
}
/**
 * A mock of GitHub's and Discord's OAuth endpoints, and the "private" server a user's settings point at (a model,
 * embeddings, an SD WebUI, a SearXNG, a card to import, a Git remote), on 127.0.0.1. `hits` counts each path.
 */
async function startMock() {
  const hits = new Map();
  const seen = [];
  const mock = {
    hits, seen, next: { github: '', discord: '' }, deny: false,
    hit: p => hits.get(p) ?? 0,
    github: { octo: { id: 1001, login: 'octocat', name: 'Octo Cat' }, other: { id: 2002, login: 'erin-gh', name: null }, ghost: { id: 3003, login: 'ghost', name: 'Ghost' } },
    // members: guild id -> roles, or missing when not a member
    discord: {
      ok: { user: { id: '501', username: 'disco', global_name: 'Disco Fan' }, guilds: { 111: ['900'] } },
      norole: { user: { id: '502', username: 'norole', global_name: null }, guilds: { 111: ['901'] } },
      outsider: { user: { id: '503', username: 'outsider', global_name: null }, guilds: {} },
    },
  };
  const bodyOf = req => new Promise(resolve => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => resolve(b)); });
  const json = (res, status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://mock');
    const body = await bodyOf(req);
    hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
    seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, auth: req.headers.authorization });
    const token = String(req.headers.authorization ?? '').replace(/^Bearer tok-/, '');
    // the authorize pages: the user says yes (or no) at once, and is sent back with a code
    if (url.pathname === '/login/oauth/authorize' || url.pathname === '/oauth2/authorize') {
      const provider = url.pathname === '/oauth2/authorize' ? 'discord' : 'github';
      const back = new URL(url.searchParams.get('redirect_uri'));
      if (mock.deny) back.searchParams.set('error', 'access_denied');
      else back.searchParams.set('code', `${provider}:${mock.next[provider]}`);
      back.searchParams.set('state', url.searchParams.get('state'));
      return res.writeHead(302, { Location: back.href }).end();
    }
    if (url.pathname === '/login/oauth/access_token') {
      const b = JSON.parse(body || '{}');
      if (b.client_secret !== 'gh-secret') return json(res, 401, { error: 'bad_client' });
      if (b.code === 'github:boom') return json(res, 500, { error: 'internal provider trouble SECRET-DETAIL' });
      return json(res, 200, { access_token: `tok-${String(b.code).split(':')[1]}`, token_type: 'bearer' });
    }
    if (url.pathname === '/api/v3/user') return mock.github[token] ? json(res, 200, mock.github[token]) : json(res, 401, {});
    if (url.pathname === '/api/v10/oauth2/token') {
      const b = new URLSearchParams(body);
      if (b.get('client_secret') !== 'dc-secret' || b.get('grant_type') !== 'authorization_code') return json(res, 401, { error: 'invalid_client' });
      return json(res, 200, { access_token: `tok-${String(b.get('code')).split(':')[1]}`, token_type: 'Bearer' });
    }
    if (url.pathname === '/api/v10/users/@me') return mock.discord[token] ? json(res, 200, mock.discord[token].user) : json(res, 401, {});
    const member = /^\/api\/v10\/users\/@me\/guilds\/(\d+)\/member$/.exec(url.pathname);
    if (member) {
      const roles = mock.discord[token]?.guilds[member[1]];
      return roles ? json(res, 200, { roles }) : json(res, 404, { message: 'Unknown Guild', code: 10004 });
    }
    // the "private" services
    if (url.pathname === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'MOCK_REPLY' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    if (url.pathname === '/v1/models') return json(res, 200, { data: [{ id: 'mock-model' }] });
    if (url.pathname === '/v1/embeddings') return json(res, 200, { data: JSON.parse(body || '{}').input.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })) });
    if (url.pathname === '/sdapi/v1/options') return json(res, 200, {});
    if (url.pathname === '/card.json') return json(res, 200, { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Imported', description: 'x', first_mes: 'Hi' } });
    if (url.pathname === '/' || url.pathname === '/search') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><body>searx</body></html>');
    res.writeHead(404).end('not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  mock.base = `http://127.0.0.1:${server.address().port}`;
  mock.close = () => server.close();
  return mock;
}

const until = async (test, ms = 5000) => {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) return false;
    await new Promise(r => setTimeout(r, 50));
  }
  return true;
};

let mock;
try {
  // ---- the main server ---------------------------------------------------------------------------------
  const main = await fixture('run');
  const server = startServer(main, { MYTAVERN_ALLOW_SHELL: '1' });
  const base = await server.url;
  console.log('accounts server on', base);
  const owner = client(base);

  // nobody signed in: the home page sends to /login, the API is closed, the login page's routes are open
  let res = await owner.request('/');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login');
  assert.equal((await owner.request('/?a=1')).headers.get('location'), '/login?a=1');
  assert.equal((await owner.request('/api/bootstrap')).status, 403);
  assert.equal((await owner.request('/characters/x.png')).status, 403);
  assert.equal((await owner.request('/csrf-token')).status, 200);
  assert.equal((await owner.post('/api/settings/get')).status, 403);
  if (webDir) assert.equal((await owner.request('/favicon.ico')).status, 200, 'the page\'s own files load without a user');
  res = await owner.post('/api/users/list');
  assert.deepEqual((await res.json()).map(u => [u.handle, u.password]), [['default-user', false]]);

  // the only user, without a password: /login signs it in and goes back to the app, keeping the query
  res = await owner.request('/login?x=1');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/?x=1');
  assert.equal(owner.jar.size, 1, 'a session cookie');
  const cookieName = [...owner.jar.keys()][0];
  assert.match(cookieName, /^session-[0-9a-f]{8}$/);
  res = await owner.request('/api/users/me');
  assert.equal(res.status, 200);
  const me = await res.json();
  assert.equal(me.handle, 'default-user');
  assert.equal(me.admin, true);
  assert.equal(me.password, false);
  assert.equal((await owner.request('/')).status, webDir ? 200 : 404, 'signed in, the home page is the app');
  assert.equal((await (await owner.post('/api/settings/get')).json()).enable_accounts, true);
  const ownerBoot = await (await owner.request('/api/bootstrap')).json();
  assert.equal(path.resolve(ownerBoot.st.dir), main.stDir, 'Refusing to modify non-fixture data');
  assert.deepEqual(ownerBoot.account, { enabled: true, handle: 'default-user', name: 'User', admin: true });

  // creating users
  assert.equal(await (await owner.post('/api/users/slugify', { text: 'Hello World!' })).text(), 'hello-world');
  res = await owner.post('/api/users/create', { handle: 'Bob Smith', name: 'Bob', password: 'pw-bob' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { handle: 'bob-smith' });
  assert.deepEqual(await (await owner.post('/api/users/create', { handle: 'alice', name: 'Alice', password: 'pw-alice' })).json(), { handle: 'alice' });
  assert.equal(fs.existsSync(path.join(main.appDir, 'alice', 'settings.json')), true, 'a new user\'s folder is made');
  res = await owner.post('/api/users/create', { handle: 'alice', name: 'Again' });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'User already exists' });
  res = await owner.post('/api/users/create', { handle: 'plugins', name: 'Plugins' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /myTavern's own folders/);
  fs.mkdirSync(path.join(main.appDir, 'stray'), { recursive: true });
  res = await owner.post('/api/users/create', { handle: 'stray', name: 'Stray' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /belongs to no user/);
  assert.equal((await owner.post('/api/users/create', { handle: '!!!', name: 'x' })).status, 400);
  assert.equal((await owner.post('/api/users/create', { handle: 'x' })).status, 400);

  // three users now: no auto-login, the login page (public/login.html, or the build's copy)
  const stranger = client(base);
  res = await stranger.request('/login');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.match(await res.text(), /id="userList"/);
  assert.equal(stranger.jar.size, 0);
  for (const file of ['/scripts/login.js', '/css/login.css', '/locales/login.json']) assert.equal((await stranger.request(file)).status, 200, `${file} loads without a user`);

  // logging in
  const bob = client(base);
  res = await bob.post('/api/users/login', { handle: 'bob-smith', password: 'nope' });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'Incorrect credentials' });
  assert.equal((await bob.post('/api/users/login', {})).status, 400);
  res = await bob.post('/api/users/login', { handle: 'bob-smith', password: 'pw-bob' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { handle: 'bob-smith' });
  const bobMe = await (await bob.request('/api/users/me')).json();
  // ST's fields, then myTavern's (storage, the providers)
  const { usage: bobUsage, quota: bobQuota, providerOnly: bobProviderOnly, oauth: bobOAuth, ...bobST } = bobMe;
  assert.deepEqual({ ...bobST, created: 0 }, { handle: 'bob-smith', name: 'Bob', avatar: '/img/user-default.png', admin: false, password: true, created: 0 });
  assert.deepEqual([bobUsage, bobQuota, bobProviderOnly, bobOAuth.map(p => [p.id, p.enabled, p.linked])], [null, 0, false, [['github', false, null], ['discord', false, null]]]);
  const alice = client(base);
  assert.equal((await alice.post('/api/users/login', { handle: 'alice', password: 'pw-alice' })).status, 200);

  // a user who is not an admin: no admin route
  for (const route of ['get', 'disable', 'enable', 'promote', 'demote', 'create', 'delete', 'slugify']) {
    res = await bob.post(`/api/users/${route}`, { handle: 'alice', name: 'x', text: 'x' });
    assert.equal(res.status, 403, `/api/users/${route}`);
    assert.equal(await res.text(), 'Forbidden');
  }
  // … and nothing of the machine's
  res = await bob.post('/api/shell', { command: 'echo hi' });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /admins/);
  const outside = path.resolve('package.json').replaceAll('\\', '/');
  res = await bob.request(`/api/files/read?path=${encodeURIComponent(outside)}`);
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /only an admin/);
  assert.equal((await bob.request('/api/files/roots')).status, 403);
  const bobFolders = await (await bob.request('/api/files/folders?chat=c1')).json();
  assert.match(bobFolders.scratch, /bob-smith\/scratch\/c1$/);
  res = await bob.request(`/api/files/write?path=${encodeURIComponent(`${bobFolders.scratch}/note.txt`)}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(res.status, 200, 'a user\'s own scratch folder is its own');
  assert.equal((await bob.request(`/api/files/git?path=${encodeURIComponent(bobFolders.scratch)}`)).status, 403, 'no git, even in its own folder');
  const aliceScratch = bobFolders.scratch.replace('/bob-smith/', '/alice/');
  assert.equal((await bob.request(`/api/files/list?path=${encodeURIComponent(aliceScratch)}`)).status, 403, 'not another user\'s scratch folder');
  assert.equal((await bob.request('/preview/port/1/')).status, 403);
  assert.equal((await bob.post('/api/preview', { dir: path.resolve('src').replaceAll('\\', '/') })).status, 403);
  assert.equal((await bob.post('/api/preview', { dir: bobFolders.scratch })).status, 200);
  assert.equal((await bob.request('/api/st-import')).status, 403);
  assert.equal((await bob.post('/api/st-import')).status, 403);
  res = await bob.post('/api/extensions/install', { url: 'https://example.invalid/x.git', global: true });
  assert.equal(res.status, 403);
  assert.equal(await res.text(), 'Forbidden: No permission to install global extensions.');
  for (const [route, verb] of [['/api/extensions/update', 'update'], ['/api/extensions/delete', 'delete']]) {
    res = await bob.post(route, { extensionName: '/anything', global: true });
    assert.equal(res.status, 403);
    assert.equal(await res.text(), `Forbidden: No permission to ${verb} global extensions.`);
  }
  assert.equal((await bob.request('/api/pricing', { method: 'PUT', json: {} })).status, 403);
  assert.equal((await bob.post('/api/pricing/open')).status, 403);
  assert.equal((await bob.post('/api/pricing/sync')).status, 403);
  assert.equal((await (await bob.request('/api/pricing')).json()).path, '');
  assert.notEqual((await (await owner.request('/api/pricing')).json()).path, '');
  assert.equal((await bob.post('/api/cache-rules/check')).status, 403);
  assert.equal((await bob.request('/api/cache-rules/status', { method: 'PATCH', json: { auto: true } })).status, 403);
  assert.equal((await (await bob.request('/api/server-plugins')).json()).dir, '');
  const bobBoot = await (await bob.request('/api/bootstrap')).json();
  assert.deepEqual(bobBoot.st, { available: false, dir: '' }, 'the machine owner\'s SillyTavern folder is the default user\'s');
  assert.equal(bobBoot.account.admin, false);
  assert.equal(bobBoot.characters.some(c => c.avatar === 'RefactorTest.png'), false, 'the ST fixture\'s card is the default user\'s only');
  // the admin may
  res = await owner.post('/api/shell', { command: 'echo hi' });
  assert.equal(res.status, 200);
  assert.match((await res.json()).stdout ?? '', /hi/);

  // ---- two users apart ----
  const card = (name, description) => ({ spec: 'chara_card_v2', spec_version: '2.0', name, description, data: { name, description, first_mes: 'Hi' } });
  assert.deepEqual(await (await alice.post('/api/characters', card('Same', 'ALICE_SECRET'))).json(), { avatar: 'Same.png' });
  assert.deepEqual(await (await bob.post('/api/characters', card('Same', 'BOB_TEXT'))).json(), { avatar: 'Same.png' });
  assert.deepEqual(await (await alice.post('/api/characters', card('OnlyAlice', 'A'))).json(), { avatar: 'OnlyAlice.png' });
  const aliceCard = await alice.request('/api/characters/Same.png');
  const aliceTag = aliceCard.headers.get('etag');
  assert.equal((await aliceCard.json()).data.description, 'ALICE_SECRET');
  const bobCard = await bob.request('/api/characters/Same.png');
  const bobTag = bobCard.headers.get('etag');
  assert.equal((await bobCard.json()).data.description, 'BOB_TEXT');
  assert.notEqual(aliceTag, bobTag);
  res = await bob.request('/api/characters/Same.png', { headers: { 'If-None-Match': aliceTag } });
  assert.equal(res.status, 200, 'B\'s browser holding A\'s copy is not told it is current');
  assert.equal((await res.json()).data.description, 'BOB_TEXT');
  assert.equal((await bob.request('/api/characters/Same.png', { headers: { 'If-None-Match': bobTag } })).status, 304);
  // the card batch's versions too
  const batch = await (await bob.post('/api/characters/batch', { cards: [{ avatar: 'Same.png', version: aliceTag.slice(3, -1) }] })).text();
  assert.equal(JSON.parse(batch.trim()).unchanged, undefined);
  assert.equal((await bob.request('/api/characters/OnlyAlice.png')).status, 404);
  assert.equal((await (await bob.request('/api/characters')).json()).some(c => c.avatar === 'OnlyAlice.png'), false);
  // chats
  assert.equal((await alice.request('/api/chats/Same.png/chat1', { method: 'PUT', json: { header: { user_name: 'A', character_name: 'Same', chat_metadata: {} }, messages: [{ name: 'A', is_user: true, mes: 'ALICE_CHAT', send_date: '' }] } })).status, 200);
  assert.equal((await alice.request('/api/chats/Same.png/chat1')).status, 200);
  assert.equal((await bob.request('/api/chats/Same.png/chat1')).status, 404);
  assert.deepEqual(await (await bob.request('/api/characters/Same.png/chats')).json(), []);
  // settings
  assert.equal((await alice.request('/api/settings', { method: 'PATCH', json: { presetName: 'AlicePreset' } })).status, 200);
  assert.equal((await (await alice.request('/api/settings')).json()).presetName, 'AlicePreset');
  assert.notEqual((await (await bob.request('/api/settings')).json()).presetName, 'AlicePreset');
  // a secret
  assert.equal((await alice.post('/api/secrets/write', { key: 'api_key_stability', value: 'sk-alice-0123456789' })).status, 200);
  assert.ok((await (await alice.post('/api/secrets/read')).json()).api_key_stability?.length);
  assert.equal((await (await bob.post('/api/secrets/read')).json()).api_key_stability, null);
  // usage: a mock reply recorded in alice's ledger only
  res = await alice.post('/api/llm/stream', { request: { messages: [{ role: 'user', content: 'hello' }] }, meta: { source: 'test' } });
  assert.equal(res.status, 200);
  await res.text();
  const aliceUsage = await (await alice.request('/api/usage')).json();
  assert.ok(aliceUsage.length >= 1, 'alice\'s usage is recorded');
  assert.deepEqual(await (await bob.request('/api/usage')).json(), []);
  // sync events: bob's pages hear bob's writes, never alice's
  const bobLive = await openLive(bob, 'bob-page');
  await alice.request('/api/live/write', { method: 'POST', json: { write: { type: 'save', kind: 'character', name: 'Same.png' } }, headers: { 'x-mytavern-page': 'alice-page' } });
  await bob.request('/api/live/write', { method: 'POST', json: { write: { type: 'save', kind: 'character', name: 'BOB_WRITE' } }, headers: { 'x-mytavern-page': 'bob-other' } });
  assert.ok(await until(() => bobLive.events.some(e => e.event === 'write')), 'bob hears his own write');
  assert.deepEqual(bobLive.events.filter(e => e.event === 'write').map(e => JSON.parse(e.data).name), ['BOB_WRITE']);
  bobLive.close();
  // generation jobs and tasks are each user's
  assert.equal(await (await bob.request('/api/generations?chat=anything')).text(), 'null');
  assert.deepEqual(await (await bob.request('/api/tasks')).json(), []);

  // ---- the internal token: from this computer, for its user only ----
  const ownerToken = (await (await owner.post('/api/shell', { command: 'echo "$MYTAVERN_TOKEN"' })).json()).stdout.trim();
  assert.ok(ownerToken.length > 30, 'the shell has MYTAVERN_TOKEN');
  const tokenClient = client(base, { 'X-MyTavern-Token': ownerToken });
  assert.equal((await (await tokenClient.request('/api/users/me')).json()).handle, 'default-user');
  assert.equal(tokenClient.jar.size, 0, 'a token makes no session');
  assert.equal((await tokenClient.request('/')).status, webDir ? 200 : 404, 'no redirect to the login page');
  assert.equal((await client(base, { 'X-MyTavern-Token': ownerToken, 'X-Forwarded-For': '8.8.8.8' }).request('/api/users/me')).status, 403, 'not through a proxy');
  assert.equal((await client(base, { 'X-MyTavern-Token': 'x'.repeat(43) }).request('/api/users/me')).status, 403);
  // bob, made an admin for a moment, gets his own token, which is his
  assert.equal((await owner.post('/api/users/promote', { handle: 'bob-smith' })).status, 204);
  assert.equal((await (await bob.request('/api/users/me')).json()).admin, true, 'a promotion counts from the next request');
  const bobToken = (await (await bob.post('/api/shell', { command: 'echo "$MYTAVERN_TOKEN"' })).json()).stdout.trim();
  assert.notEqual(bobToken, ownerToken);
  assert.equal((await (await client(base, { 'X-MyTavern-Token': bobToken }).request('/api/users/me')).json()).handle, 'bob-smith');
  assert.equal((await owner.post('/api/users/demote', { handle: 'bob-smith' })).status, 204);
  assert.equal((await bob.post('/api/shell', { command: 'echo hi' })).status, 403, 'a demotion counts from the next request');
  assert.equal((await owner.post('/api/users/demote', { handle: 'default-user' })).status, 400, 'no demoting yourself');

  // ---- names, pictures, passwords ----
  assert.equal((await bob.post('/api/users/change-name', { handle: 'bob-smith', name: 'Robert' })).status, 204);
  assert.equal((await bob.post('/api/users/change-name', { handle: 'alice', name: 'Mallory' })).status, 403);
  const picture = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal((await bob.post('/api/users/change-avatar', { handle: 'bob-smith', avatar: picture })).status, 204);
  assert.equal((await bob.post('/api/users/change-avatar', { handle: 'bob-smith', avatar: 'http://x' })).status, 400);
  const renamed = await (await bob.request('/api/users/me')).json();
  assert.equal(renamed.name, 'Robert');
  assert.equal(renamed.avatar, picture);
  // a new password ends alice's other sessions (and their sync streams), not the one that set it
  const alice2 = client(base);
  assert.equal((await alice2.post('/api/users/login', { handle: 'alice', password: 'pw-alice' })).status, 200);
  const alice2Live = await openLive(alice2, 'alice2-page');
  const aliceLive = await openLive(alice, 'alice-page');
  assert.equal((await alice.post('/api/users/change-password', { handle: 'alice', oldPassword: 'wrong', newPassword: 'x' })).status, 403);
  assert.equal((await alice.post('/api/users/change-password', { handle: 'alice', oldPassword: 'pw-alice', newPassword: 'pw-alice2' })).status, 204);
  assert.equal((await alice.request('/api/users/me')).status, 200, 'the session that changed it stays');
  assert.ok(await until(() => alice2Live.state.ended), 'the other session\'s sync stream ends');
  assert.equal(aliceLive.state.ended, false, 'its own stays');
  aliceLive.close();
  res = await alice2.request('/api/users/me');
  assert.equal(res.status, 403, 'the other session is over');
  assert.equal(alice2.jar.size, 0, 'and its cookie cleared');
  assert.equal((await alice2.post('/api/users/login', { handle: 'alice', password: 'pw-alice' })).status, 403);
  assert.equal((await alice2.post('/api/users/login', { handle: 'alice', password: 'pw-alice2' })).status, 200);

  // ---- recovering a password by the code printed on the server ----
  assert.equal((await stranger.post('/api/users/recover-step1', { handle: 'nobody' })).status, 404);
  assert.equal((await stranger.post('/api/users/recover-step1', { handle: 'bob-smith' })).status, 204);
  const recovery = codeFrom(server.output(), 'your password recovery code is');
  res = await stranger.post('/api/users/recover-step2', { handle: 'bob-smith', code: '000000' === recovery ? '111111' : '000000', newPassword: 'x' });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'Incorrect code' });
  assert.equal((await stranger.post('/api/users/recover-step2', { handle: 'bob-smith', code: recovery, newPassword: 'pw-bob2' })).status, 204);
  assert.equal((await bob.request('/api/users/me')).status, 403, 'a recovered password ends the sessions too');
  assert.equal((await bob.post('/api/users/login', { handle: 'bob-smith', password: 'pw-bob2' })).status, 200);

  // ---- disabling, enabling ----
  assert.equal((await owner.post('/api/users/disable', { handle: 'default-user' })).status, 400, 'no disabling yourself');
  assert.equal((await owner.post('/api/users/disable', { handle: 'bob-smith' })).status, 204);
  assert.equal((await bob.request('/api/users/me')).status, 403, 'a disabled user is nobody');
  res = await bob.post('/api/users/login', { handle: 'bob-smith', password: 'pw-bob2' });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'User is disabled' });
  assert.equal((await client(base, { 'X-MyTavern-Token': bobToken }).request('/api/users/me')).status, 403, 'nor its token');
  assert.deepEqual((await (await owner.post('/api/users/list')).json()).map(u => u.handle).sort(), ['alice', 'default-user']);
  assert.equal((await owner.post('/api/users/enable', { handle: 'bob-smith' })).status, 204);
  assert.equal((await bob.post('/api/users/login', { handle: 'bob-smith', password: 'pw-bob2' })).status, 200);
  const all = await (await owner.post('/api/users/get')).json();
  assert.deepEqual(all.map(u => [u.handle, u.admin, u.enabled, u.password]), [['default-user', true, true, false], ['bob-smith', false, true, true], ['alice', false, true, true]]);

  // ---- backup: a zip of the user's folder without its keys ----
  assert.equal((await bob.post('/api/users/backup', { handle: 'alice' })).status, 403);
  res = await alice.post('/api/users/backup', { handle: 'alice' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="alice-\d{8}-\d{6}\.zip"$/);
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const names = Object.keys(zip.files);
  assert.ok(names.includes('settings.json'), 'the settings are in it');
  assert.ok(names.some(n => n.startsWith('characters/OnlyAlice')), 'the cards are in it');
  assert.ok(fs.existsSync(path.join(main.appDir, 'alice', 'script-secrets.json')), 'alice has a key file');
  assert.ok(!names.includes('script-secrets.json') && !names.includes('secrets.json'), 'the keys are not');
  assert.ok(!(await Promise.all(names.filter(n => !zip.files[n].dir).map(n => zip.files[n].async('string')))).some(t => t.includes('sk-alice-0123456789')));

  // ---- reset-settings, then reset-step2 ----
  assert.equal((await alice.post('/api/users/reset-settings', { password: 'wrong' })).status, 403);
  assert.equal((await alice.post('/api/users/reset-settings', { password: 'pw-alice2' })).status, 204);
  assert.notEqual((await (await alice.request('/api/settings')).json()).presetName, 'AlicePreset');
  assert.equal((await alice.post('/api/users/reset-step1')).status, 204);
  const resetCode = codeFrom(server.output(), 'your account reset code is');
  assert.equal((await alice.post('/api/users/reset-step2', { code: resetCode, password: 'wrong' })).status, 400);
  res = await alice.post('/api/users/reset-step2', { code: resetCode === '000000' ? '111111' : '000000', password: 'pw-alice2' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'Incorrect code' });
  assert.equal((await alice.post('/api/users/reset-step2', { code: resetCode, password: 'pw-alice2' })).status, 204);
  assert.equal((await alice.request('/api/characters/OnlyAlice.png')).status, 404, 'the folder was wiped');
  assert.ok((await (await alice.request('/api/presets')).json()).includes('Default'), 'and seeded again as a new user\'s');
  assert.equal((await (await alice.post('/api/secrets/read')).json()).api_key_stability, null);
  assert.equal((await alice.request('/api/users/me')).status, 200, 'the account and its session stay');
  assert.equal((await (await bob.request('/api/characters/Same.png')).json()).data.description, 'BOB_TEXT', 'other users are untouched');

  // ---- deleting ----
  assert.equal((await owner.post('/api/users/delete', { handle: 'default-user' })).status, 400);
  assert.deepEqual(await (await owner.post('/api/users/delete', { handle: 'default-user' })).json(), { error: 'Cannot delete yourself' });
  assert.equal((await owner.post('/api/users/create', { handle: 'carol', name: 'Carol', password: 'pw-carol' })).status, 200);
  assert.equal((await owner.post('/api/users/delete', { handle: 'carol' })).status, 204);
  assert.ok(fs.existsSync(path.join(main.appDir, 'carol')), 'without purge the folder stays');
  assert.equal((await stranger.post('/api/users/login', { handle: 'carol', password: 'pw-carol' })).status, 403);
  assert.equal((await owner.post('/api/users/create', { handle: 'carol', name: 'Carol' })).status, 409, 'and is nobody\'s');
  const bobFolder = path.join(main.appDir, 'bob-smith');
  assert.equal((await owner.post('/api/users/delete', { handle: 'bob-smith', purge: true })).status, 204);
  assert.equal(fs.existsSync(bobFolder), false, 'purge removes the folder');
  assert.equal((await bob.request('/api/users/me')).status, 403);
  assert.equal((await owner.post('/api/users/delete', { handle: 'plugins', purge: true })).status, 404, 'purge reaches only users\' folders');

  // ---- logging out ----
  assert.equal((await alice.post('/api/users/logout')).status, 204);
  assert.equal(alice.jar.size, 0);
  assert.equal((await alice.request('/api/users/me')).status, 403);
  assert.equal((await owner.post('/api/ping?extend=1')).status, 204);
  console.log('main server: ok');

  // ---- discreet login and the 429 ----------------------------------------------------------------------
  const second = await fixture('discreet');
  const discreet = startServer(second, { MYTAVERN_DISCREET_LOGIN: '1' });
  const base2 = await discreet.url;
  const admin2 = client(base2);
  assert.equal((await admin2.request('/login')).status, 302);
  assert.equal((await admin2.post('/api/users/create', { handle: 'eve', name: 'Eve', password: 'pw-eve' })).status, 200);
  res = await client(base2).post('/api/users/list');
  assert.equal(res.status, 204, 'discreet login lists nobody');
  const guesser = client(base2);
  for (let i = 0; i < 5; i++) assert.equal((await guesser.post('/api/users/login', { handle: 'eve', password: `guess-${i}` })).status, 403);
  res = await guesser.post('/api/users/login', { handle: 'eve', password: 'pw-eve' });
  assert.equal(res.status, 429, 'too many tries, even with the right password');
  assert.deepEqual(await res.json(), { error: 'Too many attempts. Try again later or recover your password.' });
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  console.log('discreet server: ok');

  // ---- per-user basic auth -------------------------------------------------------------------------------
  const third = await fixture('basic');
  const basic = startServer(third, { MYTAVERN_AUTH: '', MYTAVERN_USERNAME: 'site', MYTAVERN_PASSWORD: 'site-pw', MYTAVERN_PER_USER_BASIC_AUTH: '1' });
  const base3 = await basic.url;
  const basicHeader = (u, p) => ({ Authorization: `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}` });
  assert.equal((await fetch(`${base3}/api/users/list`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${base3}/api/users/list`, { method: 'POST', headers: basicHeader('site', 'site-pw') })).status, 401, 'the site password is not a user\'s');
  // the default user has no password, so it can't pass per-user basic auth: give it one offline
  basic.child.kill();
  const recover = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/recover.mjs', 'default-user', 'pw-default'], { env: { ...process.env, ST_DATA_DIR: third.stDir, MYTAVERN_DATA_DIR: third.appDir, MYTAVERN_CONFIG: third.configFile }, encoding: 'utf8' });
  assert.equal(recover.status, 0, recover.stderr);
  assert.match(recover.stdout, /User recovered/);
  const basicAgain = startServer(third, { MYTAVERN_AUTH: '', MYTAVERN_USERNAME: 'site', MYTAVERN_PASSWORD: 'site-pw', MYTAVERN_PER_USER_BASIC_AUTH: '1' });
  const base4 = await basicAgain.url;
  const viaBasic = client(base4, basicHeader('default-user', 'pw-default'));
  res = await viaBasic.request('/login');
  assert.equal(res.status, 302, 'the basic-auth login signs the user in');
  assert.equal((await (await viaBasic.request('/api/users/me')).json()).handle, 'default-user');
  console.log('per-user basic auth: ok');

  // ---- a reachable server whose admin has no password refuses to start ----------------------------------
  const fourth = await fixture('refuse');
  const refused = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    env: { ...process.env, ST_DATA_DIR: fourth.stDir, MYTAVERN_DATA_DIR: fourth.appDir, MYTAVERN_CONFIG: fourth.configFile, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_HOST: '0.0.0.0', MYTAVERN_ACCOUNTS: '1' },
    encoding: 'utf8', timeout: 60000,
  });
  assert.equal(refused.status, 1, `exit code ${refused.status}\n${refused.stdout}`);
  assert.doesNotMatch(refused.stdout, /server on/);
  assert.match(refused.stderr, /admins have no password: default-user/);
  assert.match(refused.stderr, /npm run recover -- default-user <password>/);
  console.log('start-up refusal: ok');

  // ---- an instance open to strangers --------------------------------------------------------------------
  mock = await startMock();
  const fifth = await fixture('open');
  const openServer = startServer(fifth, { MYTAVERN_OAUTH_GITHUB_BASE: mock.base, MYTAVERN_OAUTH_DISCORD_BASE: mock.base });
  const base5 = await openServer.url;
  const boss = client(base5);
  assert.equal((await boss.request('/login')).status, 302, 'the only user, an admin without a password, is signed in');
  const saveSettings = async change => {
    const r = await boss.post('/api/users/admin/save-settings', change);
    assert.equal(r.status, 200);
    return r.json();
  };

  // ---- registration ----
  const visitor = client(base5);
  res = await visitor.post('/api/users/register', { name: 'Erin', handle: 'erin', password: 'long-password' });
  assert.equal(res.status, 403, 'registration is off by default');
  assert.deepEqual(await res.json(), { error: 'Registration is closed' });
  assert.deepEqual(await (await visitor.request('/api/users/sign-in-options')).json(), { registration: false, minPasswordLength: 8, providers: [] });
  let view = await saveSettings({ allowRegistration: true, registrationsPerHour: 2, minPasswordLength: 10 });
  assert.equal(view.allowRegistration, true);
  assert.deepEqual(await (await visitor.request('/api/users/sign-in-options')).json(), { registration: true, minPasswordLength: 10, providers: [] });
  res = await visitor.post('/api/users/register', { name: 'Erin', handle: 'erin', password: 'short' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'The password must be at least 10 characters long' });
  assert.equal((await visitor.post('/api/users/register', { name: 'Erin', handle: 'plugins', password: 'long-password' })).status, 409);
  assert.equal(await (await visitor.post('/api/users/register-slugify', { text: 'Érin Ü' })).text(), 'erin-u');
  res = await visitor.post('/api/users/register', { name: 'Erin', handle: 'Erin', password: 'long-password' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { handle: 'erin' });
  const erin = visitor;
  const erinMe = await (await erin.request('/api/users/me')).json();
  assert.equal(erinMe.handle, 'erin');
  assert.equal(erinMe.admin, false, 'a registered user is not an admin');
  assert.equal(erinMe.quota, 0);
  assert(fs.existsSync(path.join(fifth.appDir, 'erin', 'settings.json')), 'with a folder of its own');
  assert.equal((await erin.post('/api/users/admin/get-settings')).status, 403, 'the settings are an admin\'s');
  assert.equal((await erin.post('/api/users/admin/save-settings', { allowRegistration: false })).status, 403);
  assert.equal((await client(base5).post('/api/users/register', { name: 'Two', handle: 'two', password: 'long-password' })).status, 200);
  res = await client(base5).post('/api/users/register', { name: 'Three', handle: 'three', password: 'long-password' });
  assert.equal(res.status, 429, 'two accounts an hour from one address');
  assert.deepEqual(await res.json(), { error: 'Too many accounts were created from this address. Try again later.' });
  await saveSettings({ registrationsPerHour: 0 });
  console.log('registration: ok');

  // ---- private addresses: erin (not an admin) is filtered with the key off; the admin is not ----
  const ownModel = { source: 'custom', baseUrl: `${mock.base}/v1`, model: 'mock-model', key: '' };
  const blocked = /Blocked request to private IP address: 127\.0\.0\.1/;
  const hitsOf = p => mock.hit(p);
  // the connection's adapters, through /api/llm/stream
  const stream = async who => (await who.post('/api/llm/stream', { connection: ownModel, request: { model: 'mock-model', messages: [{ role: 'user', content: 'hi' }] }, meta: { source: 'test' } })).text();
  let before = hitsOf('/v1/chat/completions');
  assert.match(await stream(erin), blocked);
  assert.equal(hitsOf('/v1/chat/completions'), before, 'nothing reached the private server');
  assert.match(await stream(boss), /MOCK_REPLY/);
  assert.equal(hitsOf('/v1/chat/completions'), before + 1, 'the admin\'s request went through');
  // model lists
  res = await erin.post('/api/llm/models', { connection: ownModel });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, blocked);
  assert.deepEqual(await (await boss.post('/api/llm/models', { connection: ownModel })).json(), ['mock-model']);
  // the ST-compatible routes: a custom URL, a reverse proxy
  assert.match((await (await erin.post('/api/backends/chat-completions/status', { chat_completion_source: 'custom', custom_url: `${mock.base}/v1` })).json()).message, blocked);
  assert.deepEqual((await (await boss.post('/api/backends/chat-completions/status', { chat_completion_source: 'custom', custom_url: `${mock.base}/v1` })).json()).data, [{ id: 'mock-model' }]);
  const proxied = { chat_completion_source: 'openai', reverse_proxy: `${mock.base}/v1`, model: 'gpt-x', messages: [{ role: 'user', content: 'hi' }], stream: false };
  before = hitsOf('/v1/chat/completions');
  res = await erin.post('/api/backends/chat-completions/generate', proxied);
  assert.equal(res.status, 502);
  assert.match(JSON.stringify(await res.json()), blocked);
  assert.equal(hitsOf('/v1/chat/completions'), before);
  assert.match(JSON.stringify(await (await boss.post('/api/backends/chat-completions/generate', proxied)).json()), /MOCK_REPLY/);
  // image generation (ST's express code on node-fetch)
  before = hitsOf('/sdapi/v1/options');
  assert.equal((await erin.post('/api/sd/ping', { url: mock.base, auth: '' })).status, 500);
  assert.equal(hitsOf('/sdapi/v1/options'), before);
  assert.equal((await boss.post('/api/sd/ping', { url: mock.base, auth: '' })).status, 200);
  assert.equal(hitsOf('/sdapi/v1/options'), before + 1);
  // vector embeddings and their model list
  const embed = { collectionId: 'c1', source: 'custom', apiUrl: `${mock.base}/v1`, model: 'embed-x', items: [{ hash: 1, text: 'hello', index: 0 }] };
  before = hitsOf('/v1/embeddings');
  res = await erin.post('/api/vector/insert', embed);
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, blocked);
  assert.equal(hitsOf('/v1/embeddings'), before);
  assert.equal((await boss.post('/api/vector/insert', embed)).status, 200);
  assert.equal(hitsOf('/v1/embeddings'), before + 1);
  assert.match(JSON.stringify(await (await erin.post('/api/vector/models', { source: 'custom', apiUrl: `${mock.base}/v1` })).json()), blocked);
  assert.deepEqual(await (await boss.post('/api/vector/models', { source: 'custom', apiUrl: `${mock.base}/v1` })).json(), ['mock-model']);
  // web search: a SearXNG of one's own settings, and a page to visit (never a private one, for anyone)
  for (const who of [erin, boss]) assert.equal((await who.request('/api/settings', { method: 'PATCH', json: { webSearch: { provider: 'searxng', searxngUrl: mock.base } } })).status, 200);
  res = await erin.post('/api/search/searxng', { baseUrl: mock.base, query: 'q' });
  assert.match((await res.json()).error, blocked);
  assert.match((await (await erin.post('/api/search/web', { query: 'q' })).json()).error, blocked);
  assert.equal((await boss.post('/api/search/searxng', { baseUrl: mock.base, query: 'q' })).status, 200);
  for (const who of [erin, boss]) {
    res = await who.post('/api/search/visit', { url: `${mock.base}/` });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /be visited/);
  }
  // content import by URL
  before = hitsOf('/card.json');
  res = await erin.post('/api/content/importURL', { url: `${mock.base}/card.json` });
  assert.equal(res.status, 500);
  assert.match(await res.text(), blocked);
  assert.equal(hitsOf('/card.json'), before);
  assert.equal((await boss.post('/api/content/importURL', { url: `${mock.base}/card.json` })).status, 200);
  // an extension from Git: the host is checked before cloning, and only http(s) is taken
  before = hitsOf('/repo.git/info/refs');
  res = await erin.post('/api/extensions/install', { url: `${mock.base}/repo.git` });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, blocked);
  assert.equal(hitsOf('/repo.git/info/refs'), before, 'Git never ran');
  assert.equal((await erin.post('/api/extensions/install', { url: 'git://127.0.0.1/repo.git' })).status, 400);
  res = await boss.post('/api/extensions/install', { url: `${mock.base}/repo.git` });
  assert.equal(res.status, 500, 'the admin\'s clone reached the mock, which has no repository');
  assert.equal(hitsOf('/repo.git/info/refs'), before + 1);
  console.log('private addresses: ok');

  // ---- GitHub and Discord, against the mock ----
  /** A provider sign-in from the start to where the server sends the browser at the end. */
  const oauth = async (c, provider, user, { link = false, tamper = false, cookieless = false } = {}) => {
    mock.next[provider] = user;
    let r = await c.request(`/api/users/oauth/${provider}${link ? '?intent=link' : ''}`);
    assert.equal(r.status, 302);
    const to = r.headers.get('location');
    if (!to.startsWith(mock.base)) return { end: to };
    const authorize = new URL(to);
    const answer = await fetch(to, { redirect: 'manual' });
    const back = new URL(answer.headers.get('location'));
    if (tamper) back.searchParams.set('state', `${back.searchParams.get('state')}x`);
    r = await (cookieless ? client(base5) : c).request(back.pathname + back.search);
    assert.equal(r.status, 302);
    return { end: r.headers.get('location'), authorize };
  };
  const stranger5 = client(base5);
  assert.deepEqual(await oauth(stranger5, 'github', 'octo'), { end: '/login?noauto=1&oauth=provider-off' }, 'off until the admin sets it up');
  view = await saveSettings({ github: { enabled: true, clientId: 'gh-id', clientSecret: 'gh-secret', createAccounts: false } });
  assert.equal(view.github.hasClientSecret, true);
  assert.equal(JSON.stringify(await (await boss.post('/api/users/admin/get-settings')).json()).includes('gh-secret'), false, 'the secret never comes back');
  assert.deepEqual((await (await stranger5.request('/api/users/sign-in-options')).json()).providers, [{ id: 'github', name: 'GitHub' }]);
  // creation off: an account linked to nobody does not get in
  let flow = await oauth(stranger5, 'github', 'octo');
  assert.equal(flow.end, '/login?noauto=1&oauth=not-linked');
  assert.equal(flow.authorize.searchParams.get('client_id'), 'gh-id');
  assert.equal(flow.authorize.searchParams.get('redirect_uri'), `${base5}/api/users/oauth/callback/github`);
  assert.equal(flow.authorize.searchParams.get('scope'), null, 'GitHub: no scope');
  assert.equal(JSON.parse(mock.seen.findLast(s => s.path === '/login/oauth/access_token').body).client_secret, 'gh-secret');
  // creation on: a new user, signed in, a provider's account without a password
  await saveSettings({ github: { createAccounts: true } });
  const octo = client(base5);
  assert.equal((await oauth(octo, 'github', 'octo')).end, '/');
  const octoMe = await (await octo.request('/api/users/me')).json();
  assert.deepEqual([octoMe.handle, octoMe.name, octoMe.admin, octoMe.password, octoMe.providerOnly], ['octocat', 'Octo Cat', false, false, true]);
  assert.equal(octoMe.oauth.find(p => p.id === 'github').linked, 'octocat');
  // … which is no open door: listed as protected, refused by the login route whatever the password
  assert.equal((await (await stranger5.post('/api/users/list')).json()).find(u => u.handle === 'octocat').password, true);
  for (const password of ['', 'guess']) {
    res = await stranger5.post('/api/users/login', { handle: 'octocat', password });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'Incorrect credentials' });
  }
  // the same GitHub account signs in to the same user
  const octo2 = client(base5);
  assert.equal((await oauth(octo2, 'github', 'octo')).end, '/');
  assert.equal((await (await octo2.request('/api/users/me')).json()).handle, 'octocat');
  assert.equal((await (await boss.post('/api/users/get')).json()).filter(u => u.providers.includes('github')).length, 1);
  // a password makes it an ordinary account, which keeps its link
  assert.equal((await octo.post('/api/users/change-password', { handle: 'octocat', oldPassword: '', newPassword: 'octo-password' })).status, 204);
  assert.equal((await stranger5.post('/api/users/login', { handle: 'octocat', password: 'octo-password' })).status, 200);
  assert.equal((await (await octo.request('/api/users/me')).json()).oauth.find(p => p.id === 'github').linked, 'octocat');
  // a disabled user does not get in by its provider either
  assert.equal((await boss.post('/api/users/disable', { handle: 'octocat' })).status, 204);
  assert.equal((await oauth(client(base5), 'github', 'octo')).end, '/login?noauto=1&oauth=disabled');
  assert.equal((await boss.post('/api/users/enable', { handle: 'octocat' })).status, 204);
  // linking: erin links her GitHub account, not octocat's, and unlinks it
  assert.equal((await oauth(erin, 'github', 'other', { link: true })).end, '/?oauth=linked');
  assert.equal((await (await erin.request('/api/users/me')).json()).oauth.find(p => p.id === 'github').linked, 'erin-gh');
  assert.equal((await oauth(client(base5), 'github', 'other')).end, '/', 'and signs in with it');
  assert.equal((await oauth(erin, 'github', 'octo', { link: true })).end, '/?oauth=taken');
  assert.equal((await erin.post('/api/users/oauth/unlink', { provider: 'github' })).status, 204);
  assert.equal((await (await erin.request('/api/users/me')).json()).oauth.find(p => p.id === 'github').linked, null);
  assert.equal((await erin.post('/api/users/oauth/unlink', { provider: 'github' })).status, 404);
  // a state that was changed, or that this browser never had, and a "no" at the provider
  assert.equal((await oauth(client(base5), 'github', 'ghost', { tamper: true })).end, '/login?noauto=1&oauth=state');
  assert.equal((await oauth(client(base5), 'github', 'ghost', { cookieless: true })).end, '/login?noauto=1&oauth=state');
  assert.equal((await client(base5).request('/api/users/oauth/callback/github?code=github:ghost&state=nothing')).headers.get('location'), '/login?noauto=1&oauth=state');
  mock.deny = true;
  assert.equal((await oauth(client(base5), 'github', 'ghost')).end, '/login?noauto=1&oauth=denied');
  mock.deny = false;
  // the provider failing: a short code on the page, its text in the server's log only
  flow = await oauth(client(base5), 'github', 'boom');
  assert.equal(flow.end, '/login?noauto=1&oauth=failed');
  assert.equal(await (await client(base5).request('/api/users/list')).text().then(t => t.includes('SECRET-DETAIL')), false);
  assert.equal((await (await boss.post('/api/users/get')).json()).some(u => u.handle === 'ghost'), false, 'no user for the failed ones');
  // Discord: the server and role checks, with the least scopes
  await saveSettings({ discord: { enabled: true, clientId: 'dc-id', clientSecret: 'dc-secret', createAccounts: true, allowedGuildIds: ['111'], requiredRoleIds: ['900'] } });
  const disco = client(base5);
  flow = await oauth(disco, 'discord', 'ok');
  assert.equal(flow.end, '/');
  assert.equal(flow.authorize.searchParams.get('scope'), 'identify guilds.members.read');
  const discoMe = await (await disco.request('/api/users/me')).json();
  assert.deepEqual([discoMe.handle, discoMe.name, discoMe.providerOnly], ['disco', 'Disco Fan', true]);
  assert.equal((await oauth(client(base5), 'discord', 'norole')).end, '/login?noauto=1&oauth=guild', 'in the server without the role');
  assert.equal((await oauth(client(base5), 'discord', 'outsider')).end, '/login?noauto=1&oauth=guild', 'not in the server');
  await saveSettings({ discord: { requiredRoleIds: [] } });
  assert.equal((await oauth(client(base5), 'discord', 'norole')).end, '/', 'any member, once no role is required');
  // the only way into a provider's account is not unlinked
  res = await disco.post('/api/users/oauth/unlink', { provider: 'discord' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Set a password first/);
  console.log('GitHub and Discord: ok');

  // ---- storage quotas ----
  // a new user's folder has the built-ins: the quota is a megabyte or two over what she uses now
  const MB = 1024 * 1024;
  const erinStart = (await (await erin.request('/api/users/me?usage=1')).json()).usage;
  assert(erinStart > 0, `measured: ${erinStart}`);
  const quotaMb = Math.ceil(erinStart / MB) + 1;
  await saveSettings({ defaultQuotaMb: quotaMb });
  const erinNow = await (await erin.request('/api/users/me?usage=1')).json();
  assert.equal(erinNow.quota, quotaMb * MB, 'users who are not admins have the default');
  assert.equal((await (await boss.request('/api/users/me')).json()).quota, 0, 'admins have none');
  assert.equal((await erin.post('/api/characters', card('Mine', 'x'))).status, 200);
  assert.equal((await erin.request('/api/chats/Mine.png/c1', { method: 'PUT', json: { header: { user_name: 'E', character_name: 'Mine', chat_metadata: {} }, messages: [] } })).status, 200);
  // an upload that takes her over (allowed: she was under), then the next request that adds data is refused
  const big = Buffer.alloc(2100 * 1024, 7).toString('base64');
  assert.equal((await erin.post('/api/files/upload', { name: 'big.bin', data: big })).status, 200);
  await new Promise(r => setTimeout(r, 1100));
  const quotaError = new RegExp(`^Storage quota exceeded: \\d+\\.\\d of ${quotaMb} MB used$`);
  const refusedWith = async (label, r) => {
    assert.equal(r.status, 413, label);
    assert.match((await r.json()).error, quotaError, label);
  };
  const form = (fields, file, name = 'f.png') => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    if (file) f.append(file, new Blob([Buffer.from('iVBORw0KGgo=', 'base64')], { type: 'image/png' }), name);
    return f;
  };
  const multipart = (p, fields, file, name) => erin.request(p, { method: 'POST', body: form(fields, file, name) });
  await refusedWith('create a card', await erin.post('/api/characters', card('More', 'x')));
  await refusedWith('import a card', await multipart('/api/characters/import', {}, 'file', 'c.json'));
  await refusedWith('save a card', await erin.request('/api/characters/Mine.png', { method: 'PUT', json: card('Mine', 'changed') }));
  await refusedWith('save a world book', await erin.request('/api/worlds/Book', { method: 'PUT', json: { entries: {} } }));
  await refusedWith('save a preset', await erin.request('/api/presets/P', { method: 'PUT', json: { prompts: [] } }));
  await refusedWith('save a chat', await erin.request('/api/chats/Mine.png/c1', { method: 'PUT', json: { header: { user_name: 'E', character_name: 'Mine', chat_metadata: {} }, messages: [] } }));
  await refusedWith('save a chat (ST)', await erin.post('/api/chats/save', { avatar_url: 'Mine.png', file_name: 'c1', chat: [{}] }));
  await refusedWith('import a chat', await multipart('/api/chats/import', { avatar_url: 'Mine.png', file_type: 'jsonl' }, 'avatar', 'c.jsonl'));
  await refusedWith('upload a persona picture', await multipart('/api/avatars/upload', {}, 'avatar'));
  await refusedWith('upload a background', await multipart('/api/backgrounds/upload', {}, 'avatar', 'bg.png'));
  await refusedWith('upload a file', await erin.post('/api/files/upload', { name: 'more.txt', data: 'eA==' }));
  await refusedWith('upload an image', await erin.post('/api/images/upload', { image: 'eA==', format: 'png' }));
  await refusedWith('upload a sprite', await multipart('/api/sprites/upload', { name: 'Mine', label: 'joy' }, 'avatar', 'joy.png'));
  await refusedWith('install an extension', await erin.post('/api/extensions/install', { url: 'https://example.invalid/x.git' }));
  await refusedWith('insert vectors', await erin.post('/api/vector/insert', embed));
  const erinScratch = (await (await erin.request('/api/files/folders?chat=q1')).json()).scratch;
  // (her blocked requests above are in her usage ledger as errors)
  const erinUsage = (await (await erin.request('/api/usage')).json()).length;
  await refusedWith('write a file (tools)', await erin.request(`/api/files/write?path=${encodeURIComponent(`${erinScratch}/n.txt`)}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' } }));
  await refusedWith('generate (myTavern)', await erin.post('/api/llm/stream', { connection: { source: 'mock', baseUrl: '', model: 'mock', key: '' }, request: { messages: [{ role: 'user', content: 'hi' }] } }));
  await refusedWith('generate (ST)', await erin.post('/api/backends/chat-completions/generate', { chat_completion_source: 'mock', messages: [{ role: 'user', content: 'hi' }] }));
  await refusedWith('generate an image', await erin.post('/api/sd/generate', { prompt: 'x' }));
  assert.equal((await (await erin.request('/api/usage')).json()).length, erinUsage, 'no generation reached the model');
  // reads, deletes, settings, the password, the backup stay open
  assert.equal((await erin.request('/api/characters')).status, 200);
  assert.equal((await erin.post('/api/characters/all')).status, 200);
  assert.equal((await erin.request('/api/chats/Mine.png/c1')).status, 200);
  assert.equal((await erin.request('/api/settings', { method: 'PATCH', json: { presetName: 'Default' } })).status, 200);
  assert.equal((await erin.post('/api/users/change-password', { handle: 'erin', oldPassword: 'long-password', newPassword: 'longer-password' })).status, 204);
  res = await erin.post('/api/users/backup', { handle: 'erin' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  await res.arrayBuffer();
  const erinRow = (await (await boss.post('/api/users/get')).json()).find(u => u.handle === 'erin');
  assert(erinRow.usage > quotaMb * MB && erinRow.quota === quotaMb * MB && erinRow.quotaMb === null, JSON.stringify(erinRow));
  assert.equal((await erin.request('/api/chats/Mine.png/c1', { method: 'DELETE' })).status, 200);
  assert.equal((await erin.post('/api/files/delete', { path: '/user/files/big.bin' })).status, 200);
  // after deleting, the next request measures again and is let in
  await new Promise(r => setTimeout(r, 3100));
  assert.equal((await erin.post('/api/characters', card('Again', 'x'))).status, 200);
  // an admin's own quota: a generation refused before the model is called
  assert.equal((await boss.post('/api/users/admin/set-quota', { handle: 'default-user', quotaMb: 0.1 })).status, 204);
  before = hitsOf('/v1/chat/completions');
  res = await boss.post('/api/llm/stream', { connection: ownModel, request: { model: 'mock-model', messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /^Storage quota exceeded: [\d.]+ of 0\.1 MB used$/);
  assert.equal(hitsOf('/v1/chat/completions'), before, 'the model was not called');
  assert.equal((await boss.post('/api/users/admin/set-quota', { handle: 'default-user', quotaMb: null })).status, 204);
  assert.match(await stream(boss), /MOCK_REPLY/);
  assert.equal(hitsOf('/v1/chat/completions'), before + 1);
  // a user's own quota wins over the default; 0 is none
  assert.equal((await boss.post('/api/users/admin/set-quota', { handle: 'erin', quotaMb: 0 })).status, 204);
  assert.equal((await (await erin.request('/api/users/me')).json()).quota, 0);
  assert.equal((await boss.post('/api/users/admin/set-quota', { handle: 'erin', quotaMb: -1 })).status, 400);
  assert.equal((await erin.post('/api/users/admin/set-quota', { handle: 'erin', quotaMb: 100 })).status, 403);
  console.log('storage quotas: ok');

  console.log('Accounts test passed');
} finally {
  for (const child of servers) child.kill();
  mock?.close();
}
