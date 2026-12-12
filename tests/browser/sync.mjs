// Backup import and sync over HTTP, between real servers in isolated folders (data/browser-sync/*): pairing by
// code; syncs both ways with changes, conflicts (a card, a chat carried on, a chat forked), a deletion and undo;
// secrets and extensions only when ticked on both; the automatic run after a change and the periodic check; a page
// open on the receiving server taking in a new chat; the same two servers through an S3 bucket (an in-process
// mock), two writers at once; the backup import; unpairing; and, on a third server with accounts and a site
// password, the pairing key confined to the sync routes and the private-address rule for users who are not admins.
// A browser only where a page is checked, and for screenshots of the panel (data/browser-sync/shots).
//
//   npm run test:browser:sync          (MYTAVERN_WEB_DIR: a build of the page; default data/browser-sync/web)
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
const { prepareFixture } = await import('./prepare.ts');
const { startMockS3 } = await import('../sync-s3-mock.ts');
const { readCardFromPng } = await import('../../src/server/png.ts');

const ROOT = path.resolve('data/browser-sync');
const webDir = process.env.MYTAVERN_WEB_DIR || (fs.existsSync(path.join(ROOT, 'web', 'index.html')) ? path.join(ROOT, 'web') : '');
assert(webDir, 'Build the page first: npx vite build --outDir D:/myTavern/data/browser-sync/web --emptyOutDir (or set MYTAVERN_WEB_DIR)');
const SHOTS = path.join(ROOT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
// short timers and pairing codes (the panel's wording and the docs give the real ones)
const SYNC_ENV = { MYTAVERN_SYNC_DELAY_MS: '1500', MYTAVERN_SYNC_INTERVAL_MS: '5000', MYTAVERN_SYNC_CODE_MS: '4000' };

/** A fixture of its own: the data folder started over, a config file of its own. */
async function fixture(name) {
  fs.rmSync(path.join(ROOT, name, 'app'), { recursive: true, force: true });
  const { stDir, appDir } = await prepareFixture(path.join(ROOT, name));
  return { stDir, appDir, userDir: path.join(appDir, 'default-user'), configFile: path.join(ROOT, name, 'config.json') };
}

const servers = [];
/** every server's output, printed when the test fails */
const outputs = [];
function startServer(f, { env = {}, config = {} } = {}) {
  fs.writeFileSync(f.configFile, JSON.stringify(config));
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, ST_DATA_DIR: f.stDir, MYTAVERN_DATA_DIR: f.appDir, MYTAVERN_CONFIG: f.configFile, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off',
      MYTAVERN_LOG: 'off', MYTAVERN_ACCOUNTS: '0', MYTAVERN_WEB_DIR: webDir, ...SYNC_ENV, ...env,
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
  const stop = () => new Promise(resolve => { child.once('exit', resolve); child.kill(); });
  outputs.push(() => `---- ${f.appDir}\n${output.slice(-4000)}`);
  return { child, url, output: () => output, stop };
}

/** An HTTP client with a cookie jar. */
function client(base, extraHeaders = {}) {
  const jar = new Map();
  const request = async (p, { method = 'GET', json, body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method, redirect: 'manual',
      headers: { ...extraHeaders, ...headers, ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: json !== undefined ? JSON.stringify(json) : body,
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const [name, ...value] = pair.split('=');
      jar.set(name.trim(), value.join('='));
    }
    return res;
  };
  const call = async (p, opts) => {
    const res = await request(p, opts);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
  return {
    base, request, call,
    get: p => call(p),
    post: (p, json = {}) => call(p, { method: 'POST', json }),
    put: (p, json) => call(p, { method: 'PUT', json }),
    patch: (p, json) => call(p, { method: 'PATCH', json }),
    del: p => call(p, { method: 'DELETE' }),
  };
}

const enc = encodeURIComponent;
const until = async (test, ms = 15000, what = 'condition') => {
  const end = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(r => setTimeout(r, 200));
  }
};
const header = { user_name: 'User', character_name: 'Mira', create_date: '2026-12-12@10h00m00s', chat_metadata: {} };
const message = (n, text = `message ${n}`) => ({ name: n % 2 ? 'User' : 'Mira', is_user: !!(n % 2), is_system: false, send_date: `2026-12-12T10:0${n}:00Z`, mes: text, extra: {} });
const worlds = async c => (await c.get('/api/worlds')).data;
const run = async (c, id) => {
  const res = await c.post(`/api/sync/remotes/${enc(id)}/run`);
  assert.equal(res.status, 200, `run: ${JSON.stringify(res.data)}`);
  assert(res.data.result, 'the run finished within the request');
  return res.data.result;
};
const readKey = (userDir, remoteId) => JSON.parse(fs.readFileSync(path.join(userDir, 'sync', 'secrets.json'), 'utf8'))[remoteId]?.key;
const bearer = (key, extra = {}) => ({ authorization: `Bearer ${key}`, ...extra });

let browser;
let mock;
try {
  // ---- two servers, accounts off -------------------------------------------------------------------------
  const fa = await fixture('a');
  const fb = await fixture('b');
  const A = startServer(fa), B = startServer(fb);
  const a = client(await A.url), b = client(await B.url);
  console.log('A on', a.base, '· B on', b.base);
  for (const [c, f] of [[a, fa], [b, fb]]) assert.equal(path.resolve((await c.get('/api/bootstrap')).data.st.dir), f.stDir, 'Refusing to touch data that is not the fixture\'s');

  // what each side starts with
  const mira = await a.post('/api/characters', { name: 'Mira', data: { name: 'Mira', description: 'from A', first_mes: 'Hello.' } });
  assert.equal(mira.status, 200);
  const avatar = mira.data.avatar;
  assert.equal((await a.put('/api/worlds/AWorld', { entries: { 0: { uid: 0, key: ['a'], content: 'A1' } } })).status, 200);
  assert.equal((await b.put('/api/worlds/BWorld', { entries: { 0: { uid: 0, key: ['b'], content: 'B1' } } })).status, 200);

  // ---- pairing by code ---------------------------------------------------------------------------------
  let res = await b.post('/api/sync/remotes', { kind: 'mytavern', url: a.base, code: 'ZZZZ-ZZZZ', name: 'A' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /not valid/);
  res = await a.post('/api/sync/pairing-code');
  assert.equal(res.status, 200);
  assert.match(res.data.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert(res.data.addresses.includes(a.base), `the addresses name this server: ${res.data.addresses}`);
  const code = res.data.code;
  res = await b.post('/api/sync/remotes', { kind: 'mytavern', url: a.base.replace('http://', ''), code: code.toLowerCase(), name: 'Desk A' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.remotes.length, 1);
  const lan = res.data.remotes[0];
  assert.equal(lan.url, a.base);
  assert.equal(lan.name, 'Desk A');
  assert.equal(res.data.options.auto, true, 'automatic sync is on once a remote is set up');
  assert(!JSON.stringify(res.data).includes(readKey(fb.userDir, lan.id)), 'the key never goes to the page');
  res = await b.post('/api/sync/remotes', { kind: 'mytavern', url: a.base, code, name: 'again' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /used already/);
  const late = (await a.post('/api/sync/pairing-code')).data.code;
  await new Promise(r => setTimeout(r, 4500));
  res = await b.post('/api/sync/remotes', { kind: 'mytavern', url: a.base, code: late, name: 'late' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /expired/);
  res = await a.get('/api/sync');
  assert.equal(res.data.peers.length, 1, 'A records the pairing');
  assert(!('keyHash' in res.data.peers[0]));
  // the manual steps first: the timers wait
  assert.equal((await b.patch('/api/sync/options', { auto: false })).data.options.auto, false);
  console.log('pairing: wrong, used and expired codes refused, one pairing made');

  // ---- a first sync both ways, then a change on each side --------------------------------------------------
  let result = await run(b, lan.id);
  assert.equal(result.ok, true, result.error);
  assert(result.received >= 2 && result.sent >= 1, JSON.stringify(result));
  assert((await worlds(a)).includes('BWorld'));
  assert((await worlds(b)).includes('AWorld'));
  assert.equal((await b.get(`/api/characters/${enc(avatar)}`)).data.data.description, 'from A');
  assert.equal((await a.put('/api/worlds/AWorld', { entries: { 0: { uid: 0, key: ['a'], content: 'A2' } } })).status, 200);
  assert.equal((await b.put('/api/worlds/BWorld2', { entries: {} })).status, 200);
  result = await run(b, lan.id);
  assert.deepEqual([result.ok, result.received, result.sent], [true, 1, 1], JSON.stringify(result));
  assert.equal((await b.get('/api/worlds/AWorld')).data.entries[0].content, 'A2');
  assert((await worlds(a)).includes('BWorld2'));
  console.log('first sync and a change on each side: ok');

  // ---- a card changed on both sides: the newer wins, the other is kept in the backups ------------------------
  const card = async (c, description) => {
    const now = (await c.get(`/api/characters/${enc(avatar)}`)).data;
    assert.equal((await c.put(`/api/characters/${enc(avatar)}`, { ...now, data: { ...now.data, description } })).status, 200);
  };
  await card(a, 'edited on A first');
  await new Promise(r => setTimeout(r, 300));
  await card(b, 'edited on B later');
  result = await run(b, lan.id);
  assert.equal(result.conflicts, 1, JSON.stringify(result));
  assert.equal((await a.get(`/api/characters/${enc(avatar)}`)).data.data.description, 'edited on B later');
  const keptOnA = fs.readdirSync(path.join(fa.userDir, 'backups', 'sync')).map(run => path.join(fa.userDir, 'backups', 'sync', run, 'files', 'characters', avatar)).filter(p => fs.existsSync(p));
  assert(keptOnA.some(p => readCardFromPng(fs.readFileSync(p))?.data?.description === 'edited on A first'), 'A keeps its losing version in backups/sync');
  console.log('card conflict: newer wins, loser in backups/sync');

  // ---- a chat changed on both sides: carried on (the longer wins), then forked (both kept) ---------------------
  const chat = async (c, messages) => assert.equal((await c.put(`/api/chats/${enc(avatar)}/Talk`, { header, messages })).status, 200);
  const chatsOf = async c => (await c.get(`/api/characters/${enc(avatar)}/chats`)).data.map(x => x.file).sort();
  await chat(b, [message(0)]);
  await run(b, lan.id);
  await chat(a, [message(0), message(1), message(2)]);
  await chat(b, [message(0), message(1)]);
  result = await run(b, lan.id);
  assert.equal(result.conflicts, 0, JSON.stringify(result));
  assert.equal((await b.get(`/api/chats/${enc(avatar)}/Talk`)).data.messages.length, 3);
  assert.deepEqual(await chatsOf(b), ['Talk']);
  await chat(a, [message(0), message(1), message(2), message(3, 'A went this way')]);
  await chat(b, [message(0), message(1), message(2), message(3, 'B went that way')]);
  result = await run(b, lan.id);
  assert.equal(result.conflicts, 1, JSON.stringify(result));
  const forked = await chatsOf(b);
  assert.equal(forked.length, 2, `two chats on B: ${forked}`);
  assert.deepEqual(await chatsOf(a), forked, 'and the same two on A');
  const fork = forked.find(f => f !== 'Talk');
  assert.match(fork, /^Talk \(Desk A \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)$/);
  assert.equal((await a.get(`/api/chats/${enc(avatar)}/Talk`)).data.messages.at(-1).mes, 'B went that way');
  assert.equal((await b.get(`/api/chats/${enc(avatar)}/${enc(fork)}`)).data.messages.at(-1).mes, 'A went this way');
  console.log('chats: prefix taken without a copy; fork kept on both sides as', fork);

  // ---- a deletion travels; undo brings it back, and the next sync carries that over ---------------------------
  assert.equal((await a.del('/api/worlds/BWorld2')).status, 200);
  result = await run(b, lan.id);
  assert.equal(result.deletedHere, 1, JSON.stringify(result));
  assert(!(await worlds(b)).includes('BWorld2'));
  res = await b.post(`/api/sync/remotes/${enc(lan.id)}/undo`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert((await worlds(b)).includes('BWorld2'), 'undo restores the deleted book');
  assert.equal((await b.post(`/api/sync/remotes/${enc(lan.id)}/undo`)).status, 409, 'nothing more to undo');
  result = await run(b, lan.id);
  assert.equal(result.sent, 1, JSON.stringify(result));
  assert((await worlds(a)).includes('BWorld2'), 'the restored book goes back to A');
  console.log('delete travels; undo restores and propagates');

  // ---- secrets and extensions: only when both sides ticked them -----------------------------------------------
  assert.equal((await b.post('/api/secrets/stscript', { key: 'api_key_openai', action: 'write', value: 'sk-sync-test', label: 'synced' })).status, 200);
  fs.mkdirSync(path.join(fb.userDir, 'extensions', 'sync-test-ext'), { recursive: true });
  fs.writeFileSync(path.join(fb.userDir, 'extensions', 'sync-test-ext', 'manifest.json'), '{"display_name":"Sync test"}');
  const travelled = () => [fs.existsSync(path.join(fa.userDir, 'script-secrets.json')), fs.existsSync(path.join(fa.userDir, 'extensions', 'sync-test-ext', 'manifest.json'))];
  await run(b, lan.id);
  assert.deepEqual(travelled(), [false, false], 'not ticked: nothing');
  await b.patch('/api/sync/options', { secrets: true, extensions: true });
  await run(b, lan.id);
  assert.deepEqual(travelled(), [false, false], 'ticked on one side only: nothing');
  await a.patch('/api/sync/options', { secrets: true, extensions: true });
  await run(b, lan.id);
  assert.deepEqual(travelled(), [true, true], 'ticked on both: they travel');
  assert.match(fs.readFileSync(path.join(fa.userDir, 'script-secrets.json'), 'utf8'), /sk-sync-test/);
  await a.patch('/api/sync/options', { secrets: false, extensions: false });
  await b.patch('/api/sync/options', { secrets: false, extensions: false });
  console.log('secrets and extensions travel only when ticked on both');

  // ---- a page open on B takes in a chat the sync brings ---------------------------------------------------------
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
  await context.addInitScript(() => { try { if (!sessionStorage.getItem('mt-test-lang')) localStorage.setItem('language', 'en'); } catch {} });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('Page error:', String(e)));
  await page.goto(b.base);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0, null, { timeout: 60000 });
  await page.evaluate(async name => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.name === name));
  }, 'Mira');
  await page.waitForTimeout(1500);
  assert.equal((await a.put(`/api/chats/${enc(avatar)}/NewFromA`, { header, messages: [message(0, 'a new chat from A')] })).status, 200);
  const reread = page.waitForResponse(r => r.request().method() === 'GET' && decodeURIComponent(new URL(r.url()).pathname) === `/api/characters/${avatar}/chats`, { timeout: 20000 });
  await run(b, lan.id);
  const list = await (await reread).json();
  assert(list.some(x => x.file === 'NewFromA'), 'the page read the chat list again and has the new chat');
  console.log('a page open on B took in the new chat without a reload');

  // ---- the automatic run after a change, and the periodic check -------------------------------------------------
  await b.patch('/api/sync/options', { auto: true });
  assert.equal((await b.put('/api/worlds/AutoFromB', { entries: {} })).status, 200);
  await until(async () => (await worlds(a)).includes('AutoFromB'), 15000, 'the automatic sync after a change on B');
  assert.equal((await a.put('/api/worlds/AutoFromA', { entries: {} })).status, 200);
  await until(async () => (await worlds(b)).includes('AutoFromA'), 20000, 'the periodic check bringing A\'s change');
  await b.patch('/api/sync/options', { auto: false });
  await until(async () => !(await b.get('/api/sync')).data.running, 15000, 'the timers\' run to end');
  console.log('automatic: a change on B synced on its own; A\'s change came with the periodic check');

  // ---- the same two through an S3 bucket ------------------------------------------------------------------------
  mock = await startMockS3();
  const s3 = { endpoint: mock.url, region: 'us-east-1', bucket: 'test-bucket', prefix: 'mt/', pathStyle: true, accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'S3CR3T-access-key-value', passphrase: 'a long passphrase' };
  res = await b.post('/api/sync/s3-test', s3);
  assert.deepEqual(res.data, { ok: true, existing: false });
  res = await b.post('/api/sync/remotes', { kind: 's3', name: 'Bucket', ...s3 });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const bucketB = res.data.remotes.find(r => r.kind === 's3');
  assert(!JSON.stringify(res.data).includes(s3.secretAccessKey) && !JSON.stringify(res.data).includes(s3.passphrase), 'the bucket\'s secrets never go to the page');
  res = await a.post('/api/sync/s3-test', { ...s3, passphrase: 'not it' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /passphrase is not the one/);
  res = await a.post('/api/sync/s3-test', s3);
  assert.deepEqual(res.data, { ok: true, existing: true });
  const bucketA = (await a.post('/api/sync/remotes', { kind: 's3', name: 'Bucket', ...s3 })).data.remotes.find(r => r.kind === 's3');
  assert.equal((await run(b, bucketB.id)).ok, true);
  assert.equal((await run(a, bucketA.id)).ok, true);
  // each changes something, and both sync at the same moment
  await a.put('/api/worlds/S3FromA', { entries: {} });
  await b.put('/api/worlds/S3FromB', { entries: {} });
  const [ra, rb] = await Promise.all([run(a, bucketA.id), run(b, bucketB.id)]);
  assert(ra.ok && rb.ok, `${ra.error} ${rb.error}`);
  await run(a, bucketA.id);
  await run(b, bucketB.id);
  for (const c of [a, b]) for (const name of ['S3FromA', 'S3FromB']) assert((await worlds(c)).includes(name), `${name} on ${c.base}`);
  assert.equal(mock.unsigned, 0, 'every request to the bucket was signed');
  assert([...mock.objects.keys()].every(k => /^mt\/(mytavern-sync\.json|manifest|objects\/[0-9a-f]{64})$/.test(k)), 'the object names say nothing');
  console.log('S3: set up, wrong passphrase told, two writers at once both kept;', mock.log.filter(l => l.status === 412 && l.key === 'mt/manifest').length, 'manifest write(s) had to be merged');

  // ---- screenshots of the panel ------------------------------------------------------------------------------------
  const openPanel = async p => {
    await p.locator('#user-settings-button .drawer-toggle').click();
    await p.locator('#mt_backup_sync_button').click();
    await p.locator('#mt_backup_sync #mt_bs_remotes').waitFor({ timeout: 15000 });
    await p.waitForTimeout(500);
  };
  const shoot = async (lang, viewport, name, extra) => {
    const ctx = await browser.newContext({ viewport, locale: lang === 'en' ? 'en-US' : 'zh-CN', isMobile: viewport.width < 600, hasTouch: viewport.width < 600, userAgent: viewport.width < 600 ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' : undefined });
    await ctx.addInitScript(language => { try { localStorage.setItem('language', language); } catch {} }, lang);
    const p = await ctx.newPage();
    await p.goto(b.base);
    await p.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0, null, { timeout: 60000 });
    await openPanel(p);
    if (extra) await extra(p);
    await p.screenshot({ path: path.join(SHOTS, name) });
    await ctx.close();
  };
  await shoot('en', { width: 1400, height: 960 }, 'panel-en-desktop.png');
  await shoot('en', { width: 390, height: 844 }, 'panel-en-phone.png');
  await shoot('zh-cn', { width: 1400, height: 960 }, 'panel-zh-desktop.png', async p => { await p.locator('#mt_bs_code').click(); await p.locator('#mt_bs_pairing').waitFor(); await p.locator('#mt_bs_add_mytavern').click(); });
  await shoot('zh-cn', { width: 390, height: 844 }, 'panel-zh-phone.png', async p => { await p.locator('#mt_bs_add_s3').click(); await p.locator('#mt_bs_s3_form').scrollIntoViewIfNeeded(); });
  console.log('screenshots in', SHOTS);

  // ---- the backup import: the data replaced, a copy of what was there kept, the page reloads ----------------------
  const backup = await b.request('/api/users/backup', { method: 'POST', json: { handle: 'default-user' } });
  assert.equal(backup.status, 200);
  assert.equal(backup.headers.get('content-type'), 'application/zip');
  const zipped = Buffer.from(await backup.arrayBuffer());
  const zip = await JSZip.loadAsync(zipped);
  assert(!zip.file('sync/secrets.json'), 'the download leaves the sync\'s keys out');
  await b.put('/api/worlds/AfterExport', { entries: {} });
  const reloaded = page.waitForEvent('load', { timeout: 30000 });
  res = await b.call('/api/sync/import?secrets=0', { method: 'POST', body: zipped, headers: { 'Content-Type': 'application/zip' } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.ok, true);
  assert(!(await worlds(b)).includes('AfterExport'), 'the import replaced the data');
  assert((await worlds(b)).includes('S3FromA'), 'with what the backup had');
  const copy = path.join(fb.userDir, ...res.data.backup.split('/'));
  assert(fs.existsSync(copy), 'the copy of what was there is kept');
  assert.match(path.basename(copy), /^before-import-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.zip$/);
  assert((await JSZip.loadAsync(fs.readFileSync(copy))).file('worlds/AfterExport.json'), 'and it has what the import replaced');
  await reloaded;
  assert.equal((await b.get('/api/sync')).data.remotes.length, 2, 'the pairings stay through an import');
  console.log('import: data replaced, copy kept at', res.data.backup, '· the open page reloaded');

  // ---- unpairing ends it on both sides ------------------------------------------------------------------------------
  const lanKey = readKey(fb.userDir, lan.id);
  assert.equal((await client(a.base, bearer(lanKey)).get('/api/sync/remote/hello')).status, 200);
  res = await b.del(`/api/sync/remotes/${enc(lan.id)}`);
  assert.equal(res.status, 200);
  assert.equal((await a.get('/api/sync')).data.peers.length, 0, 'A forgot the pairing too');
  assert.equal((await client(a.base, bearer(lanKey)).get('/api/sync/remote/hello')).status, 401, 'the old key is refused');
  console.log('unpairing: both sides forget it, the key is refused');
  await A.stop();

  // ---- accounts on, a site password: the key confined; the private-address rule ---------------------------------------
  const fc = await fixture('c');
  const site = { authorization: `Basic ${Buffer.from('site:site-pass').toString('base64')}` };
  const accountEnv = { MYTAVERN_ACCOUNTS: '1', MYTAVERN_AUTH: '', MYTAVERN_USERNAME: 'site', MYTAVERN_PASSWORD: 'site-pass' };
  let C = startServer(fc, { env: accountEnv });
  const cBase = await C.url;
  const owner = client(cBase, site);
  assert.equal((await owner.request('/login')).status, 302, 'the only user signs in');
  assert.equal((await owner.post('/api/users/create', { handle: 'bob', name: 'Bob', password: 'pw-bob' })).status, 200);
  const bob = client(cBase, site);
  assert.equal((await bob.post('/api/users/login', { handle: 'bob', password: 'pw-bob' })).status, 200);
  // a user who is not an admin: no private address
  const A2 = startServer(fa);
  const a2 = client(await A2.url);
  res = await bob.post('/api/sync/remotes', { kind: 'mytavern', url: a2.base, code: 'ABCD-EFGH', name: 'A' });
  assert.equal(res.status, 403);
  assert.match(res.data.error, /private or local address/);
  res = await bob.post('/api/sync/s3-test', s3);
  assert.equal(res.status, 403);
  assert.equal((await bob.get('/api/sync')).data.privateAllowed, false);
  await C.stop();
  C = startServer(fc, { env: accountEnv, config: { sync: { allowPrivateAddressesForUsers: true } } });
  const c = client(await C.url, site);
  assert.equal((await c.post('/api/users/login', { handle: 'bob', password: 'pw-bob' })).status, 200);
  assert.equal((await c.get('/api/sync')).data.privateAllowed, true);
  res = await c.post('/api/sync/remotes', { kind: 'mytavern', url: a2.base, code: (await a2.post('/api/sync/pairing-code')).data.code, name: 'A' });
  assert.equal(res.status, 200, `allowed with the config key: ${JSON.stringify(res.data)}`);
  // B pairs with bob's account on C (a different handle), past the site password
  res = await b.post('/api/sync/remotes', { kind: 'mytavern', url: c.base, code: (await c.post('/api/sync/pairing-code')).data.code, name: 'Bob on C' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const toC = res.data.remotes.find(r => r.name === 'Bob on C');
  const key = readKey(fb.userDir, toC.id);
  assert.match(key, /^mts1\.bob\./);
  const keyed = client(c.base, bearer(key));
  assert.equal((await keyed.get('/api/sync/remote/hello')).status, 200, 'the key passes the site password on the sync routes');
  assert.equal((await keyed.get('/api/bootstrap')).status, 401, 'and nowhere else');
  assert.equal((await keyed.get('/api/sync')).status, 401);
  assert.equal((await keyed.post('/api/users/me')).status, 401);
  for (const bad of ['vectors/x.json', '../../_storage/x', 'sync/secrets.json', 'backups/x', '/etc/passwd', 'chats\\..\\..\\x']) {
    assert.equal((await keyed.post('/api/sync/remote/read', { paths: [bad] })).status, 403, `refused: ${bad}`);
  }
  res = await keyed.call('/api/sync/remote/write?run=x', { method: 'POST', body: Buffer.concat([(() => { const h = Buffer.from(JSON.stringify({ path: '../escape.txt', hash: 'x', mtime: 0, expect: null, size: 1 })); const l = Buffer.alloc(4); l.writeUInt32BE(h.length); return Buffer.concat([l, h]); })(), Buffer.from('x')]) });
  assert.equal(res.status, 403, 'a write outside the set is refused');
  assert.equal((await client(c.base, bearer(key.slice(0, -4) + 'AAAA')).get('/api/sync/remote/hello')).status, 401, 'a wrong key is refused');
  result = await run(b, toC.id);
  assert.equal(result.ok, true, result.error);
  assert(fs.existsSync(path.join(fc.appDir, 'bob', 'worlds', 'S3FromA.json')), 'B\'s data went into bob\'s folder on C');
  console.log('accounts: key confined to the sync routes and the set; private address refused for a user, allowed by the config key');
  await C.stop();
  await A2.stop();
  await B.stop();
  console.log('Sync test passed');
} catch (err) {
  for (const out of outputs) console.log(out());
  throw err;
} finally {
  await browser?.close().catch(() => {});
  await mock?.close().catch(() => {});
  for (const child of servers) if (child.exitCode === null) child.kill();
}
