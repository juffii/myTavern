// The page side of user accounts, in a browser, on an isolated server with accounts on: the login page (tiles,
// wrong and right passwords, discreet login on a second server), the Account popup (name, password), the Admin
// Panel (create with the live handle, disable, enable, delete), logging out, what a user who is not an admin
// sees (no admin button, the controls the server refuses, isAdmin() false for an extension importing user.js),
// two users on one browser profile (none of the first one's characters, chats, last chat or cached pictures for
// the second, the service worker on), and a session ended on the server sending the page to the login page.
//
//   npm run test:browser:accountsui
//   ACCOUNTS_UI_SHOTS=<folder> npm run test:browser:accountsui    also pictures of the login page, the Account
//                                                                  popup and the Admin Panel (desktop and phone, en and zh)
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
const { prepareFixture } = await import('./prepare.ts');

const ROOT = path.resolve('data/browser-accounts-ui');
const webDir = process.env.MYTAVERN_WEB_DIR || (fs.existsSync(path.join(ROOT, 'web', 'index.html')) ? path.join(ROOT, 'web') : '');
assert(webDir, 'Build the page first: npx vite build --outDir <absolute path> and set MYTAVERN_WEB_DIR');
const SHOTS = process.env.ACCOUNTS_UI_SHOTS ? path.resolve(process.env.ACCOUNTS_UI_SHOTS) : '';
const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };

/** A fixture of its own, every user's folder and the user records started over. */
async function fixture(name) {
  fs.rmSync(path.join(ROOT, name, 'app'), { recursive: true, force: true });
  const { stDir, appDir } = await prepareFixture(path.join(ROOT, name));
  return { stDir, appDir };
}

