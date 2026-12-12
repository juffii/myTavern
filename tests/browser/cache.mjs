import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { cleanupFixture } from './cleanup.mjs';

const fixture = fs.mkdtempSync(path.resolve('data/browser-cache-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'CacheTest', first_mes: 'Hello.' }, 'CacheTest.png'));
fs.mkdirSync(path.join(appDir, 'default-user'), { recursive: true });
fs.writeFileSync(path.join(appDir, 'default-user', 'settings.json'), JSON.stringify({ version: 2, connectionUiVersion: 2, autoConnect: false, activeProfile: 'fixture', profiles: [
  { id: 'fixture', name: 'Fixture', provider: 'openai', source: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.6', toolMode: 'native' },
] }));
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Cache test startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timer); reject(Error(`Cache test server exited: ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: 'en-US' });
  await page.route('**/api/cache-rules/check', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ auto: false, sources: {
    openai: { checkedAt: '2026-10-08T12:00:00Z', changedAt: '2026-10-08T12:00:00Z' },
    claude: { checkedAt: '2026-10-08T12:00:00Z', error: 'HTTP 503' },
  } }) }));
  const errors = []; page.on('pageerror', error => errors.push(String(error)));
  const open = async () => {
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length > 0);
    await page.locator('#mt_context_manager').waitFor({ state: 'attached' });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('mytavern:context-manager', { detail: { view: 'cache' } })));
    await page.locator('.mt-cache-conns .mt-cache-expand').filter({ hasText: 'Fixture' }).click();
    await page.locator('.mt-cache-recog').waitFor({ state: 'visible' });
  };
  const change = async patch => {
    const settings = await fetch(`${url}/api/settings`).then(r => r.json());
    const response = await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profiles: settings.profiles.map(p => p.id === 'fixture' ? { ...p, ...patch } : p) }) });
    assert(response.ok); await open();
  };
  await open();
  const panel = page.locator('.mt-cache-view');
  assert((await panel.innerText()).includes('30 min'));
  const modeSaved = page.waitForResponse(response => /\/api\/settings(\/changes)?(\?|$)/.test(response.url()) && response.request().method() === 'PATCH' && !!response.request().postData()?.includes('explicit'));
  await page.getByLabel('Cache mode', { exact: true }).selectOption('explicit');
  assert((await modeSaved).ok());
  await page.waitForFunction(() => [...document.querySelectorAll('.mt-cache-conns .mt-cache-row')].some(r => r.textContent.includes('Fixture') && r.textContent.includes('Explicit breakpoints')));
  const recorded = await fetch(`${url}/api/settings`).then(r => r.json());
  assert.equal(recorded.profiles.find(p => p.id === 'fixture').cacheMode, 'explicit');
  await page.getByLabel('Cache mode', { exact: true }).selectOption('auto');
  await page.waitForFunction(() => [...document.querySelectorAll('.mt-cache-conns .mt-cache-row')].some(r => r.textContent.includes('Fixture') && r.textContent.includes('Automatic prefix')));
  await page.getByRole('tab', { name: 'Cache rules', exact: true }).click();
  await panel.getByRole('button', { name: 'Check for changes' }).click();
  await panel.locator('.mt-cache-source').getByText('Changed, needs review', { exact: false }).waitFor();
  assert((await panel.innerText()).includes('Check failed: HTTP 503'));
  const autoSaved = page.waitForResponse(response => response.url().endsWith('/api/cache-rules/status') && response.request().method() === 'PATCH');
  await page.getByRole('switch', { name: 'Check daily' }).check();
  assert((await autoSaved).ok());
  assert.equal((await fetch(`${url}/api/cache-rules/status`).then(r => r.json())).auto, true);
  const autoDisabled = page.waitForResponse(response => response.url().endsWith('/api/cache-rules/status') && response.request().method() === 'PATCH');
  await page.getByRole('switch', { name: 'Check daily' }).uncheck();
  assert((await autoDisabled).ok());
  assert((await panel.locator('.mt-cache-rule-table tbody tr').count()) > 10);
  assert.equal(await panel.locator('.mt-cache-rule-table tr[aria-current="true"]').count(), 1);
  await page.getByLabel('Search cache rules').fill('Haiku');
  assert((await panel.locator('.mt-cache-rule-table tbody tr').count()) >= 3);
  await page.getByLabel('Search cache rules').fill('no-match-xyz');
  await panel.getByText('No matching rules').waitFor();
  await page.getByLabel('Search cache rules').fill('');
  await panel.getByRole('button', { name: 'New rule' }).click();
  await panel.getByRole('button', { name: 'Fill in from the current connection' }).click();
  await panel.getByText('The current connection would use this rule').waitFor();
  await panel.getByRole('button', { name: 'Save' }).click();
  await panel.locator('.mt-rule-item').filter({ hasText: 'New rule' }).waitFor();
  const stored = async () => { for (let i = 0; i < 50; i++) { const rules = (await fetch(`${url}/api/settings`).then(r => r.json())).cacheRules; if (rules?.length) return rules; await new Promise(r => setTimeout(r, 100)); } return []; };
  assert.deepEqual((await stored()).map(r => [r.routes, r.match]), [[['openai'], String.raw`^gpt-5\.6$`]]);
  await page.getByRole('tab', { name: 'Cache monitor', exact: true }).click();
  assert((await panel.locator('.mt-cache-conns .mt-cache-row').filter({ hasText: 'Fixture' }).innerText()).includes('Custom'));
  await page.getByRole('tab', { name: 'Cache rules', exact: true }).click();
  page.once('dialog', d => void d.accept());
  await panel.locator('.mt-rule-item').getByRole('button', { name: /Delete/ }).click();
  await page.locator('.popup-button-ok, .popup-controls .menu_button').filter({ hasText: /OK|Ok|Yes/ }).first().click().catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.mt-rule-item'));
  for (let i = 0; i < 50 && (await fetch(`${url}/api/settings`).then(r => r.json())).cacheRules?.length; i++) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual((await fetch(`${url}/api/settings`).then(r => r.json())).cacheRules, []);
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Cache rule table must not overflow the mobile page');
  await change({ provider: 'anthropic', source: 'claude', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-4-6' });
  assert((await panel.innerText()).includes('4096 tokens'));
  assert((await panel.innerText()).includes('5 min'));
  await change({ provider: 'openai', source: 'custom', baseUrl: 'https://proxy.test/v1', model: 'deepseek-chat' });
  assert((await panel.innerText()).includes('Unknown API or model'));
  await page.getByLabel('Cache lifetime for Fixture', { exact: true }).selectOption('manual');
  await page.waitForFunction(() => document.querySelector('.mt-cache-view')?.textContent.includes('5 min (estimated)'));
  assert.deepEqual(errors, []);
  console.log('Cache browser checks passed: recognition, model minimum, unknown endpoints, manual TTL, user rules, searchable catalog and mobile overflow.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill(); await stopped; cleanupFixture(fixture);
}
