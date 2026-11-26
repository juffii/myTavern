/**
 * World info activation trace: after a generation the explorer's Last scan column and an entry's
 * Activation history say how each entry got in (the matched key and where) or why it stayed out;
 * Test scan scans the open chat without sending.
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-wi-trace');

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
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default' }) });
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(0);
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0);

  await page.locator('#send_textarea').fill('a red dragon lands');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.length >= 3, null, { timeout: 30000 });
  await page.waitForFunction(() => !window.SillyTavern.getContext().streamingProcessor || window.SillyTavern.getContext().streamingProcessor.isFinished !== false);

  // the list: the latest scan's result for each entry
  await page.locator('#WIDrawerIcon').click();
  await page.locator('.mt-wi-item[data-key="bTestWorld"]').dblclick();
  const scanCell = uid => page.locator(`.mt-wi-item[data-key="e${uid}"] .mt-wi-c-scan`);
  await scanCell(1).waitFor({ state: 'attached' });
  // a list too narrow for the column marks activated entries with a dot by the name
  await page.locator('.mt-wi-item[data-key="e1"] .mt-wi-scan-dot.mt-wi-trace-on').waitFor();
  assert.match(await page.locator('.mt-wi-item[data-key="e1"] .mt-wi-scan-dot').getAttribute('title'), /Keyword matched/);
  assert.equal(await scanCell(0).textContent(), 'Constant');
  assert.equal(await scanCell(1).textContent(), 'Keyword matched');
  assert.match(await scanCell(1).getAttribute('class'), /mt-wi-trace-on/);

  // the entry page: how it got in
  await page.locator('.mt-wi-item[data-key="e1"]').dblclick();
  const trace = page.locator('.mt-wi-trace');
  await trace.waitFor();
  assert.equal(await trace.locator('.mt-wi-trace-badge').textContent(), 'Keyword matched');
  await trace.locator('.mt-wi-trace-bar .mt-click').click();
  const first = trace.locator('.mt-wi-trace-row').first();
  assert.match(await first.textContent(), /Send/);
  assert.equal(await first.locator('.mt-wi-trace-match code').textContent(), 'dragon');
  assert.match(await first.locator('.mt-wi-trace-where').textContent(), /the latest message/);
  assert.match(await first.locator('.mt-wi-trace-snippet').textContent(), /a red dragon lands/);

  // change the key: a test scan (nothing sent) says no key matched, and how far it looked
  const sent = await page.evaluate(() => window.SillyTavern.getContext().chat.length);
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const book = await ctx.loadWorldInfo('TestWorld');
    book.entries['1'].key = ['griffin'];
    await ctx.saveWorldInfo('TestWorld', book, true);
  });
  await trace.locator('button', { hasText: 'Test scan' }).click();
  await page.waitForFunction(() => document.querySelector('.mt-wi-trace-row')?.textContent?.includes('Test scan'), null, { timeout: 15000 });
  const tested = trace.locator('.mt-wi-trace-row').first();
  assert.match(await tested.textContent(), /No keyword matched/);
  assert.match(await tested.textContent(), /scanned \d+ messages/);
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chat.length), sent, 'a test scan sends nothing');
  await page.locator('.mt-wi-explorer').screenshot({ path: 'data/browser-wi-trace/entry.png' });

  assert.deepEqual(errors, []);
  console.log('World info trace: list column, entry history with the matched key, and test scans work.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
