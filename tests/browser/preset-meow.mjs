/**
 * A real community preset (Meowssiah 1.9.12) through myTavern's SPreset compatibility layer.
 *  - as shipped: the whole stack (ChatSquash, MessageInjections, FinalRequestProcessing, OutputPreprocessing)
 *    runs a generation without breaking;
 *  - with FinalRequestProcessing off: the preset's own ChatSquash configuration visibly squashes history
 *    (its final script otherwise rebuilds the messages from its own directives).
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-preset-meow');

const PRESET = 'Meowssiah_1.9.12';
const SQUASH_ONLY = 'MeowSquash';
const source = path.join('data/default-user/OpenAI Settings', PRESET + '.json');
fs.mkdirSync(path.join(stDir, 'OpenAI Settings'), { recursive: true });
fs.copyFileSync(source, path.join(stDir, 'OpenAI Settings', PRESET + '.json'));
const raw = JSON.parse(fs.readFileSync(source, 'utf8'));
raw.extensions.SPreset.FinalRequestProcessing.enabled = false;
fs.writeFileSync(path.join(stDir, 'OpenAI Settings', SQUASH_ONLY + '.json'), JSON.stringify(raw));

const seen = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    let json = {};
    try { json = JSON.parse(body || '{}'); } catch { /* ignore */ }
    seen.push(json);
    if (json.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'MEOW_OK' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'MEOW_OK' }, finish_reason: 'stop' }] }));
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
    activeProfile: 'fake', presetName: PRESET, trustedPresetScripts: [PRESET, SQUASH_ONLY],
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
      await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
    });
    await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  };
  const send = async text => {
    const before = seen.length;
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    for (let i = 0; i < 60 && seen.length <= before; i++) await page.waitForTimeout(500);
    assert(seen.length > before, 'the preset produced a request');
    await page.waitForFunction(() => window.SillyTavern.getContext().chat.at(-1)?.mes === 'MEOW_OK', null, { timeout: 60000 });
    return seen.at(-1).messages;
  };

  // As shipped: every SPreset layer runs, the reply comes through.
  await open();
  const shipped = await send('first real turn');
  assert(shipped.length > 0);
  assert(!JSON.stringify(shipped).includes('Error'), 'no error message in the prompt');

  // The preset's own ChatSquash configuration, with its final script out of the way.
  await patch({ presetName: SQUASH_ONLY });
  await open();
  const squashed = await send('<|merge|> tagged turn');
  const text = JSON.stringify(squashed);
  assert(text.includes('<|sep|>') || text.includes('|游戏剧情|'), 'the preset ChatSquash configuration squashed the history');
  assert.deepEqual(errors, []);
  console.log('Real preset (Meowssiah): full stack runs; its ChatSquash config applies.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
