/**
 * How the page gets the cards in ST's default mode (performance.lazyLoadCharacters off): the bootstrap lists
 * the characters, the first screen shows, the extensions load, and then every card is read in full, all of
 * them before APP_READY, as ST loads its characters after the extensions and before announcing the app. The
 * cards come many to a request (POST /api/characters/batch), and the browser keeps them: the next startup is
 * one request naming the version of each copy, answered `unchanged` for every card that did not change. A
 * copy the page stored is one public/sw.js revalidates too (a 304). A card keeps its ETag over a server
 * restart, and the next startup, in this browser or a new one, asks for the extensions' modules at once.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { cleanupFixture } from './cleanup.mjs';

/** cards besides Big and Small: enough for the first visit to download them in several batches */
const FILLER = Number(process.env.CARD_LOADING_FILLER ?? 30);
fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-card-loading-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
const data = new STData(stDir);
const filler = 'A long card script. '.repeat(10000);
await data.createCharacter(normalizeCard({ name: 'Big', description: 'BIG_DESCRIPTION', personality: 'BIG_PERSONALITY', first_mes: 'Hello from Big.', extensions: { tavern_helper: { scripts: [{ name: 'filler', content: filler }] } } }, 'Big.png'));
await data.createCharacter(normalizeCard({ name: 'Small', description: 'SMALL_DESCRIPTION', first_mes: 'Hi from Small.' }, 'Small.png'));
for (let i = 0; i < FILLER; i++) await data.createCharacter(normalizeCard({ name: `Card${i}`, description: `Card ${i}. ${'Some description. '.repeat(100)}`, first_mes: 'Hi.' }, `Card${i}.png`));
await data.savePreset('Default', { prompts: [{ identifier: 'main', content: 'Roleplay as {{char}}.', role: 'system' }, { identifier: 'chatHistory', marker: true }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }], openai_max_context: 16000 });
// what a third-party extension finds as it loads, and at APP_READY; `loaded` is on the page's own clock, the
// one its requests' timings use
const probe = path.join(appDir, 'default-user', 'extensions', 'StartupProbe');
fs.mkdirSync(probe, { recursive: true });
fs.writeFileSync(path.join(probe, 'manifest.json'), JSON.stringify({ display_name: 'Startup Probe', js: 'index.js', css: 'style.css' }));
fs.writeFileSync(path.join(probe, 'style.css'), '.startup-probe { color: red; }');
fs.writeFileSync(path.join(probe, 'index.js'), `
  const ctx = SillyTavern.getContext();
  window.__probeRuns = (window.__probeRuns ?? 0) + 1;
  window.__probe = { loaded: performance.now(), presets: ctx.getPresetManager().getPresetList().presets.filter(p => p && Array.isArray(p.prompts)).length };
  ctx.eventSource.on(ctx.eventTypes.APP_READY, () => {
    const c = SillyTavern.getContext().characters;
    window.__probe.ready = { count: c.length, full: c.every(x => !x.shallow && typeof x.description === 'string'), big: c.find(x => x.avatar === 'Big.png')?.personality, small: c.find(x => x.avatar === 'Small.png')?.description };
  });
`);

