import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-refactor');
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
browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') console.log('Browser console:', m.text()); });
page.on('response', async r => { if (r.status() >= 400) console.log('HTTP:', r.url(), r.status(), r.request().method() === 'HEAD' ? '(HEAD)' : (await r.text().catch(() => '')).slice(0, 300)); });
try {
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir, 'Refusing to modify non-fixture data');
  // the page's script as the build compressed it: brotli for a browser that takes it, gzip otherwise, the same text either way
  const entry = /src="(\/mt-assets\/index-[^"]+\.js)"/.exec(await fetch(url).then(r => r.text()))?.[1];
  assert(entry, 'the page names its script');
  const webDir = path.resolve(process.env.MYTAVERN_WEB_DIR || 'dist/web');
  const encodings = [];
  const texts = [];
  for (const accept of ['br', 'gzip', 'identity']) {
    const res = await fetch(url + entry, { headers: { 'Accept-Encoding': accept } });
    encodings.push(res.headers.get('content-encoding') ?? 'none');
    assert.equal(res.headers.get('cache-control'), 'max-age=31536000, immutable');
    assert.match(res.headers.get('content-type'), /javascript/);
    texts.push(await res.text());
  }
  // a build made before the build compressed its files has none beside them: the server compresses as it sends
  assert.deepEqual(encodings, [fs.existsSync(path.join(webDir, entry + '.br')) ? 'br' : 'gzip', 'gzip', 'none']);
  assert(texts[0].length > 100000 && texts[0] === texts[1] && texts[1] === texts[2], 'the same script in every encoding');
  // a persona picture at ST's URL, whose folder name has a space: the image, not the app's page
  const avatarDir = path.join(appDir, 'default-user', 'User Avatars');
  fs.mkdirSync(avatarDir, { recursive: true });
  fs.writeFileSync(path.join(avatarDir, 'smoke avatar.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  for (const address of ['/User%20Avatars/smoke%20avatar.png', '/User Avatars/smoke avatar.png']) {
    const res = await fetch(url + address);
    assert.equal(res.status, 200, address);
    assert.match(res.headers.get('content-type'), /^image\/png/, address);
  }
  assert.equal((await fetch(`${url}/User%20Avatars/missing.png`)).status, 404);
  // ST's CORS proxy is off unless the configuration turns it on: an error then, not the app page as the site's content
  const proxied = await fetch(`${url}/proxy/https://example.com/`);
  assert.equal(proxied.status, 404);
  assert.match(await proxied.text(), /CORS proxy is disabled/);
  // no background compression: its job writes ids and state into the chat while later checks expect it unchanged
  const settings = await fetch(`${url}/api/settings`).then(r => r.json());
  const extensionSettings = { ...(settings.extensionSettings ?? {}), context_manager: { ...settings.extensionSettings?.context_manager, compression: { enabled: false } } };
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', extensionSettings }) });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  assert.equal(await page.locator('#preloader').count(), 0, 'the cover over the starting page goes with the first screen');
  const tokenizerResult = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const ids = await ctx.getTextTokens(ctx.tokenizers.OPENAI, 'Hello, world!');
    return { ids, count: ctx.getTokenCount('Hello, world!', 2), asyncCount: await ctx.getTokenCountAsync('Hello, world!', 2), model: ctx.getTokenizerModel() };
  });
  assert.deepEqual(tokenizerResult.ids, [9906, 11, 1917, 0]);
  assert.equal(tokenizerResult.count, 6);
  assert.equal(tokenizerResult.asyncCount, 6);
  assert.equal(tokenizerResult.model, 'gpt-3.5-turbo');
  const claudeIds = await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    return ctx.getTextTokens(ctx.tokenizers.CLAUDE, '你好，世界！ Hello, world!');
  });
  assert(claudeIds.length > 0 && claudeIds.some(id => id !== 0), 'Claude returns actual token IDs');
  await page.evaluate(async () => {
    // by name: the built-in character is in the list too, and which comes first depends on their last chats
    await window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.name === 'RefactorTest'));
    const ctx = window.SillyTavern.getContext();
    ctx.chat.splice(1); delete ctx.chatMetadata.timedWorldInfo;
    window.SillyTavern.getContext().registerFunctionTool({ name: 'echo_test', description: 'Test tool', parameters: { type: 'object', properties: {} }, action: () => 'TOOL_RESULT' });
  });
  await page.locator('#send_textarea').fill('dragon');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'));
  const first = await page.evaluate(() => window.SillyTavern.getContext().chat);
  assert.equal(first.filter(m => m.extra?.tool_invocations).length, 1);
  assert.equal(first.find(m => m.is_user).extra.mytavern.lore[0].content, 'GREEN_SNAPSHOT');
  assert.equal(first.find(m => m.is_user).extra.mytavern.historyEntries.find(e => e.key === 'preset:tail').messages[0].content, 'PRESET_TAIL dragon');
  await page.locator('#send_textarea').fill('dragon again');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.filter(m => m.mes.includes('模拟回复')).length === 2 && !document.body.classList.contains('mt-generating'));
  const second = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.saveChat();
    return { chat: ctx.chat, preview: await ctx.generate('normal', {}, true) };
  });
  // each input keeps its own snapshot of the turn-scoped lore; only the latest reaches the prompt
  assert.deepEqual(second.chat.filter(m => m.is_user).map(m => m.extra?.mytavern?.lore?.length ?? 0), [1, 1]);
  assert.equal(second.preview.messages.filter(m => m.role === 'tool').length, 2);
  assert.equal(second.preview.messages.filter(m => m.content === 'GREEN_SNAPSHOT').length, 1);
  const suffixIndex = second.preview.messages.findIndex(m => m.content === 'PRESET_TAIL dragon again');
  assert(suffixIndex > second.preview.messages.findIndex(m => m.content === 'dragon again'));
  assert(suffixIndex < second.preview.messages.findLastIndex(m => m.role === 'tool'));
  assert(!second.preview.messages.some(m => m.content === 'PRESET_TAIL dragon'));
  assert(second.preview.messages.findIndex(m => m.content === 'BLUE_BEFORE') < second.preview.messages.findIndex(m => m.content === 'dragon again'));
  const slash = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const register = await ctx.executeSlashCommandsWithOptions('/tools-register name=echo_slash description="echo" parameters={"type":"object","properties":{"text":{"type":"string"}}} {: /return {{var::arg.text}} :}');
    const invoke = await ctx.executeSlashCommandsWithOptions('/tools-invoke parameters={"text":"SLASH_OK"} echo_slash');
    return { register, invoke };
  });
  assert.equal(slash.invoke.pipe, 'SLASH_OK');
  assert.equal(slash.invoke.isError, false);
  // a raw generation (ST generateRaw) leaves the chat and its variables alone
  const background = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const before = JSON.stringify({ chat: ctx.chat, metadata: ctx.chatMetadata });
    const result = await ctx.generateRaw({ prompt: 'Background input' });
    return { unchanged: before === JSON.stringify({ chat: ctx.chat, metadata: ctx.chatMetadata }), result };
  });
  assert.equal(background.unchanged, true);
  assert(background.result.includes('模拟回复'));
  await page.locator('#WIDrawerIcon').click();
  await page.locator('.mt-wi-tree-row[title="TestWorld"]').click();
  await page.locator('.mt-wi-item[data-key="e0"]').dblclick();
  const worldEntry = page.locator('.world_entry[data-uid="0"]');
  const worldPosition = worldEntry.getByLabel('Position', { exact: true });
  const worldRole = worldEntry.getByLabel('Insertion role', { exact: true });
  const worldDepth = worldEntry.getByLabel('Insertion depth', { exact: true });
  const worldLifecycle = worldEntry.getByLabel('Lifespan', { exact: true });
  assert.equal(await worldPosition.inputValue(), '4');
  assert.equal(await worldDepth.inputValue(), '4');
  assert.equal(await worldLifecycle.inputValue(), 'turn');
  assert.deepEqual(await worldRole.locator('option').allTextContents(), ['System ⚙️', 'User 👤', 'AI 🤖']);
  assert(await worldRole.isVisible());
  await worldPosition.selectOption('0');
  assert.equal(await worldDepth.isVisible(), false);
  assert.equal(await worldLifecycle.isVisible(), false);
  await worldPosition.selectOption('4');
  for (const [depth, roleValue, role] of [[0, '0', 'system'], [1, '1', 'user'], [2, '2', 'assistant']]) {
    await worldDepth.fill(String(depth));
    await worldRole.selectOption(roleValue);
    // saved, and in the page's own copy of the book (updated once the save returns), which the preview uses
    let entry, shown;
    for (let i = 0; i < 50; i++) {
      entry = await fetch(`${url}/api/worlds/TestWorld`).then(r => r.json()).then(book => book.entries['0']);
      shown = await page.evaluate(async () => (await window.SillyTavern.getContext().loadWorldInfo('TestWorld'))?.entries['0']);
      if ([entry, shown].every(e => e?.depth === depth && String(e?.role) === roleValue)) break;
      await page.waitForTimeout(100);
    }
    assert.equal(entry.depth, depth); assert.equal(entry.role, Number(roleValue));
    assert.equal(shown.depth, depth); assert.equal(shown.role, Number(roleValue));
    // Preview a new turn so the changed fields apply; the existing turn keeps its snapshot.
    const preview = await page.evaluate(async () => {
      const ctx = window.SillyTavern.getContext();
      ctx.chat.push({ name: 'User', is_user: true, mes: 'DEPTH_PROBE' });
      try { return await ctx.generate('normal', {}, true); } finally { ctx.chat.pop(); }
    });
    const loreIndex = preview.messages.findIndex(m => m.content === 'BLUE_BEFORE');
    assert.equal(preview.messages[loreIndex]?.role, role);
    const probe = preview.messages.findIndex(m => m.content === 'DEPTH_PROBE');
    if (depth === 0) assert(loreIndex > probe); else assert(loreIndex < probe);
  }
  await page.locator('#world_refresh').click();
  assert.equal(await worldPosition.inputValue(), '4');
  assert.equal(await worldDepth.inputValue(), '2');
  assert.equal(await worldRole.inputValue(), '2');
  await page.locator('#leftNavDrawerIcon').click();
  const tailEntry = page.locator('#completion_prompt_manager_list li[data-pm-identifier="tail"]');
  assert.equal(await tailEntry.locator('.fa-anchor').count(), 0);
  await tailEntry.locator('.prompt-manager-edit-action').click();
  const lifetimeSelect = page.locator('#mt_prompt_lifecycle');
  const roleSelect = page.locator('#completion_prompt_manager_popup_entry_form_role');
  const presetPosition = page.locator('#completion_prompt_manager_popup_entry_form_injection_position');
  assert.equal(await presetPosition.inputValue(), '1', 'Legacy anchor migrates to an ordinary in-chat entry');
  assert.equal(await page.locator('#completion_prompt_manager_popup_entry_form_injection_depth').inputValue(), '0');
  assert.equal(await lifetimeSelect.inputValue(), 'turn');
  await roleSelect.selectOption('assistant');
  assert.equal(await lifetimeSelect.inputValue(), 'turn');
  await lifetimeSelect.selectOption('persistent');
  await presetPosition.selectOption('0');
  assert.equal(await lifetimeSelect.isVisible(), false);
  await presetPosition.selectOption('1');
  assert.equal(await lifetimeSelect.inputValue(), 'persistent');
  await page.locator('#completion_prompt_manager_popup_edit .fa-save').click();
  await tailEntry.locator('.prompt-manager-edit-action').click();
  assert.equal(await lifetimeSelect.inputValue(), 'persistent');
  await page.screenshot({ path: 'data/browser-refactor/preset-lifecycle.png', fullPage: true });
  await page.locator('#completion_prompt_manager_popup_edit .fa-close').click();
  await page.screenshot({ path: 'data/browser-refactor/smoke.png', fullPage: true });
  assert.deepEqual(errors, []);
  // A page opened while no server answers (it is still starting, or only the tunnel in front of it is there)
  // waits under its cover instead of failing, and starts by itself once the server answers.
  const late = await browser.newPage({ viewport: { width: 1000, height: 700 }, locale: 'en-US' });
  let server = 'gateway';
  await late.route(address => ['/api/bootstrap', '/version'].includes(address.pathname), route => (
    server === 'up' ? route.continue() : server === 'gateway' ? route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }) : route.abort('connectionrefused')));
  await late.goto(url);
  await late.locator('#mt-startup-note').filter({ hasText: 'Waiting for the myTavern server' }).waitFor();
  assert.equal(await late.locator('#preloader').isVisible(), true);
  assert.equal(await late.locator('.mt-fatal').count(), 0, 'no failure is shown while the server is awaited');
  server = 'refused';
  await late.waitForTimeout(2500);
  assert.equal(await late.locator('#preloader').isVisible(), true);
  server = 'up';
  await late.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0 && !document.querySelector('#preloader'));
  assert.equal(await late.locator('.mt-fatal').count(), 0);
  await late.screenshot({ path: 'data/browser-refactor/late-server.png' });
  await late.close();
  console.log(JSON.stringify({ browser: 'Chrome', messages: second.chat.length, toolRecords: 2, loreSnapshots: 1, slash: slash.invoke.pipe, errors }));
} catch (error) {
  console.log('Browser state:', await page.evaluate(() => ({ errors: document.querySelector('#toast-container')?.textContent, chat: window.SillyTavern?.getContext().chat, body: document.body.className })));
  console.log('Page errors:', errors);
  await page.screenshot({ path: 'data/browser-refactor/failure.png', fullPage: true });
  throw error;
}
} finally { if (browser) await browser.close(); child.kill(); }
