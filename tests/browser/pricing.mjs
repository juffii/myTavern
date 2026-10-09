import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { searchCatalog } from '../../src/core/context/pricing.ts';
import { cleanupFixture } from './cleanup.mjs';

const fixture = fs.mkdtempSync(path.resolve('data/browser-pricing-'));
const stDir = path.join(fixture, 'st');
const appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'PricingTest', first_mes: 'Hello.' }, 'PricingTest.png'));
const manual = { id: 'existing-price', name: 'Custom price', provider: 'alibaba', input: 99, output: 100, source: 'manual' };
fs.writeFileSync(path.join(appDir, 'model-pricing.json'), JSON.stringify({ version: 1, models: [manual] }));
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Pricing test server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Pricing test server exited: ${code}`)); });
    child.stdout.on('data', buffer => {
      const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const catalog = Array.from({ length: 180 }, (_, i) => ({
    provider: i < 120 ? 'openai' : 'alibaba', id: `catalog-test-${String(i).padStart(3, '0')}`,
    name: `Catalog Test ${i}`, input: 1, output: 2, cacheRead: 0.1,
  }));
  catalog.push({ ...manual });
  await page.route('**/api/pricing/catalog/search?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    await route.fulfill({ json: searchCatalog(catalog, params.get('q') ?? '', params.get('provider') ?? '',
      Number(params.get('offset')), Number(params.get('limit'))) });
  });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.locator('#mt_context_manager').waitFor({ state: 'attached' });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mytavern:context-manager', { detail: { view: 'usage' } })));
  await page.getByRole('tab', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '成本定价', exact: true }).click();
  await page.locator('.mt-ctx-prices tbody tr').first().waitFor();
  assert.equal(await page.locator('.mt-ctx-prices tbody tr').count(), 30);
  await page.getByLabel('筛选定价服务商').selectOption('alibaba');
  assert((await page.locator('.mt-ctx-prices tbody tr').count()) > 0);
  await page.getByLabel('搜索已配置模型').fill('qwen-plus');
  assert((await page.locator('.mt-ctx-prices tbody tr').count()) > 0);
  await page.getByLabel('搜索已配置模型').fill('no-such-model');
  await page.getByText('没有匹配的模型，请调整搜索或服务商筛选。').waitFor();
  await page.getByLabel('搜索已配置模型').fill('');
  await page.getByLabel('筛选定价服务商').selectOption('');
  const before = await fetch(`${url}/api/pricing`).then(r => r.json());
  assert(before.pricing.models.length > 200);
  await page.getByRole('button', { name: /从目录添加/ }).click();
  const picker = page.locator('.mt-ctx-picker');
  await picker.locator('tbody tr').first().waitFor();
  assert.equal(await picker.locator('tbody tr').count(), 50);
  await picker.getByRole('button', { name: '选择本页未添加模型' }).click();
  await picker.getByRole('button', { name: '下一页', exact: true }).click();
  await picker.getByText('catalog-test-050', { exact: true }).waitFor();
  await picker.getByLabel('选择 catalog-test-050', { exact: true }).click();
  await picker.getByLabel('筛选目录服务商').selectOption('alibaba');
  await picker.getByText('catalog-test-120', { exact: true }).waitFor();
  await picker.getByRole('button', { name: '下一页', exact: true }).click();
  await picker.getByLabel('选择 existing-price', { exact: true }).waitFor();
  assert(await picker.getByLabel('选择 existing-price', { exact: true }).isDisabled());
  await picker.getByLabel('搜索 models.dev').fill('catalog-test-179');
  await picker.getByText('catalog-test-179', { exact: true }).waitFor();
  await picker.getByLabel('选择 catalog-test-179', { exact: true }).click();
  await page.getByRole('button', { name: '添加 52 个模型', exact: true }).click();
  await picker.waitFor({ state: 'detached' });
  const after = await fetch(`${url}/api/pricing`).then(r => r.json());
  assert.equal(after.pricing.models.length, before.pricing.models.length + 52);
  assert.deepEqual(after.pricing.models.find(m => m.id === manual.id), manual);
  assert.equal(after.pricing.models.find(m => m.id === 'catalog-test-179').provider, 'alibaba');
  assert.equal(new Set(after.pricing.models.map(m => m.id.toLowerCase())).size, after.pricing.models.length);
  assert.deepEqual(errors, []);
  console.log('Pricing browser checks passed: migration, search, provider filters, pagination, cross-page batch selection and manual-price preservation.');
} finally {
  await browser?.close();
  const stopped = once(child, 'exit');
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
