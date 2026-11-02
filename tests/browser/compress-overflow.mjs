// A request that would not fit in the context window is compressed before it is sent, not sent with its oldest messages left out.
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-compress-overflow');
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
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
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir, 'Refusing to modify non-fixture data');
  const settings = await fetch(`${url}/api/settings`).then(r => r.json());
  // the first threshold is never reached: only a request over the window (16000 - 1000 tokens) compresses
  const th = settings.extensionSettings?.tavern_helper ?? {};
  const extensionSettings = { ...(settings.extensionSettings ?? {}), tavern_helper: { ...th, optimize: { ...th.optimize, maximize_preset_context_length: false } }, context_manager: {
    compression: { enabled: true, auto: true, notify: false, preset: { id: 'agent', prepareAt: { value: 10000000, unit: 'tokens' }, applyAfter: { value: 10000000, unit: 'tokens' }, toolClearing: { enabled: false } } },
  } };
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', extensionSettings }) });
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const requests = [];
  page.on('request', r => { const body = r.postData() ?? ''; if (r.method() === 'POST' && body.includes('"messages"')) { try { requests.push(JSON.parse(body)); } catch {} } });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(async () => {
    await window.SillyTavern.getContext().selectCharacterById(0);
    const ctx = window.SillyTavern.getContext();
    ctx.chat.splice(1);
    delete ctx.chatMetadata.mytavern_context;
    // the mock model calls the first tool it is offered: offer none
    for (const t of [...ctx.ToolManager.tools]) ctx.ToolManager.unregisterFunctionTool?.(t.name);
  });
  // about 5.8K tokens each; the preset's tail repeats the latest input, so a request with both is over the window
  const long = tag => `${tag} ${Array.from({ length: 450 }, (_, i) => `第${i}句：设定细节 ${(i * 104729 % 997).toString(36)}`).join('，')}`;
  const send = async (text, replies) => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    await page.waitForFunction(n => window.SillyTavern.getContext().chat.filter(m => m.mes.includes('模拟回复')).length >= n && !document.body.classList.contains('mt-generating'), replies, { timeout: 60000 });
  };
  const text = r => JSON.stringify(r);
  // a summarizing request ends with the summary instruction
  const summarizes = r => String(r.request.messages.at(-1)?.content ?? '').includes('暂停当前任务');

  await send(long('OLD_A'), 1);
  assert.equal(requests.filter(summarizes).length, 0, 'a request that fits is not compressed');
  const sentBefore = requests.length;

  await send(long('NEW_B'), 2);
  const after = requests.slice(sentBefore);
  const summarizing = after.filter(summarizes);
  const chatRequests = after.filter(r => !summarizes(r));
  assert.equal(summarizing.length, 1, 'one summarizing request before sending');
  assert.equal(after.indexOf(summarizing[0]) < after.indexOf(chatRequests[0]), true, 'it comes before the chat request');
  // it sees what it covers, and leaves out the turn being sent so that it fits
  assert(text(summarizing[0]).includes('OLD_A'));
  assert(!text(summarizing[0]).includes('NEW_B'));
  assert.equal(chatRequests.length, 1);
  assert(!text(chatRequests[0]).includes('OLD_A'), 'the summarized messages are no longer sent');
  assert(text(chatRequests[0]).includes('NEW_B'));
  assert(text(chatRequests[0]).includes('context_summary'), 'the summary takes their place');

  const result = await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    const chat = ctx.chat;
    const reply = chat.find(m => !m.is_user && m.mes.includes('OLD_A'));
    return { summaries: ctx.chatMetadata.mytavern_context?.summaries ?? [], replyId: reply?.extra?.mytavern?.id, toasts: [...document.querySelectorAll('.toast-warning, .toast-error')].map(e => e.textContent) };
  });
  assert.equal(result.summaries.length, 1, JSON.stringify(result));
  assert.equal(result.summaries[0].toId, result.replyId, 'it covers up to the reply before the input being sent');
  assert.ok(result.summaries[0].appliedAt);
  assert.deepEqual(result.toasts, [], 'nothing is left out');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, summary: result.summaries[0].messages }));
} finally {
  await browser?.close();
  child.kill();
}
