// The change list: a tool call's write to a world book is shown part by part before it is made. The
// user applies all of it, the checked parts (the model is told what was left out), or none; every
// write is listed until the chat always allows changing the book. SCREENSHOTS=<dir> keeps pictures.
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
const fixture = fs.mkdtempSync(path.resolve('data/browser-change-list-'));
const stDir = path.join(fixture, 'st'), data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'ChangeTest', first_mes: 'Hello.' }, 'ChangeTest.png'));
await data.saveWorld('TestWorld', { entries: {
  0: normalizeWorldEntry({ uid: 0, comment: 'Town', key: ['town'], content: 'line one\nBEFORE\nline three' }, 0),
  1: normalizeWorldEntry({ uid: 1, comment: 'Old', key: ['old'], content: 'to be removed' }, 1),
} });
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
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default', maxSteps: 4, toolMode: 'native' }) });
  const book = async () => (await fetch(`${url}/api/worlds/TestWorld`).then(r => r.json())).entries;

  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(async () => {
    await window.SillyTavern.getContext().selectCharacterById(0);
    const ctx = window.SillyTavern.getContext();
    ctx.chat.splice(1);
    for (const t of [...ctx.ToolManager.tools]) ctx.ToolManager.unregisterFunctionTool?.(t.name);
    // the mock model calls the first tool once per input: it edits Town, adds New and removes Old, twice
    window.round = 0;
    ctx.registerFunctionTool({
      name: 'edit_lore', description: 'Rewrite the lore', parameters: { type: 'object', properties: {} },
      action: async () => {
        const c = window.SillyTavern.getContext();
        const out = [];
        for (let i = 0; i < 2; i++) {
          try {
            const data = structuredClone(await c.loadWorldInfo('TestWorld'));
            const n = ++window.round;
            data.entries['0'].content = `line one\nEDIT_${n}\nline three`;
            data.entries['2'] = { ...data.entries['0'], uid: 2, comment: `New ${n}`, key: ['new'], content: `added ${n}` };
            delete data.entries['1'];
            await c.saveWorldInfo('TestWorld', data);
            out.push('saved');
          } catch (err) { out.push(`failed: ${err.message}`); }
        }
        return out.join('; ');
      },
    });
  });
  const panel = page.locator('#mt-approval');
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('mt-generating'));
  const send = async text => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
  };
  const lastResult = () => page.evaluate(() => window.SillyTavern.getContext().chat.findLast(m => m.extra?.tool_invocations)?.extra.tool_invocations[0].result);
  const shot = name => process.env.SCREENSHOTS && page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${name}.png`) });
  const items = () => panel.locator('.mt-change').evaluateAll(els => els.map(e => [e.querySelector('.mt-change-kind').textContent, e.querySelector('.mt-change-label').textContent]));

  // 1. reading first, then the write's change list: Town changed, New added, Old removed
  await send('first');
  await panel.waitFor();
  assert.match(await panel.innerText(), /read Lorebook "TestWorld"/);
  await page.keyboard.press('1');
  await page.waitForFunction(() => document.querySelector('#mt-approval .mt-changes'));
  assert.match(await panel.innerText(), /change Lorebook "TestWorld"/);
  assert.deepEqual(await items(), [['Changed', 'Town'], ['Added', 'New 1'], ['Removed', 'Old']]);
  const diff = await panel.locator('.mt-change').first().locator('.mt-diff-line').allInnerTexts();
  assert.ok(diff.some(l => /^-\s*BEFORE/.test(l)) && diff.some(l => /^\+\s*EDIT_1/.test(l)), diff.join('|'));
  await shot('change-list');
  // apply only the edit
  await panel.locator('.mt-change').nth(1).locator('.mt-change-pick').uncheck();
  await panel.locator('.mt-change').nth(2).locator('.mt-change-pick').uncheck();
  assert.match(await panel.locator('[data-choice="mytavern:allow"]').innerText(), /Apply the 1 checked of 3/);
  await panel.locator('.mt-approval-reason').fill('keep Old');
  await panel.locator('[data-choice="mytavern:allow"]').click();
  // 2. the second write in the same call is listed again; denied
  await page.waitForFunction(() => document.querySelector('#mt-approval .mt-changes'));
  assert.deepEqual((await items()).map(i => i[1]), ['Town', 'New 2', 'Old']);
  await page.keyboard.press('Escape');
  await idle();
  const entries = await book();
  assert.equal(entries['0'].content, 'line one\nEDIT_1\nline three');
  assert.equal(entries['1'].content, 'to be removed');
  assert.equal(entries['2'], undefined);
  const result = await lastResult();
  assert.match(result, /saved; failed: The user did not allow this tool to change the lorebook "TestWorld"/);
  assert.match(result, /applied only part of it\. Not applied, left as it was: adding entry "New 1", removing entry "Old"\. The user said: keep Old/);

  // 3. always allowed for the app: applied without a list
  await send('second');
  await panel.waitFor();
  assert.match(await panel.innerText(), /read Lorebook "TestWorld"/);
  await page.keyboard.press('1');
  await page.waitForFunction(() => document.querySelector('#mt-approval .mt-changes'));
  await panel.locator('[data-choice="mytavern:always"]').click();
  await idle();
  const after = await book();
  assert.equal(after['0'].content, 'line one\nEDIT_4\nline three');
  assert.equal(after['1'], undefined);
  assert.equal(after['2'].comment, 'New 4');
  assert.equal(await lastResult(), 'saved; saved');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
  cleanupFixture(fixture);
}
