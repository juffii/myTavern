/**
 * The ST generate endpoint that extensions call directly (getContext().sendStreamingRequest,
 * ChatCompletionService): the ST-shaped request must reach the provider, and the reply must come back
 * in the ST shape the extensions parse — streaming and complete answers, tools included.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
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
    seen.push({ ...json, _auth: req.headers.authorization, _probe: req.headers['x-probe'], _url: req.url, _method: req.method, _cookie: req.headers.cookie });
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
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_CORS_PROXY: '1', MYTAVERN_REQUEST_COMPRESSION: '1' },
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
  // ST's Custom source: the request's additional headers and body parameters (YAML or JSON text) reach the endpoint,
  // an additional Authorization header as its key, and the parameters to leave out do not; the headers go to
  // the model list too
  await page.evaluate(async fakeUrl => {
    const ctx = window.SillyTavern.getContext();
    const post = (path, body) => fetch(path, { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify(body) }).then(r => r.text());
    await post('/api/backends/chat-completions/generate', {
      chat_completion_source: 'custom', custom_url: fakeUrl, model: 'fake-model', stream: false, temperature: 0.5, top_p: 0.9, messages: [{ role: 'user', content: 'with extras' }],
      custom_include_headers: JSON.stringify({ Authorization: 'Bearer from-header', 'X-Probe': 'yes' }), custom_include_body: 'enable_thinking: false\ntop_k: 5', custom_exclude_body: '- top_p',
    });
    await post('/api/backends/chat-completions/status', { chat_completion_source: 'custom', custom_url: fakeUrl, custom_include_headers: 'Authorization: Bearer from-header' });
  }, `http://127.0.0.1:${fake.address().port}/v1`);
  const [extras, modelList] = seen.slice(-2);
  assert.deepEqual([extras._auth, extras._probe, extras.enable_thinking, extras.top_k, extras.temperature, 'top_p' in extras], ['Bearer from-header', 'yes', false, 5, 0.5, false], "the Custom source's additional headers and body parameters");
  assert.equal(modelList._auth, 'Bearer from-header', "the Custom source's additional headers on its model list");
  // ST's CORS proxy (enableCorsProxy): the page's request goes on to the other site with its headers and body, without
  // this server's cookies; not to this server itself, and not for another site's page
  const fakeOrigin = `http://127.0.0.1:${fake.address().port}`;
  const viaProxy = await page.evaluate(async target => {
    document.cookie = 'probe=1; path=/';
    const r = await fetch('/proxy/' + target, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Probe': 'proxied' }, body: JSON.stringify({ through: 'proxy' }) });
    const circular = await fetch('/proxy/' + location.origin + '/api/settings');
    return { status: r.status, type: r.headers.get('content-type'), body: await r.json(), circular: circular.status };
  }, `${fakeOrigin}/some/path`);
  assert.deepEqual([viaProxy.status, viaProxy.type, viaProxy.body.choices[0].message.content, viaProxy.circular], [200, 'application/json', 'CUSTOM_REPLY', 400]);
  const proxiedRequest = seen.at(-1);
  assert.deepEqual([proxiedRequest._method, proxiedRequest._url, proxiedRequest.through, proxiedRequest._probe, proxiedRequest._cookie], ['POST', '/some/path', 'proxy', 'proxied', undefined], 'the request as the other site receives it');
  assert.equal((await fetch(`${url}/proxy/${fakeOrigin}/x`, { headers: { Origin: 'https://elsewhere.example' } })).status, 403, "another site's page is refused");
  assert.equal((await fetch(`${url}/proxy/${fakeOrigin}/x`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  // ST's settings save. The page posts its whole settings object at every save, which extensions watch for (the
  // request's body and its answer), gzipped when it is large and the configuration says so.
  const savesSeen = [];
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/settings/save') savesSeen.push(`${r.method()} ${r.headers()['content-encoding'] ?? 'plain'}`); });
  const pageSave = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const original = window.fetch, watched = [];
    window.fetch = function (input, init) {
      const result = original.call(this, input, init);
      if (String(input instanceof Request ? input.url : input).endsWith('/api/settings/save')) {
        watched.push(result.then(async r => ({ probe: typeof init?.body === 'string' ? JSON.parse(init.body).extension_settings?.saveProbe ?? null : 'compressed', answer: await r.clone().json() })));
      }
      return result;
    };
    try {
      ctx.extensionSettings.saveProbe = 'small';
      await ctx.saveSettings();
      // nothing changed: ST's page still posts
      await ctx.saveSettings();
      ctx.extensionSettings.saveProbe = 'large';
      ctx.extensionSettings.saveProbeData = 'x'.repeat(400000);
      await ctx.saveSettings();
    } finally {
      window.fetch = original;
    }
    return (await Promise.all(watched)).map(w => `${w.probe} ${JSON.stringify(w.answer)}`);
  });
  const ok = JSON.stringify({ result: 'ok' });
  assert(pageSave.filter(w => w === `small ${ok}`).length >= 2, `the page's saves as an extension watching them sees them: ${pageSave.join(' | ')}`);
  assert(pageSave.includes(`compressed ${ok}`), pageSave.join(' | '));
  assert(savesSeen.includes('POST plain') && savesSeen.includes('POST gzip'), savesSeen.join(' | '));
  // an extension's own save of the object it read: what it changed is saved, what it left out stays, the settings
  // ST's object has no place for are untouched; a gzipped body is read as what it holds
  const jsonHeaders = { 'Content-Type': 'application/json' };
  const stSettings = async () => { const got = await (await fetch(url + '/api/settings/get', { method: 'POST', headers: jsonHeaders, body: '{}' })).json(); return { got, settings: JSON.parse(got.settings) }; };
  const read = await stSettings();
  assert.deepEqual([read.settings.extension_settings.saveProbe, read.settings.extension_settings.saveProbeData.length, Array.isArray(read.settings.extension_settings.regex), read.got.request_compression.enabled], ['large', 400000, true, true]);
  read.settings.extension_settings.directProbe = 1;
  read.settings.world_info_settings.world_info_depth = 6;
  assert.deepEqual(await (await fetch(url + '/api/settings/save', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(read.settings) })).json(), { result: 'ok' });
  const gzipped = zlib.gzipSync(JSON.stringify({ extension_settings: { ...read.settings.extension_settings, directProbe: 2 } }));
  assert.deepEqual(await (await fetch(url + '/api/settings/save', { method: 'POST', headers: { ...jsonHeaders, 'Content-Encoding': 'gzip' }, body: gzipped })).json(), { result: 'ok' });
  const kept = await (await fetch(url + '/api/settings')).json();
  assert.deepEqual([kept.extensionSettings.directProbe, kept.worldInfo.depth, 'regex' in kept.extensionSettings, kept.profiles.length, kept.activeProfile], [2, 6, false, 2, 'mock']);
  // ST's settings snapshots: one made, listed, read as ST's settings object, and restored after a change
  const post = (path, body) => fetch(url + path, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(body ?? {}) });
  assert.equal((await post('/api/settings/make-snapshot')).status, 204);
  const snapshots = await (await post('/api/settings/get-snapshots')).json();
  assert.equal(snapshots.length, 1);
  assert.match(snapshots[0].name, /^settings_default-user_\d{8}-\d{6}\.json$/);
  assert.ok(snapshots[0].size > 0 && snapshots[0].date > 0);
  assert.equal(JSON.parse(await (await post('/api/settings/load-snapshot', { name: snapshots[0].name })).text()).extension_settings.directProbe, 2);
  assert.deepEqual(await (await post('/api/settings/save', { extension_settings: { ...read.settings.extension_settings, directProbe: 3 } })).json(), { result: 'ok' });
  assert.equal((await (await fetch(url + '/api/settings')).json()).extensionSettings.directProbe, 3);
  assert.equal((await post('/api/settings/restore-snapshot', { name: snapshots[0].name })).status, 204);
  const restored = await (await fetch(url + '/api/settings')).json();
  assert.deepEqual([restored.extensionSettings.directProbe, restored.worldInfo.depth, restored.profiles.length, restored.activeProfile], [2, 6, 2, 'mock'], 'the snapshot is back, the settings it does not carry stay');
  assert.equal((await post('/api/settings/load-snapshot', { name: 'settings.json' })).status, 400, 'not a snapshot of this user');
  assert.equal((await post('/api/settings/restore-snapshot', { name: '../settings_default-user_x.json' })).status, 400);
  assert.equal((await post('/api/settings/load-snapshot', { name: 'settings_default-user_gone.json' })).status, 404);
  // ST's media listing: the folders of user/images and one folder's files by date or name, by kind
  const media = async (path, body) => { const r = await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  for (const [filename, format] of [['b-second', 'png'], ['a-first', 'png'], ['clip', 'mp4']]) {
    assert.equal((await media('/api/images/upload', { image: 'eA==', format, ch_name: 'Listed', filename })).status, 200);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.deepEqual((await media('/api/images/folders', {})).body, ['Listed']);
  assert.deepEqual((await media('/api/images/list', { folder: 'Listed' })).body, ['b-second.png', 'a-first.png'], 'pictures only, oldest first');
  assert.deepEqual((await media('/api/images/list', { folder: 'Listed', sortField: 'name', sortOrder: 'desc', type: 3 })).body, ['clip.mp4', 'b-second.png', 'a-first.png'], 'pictures and videos by name, last first');
  assert.deepEqual((await media('/api/images/list/Listed', {})).body, ['b-second.png', 'a-first.png'], "the folder in the address, ST's older form");
  assert.equal((await media('/api/images/list', {})).status, 400);
  // a world book without a name or entries is refused as in ST, not written
  assert.equal((await fetch(url + '/api/worldinfo/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'NoEntries', data: {} }) })).status, 400);
  assert.equal((await fetch(url + '/api/worldinfo/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { entries: {} } }) })).status, 400);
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
