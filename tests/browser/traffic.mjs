// Measures what moves between the page and the server during a fixed piece of ordinary use: requests,
// bytes uploaded (request bodies) and bytes downloaded (response bodies as sent, compressed). Not a test of
// behaviour: it prints one table, to compare before and after a change to saving or loading.
//
//   npm run test:browser:traffic            the table
//   npm run test:browser:traffic -- --json  the numbers as JSON (with each phase's largest requests)
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-traffic');
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
/** how many messages the measured chat holds, each a few hundred characters: a chat that fits the fixture preset's context */
const MESSAGES = Number(process.env.TRAFFIC_MESSAGES ?? 80);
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
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir, 'Refusing to modify non-fixture data');
  const settings = await fetch(`${url}/api/settings`).then(r => r.json());
  const extensionSettings = { ...(settings.extensionSettings ?? {}), context_manager: { ...settings.extensionSettings?.context_manager, compression: { enabled: false } } };
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default', extensionSettings }) });

  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
  page.on('pageerror', e => console.log('Page error:', String(e)));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('Browser console:', m.text().slice(0, 400)); });
  page.on('response', async r => { if (r.status() >= 400) console.log('HTTP:', r.request().method(), new URL(r.url()).pathname, r.status(), (await r.text().catch(() => '')).slice(0, 300)); });

  // ---- recording ----------------------------------------------------------------------------------
  let current = null, lastActivity = Date.now(), pending = 0;
  // the live channel is one request that never ends
  const lasting = request => request.resourceType() === 'eventsource';
  page.on('request', r => { if (lasting(r)) return; pending++; lastActivity = Date.now(); });
  const done = async (request, failed) => {
    if (lasting(request)) return;
    pending--;
    lastActivity = Date.now();
    if (!current || failed) return;
    const { pathname } = new URL(request.url());
    const sizes = await request.sizes().catch(() => null);
    if (!sizes) return;
    const kind = pathname.startsWith('/api/') || pathname === '/version' || pathname === '/thumbnail' ? 'data' : 'files';
    current.requests.push({ method: request.method(), path: pathname, kind, up: sizes.requestBodySize, down: sizes.responseBodySize });
  };
  page.on('requestfinished', r => void done(r, false));
  page.on('requestfailed', r => void done(r, true));
  /** Wait until the page has been quiet long enough for every debounced save to have gone out. */
  const settle = async (quiet = 5000) => {
    // a debounced save goes out some time after the action that caused it
    lastActivity = Date.now();
    for (;;) {
      await page.waitForTimeout(250);
      if (!pending && Date.now() - lastActivity > quiet) return;
    }
  };
  const phases = [];
  const phase = async (name, run) => {
    current = { name, requests: [] };
    await run();
    await settle();
    phases.push(current);
    current = null;
  };
  const ready = () => page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  const openChat = () => page.evaluate(async () => { await window.SillyTavern.getContext().selectCharacterById(0); });
  const say = async text => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    await page.waitForFunction(() => !document.body.classList.contains('mt-generating') && window.SillyTavern.getContext().chat.at(-1)?.is_user === false);
  };

  // ---- a chat of ordinary length, made before anything is measured -------------------------------------
  await page.goto(url);
  await ready();
  await openChat();
  // written through the server, as a chat that was there already: the page reads it when it reloads
  await settle(1500);
  // words in no order, so the text compresses about as prose does
  const WORDS = 'the of and to in that it was for on are as with his they at be this from have or one had by word but not what all were we when your can said there use an each which she do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first water been call who oil its now find long down day did get come made may part'.split(' ');
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  const text = words => Array.from({ length: words }, () => WORDS[next() % WORDS.length]).join(' ');
  const enc = encodeURIComponent;
  const send = (method, path, body) => fetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  {
    const avatar = await page.evaluate(() => { const ctx = window.SillyTavern.getContext(); return ctx.characters[ctx.characterId].avatar; });
    const [{ file }] = await fetch(`${url}/api/characters/${enc(avatar)}/chats`).then(r => r.json());
    const chat = await fetch(`${url}/api/chats/${enc(avatar)}/${enc(file)}`).then(r => r.json());
    const greeting = chat.messages.at(-1);
    for (let i = 0; i < MESSAGES; i++) {
      const user = i % 2 === 0;
      chat.messages.push({ ...greeting, name: user ? 'User' : greeting.name, is_user: user, is_system: false, send_date: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), mes: text(user ? 30 : 120), extra: {}, swipes: undefined, swipe_id: undefined, swipe_info: undefined });
    }
    const saved = await fetch(`${url}/api/chats/${enc(avatar)}/${enc(file)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(chat) });
    assert.equal(saved.status, 200, 'the long chat is saved');
  }
  // ---- larger things to edit, of the sizes people have: a book of 200 entries, a card with a long description
  // and that book embedded, a preset of 50 prompts, 300 KB of extension data (scripts and their variables)
  {
    const entries = {};
    for (let uid = 0; uid < 200; uid++) entries[uid] = { uid, key: [`key${uid}`, `alias${uid}`], keysecondary: [], comment: `Entry ${uid}`, content: text(120), constant: false, selective: true, order: 100, position: 0, disable: false, depth: 4, probability: 100, useProbability: true, displayIndex: uid };
    assert.equal((await send('PUT', '/api/worlds/BigWorld', { entries })).status, 200, 'the large book is saved');
    const data = { name: 'BigCard', description: text(3000), personality: '', scenario: text(200), first_mes: 'Hello.', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], extensions: { world: 'BigWorld' } };
    const { avatar } = await send('POST', '/api/characters', { name: 'BigCard', data }).then(r => r.json());
    // saved once more, which embeds the linked book as a card does when shared
    const card = await fetch(`${url}/api/characters/${enc(avatar)}`).then(r => r.json());
    assert.equal((await send('PUT', `/api/characters/${enc(avatar)}`, card)).status, 200, 'the large card is saved');
    const prompts = Array.from({ length: 50 }, (_, i) => ({ identifier: `p${i}`, name: `Prompt ${i}`, role: 'system', content: text(250), system_prompt: false, injection_position: 0, injection_depth: 4, forbid_overrides: false }));
    const preset = { ...await fetch(`${url}/api/presets/Default`).then(r => r.json()), prompts: [...prompts, { identifier: 'chatHistory', name: 'Chat History', marker: true }] };
    preset.prompt_order = [{ character_id: 100001, order: preset.prompts.map(p => ({ identifier: p.identifier, enabled: true })) }];
    assert.equal((await send('PUT', '/api/presets/BigPreset', preset)).status, 200, 'the large preset is saved');
    const now = await fetch(`${url}/api/settings`).then(r => r.json());
    const scripts = Array.from({ length: 120 }, (_, i) => ({ id: `script-${i}`, name: `Script ${i}`, enabled: true, content: text(400) }));
    assert.equal((await send('PATCH', '/api/settings', { extensionSettings: { ...now.extensionSettings, traffic_bulk: { scripts } } })).status, 200, 'the extension data is saved');
    // the open page reads the changed settings (the live channel) before it is reloaded
    await settle(1500);
  }

  // ---- the measured use -------------------------------------------------------------------------------
  // the page reopens the chat it had open
  await phase('Opening the page and the chat', async () => { await page.reload(); await ready(); await openChat(); });
  // the messages written above lack what the page gives every message (its id, its swipes): the page adds
  // that to each and saves the chat whole once, as for a chat imported from elsewhere. Not what is measured
  await page.evaluate(() => window.SillyTavern.getContext().saveChat());
  await settle(1500);
  await phase('One reply', () => say('Hello there.'));
  await page.evaluate(() => {
    window.SillyTavern.getContext().registerFunctionTool({ name: 'look_around', description: 'Look around', parameters: { type: 'object', properties: {} }, action: () => 'Nothing unusual.' });
  });
  await phase('One reply with a tool call', () => say('[[mock-say Let me look.]] [[mock-tool look_around {}]]'));
  await phase('Editing a worldbook entry', () => page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const book = await ctx.loadWorldInfo('TestWorld');
    Object.values(book.entries)[0].content += ' edited';
    await ctx.saveWorldInfo('TestWorld', book, true);
  }));
  await phase('Changing a setting', () => page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    ctx.extensionSettings.traffic_probe = { changed: Date.now() };
    ctx.saveSettingsDebounced();
  }));

  // the large book, as the World Info editor saves it (saveWorldInfo, which ctx.saveWorldInfo also is) after an edit
  await page.evaluate(() => window.SillyTavern.getContext().loadWorldInfo('BigWorld'));
  await phase('Editing one entry of a 200-entry book', () => page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const book = structuredClone(await ctx.loadWorldInfo('BigWorld'));
    book.entries[57].content += ' edited';
    await ctx.saveWorldInfo('BigWorld', book);
  }));
  // the large card open, edited as its editor does (a field changed, then saveCharacterDebounced)
  await page.evaluate(async () => { const ctx = window.SillyTavern.getContext(); await ctx.selectCharacterById(ctx.characters.findIndex(c => c.name === 'BigCard')); });
  await settle(1500);
  const editCard = value => page.evaluate(async value => {
    const ctx = window.SillyTavern.getContext();
    ctx.characters[ctx.characterId].data.personality = value;
    (await import('/script.js')).saveCharacterDebounced();
  }, value);
  await phase('Editing one field of a large card', () => editCard('Curious.'));
  await phase('Editing it again', () => editCard('Curious and kind.'));
  {
    const avatar = await page.evaluate(() => { const ctx = window.SillyTavern.getContext(); return ctx.characters[ctx.characterId].avatar; });
    const card = await fetch(`${url}/api/characters/${enc(avatar)}`).then(r => r.json());
    assert.equal(card.data.personality, 'Curious and kind.', 'the card edit is saved');
    assert.equal(card.data.character_book?.entries?.length, 200, 'the card keeps its embedded book');
  }
  // the large preset selected, one prompt edited in the prompt manager's form
  await page.evaluate(() => window.SillyTavern.getContext().getPresetManager().selectPreset('BigPreset'));
  await page.waitForFunction(() => window.SillyTavern.getContext().getPresetManager().getSelectedPresetName() === 'BigPreset');
  await page.locator('#leftNavDrawerIcon').click();
  await page.locator('#completion_prompt_manager_list li[data-pm-identifier="p20"]').waitFor();
  await settle(1500);
  const editPrompt = (id, value) => async () => {
    await page.locator(`#completion_prompt_manager_list li[data-pm-identifier="${id}"] .prompt-manager-edit-action`).click();
    await page.locator('#completion_prompt_manager_popup_entry_form_prompt').fill(value);
    await page.locator('#completion_prompt_manager_popup_edit .fa-save').click();
  };
  await phase('Editing one prompt of a 50-prompt preset', editPrompt('p20', 'An edited prompt.'));
  await phase('Editing another prompt', editPrompt('p30', 'Another edited prompt.'));
  {
    const preset = await fetch(`${url}/api/presets/BigPreset`).then(r => r.json());
    assert.deepEqual([preset.prompts.find(p => p.identifier === 'p20')?.content, preset.prompts.find(p => p.identifier === 'p30')?.content], ['An edited prompt.', 'Another edited prompt.'], 'the preset edits are saved');
  }
  await phase('Changing a setting beside 300 KB of extension data', () => page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    ctx.extensionSettings.traffic_probe = { changed: Date.now(), again: true };
    ctx.saveSettingsDebounced();
  }));
  {
    const now = await fetch(`${url}/api/settings`).then(r => r.json());
    assert.equal(now.extensionSettings.traffic_probe?.again, true, 'the setting is saved');
    assert.equal(now.extensionSettings.traffic_bulk?.scripts?.length, 120, 'the extension data stays');
  }

  // ---- the report -------------------------------------------------------------------------------------
  const sum = (list, key) => list.reduce((n, r) => n + r[key], 0);
  const report = phases.map(p => {
    const data = p.requests.filter(r => r.kind === 'data'), files = p.requests.filter(r => r.kind === 'files');
    return {
      phase: p.name,
      requests: data.length, uploaded: sum(data, 'up'), downloaded: sum(data, 'down'),
      files: files.length, fileBytes: sum(files, 'down'),
      largest: [...data].sort((a, b) => (b.up + b.down) - (a.up + a.down)).slice(0, 5).map(r => `${r.method} ${r.path} ↑${r.up} ↓${r.down}`),
    };
  });
  if (process.argv.includes('--json')) console.log(JSON.stringify({ messages: MESSAGES, report }, null, 2));
  else {
    const kb = n => `${(n / 1024).toFixed(1)} KB`;
    console.log(`\nChat of ${MESSAGES} messages; data requests are /api, /version and /thumbnail, files are scripts, styles and images.\n`);
    console.table(report.map(r => ({ Phase: r.phase, 'Data requests': r.requests, Uploaded: kb(r.uploaded), Downloaded: kb(r.downloaded), 'File requests': r.files, 'Files downloaded': kb(r.fileBytes) })));
    for (const r of report) console.log(`${r.phase}:\n  ${r.largest.join('\n  ')}`);
  }
} finally { if (browser) await browser.close(); child.kill(); }
