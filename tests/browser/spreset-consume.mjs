/**
 * SPreset OutputPreprocessing.consumeToolCalls: the preset takes the model's tool calls, formats them
 * with its own script and shows the result as text — the tool call never reaches the agent loop.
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

const fixture = fs.mkdtempSync(path.resolve('data/browser-spreset-consume-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'ConsumeTest', first_mes: 'Hello.', description: 'x' }, 'ConsumeTest.png'));

const formatter = `({ calls }) => calls.map(c => { const a = JSON.parse(c.arguments || '{}'); return '<game>' + (a.game ?? '') + '</game>'; }).join('')`;
await data.savePreset('Consume', {
  prompts: [{ identifier: 'main', content: 'You are {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 512, stream_openai: false,
  extensions: { SPreset: { OutputPreprocessing: { enabled: true, consumeToolCalls: true, script: '', toolCallFormatter: { enabled: true, script: formatter } } } },
});

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'soliumbra_reply', arguments: '{"game":"STORY"}' } }] }, finish_reason: 'tool_calls' }] }));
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
  await fetch(`${url}/api/settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      activeProfile: 'fake', presetName: 'Consume', trustedPresetScripts: ['Consume'], toolMode: 'native',
      profiles: [{ id: 'fake', name: 'Fake', provider: 'openai', source: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, model: 'fake' }],
    }),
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
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'ConsumeTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  await page.locator('#send_textarea').fill('give me a story');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => String(m.mes).includes('<game>STORY</game>')), null, { timeout: 30000 });
  const chat = await page.evaluate(() => window.SillyTavern.getContext().chat.map(m => ({ user: !!m.is_user, mes: String(m.mes), tools: m.extra?.tool_invocations?.length ?? 0, steps: m.extra?.agent?.steps?.length ?? 0 })));
  const reply = chat.find(m => m.mes.includes('<game>STORY</game>'));
  assert(reply && !reply.user, 'the formatted tool call became the reply text');
  assert.equal(reply.tools, 0, 'no tool record was produced');
  assert.equal(reply.steps, 0, 'the agent did not run a tool step');
  assert.deepEqual(errors, []);
  console.log('SPreset consumeToolCalls: tool call formatted into text, never dispatched.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
