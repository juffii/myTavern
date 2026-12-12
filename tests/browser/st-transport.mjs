/**
 * An ST extension that rewrites generations by patching window.fetch must see myTavern's chat
 * request (ST wire form at /api/backends/chat-completions/generate) and be able to replace it.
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

const fixture = fs.mkdtempSync(path.resolve('data/browser-st-wire-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);

const HOOK = `(() => {
  const w = window.top;
  const orig = w.fetch.bind(w);
  w.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (!url.includes('/api/backends/chat-completions/generate') || !init || typeof init.body !== 'string') return orig(input, init);
    let body; try { body = JSON.parse(init.body); } catch { return orig(input, init); }
    w.__saw = { messages: (body.messages || []).map(m => m.content), hasOriginalRequest: !!body.mytavern?.request, source: body.chat_completion_source };
    body.messages = [{ role: 'system', content: 'REWRITTEN_BY_EXTENSION' }, { role: 'user', content: 'GO' }];
    return orig(input, { ...init, body: JSON.stringify(body) });
  };
})();`;
// the hook runs as a third-party extension, as it would in SillyTavern
const hookDir = path.join(appDir, 'default-user', 'extensions', 'HookExt');
fs.mkdirSync(hookDir, { recursive: true });
fs.writeFileSync(path.join(hookDir, 'manifest.json'), JSON.stringify({ display_name: 'Test hook', js: 'index.js' }));
fs.writeFileSync(path.join(hookDir, 'index.js'), HOOK);

await data.createCharacter(normalizeCard({
  name: 'WireTest',
  description: 'A wire test character.',
  first_mes: 'Hello.',
}, 'WireTest.png'));

await data.savePreset('Fixture', {
  prompts: [
    { identifier: 'main', content: 'You are {{char}}.', role: 'system' },
    { identifier: 'chatHistory', marker: true },
  ],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 800, stream_openai: false,
});

const seen = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    if (req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'fake' }] })); }
    try { seen.push(JSON.parse(body || '{}')); } catch { seen.push({ raw: body }); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'FROM_PROVIDER' }, finish_reason: 'stop' }] }));
  });
});
fake.listen(0, '127.0.0.1');
await once(fake, 'listening');
const fakePort = fake.address().port;

fs.writeFileSync(path.join(appDir, 'default-user', 'settings.json'), JSON.stringify({
  version: 2, connectionUiVersion: 2, autoConnect: false, 
  activeProfile: 'fixture', presetName: 'Fixture', trustedScripts: ['WireTest.png'],
  profiles: [{ id: 'fixture', name: 'Fixture', provider: 'openai', source: 'custom', baseUrl: `http://127.0.0.1:${fakePort}/v1`, model: 'fake' }],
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
  page.on('console', m => { if (/rewrite|Error|error/.test(m.text())) console.log('Browser console:', m.text().slice(0, 300)); });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const id = ctx.characters.findIndex(c => c.avatar === 'WireTest.png');
    await ctx.selectCharacterById(id);
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0);
  await page.evaluate(() => window.SillyTavern.getContext().generate('normal', { userInput: 'hi' }));
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => String(m.mes).includes('FROM_PROVIDER')), null, { timeout: 30000 });

  assert.equal(seen.length, 1, 'one provider request');
  assert.deepEqual(seen[0].messages, [{ role: 'system', content: 'REWRITTEN_BY_EXTENSION' }, { role: 'user', content: 'GO' }], 'the extension replaced the messages the provider received');
  const saw = await page.evaluate(() => window.__saw);
  assert(saw, 'the extension saw the generation request');
  assert(saw.messages.length > 1, 'it saw the assembled prompt first');
  assert(saw.messages.some(m => String(m).includes('You are WireTest')), 'the wire body carries the assembled prompt');
  assert.equal(saw.hasOriginalRequest, true, 'the untouched request rides along for the unchanged path');
  assert.equal(saw.source, 'custom', 'ST extensions see a chat_completion_source');
  assert.deepEqual(errors, []);
  console.log('ST wire transport: extension saw the request, rewrote it, and the rewritten prompt reached the provider.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
