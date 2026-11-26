/**
 * Image Generation (ST's stable-diffusion extension) end to end: its settings and wand button mount,
 * the sources myTavern has no server side for are not offered, /imagine goes through ST's /api/sd
 * routes to a Stable Diffusion WebUI stand-in and posts the picture to the chat, and the API key
 * manager behind `.manage-api-keys` writes through ST's secrets API.
 */
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-image-generation');
fs.rmSync(path.join(appDir, 'settings.json'), { force: true });
fs.rmSync(path.join(appDir, 'script-secrets.json'), { force: true });

// a Stable Diffusion WebUI (AUTOMATIC1111) stand-in
const PNG_PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const prompts = [];
const webui = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/sdapi/v1/txt2img') {
      const body = JSON.parse(raw || '{}');
      prompts.push(body.prompt);
      return res.end(JSON.stringify({ images: [PNG_PIXEL], parameters: {}, info: '{}' }));
    }
    const answers = {
      '/sdapi/v1/options': { sd_model_checkpoint: 'fake.safetensors' },
      '/sdapi/v1/sd-models': [{ title: 'fake.safetensors', model_name: 'fake' }],
      '/sdapi/v1/samplers': [{ name: 'Euler a' }],
      '/sdapi/v1/schedulers': [{ name: 'automatic', label: 'Automatic' }],
      '/sdapi/v1/upscalers': [{ name: 'None' }],
      '/sdapi/v1/latent-upscale-modes': [],
      '/sdapi/v1/sd-vae': [],
      '/sdapi/v1/sd-modules': [],
      '/sdapi/v1/progress': { progress: 0 },
    };
    if (p in answers) return res.end(JSON.stringify(answers[p]));
    res.statusCode = 404;
    res.end('{}');
  });
});
await new Promise(resolve => webui.listen(0, '127.0.0.1', resolve));
const webuiUrl = `http://127.0.0.1:${webui.address().port}`;

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
child.stderr.on('data', d => process.stderr.write('[server] ' + d));
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 60000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default' }) });
  // the ComfyUI workflows ST gives a new user
  const workflows = await (await fetch(`${url}/api/sd/comfy/workflows`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  assert.deepEqual(workflows, ['Char_Avatar_Comfy_Workflow.json', 'Default_Comfy_Workflow.json']);

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  if (process.env.SD_DEBUG) page.on('console', m => { if (['error', 'warning'].includes(m.type())) console.log('[page]', m.type(), m.text().slice(0, 400)); });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });
  await page.waitForSelector('#sd_container #sd_source', { state: 'attached', timeout: 30000 });
  // init ends with loadSettings and the body class
  await page.waitForFunction(() => document.body.classList.contains('sd'), null, { timeout: 30000 });

  const ui = await page.evaluate(() => ({
    sources: [...document.querySelectorAll('#sd_source option')].map(o => o.value),
    source: window.SillyTavern.getContext().extensionSettings.sd?.source,
    button: !!document.querySelector('#sd_wand_container #sd_gen'),
    interceptor: typeof globalThis.SD_ProcessTriggers,
  }));
  assert(ui.sources.includes('comfy') && ui.sources.includes('openai') && ui.sources.includes('auto'), JSON.stringify(ui.sources));
  assert(ui.sources.includes('extras'), 'the Extras API is offered, as in ST');
  for (const missing of ['novel', 'horde']) assert(!ui.sources.includes(missing), `${missing} is not offered`);
  assert.equal(ui.source, 'extras', 'a new install starts on the Extras API, as in ST');
  assert.equal(ui.button, true, 'the wand menu has the Generate Image button');
  assert.equal(ui.interceptor, 'function');

  // /imagine through ST's /api/sd/generate to the WebUI stand-in
  const r = await page.evaluate(async webuiUrl => {
    const ctx = window.SillyTavern.getContext();
    Object.assign(ctx.extensionSettings.sd, { source: 'auto', auto_url: webuiUrl, prompt_prefix: '', negative_prompt: '' });
    const quiet = (await ctx.executeSlashCommandsWithOptions('/imagine quiet=true a quiet cat')).pipe;
    const before = ctx.chat.length;
    const posted = (await ctx.executeSlashCommandsWithOptions('/imagine a red dog')).pipe;
    const last = ctx.chat.at(-1);
    return { quiet, posted, added: ctx.chat.length - before, media: last?.extra?.media?.map(m => m.url) ?? [], shown: !!document.querySelector(`#chat .mes[mesid="${ctx.chat.length - 1}"] img.mes_img`) };
  }, webuiUrl);
  assert.match(r.quiet, /^\/?user\/images\/.+\.png$/, r.quiet);
  assert.equal((await fetch(new URL(r.quiet, url))).status, 200, 'the picture is stored');
  assert.equal(r.added, 1, 'the picture is posted as a message');
  assert(r.media.includes(r.posted), JSON.stringify(r));
  assert(prompts.some(p => p.includes('a quiet cat')) && prompts.some(p => p.includes('a red dog')), JSON.stringify(prompts));
  await page.waitForSelector(`#chat .mes:last-child img.mes_img`, { state: 'attached', timeout: 10000 });

  // the function tool the model can call
  const tool = await page.evaluate(async () => {
    const { ToolManager } = await import('/scripts/tool-calling.js');
    $('#sd_function_tool').prop('checked', true).trigger('input');
    return { supported: ToolManager.isToolCallingSupported(), registered: ToolManager.tools.some(t => t.toFunctionOpenAI().function.name === 'GenerateImage') };
  });
  if (tool.supported) assert.equal(tool.registered, true, 'GenerateImage is registered');

  // ST's key manager: write a key, and the state the extension reads
  await page.evaluate(() => document.querySelector('#sd_stability_key')?.click() ?? $('<div class="manage-api-keys" data-key="api_key_stability">').appendTo('body').trigger('click'));
  await page.waitForSelector('.secretKeyManager', { timeout: 10000 });
  const keys = await page.evaluate(async () => {
    const secrets = await import('/scripts/secrets.js');
    const id = await secrets.writeSecret(secrets.SECRET_KEYS.STABILITY, 'sk-test-0123456789', 'Test key');
    return { id, state: secrets.secret_state[secrets.SECRET_KEYS.STABILITY], name: secrets.SECRET_KEYS.WORKERS_AI };
  });
  assert(keys.id, 'the key is written');
  assert.equal(keys.state?.length, 1);
  assert.equal(keys.state[0].label, 'Test key');
  assert.equal(keys.state[0].value, '*******789', 'the key is masked');
  assert.equal(keys.name, 'api_key_workers_ai', 'ST\'s full SECRET_KEYS');
  const stored = JSON.parse(fs.readFileSync(path.join(appDir, 'script-secrets.json'), 'utf8'));
  assert.equal(stored.api_key_stability[0].value, 'sk-test-0123456789');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, posted: r.posted, prompts, tool }));
} finally {
  if (browser) await browser.close();
  child.kill();
  webui.close();
}
