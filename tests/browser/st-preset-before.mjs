/**
 * OAI_PRESET_CHANGED_BEFORE is writable: an extension may edit the preset before it is applied, and
 * ask for the edited preset to be saved (ST openai.js onSettingsPresetChange semantics).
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

const fixture = fs.mkdtempSync(path.resolve('data/browser-preset-before-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'PresetTest', first_mes: 'Hello.', description: 'x' }, 'PresetTest.png'));
for (const name of ['Default', 'Other']) {
  await data.savePreset(name, {
    prompts: [{ identifier: 'main', content: `You are {{char}}. (${name})`, role: 'system' }, { identifier: 'chatHistory', marker: true }],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
    openai_max_context: 16000, openai_max_tokens: 512, stream_openai: false,
  });
}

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

const HOOK = `(() => {
  const ctx = window.top.SillyTavern.getContext();
  window.top.__before = [];
  ctx.eventSource.on(ctx.eventTypes.OAI_PRESET_CHANGED_BEFORE, event => {
    window.top.__before.push({ presetName: event.presetName, before: event.presetNameBefore });
    if (event.presetName === 'Other') {
      event.preset.prompts[0].content = 'MUTATED {{char}}';
      event.savePreset = true;
    }
  });
})();`;
// the hook runs as a third-party extension, as it would in SillyTavern
const hookDir = path.join(appDir, 'default-user', 'extensions', 'HookExt');
fs.mkdirSync(hookDir, { recursive: true });
fs.writeFileSync(path.join(hookDir, 'manifest.json'), JSON.stringify({ display_name: 'Test hook', js: 'index.js' }));
fs.writeFileSync(path.join(hookDir, 'index.js'), HOOK);

fs.writeFileSync(path.join(appDir, 'default-user', 'settings.json'), JSON.stringify({
  version: 2, connectionUiVersion: 2, autoConnect: false, 
  activeProfile: 'fake', presetName: 'Default',
  profiles: [{ id: 'fake', name: 'Fake', provider: 'openai', source: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, model: 'fake' }],
  extensionSettings: { variables: { global: {} } },
}));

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
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('console', m.type(), m.text().slice(0, 300)); });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => Array.isArray(window.__before), null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'PresetTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__before.length > 0, null, { timeout: 30000 });
  const opened = await page.evaluate(() => window.__before);
  assert(opened.some(x => x.presetName === 'Default'), 'applying the preset on chat open raises the event');

  const run = text => page.evaluate(async text => { const r = await window.SillyTavern.getContext().executeSlashCommandsWithOptions(text); if (r.isError) throw new Error(r.errorMessage); return r.pipe; }, text);
  assert.equal(await run('/preset Other'), 'Other');
  await page.waitForFunction(() => window.__before.some(x => x.presetName === 'Other'), null, { timeout: 15000 });

  await page.locator('#send_textarea').fill('hello preset');
  await page.locator('#send_but').click();
  for (let i = 0; i < 30 && !seen.length; i++) await page.waitForTimeout(500);
  assert(seen.length > 0, 'the request reached the provider');
  assert(JSON.stringify(seen.at(-1).messages).includes('MUTATED'), 'the edited preset is what gets applied');

  const stored = [path.join(appDir, 'default-user', 'OpenAI Settings', 'Other.json'), path.join(stDir, 'OpenAI Settings', 'Other.json')].find(p => fs.existsSync(p));
  assert(stored, 'the edited preset was saved');
  assert(fs.readFileSync(stored, 'utf8').includes('MUTATED'), 'savePreset wrote the edited preset');
  assert.deepEqual(errors, []);
  console.log('OAI_PRESET_CHANGED_BEFORE: editable, applied and saved.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
