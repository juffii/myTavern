import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard, normalizeWorldEntry } from '../../src/core/st/card.ts';
import { cleanupFixture } from './cleanup.mjs';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-extensions-'));
const stDir = path.join(fixture, 'st');
// myTavern's own extension folder; SillyTavern's is never read
const extensionsDir = path.join(fixture, 'app', 'extensions');
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'ExtensionsTest', first_mes: 'Hello.', extensions: { world: 'Templates' } }, 'ExtensionsTest.png'));
await data.savePreset('Default', { prompts: [{ identifier: 'chatHistory', marker: true }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'chatHistory', enabled: true }] }], openai_max_context: 16000, openai_max_tokens: 1000 });
const entries = [
  { comment: '@INJECT pos=0,role=system', content: '<%= "PREFIX" %>', order: 10 },
  { comment: '@INJECT target=user,index=-1,at=after,role=assistant', content: 'TARGET {{char}}', order: 20 },
  { comment: '@INJECT regex="original tail",at=before', content: 'REGEX', order: 30 },
  { comment: '@INJECT pos=0', content: '<% window.__zeroProbability = true %>BAD_PROBABILITY', useProbability: true, probability: 0 },
  { comment: '@INJECT pos=0', content: '@@if false\nBAD_CONDITION' },
  // counts real generations: prompt previews (dry runs) evaluate it in the background too
  { comment: '[GENERATE:BEFORE]', content: '<% if (!isDryRun) window.__before = (window.__before || 0) + 1 %>GEN_BEFORE ' },
];
await data.saveWorld('Templates', { entries: Object.fromEntries(entries.map((entry, uid) => [uid, normalizeWorldEntry({ uid, constant: true, disable: true, ...entry }, uid)])) });
for (const [folder, manifest] of Object.entries({
  'ST-Prompt-Template': { display_name: 'Prompt Template', version: '1.17.8.1', author: 'Template Author', homePage: 'https://github.com/zonde306/ST-Prompt-Template' },
  'JS-Slash-Runner': { display_name: 'Tavern Helper', version: '4.0', author: 'Helper Author' },
  'Unsupported': { display_name: 'Unsupported Extension', author: 'Other Author', homePage: 'javascript:alert(1)' },
})) {
  const dir = path.join(extensionsDir, folder); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
}
const stOnly = path.join(stDir, 'extensions', 'StOnly'); fs.mkdirSync(stOnly, { recursive: true });
fs.writeFileSync(path.join(stOnly, 'manifest.json'), JSON.stringify({ display_name: 'SillyTavern Only', js: 'index.js' }));
fs.writeFileSync(path.join(stOnly, 'index.js'), 'window.__stOnlyRan = true;');
// Third-party extensions written for SillyTavern: ST-style relative imports, templates, styles, locale, interceptor, hook.
const thirdParty = {
  ModernExt: {
    'manifest.json': JSON.stringify({ display_name: 'Modern Extension', loading_order: 5, js: 'index.js', css: 'style.css', author: 'Modern Author', generate_interceptor: 'modernInterceptor', hooks: { activate: 'onActivate' }, i18n: { en: 'i18n/strings.json', 'zh-cn': 'i18n/strings.json' } }),
    'i18n/strings.json': JSON.stringify({ 'Hello ${0}': 'Hi ${0} (translated)' }),
    'settings.html': '<div id="modern_settings" class="inline-drawer"><b>{{title}}</b></div>',
    'style.css': '#modern_settings { color: rgb(1, 2, 3); }',
    'index.js': String.raw`
      import { eventSource, event_types, saveSettingsDebounced, chat, this_chid, name2, CLIENT_VERSION, sendSystemMessage } from '../../../../script.js';
      import { extension_settings, getContext, renderExtensionTemplateAsync, extensionNames } from '../../../extensions.js';
      import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';
      import { debounce, uuidv4, isTrueBoolean } from '../../../utils.js';
      import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
      import { SlashCommand } from '../../../slash-commands/SlashCommand.js';
      import { power_user } from '../../../power-user.js';
      import { getRegexedString, regex_placement } from '../../regex/engine.js';
      import { t } from '../../../i18n.js';
      import { lodash } from '../../../../lib.js';
      $('#extensions_settings2').append(await renderExtensionTemplateAsync('third-party/ModernExt', 'settings', { title: 'Modern settings' }));
      extension_settings.modernExt ??= { count: 0 };
      extension_settings.modernExt.count++;
      saveSettingsDebounced();
      const read = () => ({ length: chat.length, chid: this_chid, name2 });
      window.__modern = { initial: read(), read, version: CLIENT_VERSION, names: [...extensionNames], same: getContext() === SillyTavern.getContext(),
        types: [typeof callGenericPopup, POPUP_TYPE.TEXT, typeof debounce, uuidv4().length, isTrueBoolean('on'), typeof power_user, typeof getRegexedString, regex_placement.AI_OUTPUT, typeof lodash.debounce, typeof sendSystemMessage],
        hello: t(['Hello ', ''], 'World') };
      eventSource.on(event_types.CHAT_CHANGED, () => { window.__modern.changed = read(); });
      SlashCommandParser.addCommandObject(SlashCommand.fromProps({ name: 'modern-ping', callback: (_args, value) => 'pong ' + value, returns: 'pong' }));
      globalThis.modernInterceptor = async (coreChat, contextSize, abort, type) => {
        window.__modern.intercepted = { type, contextSize, last: coreChat.at(-1)?.mes };
        coreChat.push({ name: 'Note', is_user: false, is_system: false, mes: 'INTERCEPTED_NOTE', extra: {} });
      };
      export function onActivate() { window.__modern.activated = true; }
    `,
  },
  BrokenExt: { 'manifest.json': JSON.stringify({ display_name: 'Broken Extension', js: 'index.js' }), 'index.js': 'window.__brokenRan = true; throw new Error("boom at load");' },
  NeedsMissing: { 'manifest.json': JSON.stringify({ display_name: 'Needs Missing', js: 'index.js', dependencies: ['third-party/Nowhere'] }), 'index.js': 'window.__needsMissingRan = true;' },
  OffExt: { 'manifest.json': JSON.stringify({ display_name: 'Off Extension', js: 'index.js' }), 'index.js': 'window.__offRan = true;' },
};
for (const [folder, files] of Object.entries(thirdParty)) for (const [file, content] of Object.entries(files)) {
  const target = path.join(extensionsDir, folder, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content);
}
// A Git repository served over plain HTTP, to install, update and delete from the manager.
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe' }).toString().trim();
const gitWork = path.join(fixture, 'git-work'), gitServed = path.join(fixture, 'git');
const publish = (version, script) => {
  fs.mkdirSync(gitWork, { recursive: true });
  fs.writeFileSync(path.join(gitWork, 'manifest.json'), JSON.stringify({ display_name: 'Git Extension', version, js: 'index.js', author: 'Git Author' }));
  fs.writeFileSync(path.join(gitWork, 'index.js'), script);
  if (!fs.existsSync(path.join(gitWork, '.git'))) git(gitWork, 'init');
  git(gitWork, 'add', '-A'); git(gitWork, 'commit', '-m', version);
  const bare = path.join(gitServed, 'GitExt.git');
  if (fs.existsSync(bare)) git(gitWork, 'push', bare, 'main'); else git(fixture, 'clone', '--bare', gitWork, bare);
  git(bare, 'update-server-info');
  return git(gitWork, 'rev-parse', '--short', 'HEAD');
};
const firstCommit = publish('1.0.0', 'window.__gitExtRuns = (window.__gitExtRuns || 0) + 1;');
const gitServer = http.createServer((req, res) => fs.readFile(path.join(gitServed, decodeURIComponent(new URL(req.url, 'http://x').pathname)), (err, body) => { res.writeHead(err ? 404 : 200); res.end(err ? '' : body); }));
await new Promise(resolve => gitServer.listen(0, '127.0.0.1', resolve));
const gitBase = `http://127.0.0.1:${gitServer.address().port}`;
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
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
    activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default', extensionSettings: { variables: { global: {} }, disabledExtensions: ['third-party/OffExt'], EjsTemplate: { unknown_field: 'preserve', cache_hasher: 'h64ToString' } },
  }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1458, height: 1100 }, locale: 'en-US' });
  // Test assets need the real compatibility prelude, but no external UI libraries or network access.
  await page.route('https://testingcf.jsdelivr.net/**', route => route.fulfill({ status: 200, contentType: route.request().url().endsWith('.css') ? 'text/css' : 'text/javascript', body: '' }));
  const errors = []; page.on('pageerror', error => errors.push(error.stack || String(error)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0 && window.EjsTemplate);
  // Third-party extensions load before the app is ready, through myTavern's stand-ins for ST's modules.
  await page.waitForFunction(() => window.__modern?.activated);
  assert.equal(await page.evaluate(() => window.__stOnlyRan), undefined, 'Extensions installed in SillyTavern are not loaded');
  const modern = await page.evaluate(() => { const { read, ...rest } = window.__modern; return { ...rest, initial: { ...rest.initial, chid: String(rest.initial.chid) } }; });
  assert.deepEqual(modern.initial, { length: 0, chid: 'undefined', name2: '' });
  assert.match(modern.version, /^SillyTavern:\d+\.\d+\.\d+:myTavern$/);
  assert(modern.names.includes('third-party/JS-Slash-Runner') && modern.names.includes('third-party/ModernExt') && modern.names.includes('third-party/OffExt'), modern.names.join());
  assert.equal(modern.same, true);
  assert.deepEqual(modern.types, ['function', 1, 'function', 36, true, 'object', 'function', 2, 'function', 'function']);
  assert.equal(modern.hello, 'Hi World (translated)');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('modern_settings')).color), 'rgb(1, 2, 3)');
  assert.equal(await page.locator('#extensions_settings2 #modern_settings b').textContent(), 'Modern settings');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().extensionSettings.modernExt.count), 1);
  const slash = text => page.evaluate(async command => (await window.SillyTavern.getContext().executeSlashCommandsWithOptions(command)).pipe, text);
  assert.equal(await slash('/modern-ping hi'), 'pong hi');
  assert.deepEqual(await page.evaluate(() => ({ broken: window.__brokenRan, needs: window.__needsMissingRan, off: window.__offRan })), { broken: true, needs: undefined, off: undefined });
  assert.equal(await slash('/extension-state OffExt'), 'false');
  assert.equal(await slash('/extension-exists ST-Prompt-Template'), 'true');
  assert.equal(await slash('/extension-exists memory'), 'false');
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0));
  // Live bindings: what the extension imported follows the chat that was opened.
  await page.waitForFunction(() => window.__modern.changed?.name2 === 'ExtensionsTest');
  assert.deepEqual(await page.evaluate(() => window.__modern.read()), { length: 1, chid: 0, name2: 'ExtensionsTest' });
  // generate_interceptor edits this prompt's copy of the chat only.
  const [streamRequest] = await Promise.all([
    page.waitForRequest(request => request.url().endsWith('/api/llm/stream')),
    page.evaluate(() => window.SillyTavern.getContext().generate('normal')),
  ]);
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chat.length), 2);
  assert.equal((await page.evaluate(() => window.__modern.intercepted)).type, 'normal');
  assert(streamRequest.postDataJSON().request.messages.some(m => m.content === 'INTERCEPTED_NOTE'), 'Interceptor note must reach the prompt');
  assert(!(await page.evaluate(() => window.SillyTavern.getContext().chat.some(m => m.mes === 'INTERCEPTED_NOTE'))), 'Interceptor must not change the saved chat');
  await page.evaluate(() => window.SillyTavern.getContext().deleteLastMessage());
  // ST semantics extensions such as RUBY rely on: the chat book's name, entry fields set from STscript, raw generation.
  const lore = await page.evaluate(async () => {
    const c = window.SillyTavern.getContext(), run = async text => (await c.executeSlashCommandsWithOptions(text)).pipe;
    const none = await run('/getchatbook create=false');
    const book = await run('/getchatbook create=true name="Ruby Book"');
    const again = await run('/getchatbook name="Other Book"');
    const uid = await run('/createentry file="Ruby Book" key=out ""');
    for (const [field, value] of [['disable', '1'], ['constant', 'on'], ['preventRecursion', 'true'], ['excludeRecursion', '0'], ['position', '4'], ['depth', '0'], ['keysecondary', 'a, b'], ['role', '1'], ['notAField', '1']]) await run(`/setentryfield file="Ruby Book" uid=${uid} field=${field} ${value}`);
    await run('/setvar key=analysis "line one"'); await run(`/getvar analysis | /setentryfield file="Ruby Book" uid=${uid} field=content`);
    const e = (await c.loadWorldInfo('Ruby Book')).entries[uid];
    return { none, book, again, listed: c.getWorldInfoNames().includes('Ruby Book'), entry: { comment: e.comment, disable: e.disable, constant: e.constant, preventRecursion: e.preventRecursion, excludeRecursion: e.excludeRecursion, position: e.position, depth: e.depth, keysecondary: e.keysecondary, role: e.role, content: e.content, notAField: e.notAField } };
  });
  assert.deepEqual(lore, { none: '', book: 'Ruby Book', again: 'Ruby Book', listed: true, entry: { comment: 'out', disable: true, constant: true, preventRecursion: true, excludeRecursion: false, position: 4, depth: 0, keysecondary: ['a', 'b'], role: 1, content: 'line one', notAField: undefined } });
  const [rawRequest, raw] = await Promise.all([
    page.waitForRequest(request => request.url().endsWith('/api/llm/stream')),
    page.evaluate(async () => {
      const c = window.SillyTavern.getContext(), seen = { commands: 0 }, marker = { role: 'user', content: 'RAW {{char}}' };
      const onCommands = () => { seen.commands++; };
      const onReady = data => { seen.sameObjects = data.messages.includes(marker); if (seen.sameObjects) data.temperature = 0.42; };
      c.eventSource.on(c.eventTypes.GENERATION_AFTER_COMMANDS, onCommands); c.eventSource.on(c.eventTypes.CHAT_COMPLETION_SETTINGS_READY, onReady);
      try { seen.text = await c.generateRaw({ prompt: [marker], systemPrompt: 'RAW SYSTEM', responseLength: 77 }); }
      finally { c.eventSource.removeListener(c.eventTypes.GENERATION_AFTER_COMMANDS, onCommands); c.eventSource.removeListener(c.eventTypes.CHAT_COMPLETION_SETTINGS_READY, onReady); }
      return { ...seen, substituted: marker.content };
    }),
  ]);
  assert.deepEqual({ ...raw, text: raw.text.startsWith('（模拟回复）') }, { commands: 0, sameObjects: true, text: true, substituted: 'RAW ExtensionsTest' });
  const rawBody = rawRequest.postDataJSON().request;
  assert.deepEqual({ messages: rawBody.messages.map(m => [m.role, m.content]), temperature: rawBody.temperature, max_tokens: rawBody.max_tokens }, { messages: [['system', 'RAW SYSTEM'], ['user', 'RAW ExtensionsTest']], temperature: 0.42, max_tokens: 77 });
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
  await worldEntry.getByRole('button', { name: 'Code editor', exact: true }).click();
  const editorInput = page.locator('.mt-world-code-editor .monaco-editor textarea');
  await editorInput.waitFor(); await editorInput.focus();
  await page.keyboard.press('Control+A'); await page.keyboard.insertText('CANCELLED');
  await page.locator('.mt-modal').getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await worldEntry.locator('#world_entry_content_0').inputValue(), originalContent);
  await worldEntry.getByRole('button', { name: 'Code editor', exact: true }).click();
  await editorInput.waitFor(); await editorInput.focus();
  const edited = 'EDITOR_SAVED';
  await page.keyboard.press('Control+A'); await page.keyboard.insertText(edited);
  await page.waitForFunction(() => document.querySelector('.mt-world-code-editor .view-lines')?.textContent.includes('EDITOR_SAVED'));
  await page.locator('.mt-world-code-editor').getByLabel('Word wrap', { exact: true }).check();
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
  // Both in-chat fields and lifecycle stay in the entry header, and persist independently.
  const storedEntry = () => fetch(`${url}/api/worlds/Templates`).then(r => r.json()).then(book => book.entries[0]);
  const waitStored = async test => { for (let i = 0; i < 50 && !test(await storedEntry()); i++) await page.waitForTimeout(100); assert(test(await storedEntry()), JSON.stringify(await storedEntry())); };
  const originalPosition = (await storedEntry()).position;
  const position = worldEntry.getByLabel('Position');
  const lifetime = worldEntry.getByLabel('Lifespan');
  const depth = worldEntry.getByLabel('Insertion depth');
  const role = worldEntry.getByLabel('Insertion role');
  assert.equal(await position.locator('option[value="4"]').textContent(), 'Chat history @D');
  assert.deepEqual(await role.locator('option').allTextContents(), ['System ⚙️', 'User 👤', 'AI 🤖']);
  assert.equal(await lifetime.isVisible(), false);
  assert.equal(await depth.isVisible(), false);
  await position.selectOption('4');
  assert.equal(await lifetime.isVisible(), true);
  assert.equal(await depth.isVisible(), true);
  assert.equal(await lifetime.inputValue(), 'turn');
  await lifetime.selectOption('persistent');
  await depth.fill('2');
  await waitStored(e => e.mytavern?.lifecycle === 'persistent' && e.position === 4 && e.depth === 2);
  const positionBox = await position.boundingBox(), lifetimeBox = await lifetime.boundingBox();
  assert(Math.abs(positionBox.y - lifetimeBox.y) < 2, 'Lifecycle and position should share a row');
  const titleBox = await worldEntry.locator('[name="comment"]').boundingBox();
  assert(Math.abs(titleBox.y - positionBox.y) < 2, 'Title and position should share a desktop row');
  assert(titleBox.width >= 80, 'Desktop title should retain space for entry names');
  assert(await worldEntry.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Single-row entry overflows desktop');
  await page.screenshot({ path: path.join(fixture, 'world-lifecycle-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 832, height: 900 }); await settled();
  const narrowTitleBox = await worldEntry.locator('[name="comment"]').boundingBox(), narrowPositionBox = await position.boundingBox();
  assert(Math.abs(narrowTitleBox.y - narrowPositionBox.y) < 2, 'Title and position should share a row at 832px');
  assert(await worldEntry.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Single-row entry overflows at 832px');
  await position.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(fixture, 'world-lifecycle-narrow.png'), fullPage: true });
  await page.setViewportSize({ width: 1458, height: 1100 }); await settled();
  await position.selectOption(String(originalPosition));
  assert.equal(await lifetime.isVisible(), false);
  await position.selectOption('4');
  assert.equal(await lifetime.inputValue(), 'persistent');
  assert.equal(await depth.inputValue(), '2');
  const strategy = worldEntry.locator('select.mt-wi-col-status');
  await strategy.selectOption('normal');
  assert.equal(await position.isVisible(), false);
  assert.equal(await depth.isVisible(), false);
  // a triggered (green) entry goes in after the latest user message, with its own identity and lifecycle
  assert.equal(await role.isVisible(), true);
  assert.equal(await role.isEnabled(), true);
  assert.equal(await lifetime.isVisible(), true);
  assert.equal(await lifetime.isEnabled(), true);
  assert.equal(await lifetime.inputValue(), 'persistent');
  await lifetime.selectOption('turn');
  await waitStored(e => !e.constant && !e.mytavern?.lifecycle && e.position === 4 && e.depth === 2);
  await lifetime.selectOption('persistent');
  await waitStored(e => !e.constant && e.mytavern?.lifecycle === 'persistent');
  await page.setViewportSize({ width: 390, height: 844 }); await settled();
  assert.equal(await position.isVisible(), false);
  assert.equal(await lifetime.isVisible(), true);
  assert(await worldEntry.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Green entry overflows mobile');
  await lifetime.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(fixture, 'world-green-mobile.png'), fullPage: true });
  await strategy.selectOption('constant');
  assert.equal(await position.isVisible(), true);
  assert.equal(await role.isVisible(), true);
  assert.equal(await lifetime.inputValue(), 'persistent');
  assert(await worldEntry.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'In-chat entry overflows mobile');
  await role.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(fixture, 'world-lifecycle-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1458, height: 1100 }); await settled();
  await lifetime.selectOption('turn');
  await waitStored(e => !e.mytavern?.lifecycle && e.depth === 2);
  await position.selectOption(String(originalPosition));
  await waitStored(e => !e.mytavern?.lifecycle && e.position === originalPosition);
  await page.locator('#extensions-settings-button .drawer-toggle').click(); await settled();
  await page.screenshot({ path: path.join(fixture, 'template-desktop.png'), fullPage: true });

  // Manager uses native extension classes, retains separate installation scopes and links to settings.
  await page.locator('#extensions_details').press('Enter');
  const manager = page.locator('#mt-extension-manager'); await manager.locator('[data-group="builtin"] [data-name="ST-Prompt-Template"]').waitFor();
  const templateRow = await manager.locator('[data-group="builtin"] [data-name="ST-Prompt-Template"]').innerText();
  assert(templateRow.includes('Enabled') && templateRow.includes('The installed "Prompt Template" won\'t load'), templateRow);
  assert.equal(await manager.locator('[data-name="Unsupported"] a').count(), 0);
  assert.equal(await manager.locator('[data-name="StOnly"]').count(), 0, 'Extensions installed in SillyTavern are not listed');
  const status = async name => (await manager.locator(`[data-group="third-party"] [data-name="${name}"] .mt-ext-status`).innerText()).trim();
  const source = name => manager.locator(`[data-group="third-party"] [data-name="${name}"] .mt-ext-source`);
  // An installed copy of a ported extension stays on disk, can be deleted, but never loads.
  assert.equal(await status('ST-Prompt-Template'), 'Replaced by the built-in "Prompt Template", not loaded');
  assert.equal(await manager.locator('[data-group="third-party"] [data-name="ST-Prompt-Template"]').getByLabel('Enable Prompt Template', { exact: true }).count(), 0);
  assert.match(await source('ModernExt').innerText(), /ModernExt · Not a Git install, cannot update/);
  assert.equal(await status('ModernExt'), 'Loaded');
  assert.equal(await status('BrokenExt'), 'Failed to load: boom at load');
  assert.equal(await status('NeedsMissing'), 'Not loaded: Required extensions are unavailable or disabled: third-party/Nowhere');
  assert.equal(await status('OffExt'), 'Disabled');
  await manager.getByLabel('Search extensions').fill('Modern Author'); assert.equal(await manager.locator('.extension_block').count(), 1);
  await manager.getByLabel('Extension filter').selectOption('builtin'); assert((await manager.innerText()).includes('No matching extensions'));
  await manager.getByLabel('Search extensions').fill(''); await manager.getByLabel('Extension filter').selectOption('problem');
  assert.deepEqual(await manager.locator('.extension_block').evaluateAll(rows => rows.map(r => r.dataset.name)), ['BrokenExt', 'NeedsMissing']);
  await manager.getByLabel('Extension filter').selectOption('all'); assert(await manager.locator('[data-name="Unsupported"]').isVisible());
  // Switching an extension on only takes effect after a reload, which closing the manager performs.
  await manager.getByLabel('Enable Off Extension').check();
  assert.equal(await status('OffExt'), 'Takes effect after reloading');
  await manager.getByLabel('Enable Off Extension').uncheck();
  assert.equal(await status('OffExt'), 'Disabled');
  assert.equal(await page.locator('.mt-modal-footer').count(), 0);
  // Git: install loads the extension right away; check for updates, update, delete (as ST's manager).
  await manager.getByRole('button', { name: 'Install extension' }).click();
  await manager.getByLabel('The extension\'s Git URL').fill(`${gitBase}/GitExt.git`);
  await manager.locator('#mt-extension-install button[type=submit]').click();
  await page.waitForFunction(() => window.__gitExtRuns === 1);
  assert.equal(await status('GitExt'), 'Loaded');
  assert.equal(await manager.locator('#mt-extension-install').count(), 0);
  await page.waitForFunction(commit => document.querySelector('[data-name="GitExt"] .mt-ext-source')?.textContent === `GitExt · main @ ${commit}`, firstCommit);
  await manager.getByRole('button', { name: 'Install extension' }).click();
  await manager.getByLabel('The extension\'s Git URL').fill(`${gitBase}/GitExt.git`);
  await manager.locator('#mt-extension-install button[type=submit]').click();
  await page.locator('.toast-error').filter({ hasText: 'An extension folder with this name exists: GitExt' }).waitFor();
  await manager.getByRole('button', { name: 'Cancel' }).click();
  const secondCommit = publish('1.1.0', 'window.__gitExtRuns = 100;');
  await manager.getByRole('button', { name: 'Check for updates' }).click();
  await page.waitForFunction(() => document.querySelector('[data-name="GitExt"] .mt-ext-source')?.textContent.endsWith('1 new commits'));
  await manager.getByLabel('Update Git Extension').click();
  await page.waitForFunction(commit => document.querySelector('[data-name="GitExt"] .mt-ext-status')?.textContent === `Updated to ${commit}; takes effect after reloading`, secondCommit);
  assert.equal((await manager.locator('[data-name="GitExt"] .extension_version').innerText()), 'v1.1.0');
  assert.equal(await page.evaluate(() => window.__gitExtRuns), 1, 'Updated code runs after a reload');
  assert((await page.locator('.mt-modal-footer').innerText()).includes('The page reloads when closed'));
  await manager.getByLabel('Delete Git Extension').click();
  await page.locator('dialog.popup .popup-button-ok').click();
  await manager.locator('[data-name="GitExt"]').waitFor({ state: 'detached' });
  assert(!fs.existsSync(path.join(extensionsDir, 'GitExt')), 'Deleting removes the folder');
  await manager.locator('[data-group="builtin"] [data-name="JS-Slash-Runner"] button').click(); await settled();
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
  const rendererSwitch = page.locator('.th-row').filter({ hasText: 'Enable renderer' }).getByRole('switch');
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
  await page.locator('#extensions_details').click(); await manager.locator('[data-group="builtin"] [data-name="ST-Prompt-Template"]').waitFor();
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
  console.log(JSON.stringify({ extensions: 'settings, compile API, Worker compilation, sandbox lifecycle, Monaco save/cancel, generation switches, injection, frozen context, manager, git install/update/delete, frontend lifecycle, persistence, mobile', fixture, errors }));
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(fixture, 'failure.png'), fullPage: true }); console.log('Extension browser state:', await page.evaluate(() => ({ content: document.getElementById('world_entry_content_0')?.value, text: document.body.innerText.slice(-700), loads: window.__loads, hits: window.__hits }))); }
  throw error;
} finally {
  gitServer.close();
  try { if (browser) await browser.close(); }
  finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
  }
}
