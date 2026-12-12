/**
 * ST's streamingProcessor: extensions read its state during a reply and can tap the stream through
 * its generator. myTavern mirrors the session's stream, so the same extension code works.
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

const fixture = fs.mkdtempSync(path.resolve('data/browser-streaming-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'StreamTest', first_mes: 'Hello.', description: 'x' }, 'StreamTest.png'));
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'You are {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 512, stream_openai: true,
});
fs.mkdirSync(path.join(appDir, 'default-user'), { recursive: true });
fs.writeFileSync(path.join(appDir, 'default-user', 'settings.json'), JSON.stringify({
  version: 2, connectionUiVersion: 2, autoConnect: false, 
  activeProfile: 'mock', presetName: 'Default',
  profiles: [{ id: 'mock', name: 'Mock', provider: 'mock', source: 'mock', baseUrl: '', model: 'mock' }],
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
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'StreamTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0);

  // An extension-style consumer: on generation start, read the state and tap the generator. ST awaits
  // its listeners, so the tap runs on its own instead of being awaited by the listener.
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__proc = { chunks: [], state: null };
    ctx.eventSource.on(ctx.eventTypes.GENERATION_STARTED, () => {
      const p = ctx.streamingProcessor;
      window.__proc.state = {
        isStreaming: p.isStreaming,
        isFinished: p.isFinished,
        isStopped: p.isStopped,
        messageId: p.messageId,
        abort: p.abortController instanceof AbortController,
        timeStarted: p.timeStarted,
      };
      window.__proc.generatorIsFunction = typeof p.generator === 'function';
      void (async () => { for await (const chunk of p.generator()) window.__proc.chunks.push(chunk); })();
    });
  });

  await page.locator('#send_textarea').fill('hi stream');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.length >= 3 && !document.body.classList.contains('mt-generating'), null, { timeout: 30000 });
  await page.waitForTimeout(300);

  const proc = await page.evaluate(() => {
    const p = window.SillyTavern.getContext().streamingProcessor;
    return {
      saved: window.__proc,
      now: { isStreaming: p.isStreaming, isFinished: p.isFinished, isStopped: p.isStopped, text: p.text, messageId: p.messageId },
      lastMessage: String(window.SillyTavern.getContext().chat.at(-1)?.mes ?? ''),
    };
  });
  assert(proc.saved.state, 'the extension saw GENERATION_STARTED');
  assert.equal(proc.saved.state.isStreaming, true, 'isStreaming while the reply streams');
  assert.equal(proc.saved.state.isFinished, false);
  assert.equal(proc.saved.state.abort, true, 'an AbortController is exposed');
  assert.equal(typeof proc.saved.state.messageId, 'number', 'messageId is set');
  assert.equal(proc.saved.generatorIsFunction, true, 'generator is a generator function, as in ST');
  assert(proc.saved.chunks.length > 0, 'the generator yields the stream');
  const streamed = proc.saved.chunks.at(-1).text;
  assert(streamed.length > 0 && proc.lastMessage.startsWith(streamed.slice(0, 8)), 'the tapped text is the reply');
  assert.equal(proc.now.isFinished, true, 'isFinished once the reply is done');
  assert.equal(proc.now.isStreaming, false);
  assert.equal(proc.now.text, streamed, 'the processor keeps the final text');

  // The exposed AbortController stops the reply, as the stop button does.
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__stopped = false;
    ctx.eventSource.once(ctx.eventTypes.STREAM_TOKEN_RECEIVED, () => ctx.streamingProcessor.abortController?.abort());
    ctx.eventSource.once(ctx.eventTypes.GENERATION_STOPPED, () => { window.__stopped = true; });
  });
  await page.locator('#send_textarea').fill('stop this one');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__stopped === true, null, { timeout: 30000 });
  const after = await page.evaluate(() => {
    const p = window.SillyTavern.getContext().streamingProcessor;
    return { isStopped: p.isStopped, isStreaming: p.isStreaming };
  });
  assert.equal(after.isStopped, true, 'aborting through the processor stops the generation');
  assert.equal(after.isStreaming, false);
  assert.deepEqual(errors, []);
  console.log('Streaming processor: state, generator tap and abort behave like ST.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
