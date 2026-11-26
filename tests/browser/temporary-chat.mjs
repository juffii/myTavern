import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-temporary-chat-'));
const stDir = path.join(fixture, 'st');
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'TempTest', first_mes: 'Hello.' }, ''));
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'Write as {{char}}', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  openai_max_context: 16000, openai_max_tokens: 256,
});
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => {
      const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir);
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default' }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 }, locale: 'en-US' });
  const errors = [], chatWrites = [];
  page.on('pageerror', error => { errors.push(String(error)); console.log('Page error:', String(error)); });
  page.on('console', message => { if (message.type() === 'error') console.log('Browser console:', message.text()); });
  page.on('request', request => { if (request.method() !== 'GET' && /\/api\/(chats|group-chats)\//.test(request.url())) chatWrites.push(request.url()); });
  const ready = () => page.waitForSelector('#mt-start-temp-chat');
  const run = text => page.evaluate(async text => {
    const result = await window.SillyTavern.getContext().executeSlashCommandsWithOptions(text);
    if (result.isError) throw new Error(result.errorMessage);
    return result.pipe;
  }, text);
  const state = () => page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    return { id: ctx.getCurrentChatId(), character: ctx.characterId, name: ctx.name2, chat: ctx.chat, last: localStorage.getItem('mytavern:last'), avatars: ctx.characters.map(c => c.avatar) };
  });
  const send = async text => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    await page.waitForFunction(text => window.SillyTavern.getContext().chat.some(m => m.is_user && m.mes === text) && window.SillyTavern.getContext().chat.some(m => m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'), text);
  };
  await page.goto(url); await ready();
  await page.locator('#send_but').click();
  assert.equal((await state()).id, undefined, 'Empty welcome input does not create a chat');
  await send('WELCOME_TEMP_INPUT');
  let current = await state();
  assert.equal(current.id, ''); assert.equal(current.character, undefined); assert.equal(current.name, 'Assistant'); assert.equal(current.last, null);
  assert(await page.locator('.mt-temp-chat-status').isVisible());
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    ctx.chatMetadata.variables.test = 'kept';
    await ctx.saveChat(); await ctx.reloadCurrentChat();
    ctx.chat[0].mes = 'EDITED_TEMP'; ctx.updateMessageBlock(0, ctx.chat[0]); await ctx.saveChat();
  });
  assert.equal((await state()).chat[0].mes, 'EDITED_TEMP');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.test), 'kept');
  await run('/ask name=TempTest hello');
  current = await state();
  assert.equal(current.character, undefined); assert.equal(current.name, 'Assistant'); assert.deepEqual(current.avatars.filter(a => a !== 'Lyra.png'), ['TempTest.png']); // the built-in Lyra is in every library
  await page.locator('.mt-temp-chat-status button').click();
  await page.screenshot({ path: 'data/temp-chat-preview.png' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.mt-modal button').filter({ hasText: 'Export JSONL' }).click(),
  ]);
  const exported = fs.readFileSync(await download.path(), 'utf8');
  assert(exported.includes('EDITED_TEMP')); assert(exported.includes('"chat_metadata"'));
  await page.locator('.mt-modal-close').click();
  await run('/closechat'); await ready();
  assert.equal((await state()).chat.length, 0);
  await page.locator('#send_textarea').fill('/tempchat'); await page.locator('#send_but').click();
  await page.waitForSelector('.mt-temp-chat-status');
  assert.equal((await state()).id, '');
  await page.locator('.mt-temp-chat-status button').click();
  await page.locator('.mt-modal input[type=file]').setInputFiles({ name: 'saved.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(exported) });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat[0]?.mes === 'EDITED_TEMP');
  await page.waitForSelector('.mt-modal', { state: 'detached' });
  await page.locator('#options_button').click(); await page.locator('#option_start_new_chat').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().getCurrentChatId() === '' && window.SillyTavern.getContext().chat.length === 0);
  await send('REFRESH_TEMP_INPUT');
  await page.reload(); await ready();
  assert.equal((await state()).id, undefined); assert.equal(await page.locator('.mt-temp-chat-status').count(), 0);
  await page.locator('#mt-start-temp-chat').click(); await page.waitForSelector('.mt-temp-chat-status');
  await send('SWITCH_TEMP_INPUT');
  assert.deepEqual(chatWrites, [], 'Temporary chat, reload, /ask and export/import never write chat files');
  assert.deepEqual(await fetch(`${url}/api/recent-chats?limit=20`).then(r => r.json()), []);
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.name === 'TempTest')));
  await page.waitForFunction(() => !!window.SillyTavern.getContext().getCurrentChatId());
  const regular = await state();
  assert.equal(regular.character, String(regular.avatars.indexOf('TempTest.png'))); assert(!regular.chat.some(m => m.mes === 'SWITCH_TEMP_INPUT'));
  await page.locator('#options_button').click(); await page.locator('#option_temp_chat').click();
  await page.waitForSelector('.mt-temp-chat-status');
  assert.equal((await state()).chat.length, 0);
  assert.equal((await fetch(`${url}/api/characters/TempTest.png/chats`).then(r => r.json())).length, 1);
  await run('/closechat');
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const opening = ctx.executeSlashCommandsWithOptions('/tempchat');
    await ctx.executeSlashCommandsWithOptions('/closechat');
    await opening;
  });
  await ready(); assert.equal((await state()).id, undefined, 'Closing cancels a pending temporary chat');
  assert.deepEqual(errors, []);
  console.log('PASS temporary chat: welcome, buttons, slash, generation, reload, /ask, export/import, reset, refresh, switching and no chat writes');
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited; cleanupFixture(fixture);
}
