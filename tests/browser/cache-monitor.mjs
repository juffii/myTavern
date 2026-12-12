// The cache monitor compares a preview with the chat's last request as built, before request hooks:
// a hook that edits every real request (as MVU strips its status placeholder) is no change of context.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-cache-monitor');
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
  const extensionSettings = { ...(settings.extensionSettings ?? {}), context_manager: { ...settings.extensionSettings?.context_manager, compression: { enabled: false } } };
  // the offline mock keeps no cache: here it does, five minutes of automatic prefix caching
  const cacheRules = [{ id: 'user-mock', enabled: true, overrides: 'mock', models: '', routes: [], endpoint: '', match: '', mode: 'implicit', minTokens: null, ttl: 300, refreshOnRead: true, maxBreakpoints: 0, breakpoints: 'tail', note: '' }];
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', extensionSettings, cacheRules }) });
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
    window.__hooked = 0;
    // edits every real request; a preview runs no such hook
    ctx.eventSource.on(ctx.eventTypes.CHAT_COMPLETION_SETTINGS_READY, data => {
      data.messages[0].content += ' [edited by a request hook]';
      window.__hooked++;
    });
  });
  await page.locator('#send_textarea').fill('Hello there');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'));
  assert.equal(await page.evaluate(() => window.__hooked), 1, 'the hook edited the request');
  // the HUD's cache clock, once the preview after the reply is built
  const clock = page.locator('#mt-context-hud .mt-ctx-hud-item:has(.mt-ctx-hud-icon)');
  await clock.waitFor({ timeout: 15000 });
  const state = await clock.evaluate(el => ({ cold: el.classList.contains('mt-ctx-hud-cold'), title: el.getAttribute('title') }));
  assert.equal(state.cold, false, `the cache stays warm: ${state.title}`);
  assert.match(state.title, /Expected cache hit/);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ hooked: 1, hud: state.title }));
} finally { if (browser) await browser.close(); child.kill(); }
