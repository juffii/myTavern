// Tavern Helper and Prompt Template from upstream (copied from a SillyTavern install on this computer, see
// upstream.mjs) loaded as third-party extensions, as in SillyTavern: their ST interfaces work, no stub of
// ST is called, generation through Tavern Helper (plain, streamed, raw) and templates in a chat turn.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { UPSTREAM, installUpstream, requireUpstream } from './upstream.mjs';

requireUpstream('upstream-extensions', UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);
const { prepareFixture } = await import('./prepare.ts');
fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-upstream-'));
const { stDir, appDir } = await prepareFixture(fixture);
installUpstream(appDir, UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 60000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default' }) });
  // a card never opened and a preset not in use: what Tavern Helper changes in ST's lists in place
  const send = (method, path, body) => fetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => { assert(r.ok, `${method} ${path}: ${r.status}`); return r.json(); });
  await send('POST', '/api/characters', { name: 'Second', data: { name: 'Second', description: 'Second card.', first_mes: 'Hi', extensions: { world: 'TestWorld', depth_prompt: { prompt: 'NOTE', depth: 2, role: 'system' } } } });
  const defaultPreset = await (await fetch(`${url}/api/presets/Default`)).json();
  await send('PUT', '/api/presets/Other', { ...defaultPreset, temperature: 0.9 });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 }, locale: 'en-US' });
  // the extensions' own CDN scripts (log helpers, libraries) are not part of the test
  await page.route(/^https:\/\/(testingcf\.jsdelivr\.net|cdn\.jsdelivr\.net|unpkg\.com)\//, route => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const pageErrors = [], consoleErrors = [], stubs = [];
  page.on('pageerror', e => pageErrors.push(String(e.stack || e).slice(0, 400)));
  page.on('console', m => {
    const text = m.text();
    if (/is not available in myTavern/.test(text)) stubs.push(text);
    else if (m.type() === 'error' && !/Failed to load resource/.test(text)) consoleErrors.push(text.slice(0, 300));
  });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0 && window.TavernHelper && window.EjsTemplate, null, { timeout: 60000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.length > 0);

  const state = await page.evaluate(async () => {
    const th = window.TavernHelper, ctx = window.SillyTavern.getContext();
    const r = {};
    r.messages = th.getChatMessages(-1).map(m => m.message);
    await th.replaceVariables({ probe: 1 }, { type: 'chat' });
    r.variables = th.getVariables({ type: 'chat' });
    r.macros = th.substitudeMacros('{{char}}/{{user}}');
    r.worldbooks = th.getWorldbookNames();
    r.template = await window.EjsTemplate.evalTemplate('<%= 6 * 7 %> <%= variables.probe %>');
    r.generate = await th.generate({ user_input: 'ping', should_stream: false });
    r.stream = await th.generate({ user_input: 'ping', should_stream: true });
    r.raw = await th.generateRaw({ user_input: 'ping', ordered_prompts: ['char_description', 'chat_history', 'user_input'] });
    r.regexIsList = Array.isArray(ctx.extensionSettings.regex);
    return r;
  });
  // ST loads every card in full (performance.lazyLoadCharacters is off by default), and every preset
  const lists = await page.evaluate(async () => {
    const th = window.TavernHelper, ctx = window.SillyTavern.getContext();
    const entry = ctx.characters.find(c => c.avatar === 'Second.png');
    const r = { shallow: entry.shallow, description: entry.description, world: entry.data.extensions.world, json: JSON.parse(entry.json_data).data.description };
    // no getCharacter first: Tavern Helper builds the saved card from the list entry
    await th.replaceCharacter('Second', { creator: 'someone' });
    const presets = ctx.getPresetManager().getPresetList();
    r.otherInList = presets.presets[presets.preset_names.Other]?.temperature;
    await th.updatePresetWith('Other', p => { p.settings.temperature = 0.3; return p; });
    await th.createPreset('Made', th.getPreset('Other'));
    r.currentTemperature = ctx.chatCompletionSettings.temp_openai;
    return r;
  });
  assert.deepEqual([lists.shallow, lists.description, lists.world, lists.json], [false, 'Second card.', 'TestWorld', 'Second card.'], 'a card never opened is loaded in full');
  assert.equal(lists.otherInList, 0.9, 'getPresetList holds the presets themselves');
  const second = await (await fetch(`${url}/api/characters/Second.png`)).json();
  assert.deepEqual([second.data.creator, second.data.description, second.data.extensions.world, second.data.extensions.depth_prompt?.prompt], ['someone', 'Second card.', 'TestWorld', 'NOTE'], 'replaceCharacter keeps what it did not change');
  const other = await (await fetch(`${url}/api/presets/Other`)).json(), made = await (await fetch(`${url}/api/presets/Made`)).json();
  assert.equal(other.temperature, 0.3, 'updatePresetWith on a preset not in use');
  assert.deepEqual(other.prompts.map(p => p.identifier), defaultPreset.prompts.map(p => p.identifier), 'its prompts stay');
  assert.equal(made.temperature, 0.3, 'createPreset');
  assert.notEqual(lists.currentTemperature, 0.3, 'the preset in use is not touched');

  assert.deepEqual(state.messages, ['Hello.']);
  assert.deepEqual(state.variables, { probe: 1 });
  assert.equal(state.macros, 'RefactorTest/User');
  assert(state.worldbooks.includes('TestWorld'));
  assert.equal(state.template, '42 1');
  for (const key of ['generate', 'stream', 'raw']) assert.match(String(state[key]), /模拟回复/, `Tavern Helper ${key}`);
  assert.equal(state.regexIsList, true, 'extension_settings.regex is the global regex list');

  // a chat turn: Prompt Template evaluates the template in the sent message. During the generation its
  // filter regex is in the global regex list, as in ST (a temporary rule it removes afterwards).
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    ctx.eventSource.on(ctx.eventTypes.GENERATION_AFTER_COMMANDS, (_type, _options, dryRun) => {
      if (!dryRun) window.__ptFilter = ctx.extensionSettings.regex.some(r => String(r.findRegex).includes('<%'));
    });
  });
  await page.locator('#send_textarea').fill('hello <%= 6 * 7 %>');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => { const c = window.SillyTavern.getContext().chat; return c.length >= 3 && !c.at(-1).is_user && /模拟回复/.test(c.at(-1).mes); }, null, { timeout: 30000 });
  const turn = await page.evaluate(() => window.SillyTavern.getContext().chat.slice(-2).map(m => m.mes));
  assert.match(turn[1], /hello 42/, 'the reply quotes the evaluated template');
  assert.equal(await page.evaluate(() => window.__ptFilter), true, "Prompt Template's filter regex in extension_settings.regex");

  // the reply's prompt button opens ST's prompt itemization
  const last = await page.evaluate(() => window.SillyTavern.getContext().chat.length - 1);
  const button = page.locator(`#chat .mes[mesid="${last}"] .mes_prompt`);
  await button.waitFor({ state: 'attached' });
  await button.dispatchEvent('pointerup');
  await page.locator('dialog.popup #showRawPrompt').waitFor();
  await page.locator('dialog.popup #showRawPrompt').click();
  await page.waitForFunction(() => /hello 42/.test(document.getElementById('rawPromptWrapper')?.innerText ?? ''));
  await page.keyboard.press('Escape');

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(stubs, [], 'no stub of ST was called');
  console.log(JSON.stringify({ 'upstream-extensions': 'Tavern Helper API, generate / stream / generateRaw, Prompt Template in a chat turn, regex list, prompt itemization', fixture }));
} finally {
  try { if (browser) await browser.close(); }
  finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
  }
}