const env = { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off', MYTAVERN_LAZY_CHARACTERS: '0' };
const start = () => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Server startup timed out')), 30000);
    child.once('exit', code => reject(Error(`Server exited: ${code}`)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  return { child, url };
};
const stop = async child => { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; } };
const lines = text => text.split('\n').filter(Boolean).map(line => JSON.parse(line));

/** The card requests a page makes: its batches (with their bodies and answers once read) and single card reads. */
function watchCards(page) {
  const seen = { batches: [], gets: [] };
  page.on('request', r => {
    const { pathname } = new URL(r.url());
    if (r.method() === 'POST' && pathname === '/api/characters/batch') seen.batches.push(r);
    else if (r.method() === 'GET' && /^\/api\/characters\/[^/]+$/.test(pathname)) seen.gets.push(decodeURIComponent(pathname));
  });
  return {
    reset: () => { seen.batches = []; seen.gets = []; },
    get batches() { return seen.batches; },
    get gets() { return seen.gets; },
    /** each batch as asked and answered */
    answers: () => Promise.all(seen.batches.map(async r => ({ asked: JSON.parse(r.postData()).cards, lines: lines(await (await r.response()).text()) }))),
  };
}

let server = start(), browser;
try {
  let url = await server.url;
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  assert.equal(path.resolve(boot.st.dir), stDir, 'Refusing to modify non-fixture data');
  assert.equal(boot.lazyLoadCharacters, false);
  assert(boot.characters.every(c => !('card' in c)), 'the bootstrap lists the characters without their cards');
  const avatars = boot.characters.map(c => c.avatar);
  assert.equal(avatars.length, FILLER + 3, 'Big, Small, the fillers and the built-in Lyra');

  // a card's tag names the file and the code that reads it, not the server's run
  const tag = (await fetch(`${url}/api/characters/Big.png`)).headers.get('etag');
  assert(tag);
  await stop(server.child);
  server = start();
  url = await server.url;
  assert.equal((await fetch(`${url}/api/characters/Big.png`)).headers.get('etag'), tag, 'a card keeps its ETag over a restart');
  assert.equal((await fetch(`${url}/api/characters/Big.png`, { headers: { 'If-None-Match': tag } })).status, 304);

  // the batch: a line per card in the order asked, `unchanged` for the version in the ETag, else the card as its GET
  const batch = body => fetch(`${url}/api/characters/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const version = tag.slice(3, -1);
  const answered = lines(await (await batch({ cards: [{ avatar: 'Small.png' }, { avatar: 'Big.png', version }, { avatar: 'Missing.png' }] })).text());
  assert.deepEqual(answered.map(l => l.avatar), ['Small.png', 'Big.png', 'Missing.png']);
  assert.deepEqual(answered[0].card, await (await fetch(`${url}/api/characters/Small.png`)).json());
  assert.equal(answered[0].version, (await fetch(`${url}/api/characters/Small.png`)).headers.get('etag').slice(3, -1));
  assert.deepEqual(answered[1], { avatar: 'Big.png', version, unchanged: true });
  assert(answered[2].error, 'a card that cannot be read is an error line; the batch goes on');
  assert.equal((await batch({ cards: Array.from({ length: 201 }, (_, i) => ({ avatar: `${i}.png` })) })).status, 400, 'at most 200 cards a request');

  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default' }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.stack || String(e)));
  const cards = watchCards(page);
  const counts = {};

  // (a) a browser's first visit: slow batches; the first screen comes without them, APP_READY only with them
  let batchesServed = 0;
  await page.route('**/api/characters/batch', async route => {
    await new Promise(resolve => setTimeout(resolve, 3000));
    batchesServed++;
    await route.continue();
  });
  await page.goto(url);
  await page.waitForSelector('#chat .mes', { timeout: 30000 });
  assert(!batchesServed, 'the first screen does not wait for the cards');
  await page.waitForFunction(() => window.__probe?.ready, null, { timeout: 60000 });
  const seen = await page.evaluate(() => window.__probe);
  assert(batchesServed > 0 && batchesServed === cards.batches.length, 'APP_READY came after the slow batches');
  // both times on the page's clock: the extension's start, and when each batch request began
  const batchStarts = await page.evaluate(() => performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname === '/api/characters/batch').map(e => e.startTime));
  assert.equal(batchStarts.length, cards.batches.length);
  assert(batchStarts.every(t => t >= seen.loaded), `a browser without the cards reads them after the extensions load, as ST does (${seen.loaded} vs ${batchStarts})`);
  assert.equal(seen.presets, Object.keys(await (await fetch(`${url}/api/preset-data`)).json()).length, 'an extension finds every preset as it loads');
  assert.equal(seen.ready.full, true, 'at APP_READY every characters entry is a full card, as in ST');
  assert.equal(seen.ready.count, avatars.length);
  assert.equal(seen.ready.big, 'BIG_PERSONALITY');
  const first = await cards.answers();
  assert.deepEqual(cards.gets, [], 'no card is read on its own');
  assert.deepEqual(first.flatMap(b => b.lines.filter(l => l.card).map(l => l.avatar)).sort(), [...avatars].sort(), 'every card came in full through the batches');
  assert(first.length > 1 && first.every(b => b.asked.length <= 20), 'the cards download in batches of at most 20');
  counts.firstVisit = { cards: avatars.length, batches: cards.batches.length, cardGets: cards.gets.length };
  await page.unroute('**/api/characters/batch');

  // ST getCharacters: the list again and every card in full, never a shallow entry in between; one batch, as the
  // browser keeps every card now
  cards.reset();
  const refreshed = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    let shallowSeen = false;
    const watch = setInterval(() => { if (ctx.characters.some(c => c.shallow)) shallowSeen = true; }, 5);
    await ctx.getCharacters();
    clearInterval(watch);
    return { shallowSeen, full: ctx.characters.every(c => !c.shallow && typeof c.description === 'string'), dateAdded: ctx.characters.every(c => typeof c.date_added === 'number') };
  });
  assert.deepEqual(refreshed, { shallowSeen: false, full: true, dateAdded: true });
  assert.equal(cards.batches.length, 1, 'getCharacters reads the cards in one batch');
  assert.deepEqual(cards.gets, []);

  // (b) the next startup, nothing changed: one request, every card `unchanged`, all full at APP_READY. It asks at
  // once for what the extensions loaded; they still run once, in their order
  cards.reset();
  await page.reload();
  await page.waitForFunction(() => window.__probe?.ready, null, { timeout: 30000 });
  await page.waitForTimeout(500);
  const again = await page.evaluate(() => window.__probe.ready);
  assert.deepEqual([again.full, again.count, again.big], [true, avatars.length, 'BIG_PERSONALITY']);
  assert.equal(cards.batches.length, 1, 'a startup with nothing changed is one batch request');
  assert.deepEqual(cards.gets, [], 'and no card read on its own');
  const [second] = await cards.answers();
  assert.deepEqual(second.asked.map(c => c.avatar).sort(), [...avatars].sort());
  assert(second.asked.every(c => c.version), 'naming the version of every copy');
  assert(second.lines.every(l => l.unchanged), 'every card unchanged');
  counts.secondVisit = { cards: avatars.length, batches: cards.batches.length, cardGets: cards.gets.length };
  const preloads = await page.evaluate(() => ({
    modules: [...document.querySelectorAll('link[rel="modulepreload"]')].map(l => new URL(l.href).pathname),
    styles: [...document.querySelectorAll('link[rel="preload"][as="style"]')].map(l => new URL(l.href).pathname),
    runs: window.__probeRuns,
  }));
  assert(preloads.modules.includes('/scripts/extensions/third-party/StartupProbe/index.js'), preloads.modules.join());
  assert(preloads.styles.includes('/scripts/extensions/third-party/StartupProbe/style.css'), preloads.styles.join());
  assert.equal(preloads.runs, 1, 'a preloaded extension runs once, when the app loads it');

  // (c) one card changed on disk between two startups: it comes back in full, the others unchanged
  const small = await data.getCharacter('Small.png');
  await data.saveCharacter('Small.png', { ...small, data: { ...small.data, description: 'SMALL_CHANGED' } });
  cards.reset();
  await page.reload();
  await page.waitForFunction(() => window.__probe?.ready, null, { timeout: 30000 });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__probe.ready.small), 'SMALL_CHANGED', 'at APP_READY the changed card is the new one');
  assert.equal(cards.batches.length, 1);
  assert.deepEqual(cards.gets, []);
  const [third] = await cards.answers();
  assert.deepEqual(third.lines.filter(l => !l.unchanged).map(l => l.avatar), ['Small.png'], 'only the changed card comes in full');
  assert.equal(third.lines.find(l => l.avatar === 'Small.png').card.data.description, 'SMALL_CHANGED');
  counts.oneChanged = { cards: avatars.length, batches: cards.batches.length, cardGets: cards.gets.length };

  // (d) the copy the page stored is what the worker revalidates: its ETag gets a 304 from the card's own URL
  const stored = await page.evaluate(async () => {
    const hit = await (await caches.open('mytavern-cards-v1')).match(new URL('/api/characters/Small.png', location.href).href);
    return hit && { etag: hit.headers.get('etag'), type: hit.headers.get('content-type'), card: await hit.json() };
  });
  assert(stored?.etag, 'the page stored the changed card with its ETag');
  assert.equal(stored.type, 'application/json');
  assert.equal(stored.card.data.description, 'SMALL_CHANGED');
  const current = await fetch(`${url}/api/characters/Small.png`);
  assert.equal(current.headers.get('etag'), stored.etag, 'the ETag of the card as its GET answers');
  assert.deepEqual(stored.card, await current.json(), 'the stored card is what its GET answers');
  assert.equal((await fetch(`${url}/api/characters/Small.png`, { headers: { 'If-None-Match': stored.etag } })).status, 304);
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/characters/Small.png', { cache: 'no-cache' })).json()).data.description), 'SMALL_CHANGED', 'a single read gets the card');

  // a browser opening the app for the first time gets the server's list with the bootstrap
  await page.waitForFunction(() => localStorage.getItem('mytavern:startupModules'));
  await new Promise(resolve => setTimeout(resolve, 500));
  const fresh = await browser.newPage({ viewport: { width: 1400, height: 950 }, locale: 'en-US' });
  fresh.on('pageerror', e => errors.push(e.stack || String(e)));
  await fresh.goto(url);
  await fresh.waitForFunction(() => window.__probe?.ready, null, { timeout: 60000 });
  const freshPreloads = await fresh.evaluate(() => ({ stored: localStorage.getItem('mytavern:startupModules'), modules: [...document.querySelectorAll('link[rel="modulepreload"]')].map(l => new URL(l.href).pathname) }));
  assert(freshPreloads.modules.includes('/scripts/extensions/third-party/StartupProbe/index.js'), freshPreloads.modules.join());

  // a chat opened while the cards are still coming
  await fresh.route('**/api/characters/batch', async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.continue(); });
  await fresh.evaluate(() => localStorage.removeItem('mytavern:last'));
  await fresh.reload();
  await fresh.waitForFunction(() => window.__probe);
  await fresh.evaluate(() => window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.avatar === 'Big.png')));
  await fresh.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.mes === 'Hello from Big.'));
  await fresh.waitForFunction(() => window.__probe?.ready?.full, null, { timeout: 30000 });
  assert.deepEqual(errors, []);
  console.log(`Card requests at startup: ${JSON.stringify(counts)}`);
  console.log('Card loading test passed');
} finally {
  try { if (browser) await browser.close(); }
  finally {
    await stop(server.child);
    if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
  }
}
