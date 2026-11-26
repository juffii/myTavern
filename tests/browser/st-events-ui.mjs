/**
 * PERSONA_RENAMED and OAI_PRESET_EXPORT_READY: the ST events for the persona panel's rename and the
 * preset panel's export.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-events-ui');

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
  page.on('download', d => void d.cancel().catch(() => {}));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__events = { PERSONA_RENAMED: [], OAI_PRESET_EXPORT_READY: [] };
    ctx.eventSource.on(ctx.eventTypes.PERSONA_RENAMED, payload => window.__events.PERSONA_RENAMED.push(payload));
    ctx.eventSource.on(ctx.eventTypes.OAI_PRESET_EXPORT_READY, payload => window.__events.OAI_PRESET_EXPORT_READY.push(payload));
  });
  const run = text => page.evaluate(async text => { const r = await window.SillyTavern.getContext().executeSlashCommandsWithOptions(text); if (r.isError) throw new Error(r.errorMessage); return r.pipe; }, text);
  const avatar = await run('/persona-create name=Alice select=true');
  assert(avatar, 'persona created');

  await page.locator('#persona-management-button .drawer-toggle').click();
  await page.locator('#mt-persona [title="Rename Persona"]').first().click({ timeout: 15000 });
  const input = page.locator('.popup-input').first();
  await input.waitFor({ timeout: 10000 });
  await input.fill('Renamed');
  await page.locator('.popup-button-ok').first().click();
  await page.waitForFunction(() => window.__events.PERSONA_RENAMED.length > 0, null, { timeout: 15000 });
  const renamed = await page.evaluate(() => window.__events.PERSONA_RENAMED[0]);
  assert.equal(renamed.avatarId, avatar);
  assert.equal(renamed.oldName, 'Alice');
  assert.equal(renamed.newName, 'Renamed');

  await page.locator('#ai-config-button .drawer-toggle').click();
  await page.locator('[title="Export preset"]').first().click({ timeout: 15000 });
  await page.waitForFunction(() => window.__events.OAI_PRESET_EXPORT_READY.length > 0, null, { timeout: 15000 });
  const exported = await page.evaluate(() => window.__events.OAI_PRESET_EXPORT_READY[0]);
  assert(Array.isArray(exported?.prompts), 'the exported preset object is the payload');
  assert.deepEqual(errors, []);
  console.log('PERSONA_RENAMED and OAI_PRESET_EXPORT_READY: payloads match ST.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
