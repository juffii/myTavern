/**
 * The ST generate endpoint that extensions call directly (getContext().sendStreamingRequest,
 * ChatCompletionService): the ST-shaped request must reach the provider, and the reply must come back
 * in the ST shape the extensions parse — streaming and complete answers, tools included.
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

const fixture = fs.mkdtempSync(path.resolve('data/browser-st-api-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
fs.mkdirSync(appDir);
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'StApi', first_mes: 'Hello.', description: 'x' }, 'StApi.png'));

// A third-party OpenAI-compatible endpoint, as an extension's custom_url would point at.
const seen = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    const json = JSON.parse(body || '{}');
    seen.push({ ...json, _auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'CUSTOM_REPLY' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 3 } }));
  });
});
fake.listen(0, '127.0.0.1');
await once(fake, 'listening');

// the settings are written where an earlier version kept them: the server moves them into data/default-user
fs.writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({
  version: 2, connectionUiVersion: 2, autoConnect: false, 
  activeProfile: 'mock', presetName: 'Default',
  profiles: [
    { id: 'mock', name: 'Mock', provider: 'mock', source: 'mock', baseUrl: '', model: 'mock' },
    { id: 'fake', name: 'Fake', provider: 'openai', source: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, model: 'fake-model' },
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
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0, null, { timeout: 30000 });

  const result = await page.evaluate(async fakeUrl => {
    const ctx = window.SillyTavern.getContext();
    // ST resolves to a generator function: callers iterate `generator()`
    const readStream = async pending => { const gen = await pending; if (typeof gen !== 'function') throw new Error('the stream is not a generator function'); let text = ''; for await (const chunk of gen()) text = chunk.text ?? text; return text; };
    // 1. streaming answer through the current (mock) connection
    const streamed = await readStream(ctx.sendStreamingRequest('openai', { messages: [{ role: 'user', content: 'hello api' }], model: 'mock' }, {}));
    // 2. complete answer with a tool, through the same endpoint
    const tools = [{ type: 'function', function: { name: 'ping', description: 'Ping', parameters: { type: 'object', properties: { text: { type: 'string' } } } } }];
    const complete = await ctx.ChatCompletionService.sendRequest(ctx.ChatCompletionService.createRequestData({ messages: [{ role: 'user', content: 'call the tool' }], stream: false, tools, tool_choice: 'auto', model: 'mock' }), true);
    // 3. an extension pointing the endpoint at its own URL keeps its own address
    const custom = await ctx.ChatCompletionService.sendRequest(ctx.ChatCompletionService.createRequestData({
      chat_completion_source: 'custom', custom_url: fakeUrl, model: 'fake-model', stream: false,
      tools,
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: [{ type: 'text', text: 'to the custom endpoint' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] },
      ],
    }), true);
    return { streamed, complete, custom };
  }, `http://127.0.0.1:${fake.address().port}/v1`);

  assert.match(result.streamed, /模拟回复/, 'a streaming ST request returns the answer text');
  assert(result.complete.tool_calls?.length, 'a complete ST request returns tool calls');
  assert.equal(result.complete.tool_calls[0].function.name, 'ping');
  assert.deepEqual(JSON.parse(result.complete.tool_calls[0].function.arguments), { text: 'mock' });
  assert.equal(result.custom.content, 'CUSTOM_REPLY', 'an extension-supplied address is used as is');
  assert.equal(seen.length, 1);
  const { _auth, ...first } = seen[0];
  assert.deepEqual(first.messages, [
    { role: 'system', content: 'S' },
    { role: 'user', content: [{ type: 'text', text: 'to the custom endpoint' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] },
  ], 'the ST messages (parts included) reach the extension endpoint unchanged');
  assert.deepEqual(first.tools, [{ type: 'function', function: { name: 'ping', description: 'Ping', parameters: { type: 'object', properties: { text: { type: 'string' } } } } }], 'the ST tools reach the extension endpoint unchanged');
  // it runs as myTavern's own requests do: the reply is in the generation log, and the usage is recorded
  let usage = [];
  for (let i = 0; i < 50 && !usage.some(r => r.model === 'fake-model'); i++) { await new Promise(r => setTimeout(r, 100)); usage = await (await fetch(url + '/api/usage')).json(); }
  const record = usage.find(r => r.model === 'fake-model');
  assert(record, 'the request to the extension endpoint is in the usage ledger');
  assert.equal(record.source, 'st-api');
  assert.equal(record.input, 11, 'with the tokens the endpoint reported');
  const logDir = path.join(appDir, 'default-user', 'logs', 'generations');
  const logs = fs.readdirSync(logDir).map(n => fs.readFileSync(path.join(logDir, n), 'utf8'));
  assert(logs.some(t => t.includes('CUSTOM_REPLY')), 'the generation log has the reply');
  // the request's own prompt post-processing (as ST applies custom_prompt_post_processing), and a saved key
  // named by secret_id (ST readSecret): an id the ST secrets API handed out
  const secretId = (await (await fetch(url + '/api/secrets/stscript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'api_key_openai', action: 'write', value: 'sk-named', label: 'Named' }) })).json()).value;
  assert(secretId, 'a key saved through the secrets API');
  await page.evaluate(async ({ fakeUrl, secretId }) => {
    const ctx = window.SillyTavern.getContext();
    await ctx.ChatCompletionService.sendRequest(ctx.ChatCompletionService.createRequestData({
      chat_completion_source: 'custom', custom_url: fakeUrl, model: 'fake-model', stream: false, custom_prompt_post_processing: 'merge', secret_id: secretId,
      messages: [{ role: 'user', content: 'first part' }, { role: 'user', content: 'second part' }],
    }), true);
  }, { fakeUrl: `http://127.0.0.1:${fake.address().port}/v1`, secretId });
  const merged = seen.at(-1);
  assert.equal(merged.messages.length, 1, 'merge post-processing joined the two user messages');
  assert.match(merged.messages[0].content, /first part[\s\S]*second part/);
  assert.equal(merged._auth, 'Bearer sk-named', 'the key named by secret_id is used');
  assert.equal(first.messages.length, 2, 'without custom_prompt_post_processing nothing is merged');
  // a streamed reasoning signature reaches ChatCompletionService's state, as ST's custom-request.js keeps it
  const signature = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const original = window.fetch;
    const chunks = ['{"choices":[{"index":0,"delta":{"reasoning_content":"想"}}]}', '{"choices":[{"index":0,"delta":{"signature":"sig-1"}}]}', '{"choices":[{"index":0,"delta":{"signature":"sig-2"}}]}', '[DONE]'];
    window.fetch = async (input, init) => (String(input).includes('chat-completions/generate')
      ? new Response(chunks.map(c => `data: ${c}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
      : original(input, init));
    try {
      const generator = await ctx.ChatCompletionService.sendRequest({ stream: true, messages: [] }, true);
      let state = {};
      for await (const chunk of generator()) state = chunk.state;
      return state.signature;
    } finally {
      window.fetch = original;
    }
  });
  assert.equal(signature, 'sig-1sig-2', 'the streamed signature is kept');
  assert.deepEqual(errors, []);
  console.log('ST direct generate: streaming text, tool calls and extension-supplied endpoints all work, logged and recorded.');
} finally {
  await browser?.close();
  fake.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
