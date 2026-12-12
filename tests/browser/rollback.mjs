// Undoing what tool calls changed: regenerating, a new swipe, deleting a swipe and branching offer to
// restore the world book and the chat's variables; a rollback can be undone from its toast.
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard, normalizeWorldEntry } from '../../src/core/st/card.ts';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-rollback-'));
const stDir = path.join(fixture, 'st'), data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'RollbackTest', first_mes: 'Hello.', extensions: { world: 'TestWorld' } }, 'RollbackTest.png'));
await data.saveWorld('TestWorld', { entries: { 0: normalizeWorldEntry({ uid: 0, constant: true, content: 'BLUE_BEFORE' }, 0) } });
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'Roleplay as {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: ['main', 'chatHistory'].map(identifier => ({ identifier, enabled: true })) }],
  openai_max_context: 16000, openai_max_tokens: 1000,
});
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Test server startup timed out')), 15000);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Test server exited: ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default', maxSteps: 4, toolMode: 'native', rollback: 'ask', appPermissions: { page: { name: 'This page', grants: [{ kind: '*', name: '*', access: '*' }] } } }) });
  const lore = async () => (await fetch(`${url}/api/worlds/TestWorld`).then(r => r.json())).entries['0'].content;
  assert.equal(await lore(), 'BLUE_BEFORE');

  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(async () => {
    await window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.name === 'RollbackTest'));
    const ctx = window.SillyTavern.getContext();
    ctx.chat.splice(1);
    ctx.chatMetadata.variables = {};
    for (const t of [...ctx.ToolManager.tools]) ctx.ToolManager.unregisterFunctionTool?.(t.name);
    // the mock model calls it once per input: it rewrites a world book entry and the chat's variables
    window.seen = [];
    ctx.registerFunctionTool({
      name: 'write_lore', description: 'Rewrite the lore', parameters: { type: 'object', properties: {} },
      action: async () => {
        const c = window.SillyTavern.getContext();
        const book = structuredClone(await c.loadWorldInfo('TestWorld'));
        window.seen.push(book.entries['0'].content);
        book.entries['0'].content = `CHANGED_${window.seen.length}`;
        await c.saveWorldInfo('TestWorld', book);
        c.chatMetadata.variables.todo = window.seen.length;
        return 'written';
      },
    });
    await ctx.reloadCurrentChat?.();
  });
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('mt-generating') && window.SillyTavern.getContext().chat.at(-1)?.mes.includes('模拟回复'), null, { timeout: 60000 });
  const seen = () => page.evaluate(() => window.seen);
  const todo = () => page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables?.todo);
  const click = sel => page.evaluate(s => { const el = document.querySelector(s); if (!el) throw new Error(`missing ${s}`); el.click(); }, sel);
  const rollbackDialog = page.locator('.popup:has(.mt-rollback)');
  const undoToast = async () => {
    const toast = page.locator('.toast:has-text("Click to revert")').last();
    await toast.waitFor();
    return toast;
  };

  await page.locator('#send_textarea').fill('one');
  await page.locator('#send_but').click();
  await idle();
  assert.equal(await lore(), 'CHANGED_1');
  assert.equal(await todo(), 1);
  const recorded = await page.evaluate(() => window.SillyTavern.getContext().chat.flatMap(m => m.extra?.mytavern?.audit ?? []).flatMap(c => c.changes ?? []).map(c => c.resource.kind));
  assert.deepEqual(recorded, ['world', 'chatvars']);

  // 1. regenerate, rolling back: the new run starts from the book and variables as they were
  await click('#option_regenerate');
  await rollbackDialog.waitFor();
  const text = await rollbackDialog.innerText();
  assert(text.includes('Lorebook "TestWorld": restore 1 values'), text);
  assert(text.includes('Chat variables: restore 1 values'), text);
  await rollbackDialog.locator('.popup-button-ok').click();
  await page.waitForFunction(() => window.seen.length === 2, null, { timeout: 60000 });
  await idle();
  assert.deepEqual(await seen(), ['BLUE_BEFORE', 'BLUE_BEFORE']);
  assert.equal(await lore(), 'CHANGED_2');
  await (await undoToast()).waitFor();

  // 2. a new swipe, keeping the changes
  const last = () => page.evaluate(() => window.SillyTavern.getContext().chat.length - 1);
  await click(`.mes[mesid="${await last()}"] .swipe_right`);
  await rollbackDialog.waitFor();
  await rollbackDialog.locator('.popup-button-custom', { hasText: 'Keep changes' }).click();
  await page.waitForFunction(() => window.seen.length === 3, null, { timeout: 60000 });
  await idle();
  assert.equal((await seen())[2], 'CHANGED_2');
  assert.equal(await lore(), 'CHANGED_3');
  assert.equal(await todo(), 3);

  // 3. deleting the shown swipe rolls back its change only; the toast undoes the rollback
  await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  const reply = await last();
  await click(`.mes[mesid="${reply}"] .mes_edit`);
  await click(`.mes[mesid="${reply}"] .mes_edit_delete`);
  await page.locator('.popup .popup-button-custom', { hasText: 'Delete only this swipe' }).click();
  await rollbackDialog.waitFor();
  assert((await rollbackDialog.innerText()).includes('Lorebook "TestWorld": restore 1 values'));
  await rollbackDialog.locator('.popup-button-ok').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.at(-1)?.swipes?.length === 1);
  await page.waitForFunction(async () => (await (await fetch('/api/worlds/TestWorld')).json()).entries['0'].content === 'CHANGED_2');
  assert.equal(await todo(), 2);
  await (await undoToast()).click();
  await page.waitForFunction(async () => (await (await fetch('/api/worlds/TestWorld')).json()).entries['0'].content === 'CHANGED_3');
  assert.equal(await todo(), 3);

  // 4. a branch before the second input: the files go back, and so do the branch's variables (not the original chat's)
  await page.locator('#send_textarea').fill('two');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.seen.length === 4, null, { timeout: 60000 });
  await idle();
  assert.equal(await lore(), 'CHANGED_4');
  const before = await page.evaluate(() => ({ file: window.SillyTavern.getContext().getCurrentChatId(), length: window.SillyTavern.getContext().chat.length }));
  const at = await page.evaluate(() => window.SillyTavern.getContext().chat.findLastIndex(m => m.is_user) - 1);
  await click(`.mes[mesid="${at}"] .mes_create_branch`);
  await rollbackDialog.waitFor();
  await rollbackDialog.locator('.popup-button-ok').click();
  // the branch is open once its own messages are there (between the two chats, none is open)
  // named as ST 1.19 names branches: "<chat> - Branch #N"
  await page.waitForFunction(file => { const c = window.SillyTavern.getContext(); return c.getCurrentChatId() === `${file} - Branch #1` && c.chat.length > 0; }, before.file, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.main_chat), before.file, 'the branch links back to its chat');
  assert.equal(await lore(), 'CHANGED_3');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chat.length), at + 1);
  assert.equal(await todo(), 3);
  const original = await fetch(`${url}/api/chats/${encodeURIComponent('RollbackTest.png')}/${encodeURIComponent(before.file)}`).then(r => r.json());
  assert.equal(original.messages.length, before.length);
  assert.equal(original.header.chat_metadata.variables.todo, 4);
  assert.deepEqual(original.messages[at].extra.branches, [`${before.file} - Branch #1`], 'the message records its branch, as ST does');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
  cleanupFixture(fixture);
}
