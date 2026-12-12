// A chat without messages shows what its card gives for it (data.extensions.mytavern.new_chat): the text and the
// prompts in the page's language, a prompt written into the message box, and gone with the first message.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import YAML from 'yaml';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-new-chat-'));
const stDir = path.join(fixture, 'st');
const data = new STData(stDir);
// Lyra's own text, and a script as her card has: nothing runs it here, as no Tavern Helper is installed
const lyra = YAML.parse(fs.readFileSync('examples/lyra/characters/Lyra/new_chat.yaml', 'utf8'));
await data.createCharacter(normalizeCard({ name: 'Intro', extensions: { mytavern: { new_chat: lyra }, tavern_helper: { scripts: [{ name: 'tools', content: 'void 0;', enabled: true }] } } }, ''));
await data.createCharacter(normalizeCard({ name: 'Plain' }, ''));
await data.createCharacter(normalizeCard({ name: 'Greets', first_mes: 'Hello.', extensions: { mytavern: { new_chat: 'Never shown: the chat starts with a greeting.' } } }, ''));
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'Write as {{char}}', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  openai_max_context: 16000, openai_max_tokens: 256,
});
// only these characters: the built-in ones count as removed (prepare.ts does the same for its fixtures)
fs.mkdirSync(path.join(fixture, 'app', 'default-user'), { recursive: true });
fs.writeFileSync(path.join(fixture, 'app', 'default-user', 'builtin.json'), JSON.stringify({ Lyra: 'removed' }));
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 30000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => {
      const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default' }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const errors = [];
  const open = async (locale, name) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 850 }, locale });
    page.on('pageerror', error => { errors.push(String(error)); console.log('Page error:', String(error)); });
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length === 3);
    await select(page, name);
    return page;
  };
  const select = (page, name) => page.evaluate(async name => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.name === name));
  }, name);
  const intro = page => page.locator('#chat .mt-new-chat');

  const page = await open('en-US', 'Intro');
  await intro(page).waitFor();
  assert.equal(await intro(page).locator('h2').innerText(), 'Intro');
  assert.equal(await intro(page).locator('p').innerText(), lyra.en.text);
  assert.deepEqual(await intro(page).locator('.mt-new-chat-prompts button').allInnerTexts(), lyra.en.prompts);
  // the card has scripts and nothing to run them: said, with the way to install it
  assert.match(await intro(page).locator('.mt-new-chat-needs').innerText(), /Tavern Helper extension runs, and it is not installed\.\s*Install Tavern Helper/);
  // in the middle of the chat, not at its top
  const [chatBox, introBox] = [await page.locator('#chat').boundingBox(), await intro(page).boundingBox()];
  const offCentre = Math.abs((introBox.y + introBox.height / 2) - (chatBox.y + chatBox.height / 2));
  assert(offCentre < 40, `the intro is in the middle of the chat (${Math.round(offCentre)}px off)`);
  // a prompt is written into the message box, not sent
  await intro(page).locator('.mt-new-chat-prompts button').nth(1).click();
  assert.equal(await page.locator('#send_textarea').inputValue(), lyra.en.prompts[1]);
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chat.length), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'send_textarea');
  // the first message takes the intro away, and it is no part of the chat
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'));
  assert.equal(await intro(page).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.SillyTavern.getContext().chat.map(m => m.is_user)), [true, false]);
  assert.equal(await page.locator('#chat > :not(.mes)').count(), 0, 'only messages are left in #chat');
  // a card without the field stays empty as in SillyTavern; one that greets shows its greeting
  await select(page, 'Plain');
  await page.waitForFunction(() => window.SillyTavern.getContext().name2 === 'Plain');
  await page.waitForTimeout(500);
  assert.equal(await intro(page).count(), 0);
  assert.equal(await page.locator('#chat').innerText(), '');
  await select(page, 'Greets');
  await page.waitForFunction(() => window.SillyTavern.getContext().chat[0]?.mes === 'Hello.');
  await page.waitForTimeout(500);
  assert.equal(await intro(page).count(), 0);
  // back in the empty chat of the first card... which now has messages: a new chat of it is empty again
  await select(page, 'Intro');
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.length === 2);
  assert.equal(await intro(page).count(), 0);
  await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/newchat'));
  await intro(page).waitFor();
  await page.close();

  // the page's language picks the text
  const chinese = await open('zh-CN', 'Intro');
  await intro(chinese).waitFor();
  assert.equal(await intro(chinese).locator('p').innerText(), lyra['zh-cn'].text);
  assert.deepEqual(await intro(chinese).locator('.mt-new-chat-prompts button').allInnerTexts(), lyra['zh-cn'].prompts);
  assert.match(await intro(chinese).locator('.mt-new-chat-needs').innerText(), /安装酒馆助手/);
  if (process.env.NEW_CHAT_SHOT) await chinese.screenshot({ path: process.env.NEW_CHAT_SHOT });
  await chinese.close();
  assert.deepEqual(errors, []);
  console.log('PASS new chat intro: text and prompts by language, in the middle, written into the box, gone with the first message');
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited; cleanupFixture(fixture);
}
