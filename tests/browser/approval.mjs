// Permissions of tool calls: reading or changing a world book, a script frame's own fetch of a card and
// a slash command wait in a panel above the message box until allowed (for the reply, or always in the
// chat) or denied with a reason the model reads; stopping the generation closes the panel. Commands on
// this computer run only from a tool call, and are asked in every mode but bypass.
// SCREENSHOTS=<dir> keeps pictures of it.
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
const fixture = fs.mkdtempSync(path.resolve('data/browser-approval-'));
const stDir = path.join(fixture, 'st'), data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'ApprovalTest', first_mes: 'Hello.' }, 'ApprovalTest.png'));
await data.saveWorld('TestWorld', { entries: { 0: normalizeWorldEntry({ uid: 0, constant: true, content: 'BEFORE' }, 0) } });
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'Roleplay as {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: ['main', 'chatHistory'].map(identifier => ({ identifier, enabled: true })) }],
  openai_max_context: 16000, openai_max_tokens: 1000,
});
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_ALLOW_SHELL: '1' },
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
  // asking is the default
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default', maxSteps: 4, toolMode: 'native' }) });
  const lore = async () => (await fetch(`${url}/api/worlds/TestWorld`).then(r => r.json())).entries['0'].content;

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
    // the mock model calls the first tool once per input
    window.edits = 0;
    ctx.registerFunctionTool({
      name: 'edit_lore', description: 'Rewrite the lore', parameters: { type: 'object', properties: { book: { type: 'string', default: 'TestWorld' } } },
      action: async ({ book }) => {
        try {
          const c = window.SillyTavern.getContext();
          const data = structuredClone(await c.loadWorldInfo(book));
          data.entries['0'].content = `EDIT_${++window.edits}`;
          await c.saveWorldInfo(book, data);
          return 'edited';
        } catch (err) { return `failed: ${err.message}`; }
      },
    });
  });
  const panel = page.locator('#mt-approval');
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('mt-generating'));
  const send = async text => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
  };
  const lastCall = () => page.evaluate(() => window.SillyTavern.getContext().chat.findLast(m => m.extra?.tool_invocations)?.extra);
  const grants = () => page.evaluate(() => window.SillyTavern.getContext().chatMetadata.mytavern_permissions ?? []);
  const shot = name => process.env.SCREENSHOTS && page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${name}.png`) });

  // 1. reading the book is asked first (allowed for this reply), then changing it (always allowed in the chat)
  await send('first');
  await panel.waitFor();
  assert.match(await panel.innerText(), /Allow the AI to read Lorebook "TestWorld"\?/);
  assert.match(await panel.innerText(), /edit_lore/);
  await shot('read');
  await page.keyboard.press('1');
  await page.waitForFunction(() => /change Lorebook/.test(document.querySelector('#mt-approval')?.textContent ?? ''));
  await shot('write');
  await panel.locator('[data-choice="always"]').click();
  await idle();
  assert.equal(await lore(), 'EDIT_1');
  assert.deepEqual(await grants(), [{ kind: 'world', name: 'TestWorld', access: 'write' }]);
  assert.deepEqual((await lastCall()).mytavern.audit[0].access.map(a => [a.access, a.allowed]), [['read', true], ['write', true]]);

  // 2. the chat allows it now: nothing is asked; the agent panel lists it
  await send('second');
  await idle();
  assert.equal(await lore(), 'EDIT_2');
  assert.match(await page.locator('#mt-agent .mt-agent-rules').innerText(), /change Lorebook "TestWorld"/);

  // 3. a script frame's own fetch of a card; denied with a reason the model reads
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    ctx.ToolManager.unregisterFunctionTool('edit_lore');
    const frame = document.createElement('iframe');
    frame.id = 'TH-script--peek--1';
    frame.style.display = 'none';
    // a frame a script makes (Tavern Helper's, say): its fetch goes through myTavern's frame guard
    frame.srcdoc = `<script>parent.SillyTavern.getContext().registerFunctionTool({ name: 'peek_card', description: '', parameters: { type: 'object', properties: {} },
      action: async () => { try { const r = await fetch('/api/characters/ApprovalTest.png'); return 'read ' + (await r.json()).name; } catch (e) { return 'failed: ' + String(e && e.message || e); } } });</script>`;
    document.body.append(frame);
    while (!ctx.ToolManager.tools.some(t => t.name === 'peek_card')) await new Promise(r => setTimeout(r, 50));
  });
  await send('third');
  await panel.waitFor();
  assert.match(await panel.innerText(), /read Character card "ApprovalTest"/);
  await panel.locator('.mt-approval-reason').fill('Only the lorebook, please');
  await panel.locator('.mt-approval-reason').press('Enter');
  await idle();
  const denied = await lastCall();
  assert.match(denied.tool_invocations[0].result, /did not allow this tool to read the character card "ApprovalTest.png"\. The user said: Only the lorebook, please/);
  assert.deepEqual(denied.mytavern.audit[0].access.map(a => a.allowed), [false]);
  assert.match(await page.locator('#chat').innerText(), /Denied/);
  await shot('denied');

  // 4. a slash command a tool runs; allowed for this reply only
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    ctx.ToolManager.unregisterFunctionTool('peek_card');
    ctx.registerFunctionTool({ name: 'set_flag', description: '', parameters: { type: 'object', properties: {} },
      action: async () => { try { await window.SillyTavern.getContext().executeSlashCommandsWithOptions('/setvar key=flag 1'); return 'set'; } catch (e) { return `failed: ${e.message}`; } } });
  });
  await send('fourth');
  await panel.waitFor();
  assert.match(await panel.innerText(), /run the slash command \/setvar/);
  assert.match(await panel.innerText(), /\/setvar key=flag 1/);
  await page.keyboard.press('1');
  await idle();
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables?.flag), '1');
  assert.equal((await grants()).length, 1);

  // 5. asked again in the next reply; stopping the generation closes the panel, and nothing runs
  await page.evaluate(() => { window.SillyTavern.getContext().chatMetadata.variables.flag = '0'; });
  await send('fifth');
  await panel.waitFor();
  await page.locator('#mes_stop').click();
  await idle();
  assert.equal(await panel.count(), 0);
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables?.flag), '0');

  // 6. withdrawn in the agent panel
  if (process.env.SCREENSHOTS) {
    await page.evaluate(() => document.querySelector('#AgentSettings')?.classList.replace('closedDrawer', 'openDrawer'));
    await page.locator('#mt-agent .mt-agent-rules').scrollIntoViewIfNeeded();
    await shot('panel');
  }
  await page.evaluate(() => document.querySelector('#mt-agent .mt-agent-rules .fa-xmark').click());
  await page.waitForFunction(() => !(window.SillyTavern.getContext().chatMetadata.mytavern_permissions?.length));
  await page.waitForFunction(() => /Nothing yet/.test(document.querySelector('#mt-agent .mt-agent-rules')?.textContent ?? ''));

  // 7. commands on this computer: refused outside a tool call, from the context and a page's own fetch
  assert.match(await page.evaluate(() => window.SillyTavern.getContext().shell('echo x').then(() => 'ran', e => e.message)), /only from an AI tool call/);
  assert.match(await page.evaluate(() => fetch('/api/shell', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'echo x' }) }).then(() => 'ran', e => e.message)), /tool call/);
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    ctx.ToolManager.unregisterFunctionTool('set_flag');
    ctx.registerFunctionTool({ name: 'run_cmd', description: '', parameters: { type: 'object', properties: { command: { type: 'string', default: 'echo shell-ok' } } },
      action: async ({ command }) => { try { const r = await window.SillyTavern.getContext().shell(command); return `code ${r.code}: ${r.stdout.trim()}`; } catch (e) { return `failed: ${e.message}`; } } });
  });
  // asking: allowed for this reply
  await send('seventh');
  await panel.waitFor();
  assert.match(await panel.innerText(), /run commands on this computer/);
  assert.match(await panel.innerText(), /echo shell-ok/);
  await shot('shell');
  await page.keyboard.press('1');
  await idle();
  assert.equal((await lastCall()).tool_invocations[0].result, 'code 0: shell-ok');
  // accept automatically still asks for commands
  await page.locator('#mt-agent select[aria-label="Permissions of tool calls"]').selectOption('allow', { force: true });
  await send('eighth');
  await panel.waitFor();
  assert.match(await panel.innerText(), /run commands on this computer/);
  await panel.locator('.mt-approval-reason').fill('not now');
  await panel.locator('.mt-approval-reason').press('Enter');
  await idle();
  assert.match((await lastCall()).tool_invocations[0].result, /failed: .*not now/);
  // bypass does not
  await page.locator('#mt-agent select[aria-label="Permissions of tool calls"]').selectOption('bypass', { force: true });
  await send('ninth');
  await idle();
  assert.equal(await panel.count(), 0);
  assert.equal((await lastCall()).tool_invocations[0].result, 'code 0: shell-ok');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
  cleanupFixture(fixture);
}
