// A reply whose tool steps pass the first compression threshold is summarized between two steps and goes on.
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-compress-step');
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
  const extensionSettings = { ...(settings.extensionSettings ?? {}), context_manager: {
    compression: { enabled: true, auto: true, notify: false, preset: { id: 'agent', prepareAt: { value: 1500, unit: 'tokens' }, applyAfter: { value: 100000, unit: 'tokens' }, toolClearing: { enabled: false } } },
  } };
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', maxSteps: 4, extensionSettings }) });
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // chat requests as sent: each tool step is one
  const requests = [];
  page.on('request', r => { const body = r.postData() ?? ''; if (r.method() === 'POST' && body.includes('"messages"')) { try { requests.push(JSON.parse(body)); } catch {} } });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(async () => {
    await window.SillyTavern.getContext().selectCharacterById(0);
    const ctx = window.SillyTavern.getContext();
    ctx.chat.splice(1);
    delete ctx.chatMetadata.mytavern_context;
    // the mock model calls the first tool once per input: make it this one, with a long result
    const words = Array.from({ length: 900 }, (_, i) => `词${i} ${(i * 7919 % 1000).toString(36)}`).join(' ');
    const manager = ctx.ToolManager;
    for (const t of [...manager.tools]) manager.unregisterFunctionTool?.(t.name);
    ctx.registerFunctionTool({ name: 'read_long', description: 'Read a long file', parameters: { type: 'object', properties: {} }, action: () => `LONG_RESULT ${words}` });
  });
  // the fixture preset's tail quotes the last user message, so the request carries this twice: with the tool
  // result it must still fit the 15k budget (exact counts), while passing the 1500-token threshold
  const long = Array.from({ length: 300 }, (_, i) => `第${i}句：设定细节 ${(i * 104729 % 997).toString(36)}`).join('，');
  await page.locator('#send_textarea').fill(`OLD_REQUEST ${long}`);
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'), null, { timeout: 60000 });
  const result = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const state = ctx.chatMetadata.mytavern_context;
    const chat = ctx.chat;
    const user = chat.find(m => m.is_user && m.mes.startsWith('OLD_REQUEST'));
    return {
      summaries: state?.summaries ?? [],
      userId: user?.extra?.mytavern?.id,
      tools: chat.filter(m => m.extra?.tool_invocations?.length).length,
      replied: chat.at(-1).mes.includes('模拟回复'),
    };
  });
  // summarized between the tool step and the answer: everything up to the tool record, applied at once
  assert.equal(result.summaries.length, 1, JSON.stringify(result));
  assert.equal(result.summaries[0].toId, result.userId);
  assert.ok(result.summaries[0].appliedAt);
  assert.equal(result.tools, 1);
  assert.equal(result.replied, true);
  const text = r => JSON.stringify(r);
  // a summarizing request ends with the summary instruction
  const summarizes = r => String((r.mytavern?.request ?? r.request ?? r).messages.at(-1)?.content ?? '').includes('暂停当前任务');
  const chatRequests = requests.filter(r => !summarizes(r));
  const summarizing = requests.filter(summarizes);
  assert.equal(chatRequests.length, 2, 'the tool step and the answer');
  assert.equal(summarizing.length >= 1, true, 'a summarizing request between them');
  assert(text(chatRequests[0]).includes('OLD_REQUEST'));
  assert(!text(chatRequests[1]).includes('OLD_REQUEST'), 'the summarized request is no longer sent');
  assert(text(chatRequests[1]).includes('context_summary'), 'the summary takes its place');
  assert(text(chatRequests[1]).includes('LONG_RESULT'), 'the latest tool record stays as it is');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, summary: result.summaries[0].messages }));
} finally {
  await browser?.close();
  child.kill();
}
