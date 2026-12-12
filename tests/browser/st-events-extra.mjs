/**
 * CHARACTER_FIRST_MESSAGE_SELECTED (writable), SECRET_WRITTEN / SECRET_EDITED / SECRET_DELETED:
 * ST events extensions use to replace a group member's greeting and to follow script secrets.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-events-extra');

const HOOK = `(() => {
  const ctx = window.top.SillyTavern.getContext();
  ctx.eventSource.on(ctx.eventTypes.CHARACTER_FIRST_MESSAGE_SELECTED, args => { args.output = 'OVERRIDDEN_GREETING'; });
  const seen = window.top.__events = {};
  for (const name of ['CHARACTER_FIRST_MESSAGE_SELECTED', 'SECRET_WRITTEN', 'SECRET_EDITED', 'SECRET_DELETED']) {
    seen[name] = [];
    ctx.eventSource.on(ctx.eventTypes[name], (...args) => seen[name].push(args));
  }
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
      activeProfile: 'mock',
      extensionSettings: { variables: { global: {} } },
    }),
  });
  const group = await fetch(`${url}/api/groups`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'GreetingGroup', members: ['RefactorTest.png'], disabled_members: [], activation_strategy: 1, chats: [], chat_id: '' }),
  }).then(r => r.json());

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => !!window.__events, null, { timeout: 30000 });

  await page.evaluate(async id => { await window.SillyTavern.getContext().openGroupChat(id); }, group.id);
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  const first = await page.evaluate(() => String(window.SillyTavern.getContext().chat[0].mes));
  assert.equal(first, 'OVERRIDDEN_GREETING', 'a listener replaced the group member greeting');
  assert.equal(await page.evaluate(() => window.__events.CHARACTER_FIRST_MESSAGE_SELECTED.length > 0), true);

  const run = text => page.evaluate(async text => { const r = await window.SillyTavern.getContext().executeSlashCommandsWithOptions(text); if (r.isError) throw new Error(r.errorMessage); return r.pipe; }, text);
  await run('/secret-write key=FOO s3cret');
  await run('/secret-rename key=FOO label=Bar');
  await run('/secret-delete key=FOO');
  const events = await page.evaluate(() => window.__events);
  assert.deepEqual(events.SECRET_WRITTEN[0], ['FOO']);
  assert.deepEqual(events.SECRET_EDITED[0], ['FOO']);
  assert.deepEqual(events.SECRET_DELETED[0], ['FOO']);

  // ST's settings save: saveSettingsDebounced waits a second after the last call and saves once;
  // SETTINGS_UPDATED follows the save that reached the server (extensions confirm their writes by it).
  const saves = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    // built-in extensions save their settings as they start: those saves are through first
    await new Promise(resolve => { let timer = setTimeout(resolve, 2500); ctx.eventSource.on(ctx.eventTypes.SETTINGS_UPDATED, () => { clearTimeout(timer); timer = setTimeout(resolve, 2500); }); });
    const times = [];
    ctx.eventSource.on(ctx.eventTypes.SETTINGS_UPDATED, () => times.push(performance.now()));
    const started = performance.now();
    ctx.extensionSettings.__saveProbe = 'debounced';
    ctx.saveSettingsDebounced();
    await new Promise(r => setTimeout(r, 300));
    ctx.saveSettingsDebounced();
    await new Promise(r => setTimeout(r, 2500));
    const debounced = times.map(t => Math.round(t - started));
    times.length = 0;
    await ctx.saveSettings();
    const stored = await fetch('/api/settings').then(r => r.json());
    return { debounced, direct: times.length, stored: stored?.extensionSettings?.__saveProbe ?? stored?.settings?.extensionSettings?.__saveProbe };
  });
  assert.equal(saves.debounced.length, 1, 'two debounced calls make one save');
  assert(saves.debounced[0] >= 1300, `the debounced save waits a second after the last call (${saves.debounced[0]}ms)`);
  assert.equal(saves.direct, 1, 'saveSettings confirms its save with SETTINGS_UPDATED');
  assert.equal(saves.stored, 'debounced', 'the extension setting reached the server');
  assert.deepEqual(errors, []);
  console.log('Greeting override, secret events and settings saves match ST.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
