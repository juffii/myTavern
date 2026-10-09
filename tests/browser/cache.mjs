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
fs.writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ version: 2, connectionUiVersion: 2, autoConnect: false, activeProfile: 'fixture', profiles: [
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
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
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
  assert((await panel.innerText()).includes('30 分钟'));
  const modeSaved = page.waitForResponse(response => response.url().endsWith('/api/settings') && response.request().method() === 'PATCH' && response.request().postDataJSON()?.profiles?.some(p => p.id === 'fixture' && p.cacheMode === 'explicit'));
  await page.getByLabel('缓存模式', { exact: true }).selectOption('explicit');
  assert((await modeSaved).ok());
  await page.waitForFunction(() => [...document.querySelectorAll('.mt-cache-conns .mt-cache-row')].some(r => r.textContent.includes('Fixture') && r.textContent.includes('显式断点')));
  const recorded = await fetch(`${url}/api/settings`).then(r => r.json());
  assert.equal(recorded.profiles.find(p => p.id === 'fixture').cacheMode, 'explicit');
  await page.getByLabel('缓存模式', { exact: true }).selectOption('auto');
  await page.waitForFunction(() => [...document.querySelectorAll('.mt-cache-conns .mt-cache-row')].some(r => r.textContent.includes('Fixture') && r.textContent.includes('自动前缀')));
  await page.getByRole('tab', { name: '缓存规则', exact: true }).click();
  await panel.getByRole('button', { name: '检查变化' }).click();
  await panel.locator('.mt-cache-source').getByText('有变化，待复核', { exact: false }).waitFor();
  assert((await panel.innerText()).includes('检查失败：HTTP 503'));
  const autoSaved = page.waitForResponse(response => response.url().endsWith('/api/cache-rules/status') && response.request().method() === 'PATCH');
  await page.getByRole('switch', { name: '每天检查' }).check();
  assert((await autoSaved).ok());
  assert.equal((await fetch(`${url}/api/cache-rules/status`).then(r => r.json())).auto, true);
  const autoDisabled = page.waitForResponse(response => response.url().endsWith('/api/cache-rules/status') && response.request().method() === 'PATCH');
  await page.getByRole('switch', { name: '每天检查' }).uncheck();
  assert((await autoDisabled).ok());
  assert((await panel.locator('.mt-cache-rule-table tbody tr').count()) > 10);
  assert.equal(await panel.locator('.mt-cache-rule-table tr[aria-current="true"]').count(), 1);
  await page.getByLabel('搜索缓存规则').fill('Haiku');
  assert((await panel.locator('.mt-cache-rule-table tbody tr').count()) >= 3);
  await page.getByLabel('搜索缓存规则').fill('no-match-xyz');
  await panel.getByText('没有匹配的规则').waitFor();
  await page.getByLabel('搜索缓存规则').fill('');
  await panel.getByRole('button', { name: '新建规则' }).click();
  await panel.getByRole('button', { name: '按当前连接填写' }).click();
  await panel.getByText('当前连接会使用这条规则').waitFor();
  await panel.getByRole('button', { name: '保存' }).click();
  await panel.locator('.mt-rule-item').filter({ hasText: '新规则' }).waitFor();
  const stored = async () => { for (let i = 0; i < 50; i++) { const rules = (await fetch(`${url}/api/settings`).then(r => r.json())).cacheRules; if (rules?.length) return rules; await new Promise(r => setTimeout(r, 100)); } return []; };
  assert.deepEqual((await stored()).map(r => [r.routes, r.match]), [[['openai'], String.raw`^gpt-5\.6$`]]);
  await page.getByRole('tab', { name: '缓存监控', exact: true }).click();
  assert((await panel.locator('.mt-cache-conns .mt-cache-row').filter({ hasText: 'Fixture' }).innerText()).includes('自定义'));
  await page.getByRole('tab', { name: '缓存规则', exact: true }).click();
  page.once('dialog', d => void d.accept());
  await panel.locator('.mt-rule-item').getByRole('button', { name: /删除/ }).click();
  await page.locator('.popup-button-ok, .popup-controls .menu_button').filter({ hasText: /确定|OK|是|Yes/ }).first().click().catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.mt-rule-item'));
  for (let i = 0; i < 50 && (await fetch(`${url}/api/settings`).then(r => r.json())).cacheRules?.length; i++) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual((await fetch(`${url}/api/settings`).then(r => r.json())).cacheRules, []);
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Cache rule table must not overflow the mobile page');
  await change({ provider: 'anthropic', source: 'claude', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-4-6' });
  assert((await panel.innerText()).includes('4096 tokens'));
  assert((await panel.innerText()).includes('5 分钟'));
  await change({ provider: 'openai', source: 'custom', baseUrl: 'https://proxy.test/v1', model: 'deepseek-chat' });
  assert((await panel.innerText()).includes('未知接口或模型'));
  await page.getByLabel('Fixture 的缓存有效期', { exact: true }).selectOption('manual');
  await page.waitForFunction(() => document.querySelector('.mt-cache-view')?.textContent.includes('5 分钟（估算）'));
  assert.deepEqual(errors, []);
  console.log('Cache browser checks passed: recognition, model minimum, unknown endpoints, manual TTL, user rules, searchable catalog and mobile overflow.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill(); await stopped; cleanupFixture(fixture);
}
