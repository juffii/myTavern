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
const fixture = fs.mkdtempSync(path.resolve('data/browser-extensions-'));
const stDir = path.join(fixture, 'st');
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'ExtensionsTest', first_mes: 'Hello.', extensions: { world: 'Templates' } }, 'ExtensionsTest.png'));
await data.savePreset('Default', { prompts: [], prompt_order: [], openai_max_context: 16000, openai_max_tokens: 1000 });
const entries = [
  { comment: '@INJECT pos=0,role=system', content: '<%= "PREFIX" %>', order: 10 },
  { comment: '@INJECT target=user,index=-1,at=after,role=assistant', content: 'TARGET {{char}}', order: 20 },
  { comment: '@INJECT regex="original tail",at=before', content: 'REGEX', order: 30 },
  { comment: '@INJECT pos=0', content: '<% window.__zeroProbability = true %>BAD_PROBABILITY', useProbability: true, probability: 0 },
  { comment: '@INJECT pos=0', content: '@@if false\nBAD_CONDITION' },
  { comment: '[GENERATE:BEFORE]', content: '<% window.__before = (window.__before || 0) + 1 %>GEN_BEFORE ' },
];
await data.saveWorld('Templates', { entries: Object.fromEntries(entries.map((entry, uid) => [uid, normalizeWorldEntry({ uid, constant: true, disable: true, ...entry }, uid)])) });
for (const [folder, manifest] of Object.entries({
  'ST-Prompt-Template': { display_name: 'Prompt Template', version: '1.17.8.1', author: 'Template Author', homePage: 'https://github.com/zonde306/ST-Prompt-Template' },
  'JS-Slash-Runner': { display_name: 'Tavern Helper', version: '4.0', author: 'Helper Author' },
  'Unsupported': { display_name: 'Unsupported Extension', author: 'Other Author', homePage: 'javascript:alert(1)' },
})) {
  const dir = path.join(stDir, 'extensions', folder); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
}
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0' },
});
let browser, page;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir);
  const missing = await fetch(`${url}/scripts/extensions/third-party/Unknown/missing.js`);
  assert.equal(missing.status, 404);
  assert(!(missing.headers.get('content-type') || '').includes('text/html'));
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    activeProfile: 'mock', presetName: 'Default', extensionSettings: { variables: { global: {} }, EjsTemplate: { unknown_field: 'preserve', cache_hasher: 'h64ToString' } },
  }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1458, height: 1100 } });
  // Test assets need the real compatibility prelude, but no external UI libraries or network access.
  await page.route('https://testingcf.jsdelivr.net/**', route => route.fulfill({ status: 200, contentType: route.request().url().endsWith('.css') ? 'text/css' : 'text/javascript', body: '' }));
  const errors = []; page.on('pageerror', error => errors.push(error.stack || String(error)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0 && window.EjsTemplate);
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0));
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  const settled = () => page.waitForFunction(() => !window.jQuery('#rm_extensions_block').find('*').addBack().is(':animated'));
  await page.locator('#prompt_template_settings .inline-drawer-toggle').click(); await settled();
  const panel = page.locator('#prompt_template_settings');
  assert.equal(await panel.locator('input[type=checkbox]').count(), 18);
  for (const id of ['pt_compile_workers', 'pt_sandbox', 'pt_code_editor']) assert(await page.locator(`#${id}`).isEnabled());
  assert(await page.locator('#pt_cache_hasher').isDisabled());
  assert.equal(await page.locator('#pt_cache_hasher').inputValue(), 'h64ToString');
  await page.locator('#pt_cache_enabled').selectOption('2');
  await page.locator('#pt_cache_size_counter').fill('128');
  await page.locator('#pt_inject_loader_enabled').check();
  await page.waitForFunction(() => window.EjsTemplate.getFeatures().cache_size === 128);
  assert.equal(await page.locator('#pt_cache_size').inputValue(), '128');
  const apiResult = await page.evaluate(async () => {
    const pt = window.EjsTemplate;
    const held = window.SillyTavern.getContext().extensionSettings.EjsTemplate;
    pt.getFeatures(); pt.getFeatures(); pt.setFeatures({ debug_enabled: false });
    const sourceOptions = { delimiter: '%' };
    const compiled = await pt.compileTemplate('<%= value %>', { options: sourceOptions });
    const circularContext = {}; circularContext.self = circularContext;
    const cyclic = await pt.compileTemplate('<%= value %>', { options: { cache: true, context: circularContext } });
    if (await cyclic({ value: 'CIRCULAR_CONTEXT' }) !== 'CIRCULAR_CONTEXT') throw Error('Compiler did not accept EJS context');
    return { same: held === window.SillyTavern.getContext().extensionSettings.EjsTemplate, first: await compiled({ value: '<b>first</b>' }), second: await compiled({ value: 'second' }), sourceOptions, unknown: held.unknown_field };
  });
  assert.deepEqual(apiResult, { same: true, first: '<b>first</b>', second: 'second', sourceOptions: { delimiter: '%' }, unknown: 'preserve' });
  await page.evaluate(() => { window.__before = 0; });
  // Disabled generation must also skip GENERATE:BEFORE and its side effects.
  const generate = () => page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.eventSource.emit(ctx.event_types.GENERATION_AFTER_COMMANDS, 'normal', {}, false);
    const frozen = { role: 'assistant', content: '<% throw Error("frozen must not execute") %>', frozen: true, sourceId: 'frozen-test' };
    const data = { messages: [{ role: 'system', content: 'main' }, { role: 'user', content: 'original tail' }, frozen] };
    await ctx.eventSource.emit(ctx.event_types.CHAT_COMPLETION_SETTINGS_READY, data);
    return { messages: data.messages, before: window.__before || 0, badProbability: !!window.__zeroProbability };
  });
  await page.locator('#pt_generate_enabled').uncheck();
  const off = await generate(); assert.equal(off.before, 0); assert.equal(off.messages.length, 3);
  await page.locator('#pt_generate_enabled').check();
  const on = await generate();
  assert.equal(on.before, 1); assert.equal(on.badProbability, false);
  assert.deepEqual(on.messages.map(m => m.content), ['PREFIX', 'GEN_BEFORE main', 'REGEX', 'original tail', 'TARGET ExtensionsTest', '<% throw Error("frozen must not execute") %>']);
  assert.equal(on.messages.at(-1).sourceId, 'frozen-test');
  await page.locator('#pt_inject_loader_enabled').uncheck();
  assert.equal((await generate()).messages.length, 3);
  await page.locator('#pt_inject_loader_enabled').check();
  // API settings changes must immediately update the React controls.
  await page.evaluate(() => window.EjsTemplate.setFeatures({ depth_limit: 12, with_context_disabled: true }));
  assert.equal(await page.locator('#pt_chat_depth_counter').inputValue(), '12');
  const strict = await page.evaluate(() => window.EjsTemplate.evalTemplate('<%= value %>', { value: 'STRICT' })); assert.equal(strict, 'STRICT');
  await page.evaluate(() => window.EjsTemplate.setFeatures({ with_context_disabled: false, render_enabled: false }));
  const workers = []; page.on('worker', worker => workers.push(worker.url()));
  await page.locator('#pt_compile_workers').check();
  const workerResult = await page.evaluate(async () => {
    const pt = window.EjsTemplate;
    const values = await Promise.all(['A', 'B'].map(value => pt.evalTemplate('<%= await Promise.resolve(value) %>', { value })));
    const custom = await pt.evalTemplate('[?= value ?]', { value: 'CUSTOM' }, { openDelimiter: '[', closeDelimiter: ']', delimiter: '?' });
    const strict = await pt.evalTemplate('<%= value %>', { value: 'WORKER_STRICT' }, { strict: true });
    let error; try { await pt.evalTemplate('<% if ( %>', {}, { logging: false }); } catch (e) { error = e.name; }
    const recovered = await pt.evalTemplate('<%= value %>', { value: 'RECOVERED' });
    return { values, custom, strict, error, recovered };
  });
  assert.deepEqual(workerResult, { values: ['A', 'B'], custom: 'CUSTOM', strict: 'WORKER_STRICT', error: 'SyntaxError', recovered: 'RECOVERED' });
  assert(workers.some(url => /compiler.worker/.test(url)), 'Worker compile switch must start a real Worker');
  await page.locator('#pt_sandbox').check();
  const isolated = await page.evaluate(async () => {
    const pt = window.EjsTemplate;
    const env = { count: 0 };
    const first = await pt.evalTemplate('<% window.__isolated = "inside"; count += 1 %><%= typeof fetch %>', env);
    const second = await pt.evalTemplate('<%= typeof window.__isolated %>', {});
    let error; try { await pt.evalTemplate('<% throw Error("isolated failure") %>', {}, { logging: false }); } catch (e) { error = e.message; }
    const fn = await pt.compileTemplate('<% locals.calls++; return null; %>');
    const data = { calls: 0 }; const result = await fn(data);
    return { first, second, count: env.count, leaked: typeof window.__isolated, error: error.includes('isolated failure'), frames: document.querySelectorAll('.mt-template-sandbox').length, calls: data.calls, result };
  });
  assert.deepEqual(isolated, { first: 'undefined', second: 'undefined', count: 1, leaked: 'undefined', error: true, frames: 0, calls: 1, result: null });
  const shared = await page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    const data = { messages: [{ role: 'system', content: '<% window.__batch = 41 %>first' }, { role: 'user', content: '<%= ++window.__batch %>' }] };
    await c.eventSource.emit(c.event_types.CHAT_COMPLETION_SETTINGS_READY, data);
    return { last: data.messages.find(m => m.role === 'user').content, leaked: typeof window.__batch, frames: document.querySelectorAll('.mt-template-sandbox').length };
  });
  assert.deepEqual(shared, { last: '42', leaked: 'undefined', frames: 0 });
  await page.locator('#pt_sandbox').uncheck();
  await page.locator('#pt_code_editor').check();

  // The editor owns a cancellable draft and saves through the existing world-book persistence path.
  await page.locator('#WIDrawerIcon').click();
  await page.locator('#world_editor_select').selectOption('Templates');
  const worldEntry = page.locator('.world_entry[data-uid="0"]');
  await worldEntry.locator('.inline-drawer-icon').click();
  const originalContent = await worldEntry.locator('#world_entry_content_0').inputValue();
  await worldEntry.getByRole('button', { name: '代码编辑器', exact: true }).click();
  const editorInput = page.locator('.mt-world-code-editor .monaco-editor textarea');
  await editorInput.waitFor(); await editorInput.focus();
  await page.keyboard.press('Control+A'); await page.keyboard.insertText('CANCELLED');
  await page.locator('.mt-modal').getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await worldEntry.locator('#world_entry_content_0').inputValue(), originalContent);
  await worldEntry.getByRole('button', { name: '代码编辑器', exact: true }).click();
  await editorInput.waitFor(); await editorInput.focus();
  const edited = 'EDITOR_SAVED';
  await page.keyboard.press('Control+A'); await page.keyboard.insertText(edited);
  await page.waitForFunction(() => document.querySelector('.mt-world-code-editor .view-lines')?.textContent.includes('EDITOR_SAVED'));
  await page.locator('.mt-world-code-editor').getByLabel('自动换行', { exact: true }).check();
  await editorInput.focus();
  const [savedResponse] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/worlds/Templates') && response.request().method() === 'PUT' && response.request().postDataJSON()?.entries?.[0]?.content === edited),
    page.keyboard.press('Control+s'),
  ]);
  assert(savedResponse.ok());
  assert.equal((await fetch(`${url}/api/worlds/Templates`).then(r => r.json())).entries[0].content, edited);
  await page.waitForFunction(expected => document.getElementById('world_entry_content_0')?.value === expected, edited, { timeout: 3000 });
  assert.equal(await worldEntry.locator('#world_entry_content_0').inputValue(), edited);
  await page.waitForFunction(() => !document.querySelector('.mt-world-code-editor'));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('st_monaco_editor_settings')).wordWrap), true);
  await worldEntry.locator('#world_entry_content_0').fill(originalContent); await worldEntry.locator('#world_entry_content_0').blur();
  await page.locator('#extensions-settings-button .drawer-toggle').click(); await settled();
  await page.screenshot({ path: path.join(fixture, 'template-desktop.png'), fullPage: true });

  // Manager uses native extension classes, retains separate installation scopes and links to settings.
  await page.locator('#extensions_details').press('Enter');
  const manager = page.locator('#mt-extension-manager'); await manager.locator('[data-name="ST-Prompt-Template"]').waitFor();
  assert((await manager.locator('[data-name="ST-Prompt-Template"]').innerText()).includes('部分移植'));
  assert.equal(await manager.locator('[data-name="Unsupported"] a').count(), 0);
  await manager.getByLabel('搜索扩展').fill('Template Author'); assert.equal(await manager.locator('.extension_block').count(), 1);
  await manager.getByLabel('扩展支持筛选').selectOption('unsupported'); assert((await manager.innerText()).includes('没有匹配的扩展'));
  await manager.getByLabel('搜索扩展').fill(''); assert(await manager.locator('[data-name="Unsupported"]').isVisible());
  await manager.getByLabel('扩展支持筛选').selectOption('supported');
  await manager.locator('[data-name="JS-Slash-Runner"] button').click(); await settled();
  assert(await page.locator('#tavern_helper_panel .th-panel').isVisible());
  // Frontend runtime executes once, keeps existing frames on settings updates and releases listeners/tools.
  await page.evaluate(async () => {
    const html = '<html><body>Frontend<script>parent.__loads=(parent.__loads||0)+1;eventOn("frontend_test",()=>parent.__hits=(parent.__hits||0)+1);registerMacroLike(/FRONTEND_MACRO/g,()=>"OWNED_MACRO");SillyTavern.getContext().registerFunctionTool({name:"frontend_tool",description:"test",parameters:{},action:()=>"ok"});</script></body></html>';
    window.__frontMessage = '```html\n' + html + '\n```';
    await window.TavernHelper.createChatMessages([{ role: 'assistant', message: window.__frontMessage }]);
  });
  await page.waitForFunction(() => window.__loads === 1);
  const firstFrame = await page.locator('iframe[id^="TH-message--"]').getAttribute('id');
  await page.evaluate(async () => { const ctx = window.SillyTavern.getContext(); await ctx.eventSource.emit('frontend_test'); });
  assert.equal(await page.evaluate(() => window.__hits), 1);
  const macroResult = () => page.evaluate(async () => { const c = window.SillyTavern.getContext(); const data = { prompt: [{ role: 'user', content: 'FRONTEND_MACRO' }] }; await c.eventSource.emit(c.event_types.GENERATE_AFTER_DATA, data, false); return data.prompt[0].content; });
  assert.equal(await macroResult(), 'OWNED_MACRO');
  const rendererSwitch = page.locator('.th-row').filter({ hasText: '启用渲染器' }).getByRole('switch');
  const depthInput = page.locator('.th-depth-input');
  await depthInput.fill('1');
  assert.equal(await page.evaluate(() => window.__loads), 1);
  assert.equal(await page.locator('iframe[id^="TH-message--"]').getAttribute('id'), firstFrame);
  await rendererSwitch.press('Space');
  assert.equal(await page.locator('iframe[id^="TH-message--"]').count(), 0);
  assert(await page.locator('#chat .mes_text pre').isVisible());
  const released = await page.evaluate(async () => { const c = window.SillyTavern.getContext(); await c.eventSource.emit('frontend_test'); return { hits: window.__hits, tool: c.ToolManager.tools.some(t => t.name === 'frontend_tool') }; });
  assert.deepEqual(released, { hits: 1, tool: false });
  assert.equal(await macroResult(), 'FRONTEND_MACRO');
  await rendererSwitch.press('Enter'); await page.waitForFunction(() => window.__loads === 2);
  await page.evaluate(() => window.TavernHelper.refreshOneMessage(1)); await page.waitForFunction(() => window.__loads === 3);
  assert.equal(await macroResult(), 'OWNED_MACRO');
  await page.evaluate(() => window.SillyTavern.getContext().eventSource.emit('frontend_test'));
  assert.equal(await page.evaluate(() => window.__hits), 2, 'Repainting a message must not leave its old listener subscribed');
  await page.evaluate(() => window.TavernHelper.createChatMessages([{ role: 'user', message: 'push frontend out of depth' }]));
  assert.equal(await page.locator('iframe[id^="TH-message--"]').count(), 0);
  await depthInput.fill('0'); await page.waitForFunction(() => window.__loads === 4);
  await page.evaluate(() => window.TavernHelper.deleteChatMessages([1]));
  assert.equal(await page.locator('iframe[id^="TH-message--"]').count(), 0);
  const deleted = await page.evaluate(async () => { const c = window.SillyTavern.getContext(); await c.eventSource.emit('frontend_test'); return { hits: window.__hits, tool: c.ToolManager.tools.some(t => t.name === 'frontend_tool') }; });
  assert.deepEqual(deleted, { hits: 2, tool: false });

  await page.reload(); await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0 && window.EjsTemplate);
  const persisted = await page.evaluate(() => window.EjsTemplate.getFeatures());
  assert.equal(persisted.cache_enabled, 2); assert.equal(persisted.cache_size, 128); assert.equal(persisted.unknown_field, 'preserve'); assert.equal(persisted.depth_limit, 12);
  assert.equal(persisted.compile_workers, true); assert.equal(persisted.code_editor, true); assert.equal(persisted.sandbox, false);
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  await page.locator('#prompt_template_settings .inline-drawer-toggle').click(); await settled();
  await page.setViewportSize({ width: 390, height: 844 }); await settled();
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Template panel overflows mobile');
  await page.screenshot({ path: path.join(fixture, 'template-mobile.png'), fullPage: true });
  await page.locator('#extensions_details').click(); await manager.locator('[data-name="ST-Prompt-Template"]').waitFor();
  assert(await manager.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Manager overflows mobile');
  await page.screenshot({ path: path.join(fixture, 'manager-mobile.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await page.locator('#pt_reset').click();
  await page.locator('dialog.popup .popup-button-cancel').click();
  assert.equal(await page.locator('#pt_cache_enabled').inputValue(), '2');
  await page.locator('#pt_reset').click();
  await page.locator('dialog.popup .popup-button-ok').click();
  await page.waitForFunction(() => window.EjsTemplate.getFeatures().cache_enabled === 0);
  assert.equal(await page.locator('#pt_chat_depth_counter').inputValue(), '-1');
  assert.equal(await page.evaluate(() => window.EjsTemplate.getFeatures().unknown_field), 'preserve');
  assert(await page.locator('#pt_enabled').isVisible(), 'Reset action must not collapse the drawer');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ extensions: 'settings, compile API, Worker compilation, sandbox lifecycle, Monaco save/cancel, generation switches, injection, frozen context, manager, frontend lifecycle, persistence, mobile', fixture, errors }));
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(fixture, 'failure.png'), fullPage: true }); console.log('Extension browser state:', await page.evaluate(() => ({ content: document.getElementById('world_entry_content_0')?.value, text: document.body.innerText.slice(-700), loads: window.__loads, hits: window.__hits }))); }
  throw error;
} finally {
  try { if (browser) await browser.close(); }
  finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
  }
}
