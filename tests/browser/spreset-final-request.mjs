/**
 * SPreset FinalRequestProcessing: a trusted preset's own script rewrites the final request before it
 * is sent (the same contract SPreset gives extensions in ST: ({ request }) => request).
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { cleanupFixture } from './cleanup.mjs';

const fixture = fs.mkdtempSync(path.resolve('data/browser-spreset-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'SpresetTest', first_mes: 'Hello.', description: 'x' }, 'SpresetTest.png'));

const SCRIPT = `({ request }) => ({
  ...request,
  messages: request.messages.map(m => ({ ...m, content: typeof m.content === 'string' ? m.content.replace('SECRET_MARKER', 'REDACTED_MARKER') : m.content })),
})`;
await data.savePreset('Spreset', {
  prompts: [{ identifier: 'main', content: 'You are {{char}}. SECRET_MARKER', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 512, stream_openai: false,
  extensions: { SPreset: { FinalRequestProcessing: { enabled: true, mode: '', script: SCRIPT } } },
});
await data.savePreset('Plain', {
  prompts: [{ identifier: 'main', content: 'You are {{char}}. SECRET_MARKER', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 512, stream_openai: false,
});

const seen = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    try { seen.push(JSON.parse(body || '{}')); } catch { seen.push({}); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }));
  });
});
fake.listen(0, '127.0.0.1');
await once(fake, 'listening');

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
  const patch = body => fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await patch({
    activeProfile: 'fake', presetName: 'Spreset', trustedPresetScripts: ['Spreset'],
    profiles: [{ id: 'fake', name: 'Fake', provider: 'openai', source: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, model: 'fake' }],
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
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'SpresetTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });

  await page.locator('#send_textarea').fill('first turn');
  await page.locator('#send_but').click();
  for (let i = 0; i < 30 && !seen.length; i++) await page.waitForTimeout(500);
  assert(seen.length === 1, 'the provider got the request');
  const applied = JSON.stringify(seen[0].messages);
  assert(applied.includes('REDACTED_MARKER'), 'the preset script rewrote the request');
  assert(!applied.includes('SECRET_MARKER'), 'the original text is gone');

  // Untrusted preset: the same script must not run.
  await patch({ trustedPresetScripts: [] });
  await page.reload();
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'SpresetTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  const before = seen.length;
  await page.locator('#send_textarea').fill('second turn');
  await page.locator('#send_but').click();
  for (let i = 0; i < 30 && seen.length <= before; i++) await page.waitForTimeout(500);
  assert(seen.length > before, 'the second request reached the provider');
  assert(JSON.stringify(seen.at(-1).messages).includes('SECRET_MARKER'), 'an untrusted preset script does not run');
  assert.deepEqual(errors, []);
  console.log('SPreset FinalRequestProcessing: runs for a trusted preset only.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
