/**
 * SPreset ChatSquash: the history before the latest input is merged into one message with the preset's
 * prefixes, separator and post script.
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

const fixture = fs.mkdtempSync(path.resolve('data/browser-spreset-squash-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'SquashTest', first_mes: 'Hello.', description: 'x' }, 'SquashTest.png'));

const base = {
  prompts: [{ identifier: 'main', content: 'You are {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 512, stream_openai: false,
};
const squash = {
  enabled: true, conditional_enabled: false, conditional_tag: '', role: 'system',
  user_prefix: 'U:', user_suffix: '|', char_prefix: 'A:', char_suffix: '|',
  prefix_system: '[Q]', suffix_system: '[/Q]', enable_squashed_separator: true, squashed_separator_string: '<SEP>',
  squashed_post_script_enable: true, squashed_post_script: 'content => content + " <post>"',
};
await data.savePreset('Squash', { ...base, extensions: { SPreset: { ChatSquash: squash } } });
await data.savePreset('NoSquash', { ...base, extensions: { SPreset: { ChatSquash: { ...squash, enabled: false } } } });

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
    activeProfile: 'fake', presetName: 'Squash', trustedPresetScripts: ['Squash', 'NoSquash'],
    profiles: [{ id: 'fake', name: 'Fake', provider: 'openai', source: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, model: 'fake' }],
  });

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const open = async () => {
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
    await page.evaluate(async () => {
      const ctx = window.SillyTavern.getContext();
      await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'SquashTest.png'));
    });
    await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  };
  const send = async (text, expect) => {
    const before = seen.length;
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    for (let i = 0; i < 30 && seen.length <= before; i++) await page.waitForTimeout(500);
    assert(seen.length > before, 'the request reached the provider');
    await page.waitForFunction(() => !document.body.classList.contains('mt-generating'), null, { timeout: 30000 });
    return seen.at(-1).messages;
  };

  await open();
  await send('hi', 'OK');
  const messages = await send('next', 'OK');
  const system = messages.find(m => String(m.content).startsWith('[Q]'));
  assert(system, 'the history was merged into one block');
  assert.equal(system.role, 'system');
  assert(String(system.content).includes('A:Hello.|<SEP>U:hi|<SEP>A:OK|'), 'prefixes, suffixes and separator are applied');
  assert(String(system.content).includes('[/Q] <post>'), 'the post script ran');
  assert(!messages.some(m => m.role === 'assistant' && m.content === 'Hello.'), 'the greeting is inside the block');
  assert.equal(messages.at(-1).content, 'next', 'the latest input stays its own message');

  await patch({ presetName: 'NoSquash' });
  await open();
  const plain = await send('plain', 'OK');
  assert(!JSON.stringify(plain).includes('[Q]'), 'a disabled ChatSquash leaves the history alone');
  assert(plain.some(m => m.role === 'assistant' && m.content === 'Hello.'), 'the greeting stays a message');
  assert.deepEqual(errors, []);
  console.log('SPreset ChatSquash: history merged with prefixes, separator and post script.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
