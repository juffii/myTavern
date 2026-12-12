/**
 * ST's lazy loading of characters (config.json performance.lazyLoadCharacters): the startup data lists the
 * cards without them and the page reads a card in full when it opens it. And, in either mode, the presets
 * arrive after the first screen yet before the extensions load. What a page loads on each visit (presets,
 * extension files, the modules the server writes) comes back as a 304 when unchanged.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard, normalizeWorldEntry } from '../../src/core/st/card.ts';
import { cleanupFixture } from './cleanup.mjs';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-lazy-characters-'));
const stDir = path.join(fixture, 'st'), appDir = path.join(fixture, 'app');
const data = new STData(stDir);
// a large card is large by what its extensions carry (scripts), not by what goes into the prompt
const filler = 'A long card script. '.repeat(10000);
const notes = 'Creator notes that go past the list preview. '.repeat(20);
await data.createCharacter(normalizeCard({ name: 'Big', description: 'BIG_DESCRIPTION', first_mes: 'Hello from Big.', creator_notes: notes, extensions: { world: 'BigWorld', tavern_helper: { scripts: [{ name: 'filler', content: filler }] } } }, 'Big.png'));
await data.createCharacter(normalizeCard({ name: 'Small', description: 'SMALL_DESCRIPTION', first_mes: 'Hi from Small.' }, 'Small.png'));
await data.saveWorld('BigWorld', { entries: { 0: normalizeWorldEntry({ uid: 0, constant: true, content: 'BIG_LORE' }, 0) } });
const order = ids => [{ character_id: 100001, order: ids.map(identifier => ({ identifier, enabled: true })) }];
await data.savePreset('Default', { prompts: [{ identifier: 'main', content: 'Roleplay as {{char}}.', role: 'system' }, { identifier: 'charDescription', marker: true }, { identifier: 'chatHistory', marker: true }], prompt_order: order(['main', 'charDescription', 'chatHistory']), openai_max_context: 16000, openai_max_tokens: 1000 });
await data.savePreset('Second', { prompts: [{ identifier: 'main', content: 'SECOND_MAIN', role: 'system' }], prompt_order: order(['main']), openai_max_context: 16000 });
// what a third-party extension finds as it loads
const probe = path.join(appDir, 'default-user', 'extensions', 'StartupProbe');
fs.mkdirSync(probe, { recursive: true });
fs.writeFileSync(path.join(probe, 'manifest.json'), JSON.stringify({ display_name: 'Startup Probe', js: 'index.js' }));
fs.writeFileSync(path.join(probe, 'index.js'), `
  const ctx = SillyTavern.getContext();
  const list = ctx.getPresetManager().getPresetList();
  window.__probe = { at: Date.now(), presets: list.presets.filter(p => p && Array.isArray(p.prompts)).length, shallow: ctx.characters.filter(c => c.shallow).length, characters: ctx.characters.length };
`);

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off', MYTAVERN_LAZY_CHARACTERS: '1' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Server startup timed out')), 30000);
    child.once('exit', code => reject(Error(`Server exited: ${code}`)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const post = (route, body) => fetch(`${url}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // the server: lists without the cards, a card in full on its own, the presets apart and tagged
  const bootText = await (await fetch(`${url}/api/bootstrap`)).text();
  const boot = JSON.parse(bootText);
  assert.equal(path.resolve(boot.st.dir), stDir, 'Refusing to modify non-fixture data');
  const big = boot.characters.find(c => c.avatar === 'Big.png');
  assert(big && boot.characters.every(c => !c.card), 'the bootstrap lists the cards without them');
  assert.equal(big.world, 'BigWorld');
  assert.equal(big.creator_notes, notes, 'shallow characters carry the creator notes whole, as ST toShallow does');
  assert.equal(boot.presetData, undefined, 'the presets are not in the bootstrap');
  assert.equal(boot.lazyLoadCharacters, true, 'the page learns the mode from the bootstrap');
  assert(bootText.length < 50000, `the bootstrap is small: ${bootText.length} bytes`);
  assert((await (await fetch(`${url}/api/characters`)).json()).every(c => !c.card));
  const all = await (await post('/api/characters/all', {})).json();
  const bigAll = all.find(c => c.avatar === 'Big.png');
  // ST toShallow's fields (`chat` too, when the card has one)
  assert.deepEqual(Object.keys(bigAll).filter(k => k !== 'chat').sort(), ['avatar', 'chat_size', 'create_date', 'data', 'data_size', 'date_added', 'date_last_chat', 'fav', 'name', 'shallow', 'tags']);
  assert.equal(bigAll.shallow, true);
  assert.deepEqual(bigAll.data.extensions, { fav: false, world: 'BigWorld' });
  assert.equal(bigAll.data.description, undefined);
  assert.match((await (await post('/api/characters/get', { avatar_url: 'Big.png' })).json()).data.description, /^BIG_DESCRIPTION/);
  const presetRes = await fetch(`${url}/api/preset-data`);
  const presetData = await presetRes.json(), tag = presetRes.headers.get('etag');
  assert(presetData.Default && presetData.Second, Object.keys(presetData).join());
  assert(tag, 'the presets carry an ETag');
  assert.equal((await fetch(`${url}/api/preset-data`, { headers: { 'If-None-Match': tag } })).status, 304, 'unchanged presets come back as a 304');
  // an extension's files and the modules the server writes: asked about on each load, sent again only when changed
  for (const file of ['/scripts/extensions/third-party/StartupProbe/index.js', '/lib.js', '/script.js']) {
    const first = await fetch(`${url}${file}`);
    const fileTag = first.headers.get('etag');
    assert(first.ok && fileTag, `${file} carries an ETag`);
    assert.equal((await fetch(`${url}${file}`, { headers: { 'If-None-Match': fileTag } })).status, 304, `${file} unchanged is a 304`);
  }

  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default' }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.stack || String(e)));

  // slow presets: the first screen comes without them, the extensions only with them
  let presetsServed = 0;
  await page.route('**/api/preset-data', async route => {
    await new Promise(resolve => setTimeout(resolve, 3000));
    presetsServed = Date.now();
    await route.continue();
  });
  await page.goto(url);
  await page.waitForSelector('#chat .mes', { timeout: 30000 });
  const firstScreen = Date.now();
  assert(!presetsServed, 'the first screen does not wait for the presets');
  await page.waitForFunction(() => window.__probe, null, { timeout: 30000 });
  const seen = await page.evaluate(() => window.__probe);
  assert(seen.at >= presetsServed && presetsServed > firstScreen, 'extensions load after the presets are in');
  const firstScreenAhead = presetsServed - firstScreen;
  assert.equal(seen.presets, Object.keys(presetData).length, 'an extension finds every preset as it loads (ST openai_settings)');
  assert.equal(seen.shallow, seen.characters, 'and the characters shallow, as in ST with lazy loading');
  const panel = await page.evaluate(() => window.SillyTavern.getContext().getPresetManager().getSelectedPresetName());
  assert.equal(panel, 'Default');

  const entries = await page.evaluate(() => window.SillyTavern.getContext().characters.map(c => ({ avatar: c.avatar, shallow: c.shallow, world: c.data?.extensions?.world, description: c.description, chat_size: c.chat_size })));
  const bigEntry = entries.find(c => c.avatar === 'Big.png');
  assert.equal(bigEntry.shallow, true);
  assert.equal(bigEntry.world, 'BigWorld');
  assert.equal(bigEntry.description, undefined);
  assert.equal(typeof bigEntry.chat_size, 'number');

  // opening a character reads its card in full; the others stay shallow
  const bigIndex = entries.findIndex(c => c.avatar === 'Big.png'), smallIndex = entries.findIndex(c => c.avatar === 'Small.png');
  await page.evaluate(i => window.SillyTavern.getContext().selectCharacterById(i), bigIndex);
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.mes === 'Hello from Big.'));
  const opened = await page.evaluate(([b, s]) => { const c = window.SillyTavern.getContext().characters; return { big: c[b].shallow, description: c[b].description?.slice(0, 15), small: c[s].shallow }; }, [bigIndex, smallIndex]);
  assert.deepEqual(opened, { big: false, description: 'BIG_DESCRIPTION', small: true });
  await page.locator('#send_textarea').fill('hello');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => !m.is_user && m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'));

  // ST unshallowCharacter: another card in full
  const small = await page.evaluate(async i => { const ctx = window.SillyTavern.getContext(); await ctx.unshallowCharacter(i); return { shallow: ctx.characters[i].shallow, description: ctx.characters[i].description }; }, smallIndex);
  assert.deepEqual(small, { shallow: false, description: 'SMALL_DESCRIPTION' });

  // a group of shallow members: each member's card is read for its turn
  const group = await (await post('/api/groups', { name: 'Pair', members: ['Big.png', 'Small.png'] })).json();
  await page.evaluate(() => localStorage.removeItem('mytavern:last'));
  await page.reload();
  await page.waitForFunction(() => window.__probe && window.SillyTavern?.getContext().characters.every(c => c.shallow));
  await page.evaluate(async id => (await import('/scripts/group-chats.js')).openGroupById(id), group.id);
  await page.waitForFunction(id => window.SillyTavern.getContext().groupId === id, group.id);
  await page.locator('#send_textarea').fill('hello both');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => !m.is_user && ['Big', 'Small'].includes(m.name) && m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'), null, { timeout: 30000 });

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ bootstrapBytes: bootText.length, firstScreenBeforePresetsMs: firstScreenAhead }));
  console.log('Lazy characters test passed');
} finally {
  try { if (browser) await browser.close(); }
  finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
  }
}
