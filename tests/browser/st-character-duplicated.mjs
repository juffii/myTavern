/** CHARACTER_DUPLICATED: the character panel's duplicate action raises ST's payload. */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-character-dupe');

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
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__dupe = [];
    ctx.eventSource.on(ctx.eventTypes.CHARACTER_DUPLICATED, payload => window.__dupe.push(payload));
  });
  await page.locator('#rightNavHolder .drawer-toggle').click();
  await page.locator('.character_select').filter({ hasText: 'RefactorTest' }).first().click();
  await page.locator('#dupe_button').click();
  const ok = page.locator('.popup-button-ok, .popup-controls .menu_button').filter({ hasText: /OK|Ok|Yes|Confirm/ }).first();
  await ok.click({ timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => window.__dupe.length > 0, null, { timeout: 30000 });
  const [payload] = await page.evaluate(() => window.__dupe);
  assert.equal(payload.oldAvatar, 'RefactorTest.png');
  assert.match(payload.newAvatar, /RefactorTest/);
  assert.notEqual(payload.newAvatar, payload.oldAvatar);
  assert.deepEqual(errors, []);
  console.log('CHARACTER_DUPLICATED: payload matches ST.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
