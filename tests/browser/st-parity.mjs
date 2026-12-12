/**
 * The ST exports real extensions import that used to be stubs (st-parity.ts, macro-registry.ts,
 * itemized-prompts.ts, account-storage.ts, the PromptManager singleton): each behaves as ST's own code.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-parity');
// a second lorebook to move entries into
fs.writeFileSync(path.join(stDir, 'worlds', 'OtherWorld.json'), JSON.stringify({ entries: { 0: { uid: 0, key: ['x'], content: 'OTHER', displayIndex: 3 } } }));
fs.rmSync(path.join(appDir, 'default-user', 'settings.json'), { force: true });

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
child.stderr.on('data', d => process.stderr.write('[server] ' + d));
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 60000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', presetName: 'Default' }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });

  const r = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const script = await import('/script.js');
    const macroSystem = await import('/scripts/macros/macro-system.js');
    const wi = await import('/scripts/world-info.js');
    const regex = await import('/scripts/extensions/regex/engine.js');
    const openai = await import('/scripts/openai.js');
    const instruct = await import('/scripts/instruct-mode.js');
    const textgen = await import('/scripts/textgen-settings.js');
    const pm = await import('/scripts/PromptManager.js');
    const acc = await import('/scripts/util/AccountStorage.js');
    const sse = await import('/scripts/sse-stream.js');
    const bookmarks = await import('/scripts/bookmarks.js');
    const breakCtl = await import('/scripts/slash-commands/SlashCommandBreakController.js');
    const namedArg = await import('/scripts/slash-commands/SlashCommandNamedArgumentAssignment.js');
    const itemizedModule = await import('/scripts/itemized-prompts.js');
    const local = await import('/scripts/f-localStorage.js');
    const out = {};

    // macros: ST's registry, its option checks, arguments and pre-processors
    const { macros, MacroCategory, MacroValueType } = macroSystem;
    out.registered = !!macros.registry.registerMacro('paritySum', {
      category: MacroCategory.UTILITY, returnType: MacroValueType.INTEGER,
      unnamedArgs: [{ name: 'a', type: 'integer' }, { name: 'b', type: 'integer', optional: true, defaultValue: '0' }],
      handler: ({ unnamedArgs, env }) => Number(unnamedArgs[0]) + Number(unnamedArgs[1] ?? 0) + (env.names.char ? 0 : 1000),
    });
    out.badName = macros.registry.registerMacro('9bad', { handler: () => '' });
    macros.registry.registerMacroAlias('paritySum', 'paritySumAlias');
    macros.engine.addPreProcessor(text => text.replace(/{{sum\.dot}}/g, '{{paritySum::2::3}}'), { priority: 45, source: 'test' });
    out.macroValues = ctx.substituteParams('{{paritySum::40::2}} {{paritySumAlias::1}} {{sum.dot}} {{char}}');
    out.hasCore = macros.registry.hasMacro('user');
    out.ctxMacros = ctx.macros === macros;
    macros.registry.unregisterMacro('paritySum');
    out.afterUnregister = ctx.substituteParams('{{paritySum::1::2}}');

    // world info: checkWorldInfo scans the chat it is given
    const hit = await wi.checkWorldInfo(['User: tell me about the dragon'], 8000, true);
    const miss = await wi.checkWorldInfo(['User: nothing here'], 8000, true);
    out.wiHit = [...hit.allActivatedEntries].map(e => e.uid).sort();
    out.wiMiss = [...miss.allActivatedEntries].map(e => e.uid).sort();
    out.wiShape = Object.keys(hit).sort();
    const prompt = await ctx.getWorldInfoPrompt(['User: the dragon'], 8000, true);
    out.wiPrompt = prompt.worldInfoBefore === 'GREEN_SNAPSHOT' && prompt.worldInfoString === 'GREEN_SNAPSHOT';
    out.wiDepth = hit.WIDepthEntries;
    out.moved = await wi.moveWorldInfoEntry('TestWorld', 'OtherWorld', 1, { deleteOriginal: false });
    const other = await ctx.loadWorldInfo('OtherWorld');
    out.movedEntry = Object.values(other.entries).map(e => [e.uid, e.content, e.displayIndex]);

    // regex by script type (ST getScriptsByType)
    out.regexTypes = [regex.getScriptsByType(0).length, regex.getScriptsByType(1).length, regex.getScriptsByType(2).length, regex.getScriptsByType(-1).length];

    // example parsing and instruct formatting
    out.examples = openai.parseExampleIntoIndividual('<START>\nUser: hi\nRefactorTest: hello\nthere');
    out.instructPrompt = instruct.formatInstructModePrompt('RefactorTest', false, '', 'User', 'RefactorTest', false, false);
    out.textgen = [textgen.textgen_types.OOBA, textgen.textgenerationwebui_settings.type, textgen.isJsonSchemaSupported()];

    // the prompt manager's collection holds the preset's prompts
    const collection = openai.promptManager.getPromptCollection('normal');
    out.collection = collection.collection.map(p => p.identifier);
    out.collectionClass = collection instanceof pm.PromptCollection;
    out.promptById = openai.promptManager.getPromptById('main')?.identifier;
    out.collectionMain = collection.get('main') instanceof pm.Prompt;

    // account storage, saved with the settings
    acc.accountStorage.setItem('ParityKey', 42);
    out.accountValue = acc.accountStorage.getItem('ParityKey');

    // small ones
    out.bias = script.extractMessageBias('Hi {{bias "smile"}} there {{bias "wave"}}');
    out.raw = script.createRawPrompt('hello {{char}}', 'openai', false, false, 'sys', 'pre');
    out.slide = script.getSlideToggleOptions();
    out.converter = typeof script.reloadMarkdownProcessor().makeHtml;
    out.sse = typeof sse.default === 'function' && sse.getEventSourceStream() instanceof sse.default;
    const bc = new breakCtl.SlashCommandBreakController();
    bc.break();
    out.breakCtl = bc.isBreak;
    const arg = new namedArg.SlashCommandNamedArgumentAssignment();
    arg.name = 'item';
    out.namedArg = arg.name;
    local.SaveLocal('parity_local', 'true');
    out.localBool = local.LoadLocalBool('parity_local');
    out.isChatSaving = typeof script.isChatSaving;

    // processCommands runs a slash command typed in the chat input
    const before = ctx.chat.length;
    out.processed = await script.processCommands('/sys parity system note');
    out.sysAdded = ctx.chat.length === before + 1 && ctx.chat.at(-1).mes === 'parity system note';
    out.notCommand = await script.processCommands('plain text');

    // setExternalAbortController: the stop button aborts the extension's own request
    const controller = new AbortController();
    script.setExternalAbortController(controller);
    ctx.stopGeneration();
    out.externalAborted = controller.signal.aborted;

    // a generation records its itemized prompt under the reply's index
    await ctx.generate('normal');
    out.itemized = script.itemizedPrompts.map(p => p.mesId);
    const set = script.findItemizedPromptSet(script.itemizedPrompts, ctx.chat.length - 1);
    out.itemizedFound = set !== undefined;
    const params = set === undefined ? {} : await script.itemizedParams(script.itemizedPrompts, set, ctx.chat.length - 1);
    out.itemizedParams = [params.this_main_api, typeof params.finalPromptTokens, params.oaiMainTokens > 0, Array.isArray(script.itemizedPrompts[set]?.rawPrompt)];
    out.itemizedSameModule = itemizedModule.itemizedPrompts === script.itemizedPrompts;

    // createBranch: "<chat> - Branch #1", linked back, recorded on the message
    const chatName = ctx.getCurrentChatId();
    const branch = await bookmarks.createBranch(ctx.chat.length - 1);
    out.branch = [branch === `${chatName} - Branch #1`, ctx.chat.at(-1).extra.branches];
    return out;
  });

  // an extension's own top bar drawer, bound to doNavbarIconClick as st-memory-enhancement does
  await page.evaluate(async () => {
    const { doNavbarIconClick } = await import('/script.js');
    window.jQuery('#top-settings-holder').append(`<div id="parity_drawer" class="drawer"><div class="drawer-toggle"><div class="drawer-icon fa-solid fa-table closedIcon"></div></div><div class="drawer-content closedDrawer">Parity</div></div>`);
    window.jQuery('#parity_drawer .drawer-toggle').on('click', doNavbarIconClick);
  });
  const drawerOpen = () => page.evaluate(() => document.querySelector('#parity_drawer .drawer-content').classList.contains('openDrawer'));
  await page.click('#parity_drawer .drawer-toggle');
  r.drawerAfterOne = await drawerOpen();
  await page.click('#parity_drawer .drawer-toggle');
  r.drawerAfterTwo = await drawerOpen();
  assert.equal(r.drawerAfterOne, true, 'one click opens the drawer once (not toggled twice)');
  assert.equal(r.drawerAfterTwo, false);
  if (process.env.PARITY_DEBUG) console.log(JSON.stringify(r, null, 1));
  assert.deepEqual(errors, []);
  assert.equal(r.registered, true);
  assert.equal(r.badName, null, 'an invalid macro name is refused, as in ST');
  assert.equal(r.macroValues, '42 1 5 RefactorTest', 'registered macros, aliases, optional args and pre-processors run in substitution');
  assert.equal(r.hasCore, true);
  assert.equal(r.ctxMacros, true, 'getContext().macros is the macro-system object');
  assert.equal(r.afterUnregister, '{{paritySum::1::2}}');
  assert.deepEqual(r.wiHit, [0, 1], 'the keyword entry activates for the chat passed in');
  assert.deepEqual(r.wiMiss, [0], 'only the constant entry when the keyword is absent');
  assert.deepEqual(r.wiShape, ['ANAfterEntries', 'ANBeforeEntries', 'EMEntries', 'WIDepthEntries', 'allActivatedEntries', 'outletEntries', 'worldInfoAfter', 'worldInfoBefore']);
  assert.equal(r.wiPrompt, true, 'the keyword entry lands at its own position (before), as ST returns it');
  assert.deepEqual(r.wiDepth, [{ depth: 4, entries: ['BLUE_BEFORE'], role: 0 }], 'the constant @depth entry, in ST\'s depth group shape');
  assert.equal(r.moved, true);
  assert.deepEqual(r.movedEntry, [[0, 'OTHER', 3], [1, 'GREEN_SNAPSHOT', 4]], 'copied to the end of the target book with a free uid');
  assert.deepEqual(r.regexTypes, [0, 0, 0, 0]);
  assert.deepEqual(r.examples, [{ role: 'system', content: 'hi', name: 'example_user' }, { role: 'system', content: 'hello\nthere', name: 'example_assistant' }]);
  assert.equal(r.instructPrompt, '\n### Response:\n');
  assert.deepEqual(r.textgen, ['ooba', 'ooba', false]);
  assert.deepEqual(r.collection, ['main', 'charDescription', 'chatHistory', 'tail'], "the preset's enabled prompts in order");
  assert.equal(r.collectionClass, true);
  assert.equal(r.collectionMain, true);
  assert.equal(r.promptById, 'main');
  assert.equal(r.accountValue, '42');
  assert.equal(r.bias, ' smile wave');
  assert.deepEqual(r.raw, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hello RefactorTest' }, { role: 'assistant', content: 'pre' }]);
  assert.deepEqual(r.slide, { miliseconds: 187.5, transitionFunction: 'ease-in-out' });
  assert.equal(r.converter, 'function');
  assert.equal(r.sse, true);
  assert.equal(r.breakCtl, true);
  assert.equal(r.namedArg, 'item');
  assert.equal(r.localBool, true);
  assert.equal(r.isChatSaving, 'boolean');
  assert.equal(r.processed, true);
  assert.equal(r.sysAdded, true);
  assert.equal(r.notCommand, false);
  assert.equal(r.externalAborted, true);
  assert.equal(r.itemizedFound, true, `itemized prompts: ${JSON.stringify(r.itemized)}`);
  assert.deepEqual(r.itemizedParams, ['openai', 'number', true, true]);
  assert.equal(r.itemizedSameModule, true);
  assert.equal(r.branch[0], true);
  assert.equal(r.branch[1].length, 1);

  // account storage reaches settings.json, as ST keeps it there
  let saved;
  for (let i = 0; i < 40 && saved?.accountStorage?.ParityKey !== '42'; i++) {
    await new Promise(res => setTimeout(res, 250));
    saved = JSON.parse(fs.readFileSync(path.join(appDir, 'default-user', 'settings.json'), 'utf8'));
  }
  assert.equal(saved?.accountStorage?.ParityKey, '42');
  console.log('PASS ST parity exports: macros, world info scans, prompt collection, account storage, itemized prompts, branches, abort, STscript classes');
} finally {
  await browser?.close();
  child.kill();
}
