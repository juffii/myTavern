// Permissions of apps: what a tool call does is counted to the app of its tool (here the page itself, and a
// script frame). Reading or changing a world book, a script frame's own fetch of a card and a slash command
// wait in a panel above the message box until allowed (for the reply, always for the app, or for all of
// the kind) or denied with a reason the model reads; stopping the generation closes the panel; the agent
// panel lists and withdraws grants. Commands on this computer run only from a tool call. An app's own
// policy may deny, or ask its own question, but not reach past what the user allows the app.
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
  const settings = () => fetch(`${url}/api/settings`, { cache: 'no-cache' }).then(r => r.json());
  const grants = async id => (await settings()).appPermissions?.[id]?.grants ?? [];
  const shot = name => process.env.SCREENSHOTS && page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${name}.png`) });

  // 1. reading the book is asked first (allowed for this reply), then changing it (always allowed for the app)
  await send('first');
  await panel.waitFor();
  assert.match(await panel.innerText(), /Allow This page to read Lorebook "TestWorld"\?/);
  assert.match(await panel.innerText(), /edit_lore/);
  assert.match(await panel.innerText(), /Always allow This page to read all lorebooks/);
  await shot('read');
  await page.keyboard.press('1');
  await page.waitForFunction(() => /change Lorebook/.test(document.querySelector('#mt-approval')?.textContent ?? ''));
  await shot('write');
  await panel.locator('[data-choice="mytavern:always"]').click();
  await idle();
  assert.equal(await lore(), 'EDIT_1');
  assert.deepEqual(await grants('page'), [{ kind: 'world', name: 'TestWorld', access: 'write' }]);
  assert.deepEqual((await lastCall()).mytavern.audit[0].access.map(a => [a.access, a.allowed]), [['read', true], ['write', true]]);

  // 2. the app is allowed now: nothing is asked; the agent panel lists it
  await send('second');
  await idle();
  assert.equal(await lore(), 'EDIT_2');
  await page.waitForFunction(() => /change Lorebook "TestWorld"/.test(document.querySelector('#mt-agent .mt-app-permissions')?.textContent ?? ''));

  // 3. a script frame's own fetch of a card: the frame's app, denied with a reason the model reads, then
  // allowed for every card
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
  assert.deepEqual(await page.evaluate(() => window.SillyTavern.getContext().ToolManager.ownerOf('peek_card')), { id: 'script:1', name: 'peek' });
  await send('third');
  await panel.waitFor();
  assert.match(await panel.innerText(), /Allow peek to read Character card "ApprovalTest"/);
  await panel.locator('.mt-approval-reason').fill('Only the lorebook, please');
  await panel.locator('.mt-approval-reason').press('Enter');
  await idle();
  const denied = await lastCall();
  assert.match(denied.tool_invocations[0].result, /did not allow this tool to read the character card "ApprovalTest.png"\. The user said: Only the lorebook, please/);
  assert.deepEqual(denied.mytavern.audit[0].access.map(a => a.allowed), [false]);
  assert.match(await page.locator('#chat').innerText(), /Denied/);
  await shot('denied');
  await send('third again');
  await panel.waitFor();
  await panel.locator('[data-choice="mytavern:always-all"]').click();
  await idle();
  assert.equal((await lastCall()).tool_invocations[0].result, 'read ApprovalTest');
  assert.deepEqual(await grants('script:1'), [{ kind: 'character', name: '*', access: 'read' }]);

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
  assert.equal((await grants('page')).length, 1);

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
    await page.locator('#mt-agent .mt-app-permissions').first().scrollIntoViewIfNeeded();
    await shot('panel');
  }
  await page.evaluate(() => [...document.querySelectorAll('#mt-agent .mt-app-permissions')].find(e => /This page/.test(e.textContent)).querySelector('.mt-agent-rules .fa-xmark').click());
  await page.waitForFunction(async () => !(await (await fetch('/api/settings', { cache: 'no-cache' })).json()).appPermissions?.page);

  // 7. commands on this computer: refused outside a tool call, from the context and a page's own fetch
  assert.match(await page.evaluate(() => window.SillyTavern.getContext().shell('echo x').then(() => 'ran', e => e.message)), /only from an AI tool call/);
  assert.match(await page.evaluate(() => fetch('/api/shell', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'echo x' }) }).then(() => 'ran', e => e.message)), /tool call/);
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    ctx.ToolManager.unregisterFunctionTool('set_flag');
    ctx.registerFunctionTool({ name: 'run_cmd', description: '', parameters: { type: 'object', properties: { command: { type: 'string', default: 'echo shell-ok' } } },
      action: async ({ command }) => { try { const r = await window.SillyTavern.getContext().shell(command); return `code ${r.code}: ${r.stdout.trim()}`; } catch (e) { return `failed: ${e.message}`; } } });
  });
  // allowed always for the app
  await send('seventh');
  await panel.waitFor();
  assert.match(await panel.innerText(), /run commands on this computer/);
  assert.match(await panel.innerText(), /echo shell-ok/);
  await shot('shell');
  await panel.locator('[data-choice="mytavern:always"]').click();
  await idle();
  assert.equal((await lastCall()).tool_invocations[0].result, 'code 0: shell-ok');
  await send('eighth');
  await idle();
  assert.equal((await lastCall()).tool_invocations[0].result, 'code 0: shell-ok');

  // 8. the app's own policy: it denies, or asks its own question (the user allows the app already)
  await page.evaluate(() => {
    window.policyMode = 'deny';
    window.SillyTavern.getContext().permissions.setPolicy(async req => {
      if (window.policyMode === 'deny') return { allow: false, message: `policy says no to: ${req.description}` };
      const a = await req.ask([{ id: 'mine', label: 'Yes, says the app' }]);
      return a.choice ? { allow: true } : req.deny(a.reason);
    });
  });
  await send('ninth');
  await idle();
  assert.match((await lastCall()).tool_invocations[0].result, /failed: policy says no to: run commands on this computer/);
  await page.evaluate(() => { window.policyMode = 'ask'; });
  await send('tenth');
  await panel.waitFor();
  const asked = await panel.innerText();
  assert.match(asked, /Yes, says the app/);
  // only the app's question: the user allows the app this already
  assert.doesNotMatch(asked, /Always allow/);
  assert.equal(await panel.locator('.mt-approval-shield').count(), 0);
  await panel.locator('[data-choice="mine"]').click();
  await idle();
  assert.equal((await lastCall()).tool_invocations[0].result, 'code 0: shell-ok');
  // withdrawn: the panel asks for the user's permission too, its choices first
  await page.evaluate(() => [...document.querySelectorAll('#mt-agent .mt-app-permissions')].find(e => /This page/.test(e.textContent)).querySelector('.fa-trash-can').click());
  await page.waitForFunction(async () => !(await (await fetch('/api/settings', { cache: 'no-cache' })).json()).appPermissions?.page);
  await send('eleventh');
  await panel.waitFor();
  assert.deepEqual(await panel.locator('.mt-approval-option').evaluateAll(els => els.map(e => e.dataset.choice)), ['mytavern:allow', 'mytavern:always', 'mine', '']);
  assert.equal(await panel.locator('.mt-approval-shield').count(), 1);
  await panel.locator('[data-choice="mine"]').click();
  await idle();
  assert.equal((await lastCall()).tool_invocations[0].result, 'code 0: shell-ok');
  assert.deepEqual(await grants('page'), []);

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
  cleanupFixture(fixture);
}