const servers = [];
function startServer(f, env = {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, ST_DATA_DIR: f.stDir, MYTAVERN_DATA_DIR: f.appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off',
      MYTAVERN_ACCOUNTS: '1', MYTAVERN_WEB_DIR: webDir, ...env,
    },
  });
  servers.push(child);
  let output = '';
  return new Promise((resolve, reject) => {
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
}

/** Node's fetch with a cookie jar: one signed-in client of the API. */
function client(base) {
  const jar = new Map();
  const request = async (p, { method = 'GET', json, body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method, redirect: 'manual',
      headers: { ...headers, ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: json !== undefined ? JSON.stringify(json) : body,
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair, ...attrs] = cookie.split(';');
      const [name, ...value] = pair.split('=');
      if (attrs.some(a => /^\s*max-age=0\s*$/i.test(a))) jar.delete(name.trim());
      else jar.set(name.trim(), value.join('='));
    }
    return res;
  };
  return { request, post: (p, json) => request(p, { method: 'POST', json: json ?? {} }) };
}

/** A solid PNG of one colour: the users' pictures under the same name, told apart by their colour. */
const solid = (r, g, b) => sharp({ create: { width: 64, height: 36, channels: 3, background: { r, g, b } } }).png().toBuffer();

let browser;
try {
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');

  // ---- the server and its users ------------------------------------------------------------------------
  const main = await fixture('run');
  const base = await startServer(main, { MYTAVERN_ALLOW_SHELL: '1' });
  console.log('accounts UI server on', base);
  const admin = client(base);
  // the only user, without a password: /login signs it in
  assert.equal((await admin.request('/login')).status, 302);
  const boot = await (await admin.request('/api/bootstrap')).json();
  assert.equal(path.resolve(boot.st.dir), main.stDir, 'Refusing to modify non-fixture data');
  for (const [handle, name, password] of [['alice', 'Alice', 'pw-alice'], ['bob', 'Bob', 'pw-bob']]) {
    assert.equal((await admin.post('/api/users/create', { handle, name, password })).status, 200);
  }
  const alice = client(base), bob = client(base);
  assert.equal((await alice.post('/api/users/login', { handle: 'alice', password: 'pw-alice' })).status, 200);
  assert.equal((await bob.post('/api/users/login', { handle: 'bob', password: 'pw-bob' })).status, 200);
  // alice's own card and chat; a background of the same name for both, red for alice and blue for bob
  const card = (name, description) => ({ spec: 'chara_card_v2', spec_version: '2.0', name, description, data: { name, description, first_mes: `Hello from ${name}` } });
  assert.deepEqual(await (await alice.post('/api/characters', card('AliceOnly', 'ALICE_SECRET'))).json(), { avatar: 'AliceOnly.png' });
  for (const [c, colour] of [[alice, [220, 30, 30]], [bob, [30, 30, 220]]]) {
    const form = new FormData();
    form.append('avatar', new Blob([await solid(...colour)], { type: 'image/png' }), 'same.png');
    assert.equal((await c.request('/api/backgrounds/upload', { method: 'POST', body: form })).status, 200);
  }
  // an extension of alice's that imports ST's user.js, as extensions do (a relative import of the served module)
  const extension = path.join(main.appDir, 'alice', 'extensions', 'UserCheck');
  fs.mkdirSync(extension, { recursive: true });
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({ display_name: 'User check', js: 'index.js', author: 'test', version: '1.0.0', loading_order: 1 }));
  fs.writeFileSync(path.join(extension, 'index.js'), `import { isAdmin, getCurrentUserHandle, accountsEnabled, currentUser } from '../../../user.js';
window.__userCheck = { isAdmin: isAdmin(), handle: getCurrentUserHandle(), accountsEnabled, name: currentUser?.name ?? null };
`);

  // ---- the browser: one profile for everyone, its service worker on ---------------------------------------
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: DESKTOP, locale: 'en-US' });
  // first-paint.ts leaves an automated browser without the service worker; this test is about it
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const requests = [];
  page.on('request', r => requests.push(r.url()));
  const appReady = () => page.waitForFunction(() => window.SillyTavern?.getContext?.()?.characters?.length > 0 && !!document.querySelector('#account_button'), null, { timeout: 60000 });
  const loginAs = async (handle, password) => {
    await page.locator(`#userList .userSelect[data-handle="${handle}"]`).click();
    if (password !== null) {
      await page.locator('#passwordEntryBlock').waitFor();
      await page.fill('#userPassword', password);
      await page.click('#loginButton');
    }
    await page.waitForURL(u => new URL(u).pathname === '/', { timeout: 30000 });
    await appReady();
  };

  // nobody signed in: the app's address goes to the login page, which lists the users
  await page.goto(base + '/');
  await page.waitForURL(/\/login/);
  await page.locator('#userList .userSelect').nth(2).waitFor();
  assert.deepEqual(await page.$$eval('#userList .userSelect .userHandle', els => els.map(e => e.textContent)), ['default-user', 'alice', 'bob']);
  assert.equal(await page.locator('#handleEntryBlock').isVisible(), false);
  assert.equal(await page.locator('#normalLoginPrompt').isVisible(), true);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#loginButton')).cursor), 'pointer', 'the login page has its styles');

  // a wrong password, then the right one
  await page.locator('#userList .userSelect[data-handle="alice"]').click();
  await page.fill('#userPassword', 'nope');
  await page.click('#loginButton');
  await page.waitForFunction(() => document.querySelector('#errorMessage').textContent.includes('Incorrect credentials'));
  assert.equal(new URL(page.url()).pathname, '/login');
  await page.fill('#userPassword', 'pw-alice');
  await page.click('#loginButton');
  await page.waitForURL(u => new URL(u).pathname === '/', { timeout: 30000 });
  await appReady();
  console.log('login page: ok');

  // ---- alice, who is not an admin ----
  await page.waitForFunction(() => window.__userCheck, null, { timeout: 30000 });
  assert.deepEqual(await page.evaluate(() => window.__userCheck), { isAdmin: false, handle: 'alice', accountsEnabled: true, name: 'Alice' }, 'user.js for an extension');
  assert.equal(await page.locator('#admin_button').count(), 0, 'no Admin Panel button');
  assert.equal(await page.locator('#logout_button').count(), 1);
  assert.equal(await page.locator('#mt_st_reimport').count(), 0, 'no SillyTavern import');
  // a chat of hers: the last chat of this browser, hers only
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'AliceOnly.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  const stored = await page.evaluate(() => ({ mine: localStorage.getItem('mytavern:last@alice'), shared: localStorage.getItem('mytavern:last'), user: localStorage.getItem('mytavern:user') }));
  assert.match(stored.mine ?? '', /AliceOnly\.png/);
  assert.equal(stored.shared, null, 'the default user\'s key is left alone');
  assert.equal(stored.user, 'alice');
  // the Agent panel: the folders of this computer are an admin's
  const folders = page.locator('#mt-agent .mt-hint', { hasText: 'for admins only' });
  assert.equal(await folders.count(), 1, 'the folder section says why');
  assert.match(await page.locator('#mt-agent .menu_button', { hasText: 'Open folder' }).getAttribute('class'), /disabled/);
  // the extension manager: no "Install for all users"
  const openManager = async () => {
    await page.locator('#extensions-settings-button .drawer-toggle').click();
    await page.locator('#extensions_details').press('Enter');
    const manager = page.locator('#mt-extension-manager');
    await manager.getByRole('button', { name: 'Install extension' }).click();
    await manager.locator('#mt-extension-install').waitFor();
  };
  await openManager();
  assert.equal(await page.locator('#mt-extension-install-global').count(), 0);
  assert.equal(await page.locator('#mt-extension-install button[type="submit"]').innerText(), 'Install');
  await page.keyboard.press('Escape');
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  // the model prices: read-only, said why; the cache-rule checks: not offered
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mytavern:context-manager', { detail: { view: 'usage' } })));
  await page.getByRole('tab', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Pricing', exact: true }).click();
  await page.locator('#mt-pricing-admins-only').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Sync now' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Add manually' }).count(), 0);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mytavern:context-manager', { detail: { view: 'cache' } })));
  await page.getByRole('tab', { name: 'Cache rules', exact: true }).click();
  await page.getByText('Only an admin may run the checks').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Check for changes' }).count(), 0);
  // a refusal that is a route's answer (an admin route) leaves the page where it is
  assert.equal(await page.evaluate(async () => (await fetch('/api/users/get', { method: 'POST' })).status), 403);
  await page.waitForTimeout(1500);
  assert.equal(new URL(page.url()).pathname, '/', 'an admin route\'s refusal is not the end of the session');
  console.log('a user who is not an admin: ok');

  // the service worker keeps alice's pictures as hers
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 30000 });
  await page.reload();
  await appReady();
  const colourOf = src => page.evaluate(async url => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0);
    const [r, , b] = g.getImageData(1, 1, 1, 1).data;
    return r > b ? 'red' : 'blue';
  }, src);
  assert.equal(await colourOf('/backgrounds/same.png'), 'red');
  assert.equal(await colourOf('/thumbnail?type=bg&file=same.png'), 'red');
  await page.waitForFunction(async () => (await caches.keys()).includes('mytavern-images-v1@alice'), null, { timeout: 15000 });

  // ---- the Account popup: name and password ----
  await page.evaluate(() => document.querySelector('#account_button').click());
  const profile = page.locator('dialog.popup[open]').filter({ has: page.locator('.userChangePasswordButton') });
  await profile.waitFor();
  assert.equal(await profile.locator('.userName').innerText(), 'Alice');
  assert.equal(await profile.locator('.userHandle').innerText(), 'alice');
  assert.equal(await profile.locator('.userRole').innerText(), 'User');
  assert.equal(await profile.locator('.userSettingsSnapshotsButton').count(), 0, 'no settings snapshots in myTavern');
  await profile.locator('.userChangeNameButton').click();
  const naming = page.locator('dialog.popup[open]').filter({ hasText: 'Enter a new display name:' });
  await naming.locator('.popup-input').waitFor();
  await naming.locator('.popup-input').fill('Alice Two');
  await naming.locator('.popup-button-ok', { hasText: 'Change' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('dialog.popup[open] .userName')].some(e => e.textContent === 'Alice Two'));
  await profile.locator('.userChangePasswordButton').click();
  const form = page.locator('dialog.popup[open]').filter({ has: page.locator('input[name="confirm"]') });
  await form.waitFor();
  await form.locator('input[name="current"]').fill('pw-alice');
  await form.locator('input[name="password"]').fill('pw-alice2');
  await form.locator('input[name="confirm"]').fill('pw-alice2');
  await form.locator('.popup-button-ok').click();
  await page.locator('.toast-success', { hasText: 'Password changed successfully' }).waitFor();
  assert.equal((await alice.request('/api/users/me')).status, 403, 'the new password ended the other session of hers');
  assert.equal((await (await client(base).post('/api/users/login', { handle: 'alice', password: 'pw-alice2' })).json()).handle, 'alice');
  assert.equal((await page.evaluate(async () => (await fetch('/api/users/me')).json())).name, 'Alice Two', 'this page\'s session stays');
  await profile.locator('.popup-button-ok').click();
  console.log('Account popup: ok');

  // ---- logging out, and bob on the same browser ----
  await page.evaluate(() => document.querySelector('#logout_button').click());
  await page.waitForURL(u => new URL(u).pathname === '/login' && new URL(u).searchParams.get('noauto') === 'true', { timeout: 30000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('mytavern:user')), null);
  await page.locator('#userList .userSelect').first().waitFor();
  requests.length = 0;
  await loginAs('bob', 'pw-bob');
  await page.waitForFunction(() => window.SillyTavern.getContext().characters.length > 0, null, { timeout: 30000 });
  const bobView = await page.evaluate(() => ({
    characters: window.SillyTavern.getContext().characters.map(c => c.avatar),
    chat: window.SillyTavern.getContext().characterId,
    last: localStorage.getItem('mytavern:last@bob'),
    userCheck: window.__userCheck ?? null,
    text: document.body.innerText,
  }));
  assert.equal(bobView.characters.includes('AliceOnly.png'), false, 'none of alice\'s characters');
  assert.equal(bobView.chat, undefined, 'alice\'s last chat is not opened');
  assert.equal(bobView.last, null);
  assert.equal(bobView.userCheck, null, 'alice\'s extension is hers');
  assert.equal(bobView.text.includes('ALICE_SECRET'), false);
  assert.equal(requests.some(u => u.includes('AliceOnly')), false, 'nothing of alice\'s is asked for while bob\'s page starts');
  assert.equal(await colourOf('/backgrounds/same.png'), 'blue', 'bob\'s picture, not alice\'s cached one');
  assert.equal(await colourOf('/thumbnail?type=bg&file=same.png'), 'blue');
  const recent = await page.evaluate(() => Object.keys(localStorage).filter(k => /^mytavern:(startupRequests|startupModules)/.test(k)));
  assert(recent.every(k => k.endsWith('@alice') || k.endsWith('@bob')), `each user's startup lists are its own: ${recent}`);
  console.log('two users on one browser: ok');

  // ---- a session ended on the server: the page goes to the login page by itself ----
  assert.equal((await admin.post('/api/users/disable', { handle: 'bob' })).status, 204);
  await page.waitForURL(u => new URL(u).pathname === '/login', { timeout: 30000 });
  assert.equal((await admin.post('/api/users/enable', { handle: 'bob' })).status, 204);
  console.log('session ended on the server: ok');

  // ---- the admin: the Admin Panel ----
  await page.locator('#userList .userSelect').first().waitFor();
  await loginAs('default-user', null);
  await page.evaluate(() => document.querySelector('#admin_button').click());
  const panel = page.locator('dialog.popup[open]').filter({ has: page.locator('.adminNav') });
  await panel.waitFor();
  await panel.locator('.usersList .userAccount').nth(2).waitFor();
  assert.equal(await panel.locator('.usersList .userAccount').count(), 3);
  await panel.locator('.newUserButton').click();
  await panel.locator('.createUserDisplayName').pressSequentially('Carol Test');
  await page.waitForFunction(() => document.querySelector('dialog.popup[open] .createUserHandle')?.value === 'carol-test', null, { timeout: 15000 });
  await panel.locator('.createUserPassword').fill('pw-carol');
  await panel.locator('.createUserConfirmPassword').fill('pw-carol');
  await panel.locator('.newUserRegisterFinalizeButton').click();
  const carol = panel.locator('.usersList .userAccount').filter({ has: page.locator('.userHandle', { hasText: /^carol-test$/ }) });
  await carol.waitFor();
  assert(fs.existsSync(path.join(main.appDir, 'carol-test', 'settings.json')), 'the new user\'s folder');
  await carol.locator('.userDisableButton').click();
  await page.waitForFunction(() => [...document.querySelectorAll('dialog.popup[open] .userAccount')].some(b => b.querySelector('.userHandle').textContent === 'carol-test' && b.querySelector('.userStatus').textContent === 'Disabled'));
  assert.equal((await client(base).post('/api/users/login', { handle: 'carol-test', password: 'pw-carol' })).status, 403);
  await carol.locator('.userEnableButton').click();
  await page.waitForFunction(() => [...document.querySelectorAll('dialog.popup[open] .userAccount')].some(b => b.querySelector('.userHandle').textContent === 'carol-test' && b.querySelector('.userStatus').textContent === 'Enabled'));
  await carol.locator('.userDelete').click();
  const confirmDelete = page.locator('dialog.popup[open]').filter({ has: page.locator('#deleteUserHandle') });
  await confirmDelete.waitFor();
  await confirmDelete.locator('#deleteUserData').check();
  await confirmDelete.locator('#deleteUserHandle').fill('carol-test');
  await confirmDelete.locator('.popup-button-ok').click();
  await page.waitForFunction(() => document.querySelectorAll('dialog.popup[open] .usersList .userAccount').length === 3, null, { timeout: 15000 });
  assert.equal(fs.existsSync(path.join(main.appDir, 'carol-test')), false, 'deleted with its data');
  await panel.locator('.popup-button-ok').click();
  // the admin's own choices
  await openManager();
  await page.locator('#mt-extension-install-global').waitFor();
  assert.equal(await page.locator('#mt-extension-install button[type="submit"]').innerText(), 'Install just for me');
  await page.keyboard.press('Escape');
  console.log('Admin Panel: ok');

  // ---- pictures, to look at ----
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    for (const lang of ['en', 'zh-cn']) {
      for (const [size, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
        const shotContext = await browser.newContext({ viewport, locale: lang === 'en' ? 'en-US' : 'zh-CN', deviceScaleFactor: 1 });
        await shotContext.addInitScript(language => { try { localStorage.setItem('language', language); } catch {} }, lang);
        const shot = await shotContext.newPage();
        await shot.goto(base + '/login?noauto=true');
        await shot.locator('#userList .userSelect').nth(2).waitFor();
        await shot.waitForTimeout(300);
        await shot.screenshot({ path: path.join(SHOTS, `login-${lang}-${size}.png`) });
        await shot.locator('#userList .userSelect[data-handle="alice"]').click();
        await shot.screenshot({ path: path.join(SHOTS, `login-password-${lang}-${size}.png`) });
        await shot.locator('#userList .userSelect[data-handle="default-user"]').click();
        await shot.waitForURL(u => new URL(u).pathname === '/', { timeout: 30000 });
        await shot.waitForFunction(() => document.querySelector('#account_button'), null, { timeout: 60000 });
        await shot.waitForTimeout(1500);
        await shot.evaluate(() => document.querySelector('#account_button').click());
        await shot.locator('dialog.popup[open] .userChangePasswordButton').waitFor();
        await shot.waitForTimeout(500);
        await shot.screenshot({ path: path.join(SHOTS, `profile-${lang}-${size}.png`) });
        await shot.locator('dialog.popup[open] .popup-button-ok').click();
        await shot.waitForTimeout(300);
        await shot.evaluate(() => document.querySelector('#admin_button').click());
        await shot.locator('dialog.popup[open] .usersList .userAccount').nth(2).waitFor();
        await shot.waitForTimeout(500);
        await shot.screenshot({ path: path.join(SHOTS, `admin-${lang}-${size}.png`) });
        await shot.locator('dialog.popup[open] .newUserButton').click();
        await shot.waitForTimeout(300);
        await shot.screenshot({ path: path.join(SHOTS, `admin-new-${lang}-${size}.png`) });
        await shotContext.close();
      }
    }
    console.log('pictures in', SHOTS);
  }

  // ---- discreet login (a second server) ----
  const second = await fixture('discreet');
  const base2 = await startServer(second, { MYTAVERN_DISCREET_LOGIN: '1' });
  const discreet = await (await browser.newContext({ viewport: PHONE, locale: 'en-US' })).newPage();
  await discreet.goto(base2 + '/login?noauto=true');
  await discreet.locator('#handleEntryBlock').waitFor();
  assert.equal(await discreet.locator('#userList').isVisible(), false, 'nobody is listed');
  assert.equal(await discreet.locator('#discreetLoginPrompt').isVisible(), true);
  await discreet.fill('#userHandle', 'nobody');
  await discreet.click('#loginButton');
  await discreet.waitForFunction(() => document.querySelector('#errorMessage').textContent.includes('Incorrect credentials'));
  await discreet.fill('#userHandle', 'default-user');
  await discreet.press('#userPassword', 'Enter');
  await discreet.waitForURL(u => new URL(u).pathname === '/', { timeout: 30000 });
  console.log('discreet login: ok');

  assert.deepEqual(errors.filter(e => !/ResizeObserver/.test(e)), [], 'page errors');
  console.log('Accounts UI test passed');
} finally {
  await browser?.close().catch(() => {});
  for (const child of servers) child.kill();
}
