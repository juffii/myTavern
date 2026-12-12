/**
 * Startup with many large cards and presets, all loaded in full as SillyTavern does by default: how long the
 * first screen and then every card in full take, how big the startup data is, and that reading the cards
 * again is served from the parsed-card cache. Prints the times; fails only far past them.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';

const CARDS = Number(process.env.PERF_CARDS ?? 300), PRESETS = Number(process.env.PERF_PRESETS ?? 40);
fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-startup-perf-'));
const stDir = path.join(fixture, 'st'), data = new STData(stDir);
const text = '这是一段用来测试的角色设定，包含外貌、性格与背景。The quick brown fox jumps over the lazy dog. '.repeat(400).slice(0, 20000);
const book = { entries: Array.from({ length: 40 }, (_, i) => ({ id: i, keys: [`k${i}`], content: text.slice(0, 2000), enabled: true, insertion_order: i })) };
for (let i = 0; i < CARDS; i++) {
  await data.createCharacter(normalizeCard({ name: `Card${i}`, description: `${i} ${text}`, first_mes: 'Hi', alternate_greetings: [text.slice(0, 3000)], character_book: book, extensions: { tavern_helper: { scripts: [], variables: { n: i } } } }, `Card${i}.png`));
}
const prompts = Array.from({ length: 30 }, (_, i) => ({ identifier: `p${i}`, name: `Prompt ${i}`, role: 'system', content: text.slice(0, 1500) }));
for (let i = 0; i < PRESETS; i++) {
  await data.savePreset(`Preset${i}`, { prompts, prompt_order: [{ character_id: 100001, order: prompts.map(p => ({ identifier: p.identifier, enabled: true })) }], openai_max_context: 16000 });
}
await data.savePreset('Default', { prompts: [{ identifier: 'main', content: 'Hi', role: 'system' }], openai_max_context: 16000 });

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  // cards in full whatever config.json says (lazy-characters.mjs covers ST's lazy loading)
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off', MYTAVERN_LAZY_CHARACTERS: '0' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 60000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default' }) });

  // the server: a first read parses every card, a second is served from the cache
  let t = Date.now();
  const cold = await (await fetch(`${url}/api/bootstrap`)).text();
  const coldMs = Date.now() - t;
  t = Date.now();
  await (await fetch(`${url}/api/bootstrap`)).text();
  const warmMs = Date.now() - t;
  const boot = JSON.parse(cold);
  assert.equal(boot.characters.filter(c => c.avatar.startsWith('Card')).length, CARDS); // and the built-in Lyra
  assert(boot.characters.every(c => !('card' in c)), 'the bootstrap lists the characters; the page reads each card');
  const presetData = await (await fetch(`${url}/api/preset-data`)).json();
  assert.equal(Object.keys(presetData).filter(n => n.startsWith('Preset')).length, PRESETS);

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__longTasks = [];
    new PerformanceObserver(list => { for (const e of list.getEntries()) window.__longTasks.push(e.duration); }).observe({ type: 'longtask', buffered: true });
  });
  t = Date.now();
  await page.goto(url);
  await page.waitForSelector('#chat .mes', { timeout: 60000 });
  const firstScreenMs = Date.now() - t;
  await page.waitForFunction(n => { const c = window.SillyTavern?.getContext()?.characters; return c?.length >= n && c.every(x => !x.shallow); }, CARDS, { timeout: 60000 });
  const pageMs = Date.now() - t;
  const page2 = await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    const list = ctx.getPresetManager().getPresetList();
    return { full: ctx.characters.every(c => !c.shallow && typeof c.description === 'string'), presets: list.presets.filter(p => p.prompts).length, longest: Math.max(0, ...window.__longTasks) };
  });
  assert(page2.full, 'every characters entry is full');
  assert.equal(page2.presets, Object.keys(presetData).length, 'getPresetList holds every preset');
  assert.deepEqual(errors, []);
  const result = { cards: CARDS, presets: PRESETS, bootstrapMB: +(cold.length / 1e6).toFixed(1), bootstrapColdMs: coldMs, bootstrapWarmMs: warmMs, firstScreenMs, pageReadyMs: pageMs, longestTaskMs: Math.round(page2.longest) };
  console.log(JSON.stringify(result));
  assert(warmMs < coldMs || warmMs < 1000, 'the second read is served from the cache');
  assert(pageMs < 30000, `page ready in ${pageMs} ms`);
} finally {
  try { if (browser) await browser.close(); }
  finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
  }
}
