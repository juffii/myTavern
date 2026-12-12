// Choosing another connection while a reply is written: the reply goes on with the connection it started
// with (its model belongs to that one), and the next reply uses the new connection and its model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-connection-switch');
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Test server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Test server exited: ${code}`)); });
    child.stdout.on('data', buffer => {
      const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  const settings = await fetch(`${url}/api/settings`).then(r => r.json());
  const mock = settings.profiles.find(p => p.id === 'mock');
  const extensionSettings = { ...(settings.extensionSettings ?? {}), context_manager: { ...settings.extensionSettings?.context_manager, compression: { enabled: false } } };
  // a second offline connection with a model of its own
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    activeProfile: 'mock', extensionSettings, profiles: [...settings.profiles, { ...mock, id: 'mock-b', name: 'Mock B', model: 'mock-b' }],
  }) });
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(0);
    ctx.chat.splice(1);
    // what each model request names: the connection and the model
    window.__sent = [];
    const native = window.fetch;
    window.fetch = (input, init) => {
      if (String(input?.url ?? input).includes('/api/backends/chat-completions/generate') && typeof init?.body === 'string') {
        try { const body = JSON.parse(init.body); window.__sent.push({ connection: body.mytavern?.profileId, model: body.model }); } catch { /* not this test's business */ }
      }
      return native(input, init);
    };
    // a tool that waits until the test lets it go on: the connection is changed meanwhile
    window.__gate = new Promise(resolve => { window.__release = resolve; });
    ctx.registerFunctionTool({
      name: 'wait_here', description: 'Waits for the test', parameters: { type: 'object', properties: {} },
      action: async () => { window.__waiting = true; await window.__gate; return 'WAITED'; },
    });
  });
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('mt-generating') && window.SillyTavern.getContext().chat.at(-1)?.is_user === false);

  await page.locator('#send_textarea').fill('[[mock-tool wait_here {}]]');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__waiting === true);
  // chosen in the connection panel, as a user does (a slash command would wait for the reply to end)
  if (!await page.locator('#connection_profiles').isVisible()) await page.locator('#sys-settings-button .drawer-toggle').click();
  await page.locator('#connection_profiles').selectOption('mock-b');
  await page.waitForFunction(() => document.querySelector('#connection_profiles').value === 'mock-b' && !document.querySelector('#connection_profile_spinner'));
  assert.equal(await page.evaluate(() => window.__waiting && document.body.classList.contains('mt-generating')), true, 'the reply is still being written');
  await page.evaluate(() => window.__release());
  await idle();
  assert.deepEqual(await page.evaluate(() => window.__sent), [{ connection: 'mock', model: 'mock' }, { connection: 'mock', model: 'mock' }], 'the reply under way keeps its connection');

  await page.locator('#send_textarea').fill('And now?');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__sent.length >= 3);
  await idle();
  // the offline model calls the tool once more before it answers: two requests
  assert.deepEqual(await page.evaluate(() => window.__sent.slice(2)), [{ connection: 'mock-b', model: 'mock-b' }, { connection: 'mock-b', model: 'mock-b' }], 'the next reply uses the connection chosen meanwhile, with its model');
  assert.deepEqual(errors, []);
  console.log('Connection switch browser test passed');
} finally {
  await browser?.close();
  if (child.exitCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited; }
  const { cleanupFixture } = await import('./cleanup.mjs');
  cleanupFixture('data/browser-connection-switch');
}
