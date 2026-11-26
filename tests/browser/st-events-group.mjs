/**
 * Group chat / panel / preset-rename ST events: extensions that follow group drafting, panel resets
 * and preset renames get the payloads ST sends.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-events-group');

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
  const group = await fetch(`${url}/api/groups`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'GroupEvents', members: ['RefactorTest.png'], disabled_members: [], activation_strategy: 1, chats: [], chat_id: '' }),
  }).then(r => r.json());

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__events = {};
    for (const name of ['GROUP_CHAT_CREATED', 'GROUP_MEMBER_DRAFTED', 'MOVABLE_PANELS_RESET', 'PRESET_RENAMED_BEFORE', 'PRESET_RENAMED']) {
      window.__events[name] = [];
      ctx.eventSource.on(ctx.eventTypes[name], (...args) => window.__events[name].push(args));
    }
  });

  await page.evaluate(async id => { await window.SillyTavern.getContext().openGroupChat(id); }, group.id);
  await page.waitForFunction(() => window.__events.GROUP_CHAT_CREATED.length > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });

  await page.locator('#send_textarea').fill('hello group');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__events.GROUP_MEMBER_DRAFTED.length > 0, null, { timeout: 30000 });

  await page.evaluate(async () => { await window.SillyTavern.getContext().executeSlashCommandsWithOptions('/resetpanels'); });
  await page.waitForFunction(() => window.__events.MOVABLE_PANELS_RESET.length > 0, null, { timeout: 15000 });

  // the preset panel's rename, as in ST
  await page.evaluate(() => document.querySelector('[title="Rename current preset"]').click());
  await page.locator('dialog.popup input.text_pole, dialog.popup textarea').first().fill('Renamed');
  await page.locator('dialog.popup .popup-button-ok').click();
  await page.waitForFunction(() => window.__events.PRESET_RENAMED.length > 0, null, { timeout: 15000 });

  const events = await page.evaluate(() => window.__events);
  assert.deepEqual(events.GROUP_CHAT_CREATED[0], [], 'GROUP_CHAT_CREATED carries no payload');
  assert.equal(typeof events.GROUP_MEMBER_DRAFTED[0][0], 'number', 'GROUP_MEMBER_DRAFTED carries the character id');
  assert.deepEqual(events.MOVABLE_PANELS_RESET[0], []);
  assert.deepEqual(events.PRESET_RENAMED_BEFORE[0], [{ apiId: 'openai', oldName: 'Default', newName: 'Renamed' }]);
  assert.deepEqual(events.PRESET_RENAMED[0], [{ apiId: 'openai', oldName: 'Default', newName: 'Renamed' }]);
  assert.deepEqual(errors, []);
  console.log('ST group/panel/preset events: payloads match ST.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
