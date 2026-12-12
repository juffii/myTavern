// A reply that writes text and then calls a tool: the text is received before the tool runs
// (ST finalizeIntermediaryMessage), and each call is drawn once when the reply ends.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-tool-steps');
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Test server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Test server exited: ${code}`)); });
    child.stdout.on('data', buffer => {
      const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  const settings = await fetch(`${url}/api/settings`).then(r => r.json());
  const extensionSettings = { ...(settings.extensionSettings ?? {}), context_manager: { ...settings.extensionSettings?.context_manager, compression: { enabled: false } } };
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', extensionSettings, ui: { ...settings.ui, toolCallRender: 'block' } }) });
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(0);
    ctx.chat.splice(1);
    window.__received = [];
    window.__seenByTool = {};
    ctx.eventSource.on(ctx.eventTypes.MESSAGE_RECEIVED, id => window.__received.push(ctx.chat[id]?.mes));
    const tool = (name, stealth) => ctx.registerFunctionTool({
      name, description: `Test tool ${name}`, parameters: { type: 'object', properties: {} }, stealth,
      action: () => { window.__seenByTool[name] = [...window.__received]; return stealth ? '' : `${name.toUpperCase()}_RESULT`; },
    });
    tool('ask_player', true);
    tool('look_around', false);
  });
  /** Shown messages that draw a call of `name`: under a reply, or as a tool record. */
  const drawn = name => page.evaluate(name => [...document.querySelectorAll('#chat > .mes')]
    .filter(el => el.style.display !== 'none')
    .filter(el => [...el.querySelectorAll('.mt_agent, .mt_agent_live')].some(b => b.textContent.includes(name))
      || (el.classList.contains('toolCall') && el.querySelector('.mes_text')?.textContent.includes(name))).length, name);
  const send = async text => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    await page.waitForFunction(() => !document.body.classList.contains('mt-generating') && window.SillyTavern.getContext().chat.at(-1)?.is_user === false);
  };

  // a stealth call ends the reply: its text was received before the call, and the call is drawn once
  // (by the empty message that holds it), the live progress under the text cleared
  await send('[[mock-say Which way?]] [[mock-tool ask_player {}]]');
  assert.deepEqual(await page.evaluate(() => window.__seenByTool.ask_player), ['Which way?']);
  assert.equal(await drawn('ask_player'), 1, 'a stealth call is drawn once');
  assert.equal(await page.locator('#chat > .mes:visible .mt_typing').count(), 0, 'no empty reply left typing');
  // after a reload too
  await page.reload();
  await page.waitForFunction(() => window.SillyTavern?.getContext().chat?.some(m => m.mes === 'Which way?'));
  await page.waitForTimeout(500);
  assert.equal(await drawn('ask_player'), 1, 'a stealth call is drawn once after a reload');
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    window.__received = [];
    window.__seenByTool = {};
    ctx.eventSource.on(ctx.eventTypes.MESSAGE_RECEIVED, id => window.__received.push(ctx.chat[id]?.mes));
    ctx.registerFunctionTool({ name: 'look_around', description: 'Test tool look_around', parameters: { type: 'object', properties: {} },
      action: () => { window.__seenByTool.look_around = [...window.__received]; return 'LOOK_AROUND_RESULT'; } });
  });

  // an ordinary call: received text first, then the tool, then the reply; the call is drawn once (its record)
  await send('[[mock-say Let me look.]] [[mock-tool look_around {}]]');
  assert.deepEqual(await page.evaluate(() => window.__seenByTool.look_around.slice(-1)), ['Let me look.']);
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.at(-1).mes.includes('模拟回复'));
  assert.equal(await drawn('look_around'), 1, 'the call is drawn once');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ stealth: 1, ordinary: 1 }));
} finally { if (browser) await browser.close(); child.kill(); }
