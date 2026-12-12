/**
 * An ST extension that patches window.fetch must see the app's own API requests too (ST extensions
 * rewrite /api/chats/save, /api/characters/…, …), without the app's requests tripping the permission
 * guard or being bridged twice.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { cleanupFixture } from './cleanup.mjs';

const fixture = fs.mkdtempSync(path.resolve('data/browser-app-fetch-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);

const WATCH = `(() => {
  const w = window.top;
  const orig = w.fetch.bind(w);
  w.__seen = [];
  w.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || String(input);
      const path = url.replace(w.location.origin, '');
      if (path.startsWith('/api/')) {
        const headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
        w.__seen.push({ path: path.split('?')[0], method: String((init && init.method) || 'GET').toUpperCase(), app: headers.get('x-mytavern-app') === '1' });
      }
    } catch {}
    return orig(input, init);
  };
})();`;
// the hook runs as a third-party extension, as it would in SillyTavern. It and the settings are written where
// an earlier version kept them (data/extensions, data/settings.json): the server moves them into the default
// user's folder as it starts
const hookDir = path.join(appDir, 'extensions', 'HookExt');
fs.mkdirSync(hookDir, { recursive: true });
fs.writeFileSync(path.join(hookDir, 'manifest.json'), JSON.stringify({ display_name: 'Test hook', js: 'index.js' }));
fs.writeFileSync(path.join(hookDir, 'index.js'), WATCH);

await data.createCharacter(normalizeCard({ name: 'AppFetch', first_mes: 'Hello.', description: 'x' }, 'AppFetch.png'));
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'You are {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 512, stream_openai: true,
});

fs.writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({
  version: 2, connectionUiVersion: 2, autoConnect: false, toolMode: 'off',
  activeProfile: 'mock', presetName: 'Default',
  profiles: [{ id: 'mock', name: 'Mock', provider: 'mock', source: 'mock', baseUrl: '', model: 'mock' }],
  extensionSettings: { variables: { global: {} } },
}));

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
child.stderr.on('data', d => process.stderr.write('[server] ' + d));
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 30000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'AppFetch.png'));
  });
  // the frame exists before its script has run and patched fetch
  await page.waitForFunction(() => Array.isArray(window.__seen), null, { timeout: 30000 });
  await page.evaluate(() => { window.__seen = []; });
  await page.locator('#send_textarea').fill('hi there');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.length >= 3, null, { timeout: 30000 });
  await page.evaluate(() => window.SillyTavern.getContext().saveChatConditional());
  await page.waitForFunction(() => window.__seen.some(x => /^\/api\/chats\//.test(x.path) && x.method === 'PUT'), null, { timeout: 15000 });

  const seen = await page.evaluate(() => window.__seen);
  const paths = seen.map(x => x.path);
  const saves = seen.filter(x => /^\/api\/chats\//.test(x.path) && x.method === 'PUT');
  assert(saves.length > 0, 'the extension saw the app save its chat');
  assert(paths.includes('/api/backends/chat-completions/generate'), 'the extension saw the generation');
  assert(saves.every(x => x.app), 'app requests are marked so the guard lets them through');
  assert.equal(await page.locator('#mt-approval').count(), 0, 'the app\'s own requests do not ask for permission');

  // The header is public: a script that sends it is still not the app.
  const forged = await page.evaluate(() => window.fetch('/api/shell', {
    method: 'POST', headers: { 'x-mytavern-app': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'echo forged' }),
  }).then(() => 'ran', err => String(err?.message ?? err)));
  assert.match(forged, /run only from an AI tool call/, 'a forged app header does not get a command past the guard');
  assert.deepEqual(errors, []);

  const chatsDir = [path.join(stDir, 'chats', 'AppFetch'), path.join(appDir, 'default-user', 'chats', 'AppFetch')].find(d => fs.existsSync(d));
  assert(chatsDir, 'the chat was written');
  const file = fs.readdirSync(chatsDir).find(f => f.endsWith('.jsonl'));
  assert(file, 'the chat file exists');
  assert(fs.readFileSync(path.join(chatsDir, file), 'utf8').includes('hi there'), 'the app save reached the server');
  console.log('App fetch visibility: hooks see app API requests, the guard stays out of them, saves still land.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
