/**
 * The Data Bank (ST chats.js + the attachments extension) end to end: ST's module exports, the /db
 * commands, the manager popup, the file endpoints, and Vector Storage putting the relevant Data Bank
 * chunk into the prompt. Embeddings come from a local OpenAI-compatible stand-in (letter counts).
 */
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-data-bank');
fs.rmSync(path.join(appDir, 'settings.json'), { force: true });

const letters = 'abcdefghijklmnopqrstuvwxyz';
const embed = text => [...letters].map(ch => [...text.toLowerCase()].filter(c => c === ch).length + 0.01);
const embedder = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: body.input.map((t, index) => ({ index, embedding: embed(t) })) }));
  });
});
await new Promise(resolve => embedder.listen(0, '127.0.0.1', resolve));
const embedUrl = `http://127.0.0.1:${embedder.address().port}/v1`;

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
  const post = (p, body) => fetch(`${url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // the file endpoints
  const sanitized = await (await post('/api/files/sanitize-filename', { fileName: 'a/b:c?.txt' })).json();
  assert.equal(sanitized.fileName, 'abc.txt');
  const unsafe = await post('/api/files/upload', { name: 'evil.js', data: Buffer.from('x').toString('base64') });
  assert.equal(unsafe.status, 400, 'unsafe extensions are refused');
  const ok = await post('/api/files/upload', { name: 'probe.txt', data: Buffer.from('probe').toString('base64') });
  assert(ok.ok);
  const { path: probeUrl } = await ok.json();
  const verified = await (await post('/api/files/verify', { urls: [probeUrl, '/user/files/missing.txt'] })).json();
  assert.deepEqual(verified, { [probeUrl]: true, '/user/files/missing.txt': false });

  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default' }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async embedUrl => {
    const ctx = window.SillyTavern.getContext();
    ctx.extensionSettings.vectors = {
      source: 'custom', custom_url: embedUrl, custom_model: 'letters', score_threshold: 0, query: 1,
      enabled_files: true, size_threshold_db: 0.01, chunk_size_db: 40, chunk_count_db: 1, file_template_db: 'Related information:\n{{text}}', file_position_db: 0,
    };
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
  }, embedUrl);
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });

  const r = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const chats = await import('/scripts/chats.js');
    const run = async cmd => (await ctx.executeSlashCommandsWithOptions(cmd)).pipe;
    const out = {};
    out.buttons = { manage: !!document.querySelector('#data_bank_wand_container #manageAttachments'), attach: document.querySelectorAll('#attachFile').length };

    // ST's module functions: upload to a source, list, read back
    const file = new File(['zebra zoo zebra zoo zebra'], 'animals.txt', { type: 'text/plain' });
    const globalUrl = await chats.uploadFileAttachmentToServer(file, 'global');
    out.globalUrl = globalUrl;
    out.global = chats.getDataBankAttachmentsForSource('global').map(a => a.name);
    out.globalText = await chats.getFileAttachment(globalUrl);

    // the /db commands
    const chatUrl = await run('/db-add source=chat name=kitchen.txt kettle lamp mirror');
    out.chatUrl = chatUrl;
    out.list = JSON.parse(await run('/db-list source=chat field=name'));
    out.get = await run('/db-get source=chat kitchen.txt');
    await run('/db-disable source=chat kitchen.txt');
    out.disabled = chats.getDataBankAttachments(false).map(a => a.name);
    await run('/db-enable source=chat kitchen.txt');
    out.enabled = chats.getDataBankAttachments(false).map(a => a.name).sort();
    out.converters = typeof chats.getFileAttachment === 'function' && typeof chats.registerFileConverter === 'function';
    return out;
  });
  assert.equal(r.buttons.manage, true, 'the manage button is in the extensions menu');
  assert.equal(r.buttons.attach, 1, 'one attach button');
  assert.match(r.globalUrl, /^\/user\/files\/\d+_-?\d+\.txt$/);
  assert.deepEqual(r.global, ['animals.txt']);
  assert.equal(r.globalText, 'zebra zoo zebra zoo zebra');
  assert.match(r.chatUrl, /^\/user\/files\/.+\.txt$/);
  assert.deepEqual(r.list, ['kitchen.txt']);
  assert.equal(r.get, 'kettle lamp mirror');
  assert.deepEqual(r.disabled, ['animals.txt']);
  assert.deepEqual(r.enabled, ['animals.txt', 'kitchen.txt']);

  // /db opens the manager with both files
  await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/db'));
  await page.waitForSelector('.dataBankAttachments', { timeout: 10000 });
  const managerText = await page.locator('.dataBankAttachments').first().innerText();
  assert(managerText.includes('animals.txt') && managerText.includes('kitchen.txt'), managerText);
  assert.equal(await page.locator('.dataBankAttachments').count(), 1, 'one manager popup');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.dataBankAttachments'));

  // Vector Storage: the Data Bank chunk most similar to the message goes into the prompt
  const before = await page.evaluate(() => window.SillyTavern.getContext().chat.length);
  await page.locator('#send_textarea').fill('zebra');
  await page.locator('#send_but').click();
  await page.waitForFunction(n => window.SillyTavern.getContext().chat.length >= n + 2 && !document.body.classList.contains('mt-generating'), before, { timeout: 30000 });
  const v = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const search = await ctx.executeSlashCommandsWithOptions('/db-search return=chunks count=1 zebra');
    const urls = await ctx.executeSlashCommandsWithOptions('/db-search zebra');
    return { inserted: ctx.extensionPrompts['4_vectors_data_bank']?.value ?? '', search: search.pipe, urls: urls.pipe, files: await ctx.executeSlashCommandsWithOptions('/vector-files-state').then(x => x.pipe) };
  });
  assert.match(v.inserted, /^Related information:\nzebra zoo zebra zoo zebra/);
  assert.match(v.search, /zebra zoo/);
  assert.deepEqual(JSON.parse(v.urls), [r.globalUrl], '/db-search returns the URLs of the matching files');
  assert.equal(v.files, 'true');

  // a large file attached to a message goes into the prompt as its chunks most similar to the latest messages
  const attached = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const script = await import('/script.js');
    Object.assign(ctx.extensionSettings.vectors, { size_threshold: 0.01, chunk_size: 24, chunk_count: 1 });
    const user = ctx.chat.findLast(m => m.is_user);
    user.extra = { ...user.extra, files: [{ url: '/user/files/notes.txt', name: 'notes.txt', size: 60, text: 'apple banana cherry\n\nzebra zoo stripes zebra\n\nkettle lamp mirror' }] };
    await ctx.generate('regenerate');
    const raw = script.itemizedPrompts.at(-1)?.rawPrompt;
    return JSON.stringify(raw);
  });
  assert(attached.includes('zebra zoo stripes zebra'), attached);
  assert(!attached.includes('kettle lamp mirror') && !attached.includes('apple banana'), 'only the relevant chunk of the attached file is sent');

  // deleting a file purges its collection (FILE_ATTACHMENT_DELETED)
  const collections = await page.evaluate(async () => {
    const chats = await import('/scripts/chats.js');
    const att = chats.getDataBankAttachmentsForSource('global')[0];
    await chats.deleteAttachment(att, 'global', () => {}, false);
    return chats.getDataBankAttachments().map(a => a.name);
  });
  assert.deepEqual(collections, ['kitchen.txt']);

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, inserted: v.inserted.split('\n')[1] }));
} finally {
  if (browser) await browser.close();
  child.kill();
  embedder.close();
}
