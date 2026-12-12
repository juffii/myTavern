/**
 * WORLDINFO_SCAN_DONE is writable: a listener adds an entry and removes another, and the prompt sent
 * to the provider follows (ST semantics).
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-wi-write');

const seen = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    try { seen.push(JSON.parse(body || '{}')); } catch { seen.push({}); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }));
  });
});
fake.listen(0, '127.0.0.1');
await once(fake, 'listening');

const HOOK = `(() => {
  const ctx = window.top.SillyTavern.getContext();
  window.top.__scanEdits = 0;
  ctx.eventSource.on(ctx.eventTypes.WORLDINFO_SCAN_DONE, args => {
    const entries = args.activated.entries;
    const at = entries.findIndex(e => String(e.content || '').includes('BLUE_BEFORE'));
    if (at >= 0) entries.splice(at, 1);
    entries.push({ world: 'synthetic', uid: 9999, key: [], content: 'INJECTED_BY_EXTENSION', constant: true, position: 4, depth: 0, role: 0, order: 100, disable: false });
    window.top.__scanEdits++;
  });
})();`;
// the hook runs as a third-party extension, as it would in SillyTavern
const hookDir = path.join(appDir, 'default-user', 'extensions', 'HookExt');
fs.mkdirSync(hookDir, { recursive: true });
fs.writeFileSync(path.join(hookDir, 'manifest.json'), JSON.stringify({ display_name: 'Test hook', js: 'index.js' }));
fs.writeFileSync(path.join(hookDir, 'index.js'), HOOK);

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
  await fetch(`${url}/api/settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      activeProfile: 'fake',
      profiles: [{ id: 'fake', name: 'Fake', provider: 'openai', source: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, model: 'fake' }],
      extensionSettings: { variables: { global: {} } },
    }),
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => typeof window.__scanEdits === 'number', null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  await page.locator('#send_textarea').fill('dragon');
  await page.locator('#send_but').click();
  for (let i = 0; i < 40 && !seen.length; i++) await page.waitForTimeout(500);
  assert(seen.length > 0, 'the provider got the prompt');
  const prompt = JSON.stringify(seen.at(-1).messages);
  assert(prompt.includes('INJECTED_BY_EXTENSION'), 'the entry a listener added reached the prompt');
  assert(!prompt.includes('BLUE_BEFORE'), 'the entry a listener removed left the prompt');
  assert((await page.evaluate(() => window.__scanEdits)) > 0, 'the listener ran');
  assert.deepEqual(errors, []);
  console.log('WORLDINFO_SCAN_DONE: listener edits changed the prompt.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}

