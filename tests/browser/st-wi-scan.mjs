/**
 * WORLDINFO_SCAN_DONE: extensions that inspect the world-info scan (lore tools, debuggers) get ST's
 * payload shape after a generation's scan. Read-only in myTavern: edits are not applied.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-wi-scan');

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
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(0);
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0);
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__scan = [];
    ctx.eventSource.on(ctx.eventTypes.WORLDINFO_SCAN_DONE, args => window.__scan.push(args));
  });
  await page.locator('#send_textarea').fill('dragon');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__scan.length > 0, null, { timeout: 30000 });

  const scan = await page.evaluate(() => window.__scan[0]);
  assert(Array.isArray(scan.activated?.entries), 'activated.entries is an array');
  assert(scan.activated.entries.length >= 1, 'the constant entry was scanned');
  assert(JSON.stringify(scan.activated.entries).includes('BLUE_BEFORE'), 'entries carry their content');
  assert(Array.isArray(scan.sortedEntries));
  assert.equal(typeof scan.budget.current, 'number');
  assert.equal(typeof scan.budget.overflowed, 'boolean');
  assert.equal(typeof scan.state, 'object');
  assert.equal(typeof scan.new?.all?.length, 'number');
  assert.equal(typeof scan.recursionDelay?.currentLevel, 'number');
  assert.equal(typeof scan.timedEffects, 'object');
  assert.deepEqual(errors, []);
  console.log('WORLDINFO_SCAN_DONE: ST-shaped scan payload delivered.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
