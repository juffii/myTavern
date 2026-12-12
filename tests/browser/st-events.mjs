/**
 * ST events for preset / persona / connection changes and the end of streamed reasoning: extensions
 * that follow them (preset managers, persona prompts, reasoning displays) get the same payloads.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { cleanupFixture } from './cleanup.mjs';

const fixture = fs.mkdtempSync(path.resolve('data/browser-st-events-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'Events', first_mes: 'Hello.', description: 'x' }, 'Events.png'));
for (const name of ['Default', 'Other']) {
  await data.savePreset(name, {
    prompts: [{ identifier: 'main', content: 'You are {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
    openai_max_context: 16000, openai_max_tokens: 512, stream_openai: true,
  });
}
fs.mkdirSync(path.join(appDir, 'default-user'), { recursive: true });
fs.writeFileSync(path.join(appDir, 'default-user', 'settings.json'), JSON.stringify({
  version: 2, connectionUiVersion: 2, autoConnect: false, 
  activeProfile: 'mock', presetName: 'Default', personaAvatar: 'user-default.png',
  profiles: [{ id: 'mock', name: 'Mock', provider: 'mock', source: 'mock', baseUrl: '', model: 'mock' }],
  personas: [
    { avatar: 'user-default.png', name: 'Tester', description: '', position: 0, depth: 2, role: 0 },
    { avatar: 'alt.png', name: 'Alt', description: '', position: 0, depth: 2, role: 0 },
  ],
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
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'Events.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0);

  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__events = {};
    for (const name of ['PRESET_CHANGED', 'PERSONA_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED', 'CHATCOMPLETION_MODEL_CHANGED', 'STREAM_REASONING_DONE']) {
      window.__events[name] = [];
      ctx.eventSource.on(ctx.eventTypes[name], (...args) => window.__events[name].push(args));
    }
  });

  const run = text => page.evaluate(async text => { const r = await window.SillyTavern.getContext().executeSlashCommandsWithOptions(text); if (r.isError) throw new Error(r.errorMessage); return r.pipe; }, text);
  assert.equal(await run('/preset Other'), 'Other');
  await page.waitForFunction(() => window.__events.PRESET_CHANGED.length > 0, null, { timeout: 15000 });
  const altId = await run('/persona-create name=Alt select=true');
  assert(altId, 'the persona was created');
  await page.waitForFunction(() => window.__events.PERSONA_CHANGED.length > 0, null, { timeout: 15000 });

  await page.locator('#send_textarea').fill('hello events');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__events.STREAM_REASONING_DONE.length > 0, null, { timeout: 30000 });

  const events = await page.evaluate(() => window.__events);
  assert.deepEqual(events.PRESET_CHANGED[0], [{ apiId: 'openai', name: 'Other' }]);
  assert.deepEqual(events.PERSONA_CHANGED[0], [altId]);
  const [reasoning, duration, messageId, state] = events.STREAM_REASONING_DONE[0];
  assert.match(reasoning, /Mock reasoning/, 'the reasoning text is the payload');
  assert.equal(typeof duration, 'number');
  assert.equal(typeof messageId, 'number');
  assert.equal(state, null);
  assert.deepEqual(errors, []);
  console.log('ST events: preset, persona and streamed reasoning carry ST payloads.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
