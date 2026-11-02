/**
 * The world info explorer with large books: switching between books stays responsive (no long
 * main-thread work), and choosing Delete from the context menu keeps the drawer open.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-wi-perf');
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

  // three books of 150 entries with 4000 characters each; WI_PERF_DIR adds the books of a folder (copies of real ones)
  const text = '这是一段用来测试的世界书内容，包含一些设定描述。The quick brown fox jumps over the lazy dog. '.repeat(60).slice(0, 4000);
  for (const name of ['Big1', 'Big2', 'Big3']) {
    const entries = {};
    for (let i = 0; i < 150; i++) entries[i] = { uid: i, comment: `${name}-${i}`, content: `${i} ${text}`, key: [`k${i}`], displayIndex: i, constant: i % 3 === 0, ...(i < 30 ? { mytavern: { folder: `F${i % 3}` } } : {}) };
    await fetch(`${url}/api/worlds/${name}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entries }) });
  }
  const extra = process.env.WI_PERF_DIR ? fs.readdirSync(process.env.WI_PERF_DIR).filter(f => f.endsWith('.json')) : [];
  for (const f of extra) await fetch(`${url}/api/worlds/${encodeURIComponent(f.slice(0, -5))}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: fs.readFileSync(`${process.env.WI_PERF_DIR}/${f}`, 'utf8') });

  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().worldNames?.includes('Big3'));
  await page.locator('#WIDrawerIcon').click();
  await page.locator('.mt-wi-tree-row[title="Big1"]').waitFor();
  // long tasks on the main thread while switching books
  await page.evaluate(() => {
    window.__long = [];
    new PerformanceObserver(list => window.__long.push(...list.getEntries().map(e => e.duration))).observe({ type: 'longtask', buffered: false });
  });
  const timings = [];
  for (const name of ['Big1', 'Big2', 'Big3', 'Big1', 'Big2']) {
    const t0 = Date.now();
    await page.locator(`.mt-wi-tree-row[title="${name}"]`).click();
    await page.locator(`.mt-wi-item[data-key="e40"] >> text=${name}-40`).waitFor();
    timings.push(Date.now() - t0);
  }
  for (const name of extra.map(f => f.slice(0, -5))) {
    const t0 = Date.now();
    await page.locator('.mt-wi-tree-row', { has: page.locator('.mt-wi-tree-label', { hasText: name }) }).first().click();
    await page.waitForFunction(n => document.querySelector('.mt-wi-crumb.current')?.textContent === n && document.querySelector('.mt-wi-item, .mt-wi-empty'), name);
    timings.push(Date.now() - t0);
  }
  await page.waitForTimeout(1500);
  const long = await page.evaluate(() => window.__long);
  const worst = Math.max(0, ...long);
  console.log(JSON.stringify({ timings, longTasks: long.length, worst: Math.round(worst), total: Math.round(long.reduce((a, b) => a + b, 0)) }));
  assert(worst < 300, `a ${Math.round(worst)} ms long task while switching books`);

  // Delete from the context menu keeps the world info panel open
  await page.locator('.mt-wi-tree-row[title="Big1"]').click();
  await page.locator('.mt-wi-item[data-key="e40"]').click({ button: 'right' });
  await page.locator('.mt-wi-menu').getByText('Delete', { exact: true }).click();
  await page.locator('dialog[open] .popup-button-ok').click();
  await page.waitForFunction(() => !document.querySelector('.mt-wi-item[data-key="e40"]'));
  assert(await page.locator('#WorldInfo').evaluate(el => el.classList.contains('openDrawer')), 'the world info panel stays open after Delete');
  assert.deepEqual(errors, []);
} finally {
  if (browser) await browser.close();
  child.kill();
}
