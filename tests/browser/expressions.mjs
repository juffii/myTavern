import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { zipSync } from 'fflate';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-expressions-'));
const stDir = path.join(fixture, 'st');
const data = new STData(stDir);
for (const name of ['Alice', 'Bob']) await data.createCharacter(normalizeCard({ name, first_mes: `Hello, I am ${name}.` }, ''));
await data.savePreset('Default', { prompts: [{ identifier: 'chatHistory', marker: true }], openai_max_context: 16000, openai_max_tokens: 256 });
const png = await sharp({ create: { width: 180, height: 320, channels: 4, background: '#6688cc' } }).png().toBuffer();
for (const name of ['Alice', 'Bob']) { fs.mkdirSync(path.join(stDir, 'characters', name)); fs.writeFileSync(path.join(stDir, 'characters', name, 'joy.png'), png); }
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
let browser, page;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject); child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default', powerUser: { auto_load_chat: false } }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(fs.existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  const errors = []; page.on('pageerror', error => errors.push(String(error)));
  let requests = 0, reply = 'anger', release;
  await page.route('**/api/backends/chat-completions/generate', async route => {
    const body = route.request().postDataJSON();
    const request = body?.mytavern?.request;
    if (!request || body.mytavern?.meta?.source !== 'expressions') return route.continue();
    requests++;
    assert.equal(request.messages.length, 2);
    assert.equal(request.tool_choice, 'none');
    if (release) await release.promise;
    // the classification asks for a complete answer (stream: false): the wire answer is a chat-completions JSON
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }) }).catch(() => {});
  });
  const run = text => page.evaluate(async text => { const result = await window.SillyTavern.getContext().executeSlashCommandsWithOptions(text); if (result.isError) throw new Error(result.errorMessage); return result.pipe; }, text);
  const ready = async () => { await page.waitForSelector('#mt-start-temp-chat'); await page.waitForFunction(() => ['Alice', 'Bob'].every(n => window.SillyTavern?.getContext().characters.some(c => c.name === n))); };
  const openPanel = async () => {
    await page.locator('#extensions-settings-button .drawer-toggle').click();
    await page.locator('#expression_settings .inline-drawer-toggle').click();
  };
  await page.goto(url); await ready(); assert.equal(await run('/go Alice'), 'Alice');
  await page.waitForSelector('#expression-image');
  await openPanel();
  assert.equal(await page.locator('#expression_settings .inline-drawer-header b').textContent(), 'Character Expressions');
  await page.getByLabel('Upload anger', { exact: true }).setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('[data-label="anger"] img');
  await page.getByRole('button', { name: 'Show anger', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#expression-holder')?.dataset.expression === 'anger');
  assert.equal(requests, 0, 'Manual mode makes no classification calls');
  assert.equal(await run('/expression-set type=sprite joy'), 'joy');
  await page.getByLabel('Custom expression name').fill('smirk'); await page.getByRole('button', { name: 'Add', exact: true }).click();
  assert(JSON.parse(await run('/expression-list')).includes('smirk'));
  await page.getByLabel('Import expression images or a ZIP').setInputFiles({ name: 'pack.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({ 'smirk.png': png, 'joy-2.png': png })) });
  await page.waitForSelector('[data-label="smirk"] img');
  assert.equal(await run('/expression-set smirk'), 'smirk');
  await page.getByLabel('Default / fallback expression').selectOption('#emoji');
  await run('/expression-set fear'); assert(await page.locator('.mt-expression-emoji').isVisible());
  await page.getByLabel('Classifier API').selectOption('2');
  await page.waitForFunction(() => document.querySelector('#expression-holder')?.dataset.expression === 'anger');
  assert.equal(requests, 1);
  await page.getByLabel('Expression position', { exact: true }).selectOption('right');
  await page.waitForFunction(() => document.querySelector('#expression-holder')?.classList.contains('mt-expression-right'));
  assert.equal(requests, 1, 'Display settings do not trigger paid reclassification');
  reply = 'smirk';
  await run('/sendas name=Alice A sly smile.');
  await page.waitForFunction(() => document.querySelector('#expression-holder')?.dataset.expression === 'smirk');
  assert.equal(requests, 2);
  // A manual choice cancels an in-flight classifier.
  release = {}; release.promise = new Promise(resolve => release.resolve = resolve);
  await run('/sendas name=Alice Another reply.');
  await page.waitForFunction(() => document.querySelector('#expression_settings')?.textContent.includes('Classifying'));
  await run('/expression-set joy'); release.resolve(); release = undefined;
  assert.equal(await run('/expression-last'), 'joy');
  // Switching characters also cancels pending classification and prevents stale sprites.
  release = {}; release.promise = new Promise(resolve => release.resolve = resolve);
  await run('/sendas name=Alice Last reply.');
  await page.waitForFunction(() => document.querySelector('#expression_settings')?.textContent.includes('Classifying'));
  await run('/go Bob'); release.resolve(); release = undefined;
  await page.waitForFunction(() => document.querySelector('#expression-holder')?.dataset.spriteFolderName === 'Bob');
  await page.getByLabel('Classifier API').selectOption('99');
  assert.equal(await run('/costume Bob/casual'), 'Bob/casual');
  await page.getByLabel('Upload neutral', { exact: true }).setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('[data-label="neutral"] img');
  await run('/expression-set neutral');
  assert(await page.getByLabel('Import expression images or a ZIP').isVisible());
  await page.screenshot({ path: path.join(fixture, 'settings.png'), fullPage: true });
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  await page.waitForSelector('#rm_extensions_block', { state: 'hidden' });
  await page.screenshot({ path: path.join(fixture, 'desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await page.locator('#expression-holder').boundingBox();
  assert(box && box.x >= 0 && box.x + box.width <= 390);
  assert(await page.evaluate(() => Number(getComputedStyle(document.querySelector('#expression-holder')).zIndex) > Number(getComputedStyle(document.querySelector('#sheld')).zIndex)), 'Mobile sprite must appear above the full-width chat');
  await page.screenshot({ path: path.join(fixture, 'mobile.png'), fullPage: true });
  await page.reload(); await page.waitForSelector('#expression_settings', { state: 'attached' });
  await run('/go Bob'); await run('/expression-set neutral');
  assert.equal(await page.locator('#expression-holder').getAttribute('data-sprite-folder-name'), 'Bob/casual');
  assert.deepEqual(fs.readdirSync(path.join(stDir, 'characters', 'Alice')), ['joy.png']);
  assert.deepEqual(fs.readdirSync(path.join(stDir, 'characters', 'Bob')), ['joy.png']);
  await run('/closechat'); await page.waitForSelector('#expression-holder', { state: 'detached' });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ expressions: 'upload, ZIP, variants, custom labels, manual, fallback, Main API, cancellation, switching, costumes, persistence, mobile', requests, fixture }));
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(fixture, 'failure.png'), fullPage: true }); console.log('Fixture:', fixture, await page.evaluate(() => ({ characters: window.SillyTavern?.getContext().characters.map(c => c.name), text: document.body.innerText.slice(-1500) }))); }
  throw error;
} finally {
  if (browser) await browser.close();
  if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
  if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
}
