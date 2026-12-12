// Chat replies the server receives to the end (src/server/generations.ts): a page closed while a reply is
// written leaves the reply to the server, and the next page that opens the chat carries it on from where it
// is, with no new request for that step, into the same saved chat as a page that stayed; a step that ends in
// a tool call waits for that page to run the tool; the stop button stops the server's request; and a page that
// has the chat open meanwhile may not save over it, and reads it again when the reply is done.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir, userDir } = await prepareFixture('data/browser-background-generation');
fs.rmSync(path.join(userDir, 'generations'), { recursive: true, force: true });
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let serverLog = '';
child.stderr.on('data', b => { serverLog += b; });
const consoleLog = [];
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
  // the test opens each chat itself, after it set up the page (a tool to call)
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', extensionSettings, powerUser: { ...settings.powerUser, auto_load_chat: false } }) });

  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  // every request to the model, from any page
  const generated = [];
  const stops = [];
  context.on('request', r => {
    if (r.method() !== 'POST') return;
    if (r.url().includes('/api/backends/chat-completions/generate')) generated.push(r.url());
    if (/\/api\/generations\/[^/]+\/stop$/.test(r.url())) stops.push(r.url());
  });
  const errors = [];
  const open = async () => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(`${e}`));
    page.on('console', m => { if (['error', 'warning'].includes(m.type())) consoleLog.push(`[${m.type()}] ${m.text()}`); });
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
    return page;
  };
  /** the tool a reply calls in this test; it notes the page it ran in */
  const addTool = page => page.evaluate(() => {
    window.__ran = 0;
    window.SillyTavern.getContext().registerFunctionTool({
      name: 'look_around', description: 'Look around', parameters: { type: 'object', properties: {} },
      action: () => { window.__ran++; return 'A QUIET ROOM'; },
    });
  });
  /** the character's last chat, as the page opens it */
  const select = page => page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0));
  const newChat = page => page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.executeSlashCommandsWithOptions('/newchat');
    return ctx.getCurrentChatId();
  });
  const send = async (page, text) => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
  };
  const idleWith = (page, text) => page.waitForFunction(text => !document.body.classList.contains('mt-generating')
    && (window.SillyTavern.getContext().chat.at(-1)?.mes ?? '').includes(text), text, { timeout: 60000 });
  const key = file => `char:RefactorTest.png/${file}`;
  const jobOf = async file => (await fetch(`${url}/api/generations?chat=${encodeURIComponent(key(file))}`)).json();
  /** the job of the chat once the server has `n` chunks of its answer */
  const received = async (file, n) => {
    for (let i = 0; i < 400; i++) {
      const job = await jobOf(file);
      if (job && job.chunks >= n) return job;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`the reply of ${file} did not get ${n} chunks`);
  };
  const onDisk = async file => (await fetch(`${url}/api/chats/RefactorTest.png/${encodeURIComponent(file)}`, { cache: 'no-store' })).json();
  /** the chat on disk once its last message is a reply that came to the end (the page's last save may be on its way) */
  const saved = async (file, length) => {
    let chat;
    for (let i = 0; i < 200; i++) {
      chat = await onDisk(file);
      if (chat.messages?.length === length && chat.messages.at(-1).mes.includes('模拟回复') && chat.messages.at(-1).gen_finished) return chat;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`${file} was not saved with its reply: ${JSON.stringify(chat).slice(0, 400)}`);
  };
  /** a saved chat's messages without what differs between two runs: ids (also inside other values) and times */
  const comparable = messages => JSON.parse(JSON.stringify(messages, (k, v) => (/^(id|responseId|operationId|send_date|gen_started|gen_finished|create_date)$/.test(k) ? undefined
    : typeof v === 'string' ? v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>') : v)));

  // ---- (a) a page closed in the middle of a reply ----------------------------------------------------------
  const a = await open();
  await select(a);
  const first = await a.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
  const input = '[[mock-slow 200]] 你好，陌生人';
  // a page that stays: the reply to compare with
  await send(a, input);
  await idleWith(a, '模拟回复');
  const stayed = (await saved(first, 3)).messages;
  assert.equal(stayed.length, 3, 'the greeting, the message and the reply');
  assert.equal(await jobOf(first), null, 'the page that applied its reply removed the job');

  const left = await newChat(a);
  generated.length = 0;
  await send(a, input);
  const job = await received(left, 4);
  assert.equal(job.done, false, 'the reply is still coming');
  await a.close();
  // the server goes on receiving it with no page
  await new Promise(resolve => setTimeout(resolve, 600));
  assert((await jobOf(left)).chunks > job.chunks, 'the answer goes on after the page closed');

  const b = await open();
  await select(b);
  assert.equal(await b.evaluate(() => window.SillyTavern.getContext().getCurrentChatId()), left);
  await idleWith(b, '模拟回复');
  assert.equal(generated.length, 1, `one request for the reply: ${generated.length}`);
  const resumed = (await saved(left, 3)).messages;
  assert.deepEqual(comparable(resumed), comparable(stayed), 'the reply is saved as a page that stayed saved it');
  assert.equal(await jobOf(left), null, 'the job is removed once the reply is in the chat');

  // ---- (b) a step that ends in a tool call waits for a page to run it ----------------------------------------
  await addTool(b);
  const tooled = await newChat(b);
  generated.length = 0;
  await send(b, '[[mock-slow 200]] [[mock-say 让我看看四周，再告诉你我看到了什么。]] [[mock-tool look_around {}]]');
  await received(tooled, 3);
  await b.close();
  // the step's answer ends with the call, which no page runs
  for (let i = 0; i < 200 && !(await jobOf(tooled))?.done; i++) await new Promise(resolve => setTimeout(resolve, 50));
  const waiting = await jobOf(tooled);
  assert.equal(waiting.done, true, 'the step\'s answer is complete');
  assert.equal(waiting.outcome, 'done');
  assert.equal(waiting.resume.step, 0);

  const c = await open();
  await addTool(c);
  await select(c);
  await idleWith(c, '模拟回复');
  assert.equal(await c.evaluate(() => window.__ran), 1, 'the tool ran in the page that came back');
  assert.equal(generated.length, 2, `the step that called the tool, then the next step: ${generated.length}`);
  const loop = (await saved(tooled, 5)).messages;
  assert.deepEqual(loop.map(m => (m.is_user ? 'user' : m.extra?.tool_invocations ? 'tools' : 'ai')), ['ai', 'user', 'ai', 'tools', 'ai'], 'the step\'s text, the call\'s record, the reply');
  assert.equal(loop[2].mes, '让我看看四周，再告诉你我看到了什么。');
  assert(String(loop[3].extra.tool_invocations[0].result).includes('A QUIET ROOM'));
  assert.equal(await jobOf(tooled), null);

  // ---- (c) the stop button stops the server's request ------------------------------------------------------
  // (the mock calls a tool it is offered before it replies: none from here on)
  await c.evaluate(() => window.SillyTavern.getContext().unregisterFunctionTool('look_around'));
  const stopped = await newChat(c);
  stops.length = 0;
  await send(c, '[[mock-slow 300]] 请停下');
  await received(stopped, 3);
  await c.locator('#mes_stop').click();
  await c.waitForFunction(() => !document.body.classList.contains('mt-generating'), null, { timeout: 30000 });
  assert.equal(stops.length, 1, 'the page asked the server to stop the reply');
  // the server's request to the model was aborted (the usage ledger says so)
  for (let i = 0; i < 100 && (await (await fetch(`${url}/api/usage`)).json()).at(-1)?.status !== 'aborted'; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await (await fetch(`${url}/api/usage`)).json()).at(-1)?.status, 'aborted', 'the request to the model was aborted');
  for (let i = 0; i < 100 && (await jobOf(stopped)); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(await jobOf(stopped), null, 'the stopped reply\'s job is removed');
  const partial = (await onDisk(stopped)).messages.at(-1);
  assert(!partial.is_user && partial.mes && !partial.mes.includes('正常渲染'), `the reply stopped part way: ${partial.mes}`);

  // ---- (d) a page with the chat open may not save over a reply another page left -----------------------------
  const shared = await newChat(c);
  const d = await open();
  await select(d);
  assert.equal(await d.evaluate(() => window.SillyTavern.getContext().getCurrentChatId()), shared);
  await send(c, '[[mock-slow 200]] 第二个页面在看');
  await received(shared, 3);
  await c.close();
  const refused = await d.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    ctx.chatMetadata.mt_test_note = 'from the other page';
    try { await ctx.saveChat(); return null; } catch (err) { return String(err?.message ?? err); }
  });
  assert.match(String(refused), /another page/i, 'the save was refused');
  await d.waitForFunction(() => /another page/i.test(document.querySelector('#toast-container')?.textContent ?? ''), null, { timeout: 10000 });
  // the reply ends: the page reads the chat again, and as no page has the reply, takes it up
  await idleWith(d, '第二个页面在看');
  const after = await saved(shared, 3);
  assert(after.messages.at(-1).mes.includes('模拟回复'), 'the reply is in the chat');
  assert.equal(after.header.chat_metadata.mt_test_note, undefined, 'what the refused page had is not saved over it');
  assert.equal(await d.evaluate(() => window.SillyTavern.getContext().chatMetadata.mt_test_note), undefined, 'the page shows the chat as saved');
  assert.equal(await jobOf(shared), null);

  // the refused save is the only error a page reported
  assert.deepEqual(errors.filter(e => !/another page/i.test(e)), []);
  console.log(JSON.stringify({ resumed: true, tool: true, stopped: true, refused: true }));
} catch (err) {
  if (serverLog) console.error(serverLog.slice(-4000));
  if (consoleLog.length) console.error(consoleLog.slice(-40).join('\n'));
  throw err;
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
}
