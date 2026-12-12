/**
 * Token counting with a long chat and a large context (400 long messages, 1M tokens, Claude's tokenizer): the page
 * never runs a tokenizer itself, so sending, and sending again after a reload (counts kept in IndexedDB), leaves
 * the main thread free; the counts are the server's, and none of them is asked of the server (the counting worker
 * loads the tokenizer: over a remote link a count asked of the server is a round trip each). Prints the times;
 * fails only far past them.
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';

const TOKENIZER = Number(process.env.TOKEN_PERF_TOKENIZER ?? 11); // 11 Claude, 12 Llama 3, 13 Gemma (SentencePiece), 99 best match
const TOKENIZER_FILE = { 11: 'claude', 13: 'gemma' }[TOKENIZER];
const { prepareFixture } = await import('./prepare.ts');
fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-token-perf-'));
const { stDir, appDir, userDir } = await prepareFixture(fixture);
const lib = new STData(userDir);
const text = '她推开窗，风里带着雨后泥土的气味。远处钟楼敲了七下，街上的灯一盏盏亮起来。He paused, listening to the city breathe. '.repeat(18);
const messages = Array.from({ length: 400 }, (_, i) => ({ name: i % 2 ? 'RefactorTest' : 'User', is_user: i % 2 === 0, is_system: false, send_date: new Date(Date.now() - (400 - i) * 60000).toISOString(), mes: `${i} ${text}`, extra: {} }));
await lib.writeChat('RefactorTest.png', 'Long', { user_name: 'User', character_name: 'RefactorTest', create_date: '2026-01-01', chat_metadata: {} }, messages);

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' } });
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 60000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const settings = await (await fetch(`${url}/api/settings`)).json();
  const preset = await (await fetch(`${url}/api/presets/Default`)).json();
  await fetch(`${url}/api/presets/Default`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...preset, openai_max_context: Number(process.env.TOKEN_PERF_CONTEXT ?? 1000000), max_context_unlocked: true }) });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default', powerUser: { ...(settings.powerUser ?? {}), tokenizer: TOKENIZER } }) });
  const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  const askedOfServer = [];
  page.on('request', r => { if (r.method() === 'POST' && /\/api\/tokenizers\/[^/]+\/encode$/.test(r.url())) askedOfServer.push(r.url()); });
  await page.addInitScript(() => {
    window.__tasks = [];
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__tasks.push([Math.round(performance.now()), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true });
  });
  const phase = async (label, fn) => {
    await page.evaluate(() => { window.__tasks = []; });
    const t = Date.now();
    await fn();
    const ms = Date.now() - t;
    await page.waitForTimeout(1500);
    const tasks = await page.evaluate(() => window.__tasks);
    const total = tasks.reduce((n, [, d]) => n + d, 0), longest = Math.max(0, ...tasks.map(([, d]) => d));
    const result = { phase: label, ms, longTasks: tasks.length, longTaskTotalMs: total, longestMs: longest };
    console.log(JSON.stringify(result));
    return result;
  };
  await phase('load', async () => {
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0);
  });
  await phase('open long chat', async () => {
    await page.evaluate(async () => {
      const ctx = window.SillyTavern.getContext();
      await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
      await ctx.openCharacterChat('Long');
    });
    await page.waitForFunction(() => window.SillyTavern.getContext().chat.length >= 400, null, { timeout: 60000 });
  });
  await phase('send', async () => {
    await page.locator('#send_textarea').fill('继续');
    await page.locator('#send_but').click();
    await page.waitForFunction(() => { const c = window.SillyTavern.getContext().chat; return c.length >= 402 && !document.body.classList.contains('mt-generating'); }, null, { timeout: 120000 });
  });
  await phase('send again', async () => {
    await page.locator('#send_textarea').fill('第三条');
    await page.locator('#send_but').click();
    await page.waitForFunction(() => { const c = window.SillyTavern.getContext().chat; return c.length >= 404 && !document.body.classList.contains('mt-generating'); }, null, { timeout: 120000 });
  });
  const reloaded = await phase('reload + send', async () => {
    await page.reload();
    await page.waitForFunction(() => window.SillyTavern.getContext().chat.length >= 404, null, { timeout: 60000 });
    await page.locator('#send_textarea').fill('再继续');
    await page.locator('#send_but').click();
    await page.waitForFunction(() => { const c = window.SillyTavern.getContext().chat; return c.length >= 406 && !document.body.classList.contains('mt-generating'); }, null, { timeout: 120000 });
  });
  // the counts are the tokenizer's (the server's), not estimates, and the worker made them
  const fresh = await page.evaluate(() => window.SillyTavern.getContext().getTokenCountAsync('a text nothing has counted before: 从未计数过的一段文字'));
  assert(fresh > 0);
  if (TOKENIZER_FILE) assert.deepEqual(askedOfServer, [], 'no count is asked of the server');
  const check = await page.evaluate(async file => {
    const ctx = window.SillyTavern.getContext();
    const text = ctx.chat[10].mes;
    const counted = await ctx.getTokenCountAsync(text);
    const res = await fetch(`/api/tokenizers/${file}/encode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    return { counted, server: (await res.json()).ids.length };
  }, TOKENIZER_FILE ?? 'claude');
  if (TOKENIZER_FILE) assert.equal(check.counted, check.server, 'counts are the tokenizer counts');
  assert(reloaded.longestMs < 1000, `the main thread is held ${reloaded.longestMs} ms after a reload`);
} finally {
  try { if (browser) await browser.close(); }
  finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    cleanupFixture(fixture);
  }
}
