import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cleanupFixture } from './cleanup.mjs';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { Library } from '../../src/server/library.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { normalizeQuickReplySet } from '../../src/core/quick-reply.ts';

// Every run has its own ST directory; never write to the user's live installation.
fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-qr-'));
const stDir = path.join(fixture, 'st');
const data = new STData(stDir);
// quick reply sets are myTavern's own; the character and preset come from SillyTavern's directory
const library = new Library(path.join(fixture, 'app', 'library'), undefined, stDir);
await data.createCharacter(normalizeCard({ name: 'QRTest', first_mes: 'Hello.' }, 'QRTest.png'));
await data.savePreset('Default', { prompts: [
  { identifier: 'script_a', name: 'Shared', content: 'Alpha', role: 'system' },
  { identifier: 'script_b', name: 'Shared', content: 'Beta', role: 'system' },
], prompt_order: [{ character_id: 100001, order: [{ identifier: 'script_a', enabled: true }, { identifier: 'script_b', enabled: false }] }], openai_max_context: 16000, openai_max_tokens: 1000 });
await library.saveQuickReplySet(normalizeQuickReplySet({ name: 'Main', disableSend: true, injectInput: true, color: '#234567', onlyBorderColor: true, qrList: [
  { id: 1, label: 'Insert', message: 'Hello {{char}}' }, { id: 2, label: 'Macro', message: '{{input}} / {{char}}' },
] }), true);
await library.saveQuickReplySet(normalizeQuickReplySet({ name: 'Auto', qrList: [{ id: 1, label: 'Auto', message: '/addvar key=qr_auto 1', isHidden: true, executeBeforeGeneration: true }] }), true);
await library.saveQuickReplySet(normalizeQuickReplySet({ name: 'Context', disableSend: true, qrList: [{ id: 1, label: 'Child', message: 'child of %%parent%%' }] }), true);
await library.saveQuickReplySet(normalizeQuickReplySet({ name: 'Scripts', qrList: [
  { id: 1, label: 'Args', message: '/return {{arg::value}}', isHidden: true },
  { id: 2, label: 'Scope', message: '/return {{var::outer}} {{arg::value}}', isHidden: true },
  { id: 3, label: 'Failure', message: '/not-a-command | /setvar key=dbg_late bad', isHidden: true },
] }), true);
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser, page;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir);
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default', extensionSettings: { variables: { global: {} }, quickReplyV2: {
      isEnabled: true, isCombined: false, showPopoutButton: true, isPopout: false,
      config: { setList: [{ set: 'Main', isVisible: true }, { set: 'Auto', isVisible: false }] }, characterConfigs: {},
    } },
  }) }).then(r => r.json());
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1458, height: 1100 }, locale: 'en-US' });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0 && document.querySelector('#qr--bar'));
  const beforeChat = await page.evaluate(async () => ({
    scope: (await window.SillyTavern.getContext().executeSlashCommands('/let outer BEFORE_CHAT | /return {{var::outer}}')).pipe,
    args: await window.quickReplyApi.executeQuickReply('Scripts', 'Args', { value: 'NO_CHAT' }),
  }));
  assert.deepEqual(beforeChat, { scope: 'BEFORE_CHAT', args: 'NO_CHAT' });
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.name === 'QRTest')));
  const language = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const run = async text => { const result = await ctx.executeSlashCommands(text, { parserFlags: { 1: true } }); if (result.isError) throw Error(result.errorMessage + '\nScript: ' + text); return result.pipe; };
    const result = {};
    result.whitespace = await run('/pass alpha  beta\n gamma');
    result.returnContinues = await run('/return FIRST | /pass SECOND');
    result.pipeBreak = await run('/pass FIRST || /pass');
    result.immediate = await run('/pass before-{: /pass NOW :}()-after');
    result.defaults = await run('/let f {: who="default value" /pass {{var::who}} :} | /run f');
    result.arguments = await run('/let f {: who="default value" /pass {{var::who}} :} | /:f who="provided value"');
    result.inlineArguments = await run('/run who=INLINE {: who=DEFAULT /pass {{var::who}} :}');
    result.closurePipe = await run('/pass {: /pass CLOSURE_PIPE :} | /let key=f | /run {{var::f}}');
    result.indexed = await run('/let x [1,2] | /var index=0 as=number x 7 | /var index=0 x');
    result.loop = await run('/let count 0 | /while a=count b=3 rule=lt {: /add count 1 | /var key=count :} | /var count');
    result.timesMacro = await run('/times 3 {: /pass {{timesIndex}} :}');
    result.timesDefault = await run('/times 3 {: index={{timesIndex}} /pass {{var::index}} :}');
    result.truth = await run('/if a=ON {: /pass YES :}');
    result.caseInsensitive = await run('/if a=Hello b=HELLO {: /pass EQUAL :}');
    result.blockComment = await run('/* ignored | /not-command *| /pass OK');
    result.breakLocal = await run('/run {: /break BREAK | /pass BAD :} | /pass {{pipe}} NEXT');
    result.serialized = await run('/closure-serialize {: /pass SERIAL :} | /closure-deserialize | /run');
    const duplicate = await ctx.executeSlashCommands('/let x 1 | /let x 2'); result.duplicate = duplicate.isError;
    const missing = await ctx.executeSlashCommands('/var missing 1'); result.missing = missing.isError;
    const parsed = new ctx.SlashCommandParser().parse('/pass PARSED'); result.parserApi = (await parsed.execute()).pipe;
    ctx.SlashCommandParser.addCommandObject({ name: 'stscript-capture', splitUnnamedArgument: true, unnamedArgumentList: [{}], namedArgumentList: [{ name: 'tag', acceptsMultiple: true }], callback: (args, value) => JSON.stringify({ tags: args.tag, value, scope: typeof args._scope.setVariable }) });
    result.metadata = JSON.parse(await run('/stscript-capture tag=a tag=b "two words" [1, 2]'));
    ctx.SlashCommandParser.addCommandObject({ name: 'stscript-call', unnamedArgumentList: [{}], callback: async (args, value) => { value.scope.parent = args._scope; return (await value.execute()).pipe; } });
    result.callbackClosure = await run('/let outer OUTER | /stscript-call {: /pass {{var::outer}} :}');
    result.math = await run('/sqrt 9');
    result.sort = await run('/sort [3,1,2]');
    result.indexedPersistent = await run('/setvar key=stscript_list index=0 as=number 7 | /getvar stscript_list');
    result.literalKey = await run('/setvar key=stscript_dict index=a.b VALUE | /getvar key=stscript_dict index=a.b');
    result.appendArray = await run('/setvar key=stscript_array [1,2] | /addvar key=stscript_array 3');
    result.emptyFirst = (await ctx.executeSlashCommands('/pass', { pipe: 'PRIOR' })).pipe;
    const abort = new ctx.SlashCommandAbortController(); abort.abort('EXTERNAL', true);
    const stopped = await ctx.executeSlashCommands('/setvar key=stscript_aborted BAD', { abortController: abort, args: { value: 'child' } });
    result.externalAbort = stopped.isQuietlyAborted && stopped.abortReason === 'EXTERNAL' && ctx.chatMetadata.variables.stscript_aborted === undefined;
    return result;
  });
  assert.deepEqual(language, { whitespace: 'alpha  beta\n gamma', returnContinues: 'SECOND', pipeBreak: '', immediate: 'before-NOW-after', defaults: 'default value', arguments: 'provided value', inlineArguments: 'INLINE', closurePipe: 'CLOSURE_PIPE', indexed: '7', loop: '3', timesMacro: '2', timesDefault: '2', truth: 'YES', caseInsensitive: 'EQUAL', blockComment: 'OK', breakLocal: 'BREAK NEXT', serialized: 'SERIAL', duplicate: true, missing: true, parserApi: 'PARSED', metadata: { tags: ['a', 'b'], value: ['two words', '[1, 2]'], scope: 'function' }, callbackClosure: 'OUTER', math: '3', sort: '[1,2,3]', indexedPersistent: '[7]', literalKey: 'VALUE', appendArray: '[1,2,"3"]', emptyFirst: '', externalAbort: true });
  // Commands use native data semantics, and extension model APIs are real constructors.
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const run = async script => { const result = await ctx.executeSlashCommands(script, { parserFlags: { 1: true } }); if (result.isError) throw Error(`${script}: ${result.errorMessage}`); return result.pipe; };
    const equal = (actual, expected, label) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error(`${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`); };
    for (const [script, expected] of [
      ['/pass PRIOR || /pass {{pipe}}', 'PRIOR'], ['/pass 4 5 6 | /add', '15'], ['/add 2 ignore 3 | /mul 2 {{pipe}}', '10'],
      ['/min ignore', '0'], ['/sqrt -1', '0'], ['/setglobalvar key=global_math 8 | /add global_math 2', '10'],
      ['/substring start=-3 abcdef', 'def'], ['/re mode=regex pattern=a replacer=X banana', 'bXnana'],
      ['/test pattern=a+ baa', 'true'], ['/match pattern=/(a)(b)/g abab', '[["ab","a","b"],["ab","a","b"]]'],
      ['/list-wrap 12', '["12"]'], ['/array-wrap stringify=false 12', '[12]'], ['/array-wrap {"a":1}', '[{"a":1}]'],
      ['/array-unwrap [{"a":1},2]', '{"a":1}'], ['/length false', '0'], ['/trimend Hello. unfinished', 'Hello.'],
      ['/trimstart partial. Complete.', 'Complete.'], ['/tokens Hello, world!', '4'],
      ['/trimtokens limit=1 direction=start Hello, world!', 'Hello'], ['/trimtokens limit=2 direction=end Hello, world!', ' world!'],
      ['/setchatvar key=alias_var 2 | /incchatvar alias_var | /getchatvar alias_var', '3'],
      ['/getpromptentry identifier=script_a', 'true'], ['/getpromptentries name=Shared', '[true,false]'],
      ['/getpromptentries identifier=script_a identifier=script_b', '{"script_a":true,"script_b":false}'],
      ['/setpromptentries identifier=["script_a","script_b"] off | /getpromptentries name=Shared', '[false,false]'],
      ['/setpromptentry identifier=script_a name=Shared toggle | /getpromptentries name=Shared', '[true,true]'],
      ['/char-find QRTest', 'QRTest.png'], ['/char-data field=name', 'QRTest'],
    ]) equal(await run(script), expected, script);
    const disk = await fetch('/api/presets/Default').then(response => response.json());
    equal(disk.prompt_order[0].order.map(entry => entry.enabled), [true,true], 'prompt toggles persisted');
    await run('/setpromptentry identifier=script_b off');
    const command = ctx.SlashCommand.fromProps({ name: 'native-model', aliases: ['native-alias'], namedArgumentList: [new ctx.SlashCommandNamedArgument('tag', 'Tags', ctx.ARGUMENT_TYPE.STRING, false, true, null, ['a','b'], ['t'])], unnamedArgumentList: [ctx.SlashCommandArgument.fromProps({ description: 'Text' })],
      callback: args => JSON.stringify({ tags: args.tag, abort: typeof args._abortController.abort }) });
    ctx.SlashCommandParser.addCommandObject(command);
    equal(command instanceof ctx.SlashCommand && command.namedArgumentList[0] instanceof ctx.SlashCommandArgument && command.namedArgumentList[0].enumList[0] instanceof ctx.SlashCommandEnumValue, true, 'constructor identity');
    equal(ctx.SlashCommandParser.commands['native-alias'] === command, true, 'registry identity');
    equal(await run('/native-alias t=a tag=b'), '{"tags":["a","b"],"abort":"function"}', 'named argument aliases');
    equal(await ctx.SlashCommandParser.commands.upper.callback({}, 'Direct'), 'DIRECT', 'direct builtin callback');
    ctx.SlashCommandParser.addCommand('native-literal', () => '{{setvar::stscript_data_injected::BAD}}');
    equal(await run('/native-literal | /pass | /pass'), '{{setvar::stscript_data_injected::BAD}}', 'literal pipe');
    equal(ctx.chatMetadata.variables.stscript_data_injected, undefined, 'pipe does not reevaluate data macros');
    const parent = new ctx.SlashCommandScope(); parent.pipe = 'INHERITED'; parent.letVariable('outer', 'PARENT');
    const child = new ctx.SlashCommandScope(parent); child.variables.seed = 'SEED'; child.macros.seen = 'MACRO';
    const copy = child.getCopy(); copy.setVariable('seed', 'COPY'); copy.setVariable('outer', 'UPDATED');
    equal([child.getVariable('seed'), parent.getVariable('outer'), child.pipe, copy.macroList[0].value], ['SEED','UPDATED','INHERITED','MACRO'], 'scope copy and parent mutation');
    const closure = new ctx.SlashCommandParser().parse('/pass {{var::seed}} {{seen}}'); closure.scope.letVariable('seed', 'ORIGINAL'); closure.scope.setMacro('seen', 'MACRO');
    const cloned = closure.getCopy(); cloned.scope.setVariable('seed', 'COPY');
    equal([(await closure.execute()).pipe, (await cloned.execute()).pipe, (await closure.execute()).pipe], ['ORIGINAL MACRO','COPY MACRO','ORIGINAL MACRO'], 'reusable closure copy');
    const forwarded = await ctx.executeSlashCommands('/stscript-call {: /var missing :} | /pass SHOULD_NOT_RUN');
    equal(forwarded.isError && forwarded.errorMessage.includes('No such variable'), true, 'extension callback forwards closure errors');
    const progress = []; const completed = await ctx.executeSlashCommands('/pass {: /pass INNER :}() | /pass DONE', { onProgress: (done,total) => progress.push([done,total]) });
    equal(completed instanceof ctx.SlashCommandClosureResult, true, 'closure result identity');
    equal(progress.at(-1), [3,3], 'nested progress completion');
    equal(progress.some(([done,total]) => done === 1 && total === 3), true, 'nested progress callback');
    const abort = new ctx.SlashCommandAbortController(); const timer = setTimeout(() => abort.abort('DELAY_ABORT', true), 35); const started = Date.now();
    try { const stopped = await ctx.executeSlashCommands('/delay 60000 | /setvar key=delay_abort_leaked BAD', { abortController: abort }); equal(stopped.abortReason, 'DELAY_ABORT', 'delay abort'); }
    finally { clearTimeout(timer); }
    if (Date.now() - started > 2000 || ctx.chatMetadata.variables.delay_abort_leaked !== undefined) throw Error('external abort failed to interrupt delay');
    await run('/clipboard-set SCRIPT_CLIPBOARD'); equal(await run('/clipboard-get'), 'SCRIPT_CLIPBOARD', 'clipboard commands');
    const injectionId = await run('/inject id=script_persist position=chat depth=0 scan=yes role=USER filter={: /pass true :} PERSISTENT');
    equal(injectionId, 'script_persist', 'inject returns its id');
    equal(await ctx.extensionPrompts.script_inject_script_persist.filter(), true, 'injection condition');
    await ctx.saveChat(); await ctx.reloadCurrentChat();
    equal([ctx.extensionPrompts.script_inject_script_persist.value, ctx.extensionPrompts.script_inject_script_persist.role, await ctx.extensionPrompts.script_inject_script_persist.filter()], ['PERSISTENT',1,true], 'injection persistence and restored closure filter');
    const injects = JSON.parse(await run('/listinjects return=object')); equal(injects.script_persist.filter.trim(), '/pass true', 'serialized injection filter');
    await run('/inject id=script_once ephemeral=true ONCE'); await ctx.eventSource.emitAndWait(ctx.eventTypes.GENERATION_ENDED);
    equal(ctx.chatMetadata.script_injects.script_once, undefined, 'ephemeral injection cleanup');
    equal(ctx.extensionPrompts.script_inject_script_once, undefined, 'ephemeral prompt cleanup');
    await run('/flushinjects script_persist'); await ctx.saveChat(); await ctx.reloadCurrentChat();
    equal(Object.keys(ctx.chatMetadata.script_injects), [], 'removed injection stays removed');
    const variables = JSON.parse(await run('/listchatvar return=object')); equal(variables.some(variable => variable.key === 'global_math' && variable.scope === 'global'), true, 'variable return object');
  });
  const listing = page.evaluate(() => window.SillyTavern.getContext().executeSlashCommands('/listvar'));
  await page.locator('dialog.popup[open]').waitFor();
  assert((await page.locator('dialog.popup .popup-content').innerText()).includes('Global variables'));
  await page.locator('dialog.popup .popup-button-ok').click();
  assert.equal((await listing).pipe, '');
  for (const tokenizer of ['gpt-4o', 'llama', 'llama3']) {
    const encoded = await fetch(`${url}/api/tokenizers/${tokenizer}/encode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Hello, world!' }) }).then(response => response.json());
    assert(Array.isArray(encoded.ids), JSON.stringify(encoded));
    const decoded = await fetch(`${url}/api/tokenizers/${tokenizer}/decode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: encoded.ids }) }).then(response => response.json());
    assert.equal(decoded.text, 'Hello, world!', tokenizer);
  }
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  await page.locator('#qr--settings > .inline-drawer > .inline-drawer-toggle').click();
  const panel = page.locator('.mt-qr-panel');
  const idle = () => page.waitForFunction(() => document.querySelector('.mt-qr-panel')?.getAttribute('aria-busy') === 'false');
  const settled = () => page.waitForFunction(() => !window.jQuery('#rm_extensions_block').find('*').addBack().is(':animated'));
  await idle(); await settled();
  await page.locator('#qr--set').selectOption('Main');
  const qrButton = label => page.locator('#qr--bar .qr--button').filter({ hasText: label });
  // Input injection, macro evaluation and keyboard execution.
  await page.locator('#send_textarea').fill('draft');
  await qrButton('Insert').press('Enter');
  assert.equal(await page.locator('#send_textarea').inputValue(), 'draft Hello QRTest');
  await page.locator('#qr--injectInput').uncheck(); await idle();
  await page.locator('#send_textarea').fill('manual'); await qrButton('Macro').press('Space');
  assert.equal(await page.locator('#send_textarea').inputValue(), 'manual / QRTest');
  // Match native QR CSS exactly for colors, borders and button sizes.
  const styles = await page.evaluate(() => {
    const reference = document.createElement('div'); reference.id = 'qr--bar';
    reference.innerHTML = '<div class="qr--buttons qr--color qr--borderColor" style="--qr--color:#234567"><div class="qr--button menu_button"><div class="qr--button-label">Native</div></div></div>';
    document.body.append(reference);
    const read = el => Object.fromEntries(['backgroundColor', 'borderLeftColor', 'borderLeftWidth', 'borderRadius', 'paddingTop', 'paddingRight', 'fontSize'].map(p => [p, getComputedStyle(el)[p]]));
    const actual = document.querySelector('#send_form #qr--bar .qr--buttons');
    const result = { group: read(actual), nativeGroup: read(reference.firstChild), button: read(actual.firstChild), nativeButton: read(reference.firstChild.firstChild) };
    reference.remove(); return result;
  });
  assert.deepEqual(styles.group, styles.nativeGroup); assert.deepEqual(styles.button, styles.nativeButton);
  // Scope visibility remains independent from automatic execution.
  await page.locator('#qr--chat-setListAdd').click(); await idle();
  await page.locator('#qr--chat-setList select').selectOption('Auto'); await idle();
  await page.locator('#qr--chat-setList input[type=checkbox]').uncheck(); await idle();
  await page.locator('#qr--character-setListAdd').click(); await idle();
  await page.locator('#qr--character-setList select').selectOption('Auto'); await idle();
  const commands = await page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    const labels = await c.executeSlashCommands('/qr-list Main');
    await c.executeSlashCommands('/qr-set Auto');
    const removed = await c.executeSlashCommands('/qr-set-list global');
    await c.executeSlashCommands('/qr-set visible=false Auto');
    await c.executeSlashCommands('/qr 0');
    const args = await c.executeSlashCommands('/run value=QR_ARGS Scripts.Args');
    const byName = await window.executeQuickReplyByName('Scripts.Args', { value: 'QR_GLOBAL' });
    const scoped = await c.executeSlashCommands('/let outer PARENT | /run value=CHILD Scripts.Scope');
    const literal = await window.executeQuickReplyByName('Scripts.Args', { value: 'safe | /setvar key=qr_injected yes' });
    if (c.chatMetadata.variables.qr_injected !== undefined) throw new Error('QR argument was executed as script');
    return { labels: JSON.parse(labels.pipe), removed: JSON.parse(removed.pipe), args: args.pipe, byName, scoped: scoped.pipe, literal };
  });
  assert.deepEqual(commands, { labels: ['Insert', 'Macro'], removed: ['Main'], args: 'QR_ARGS', byName: 'QR_GLOBAL', scoped: 'PARENT CHILD', literal: 'safe | /setvar key=qr_injected yes' });
  assert.equal(await page.locator('#send_textarea').inputValue(), 'Hello QRTest');
  const count = await page.evaluate(async () => { const c = window.SillyTavern.getContext(); await c.eventSource.emitAndWait(c.eventTypes.GENERATION_AFTER_COMMANDS); return c.chatMetadata.variables.qr_auto; });
  assert.equal(Number(count), 3, 'Global, chat and character automation all execute, including hidden links');
  assert.equal(await qrButton('Auto').count(), 0);
  // Native script API: synchronous models, ordered persistence and named context serialization.
  const apiChecks = await page.evaluate(async () => {
    const api = window.quickReplyApi, c = window.SillyTavern.getContext();
    const set = await api.createSet('ApiTest');
    const qr = api.createQuickReply('ApiTest', '1', { message: '/qr-arg value DEFAULT | /return {{arg::value}}', automationId: 'api-id' });
    if (qr instanceof Promise || set.qrList[0] !== qr || api.getSetByQr(qr) !== set) throw new Error('QR API lost synchronous model identity');
    qr.updateTitle('first');
    api.updateQuickReply('ApiTest', qr.id, { title: 'last', isHidden: true });
    qr.addContextLink({ set: api.getSetByName('Context'), isChained: true });
    await api.whenIdle();
    const disk = (await fetch('/api/quick-replies').then(r => r.json())).find(s => s.name === 'ApiTest').data;
    const fallback = await api.executeQuickReply('ApiTest', '1');
    const supplied = await qr.execute({ value: 'EXPLICIT' });
    const model = JSON.parse(JSON.stringify(qr));
    const context = qr.contextList[0].set.name;
    const ids = api.listAutomationIds();
    const pasted = set.addQuickReplyFromText(JSON.stringify({ id: qr.id, label: 'Pasted', message: '/return PASTED' }));
    if (pasted.id === qr.id || set.qrList.length !== 2) throw new Error('Pasted QR reused its old ID');
    pasted.delete();
    if (api.getSetByQr(pasted) !== undefined) throw new Error('Deleted QR still belongs to the set');
    const checks = { fallback, supplied, title: disk.qrList[0].title, hidden: model.isHidden, context, link: model.contextList[0], ids };
    await api.deleteSet('ApiTest');
    const scripts = [
      '/qr-presetadd nosend=true before=true inject=true CmdSet',
      '/qr-create set=CmdSet label=Entry hidden=true generation=true automationId=cmd-id /return ORIGINAL',
      '/qr-update set=CmdSet id=1 label=wrong newlabel=Renamed title=Updated',
      '/qr-contextadd set=CmdSet id=1 chain=true Context',
    ];
    for (const script of scripts) { const result = await c.executeSlashCommands(script); if (result.isError) throw new Error(result.errorMessage); }
    const serialized = await c.executeSlashCommands('/qr-get set=CmdSet id=1');
    checks.command = JSON.parse(serialized.pipe);
    await c.executeSlashCommands('/qr-contextclear set=CmdSet id=1');
    await c.executeSlashCommands('/qr-presetupdate CmdSet');
    checks.flags = ['disableSend', 'placeBeforeInput', 'injectInput'].map(key => api.getSetByName('CmdSet')[key]);
    await c.executeSlashCommands('/qr-delete set=CmdSet id=1');
    await c.executeSlashCommands('/qr-presetdelete CmdSet');
    await api.createSet('Library');
    api.createQuickReply('Library', 'Functions', { message: '/setvar key=library_executed BAD | /let greet {: /return IMPORTED :} | /var other {: /return OTHER :}' });
    await api.whenIdle();
    checks.imported = (await c.executeSlashCommands('/import from=Library.Functions greet as hello other | /run hello')).pipe;
    checks.libraryExecuted = c.chatMetadata.variables.library_executed ?? null;
    checks.wildcard = (await c.executeSlashCommands('/qr-arg value* WILDCARD | /return {{arg::value_extra}}')).pipe;
    const missing = await c.executeSlashCommands('/import from=Library.Functions missing');
    checks.importError = missing.isError;
    await api.deleteSet('Library');
    return checks;
  });
  assert.equal(apiChecks.fallback, 'DEFAULT'); assert.equal(apiChecks.supplied, 'EXPLICIT');
  assert.equal(apiChecks.title, 'last'); assert.equal(apiChecks.hidden, true);
  assert.equal(apiChecks.context, 'Context'); assert.deepEqual(apiChecks.link, { set: 'Context', isChained: true });
  assert(apiChecks.ids.includes('api-id'));
  assert.equal(apiChecks.command.label, 'Renamed'); assert.equal(apiChecks.command.message, '/return ORIGINAL');
  assert.equal(apiChecks.command.title, 'Updated'); assert.equal(apiChecks.command.executeBeforeGeneration, true);
  assert.deepEqual(apiChecks.command.contextList, [{ set: 'Context', isChained: true }]);
  assert.deepEqual(apiChecks.flags, [false, false, false]);
  assert.equal(apiChecks.imported, 'IMPORTED'); assert.equal(apiChecks.libraryExecuted, null);
  assert.equal(apiChecks.wildcard, 'WILDCARD'); assert.equal(apiChecks.importError, true);
  // Create and edit a reply with context options, preserving ST format.
  await page.locator('#qr--set-add').click(); await idle();
  const modal = page.locator('.mt-modal');
  await modal.getByLabel('Label', { exact: true }).fill('Menu');
  await modal.getByLabel('Message / Command', { exact: true }).fill('/echo parent');
  await modal.getByRole('button', { name: 'Add context set', exact: true }).click();
  await modal.getByLabel('Context set', { exact: true }).selectOption('Context');
  await modal.getByRole('button', { name: 'Add context set', exact: true }).click();
  await modal.getByLabel('Context set', { exact: true }).last().selectOption('Scripts');
  await modal.locator('#qr--ctxEditor .drag-handle').last().press('ArrowUp');
  assert.deepEqual(await modal.getByLabel('Context set', { exact: true }).evaluateAll(els => els.map(el => el.value)), ['Scripts', 'Context']);
  await modal.locator('#qr--ctxEditor .drag-handle').first().press('ArrowDown');
  await modal.locator('#qr--ctxEditor .drag-handle').last().dragTo(modal.locator('#qr--ctxEditor .qr--ctxItem').first());
  assert.deepEqual(await modal.getByLabel('Context set', { exact: true }).evaluateAll(els => els.map(el => el.value)), ['Scripts', 'Context']);
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForSelector('.mt-modal', { state: 'detached' });
  await page.locator('#extensions-settings-button .drawer-toggle').click(); await settled();
  await qrButton('Menu').locator('.qr--button-expander').click();
  await page.getByRole('menuitem', { name: 'Child', exact: true }).click();
  assert.equal(await page.locator('#send_textarea').inputValue(), 'child of Menu', 'Context item uses the target set send settings and parent labels');
  await page.locator('#extensions-settings-button .drawer-toggle').click(); await settled();
  // Copy, keyboard order and editor cancellation.
  await panel.getByRole('button', { name: 'Duplicate Menu', exact: true }).click(); await idle();
  const menuIds = await panel.locator('[data-qr-id]').evaluateAll(els => els.map(el => Number(el.dataset.qrId)));
  assert.equal(new Set(menuIds).size, menuIds.length);
  await panel.locator('[data-qr-id]').last().locator('.drag-handle').press('ArrowUp'); await idle();
  let reorderedIds = await panel.locator('[data-qr-id]').evaluateAll(els => els.map(el => Number(el.dataset.qrId)));
  assert.equal(reorderedIds[reorderedIds.length - 2], menuIds.at(-1));
  await panel.locator('[data-qr-id]').last().locator('.drag-handle').dragTo(panel.locator('[data-qr-id]').nth(2)); await idle();
  reorderedIds = await panel.locator('[data-qr-id]').evaluateAll(els => els.map(el => Number(el.dataset.qrId)));
  assert.equal(reorderedIds.at(-1), menuIds.at(-1), 'Drag reorder uses the same persisted list as keyboard reorder');
  // Single-QR import validates the whole selection, preserves extensions, and generates fresh IDs.
  const portable = { id: 1, label: 'Portable', message: 'plain | /setvar key=portable_injected BAD', icon: 'fa-star', showLabel: true, custom: { keep: 'yes' }, contextList: [{ set: 'Context', isChained: true }] };
  const invalidSingle = page.waitForEvent('filechooser'); await page.locator('#qr--set-importQr').click();
  await (await invalidSingle).setFiles([
    { name: 'valid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(portable)) },
    { name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') },
  ]); await idle();
  assert.equal(await panel.locator('[data-qr-id]').count(), 4, 'Invalid multi-file import does not insert partial results');
  const singleImport = page.waitForEvent('filechooser'); await page.locator('#qr--set-importQr').click();
  await (await singleImport).setFiles({ name: 'Portable.qr.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(portable)) }); await idle();
  const portableId = await page.evaluate(() => window.quickReplyApi.getQrByLabel('Main', 'Portable').id);
  assert.notEqual(portableId, portable.id);
  const portableRow = panel.locator(`[data-qr-id="${portableId}"]`);
  const qrDownload = page.waitForEvent('download'); await portableRow.getByRole('button', { name: 'Export Portable', exact: true }).click();
  const portableFile = path.join(fixture, 'portable.qr.json'); await (await qrDownload).saveAs(portableFile);
  const exportedReply = JSON.parse(fs.readFileSync(portableFile, 'utf8'));
  assert.deepEqual(exportedReply.custom, portable.custom); assert.deepEqual(exportedReply.contextList, portable.contextList);
  await portableRow.getByRole('button', { name: 'Copy to clipboard: Portable', exact: true }).click(); await idle();
  assert.deepEqual(await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText())), exportedReply);
  await portableRow.getByRole('button', { name: 'Paste before Portable', exact: true }).click(); await idle();
  let pastedIds = await panel.locator('[data-qr-id]').evaluateAll(els => els.map(el => Number(el.dataset.qrId)));
  const pastedId = pastedIds[pastedIds.indexOf(portableId) - 1];
  assert.notEqual(pastedId, portableId);
  await panel.locator(`[data-qr-id="${pastedId}"]`).getByRole('button', { name: 'Cut Portable', exact: true }).click(); await idle();
  assert.equal(await panel.locator(`[data-qr-id="${pastedId}"]`).count(), 0);
  await page.locator('#qr--set-paste').click(); await idle();
  pastedIds = await panel.locator('[data-qr-id]').evaluateAll(els => els.map(el => Number(el.dataset.qrId)));
  assert(pastedIds.at(-1) > pastedId);
  // Clipboard denial never removes the original reply.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('CLIPBOARD_DENIED'); } } }));
  await portableRow.getByRole('button', { name: 'Cut Portable', exact: true }).click(); await idle();
  assert.equal(await portableRow.count(), 1); assert((await panel.getByRole('alert').innerText()).includes('CLIPBOARD_DENIED'));
  await page.evaluate(() => { delete navigator.clipboard; });
  // A failed source write rolls back a move; retrying moves it, and copy keeps the source.
  await page.evaluate(() => window.quickReplyApi.createSet('TransferTest'));
  await portableRow.getByRole('button', { name: 'Transfer Portable', exact: true }).click();
  await modal.getByLabel('Target set', { exact: true }).selectOption('TransferTest');
  await page.route('**/api/quick-replies/Main', route => route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"MOVE_FAILED"}' }) : route.continue());
  await modal.getByRole('button', { name: 'Move', exact: true }).click(); await modal.getByRole('alert').waitFor();
  assert((await modal.getByRole('alert').innerText()).includes('MOVE_FAILED'));
  assert.equal(await portableRow.count(), 1);
  assert.equal(await page.evaluate(() => window.quickReplyApi.getSetByName('TransferTest').qrList.length), 0);
  const afterFailedMove = await fetch(`${url}/api/quick-replies`).then(r => r.json());
  assert.equal(afterFailedMove.find(s => s.name === 'TransferTest').data.qrList.length, 0);
  assert(afterFailedMove.find(s => s.name === 'Main').data.qrList.some(qr => qr.id === portableId));
  await page.unroute('**/api/quick-replies/Main');
  await modal.getByRole('button', { name: 'Move', exact: true }).click(); await page.waitForSelector('.mt-modal', { state: 'detached' });
  assert.equal(await portableRow.count(), 0);
  await page.locator('#qr--set').selectOption('TransferTest');
  await panel.getByRole('button', { name: 'Transfer Portable', exact: true }).click();
  await modal.getByLabel('Target set', { exact: true }).selectOption('Main');
  await modal.getByLabel('Copy to the target set (keep the original)', { exact: true }).check();
  await modal.getByRole('button', { name: 'Copy', exact: true }).click(); await page.waitForSelector('.mt-modal', { state: 'detached' });
  assert.equal(await panel.locator('[data-qr-id]').count(), 1);
  await page.evaluate(async () => {
    const api = window.quickReplyApi;
    for (const qr of api.getSetByName('Main').qrList.filter(qr => qr.label === 'Portable')) api.deleteQuickReply('Main', qr.id);
    await api.whenIdle(); await api.deleteSet('TransferTest');
    if (window.SillyTavern.getContext().chatMetadata.variables.portable_injected !== undefined) throw new Error('Import executed a script');
  });
  await page.locator('#qr--set').selectOption('Main');
  assert.deepEqual(await panel.locator('[data-qr-id]').evaluateAll(els => els.map(el => Number(el.dataset.qrId))), reorderedIds);
  await panel.getByRole('button', { name: 'Edit Insert', exact: true }).click();
  await modal.getByLabel('Label', { exact: true }).fill('Unsaved');
  await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await qrButton('Unsaved').count(), 0);
  // Debug the unsaved draft, inspect lexical scope, and step into/out of nested closures.
  await panel.getByRole('button', { name: 'Edit Insert', exact: true }).click();
  const scriptInput = modal.getByLabel('Message / Command', { exact: true });
  // Highlighting is text-only, with scrolling, indentation, persistent preferences and live registry completion.
  await scriptInput.fill('/pass <img src=x onerror=alert(1)> | /return {{setvar::editor_injected::BAD}}');
  assert.equal(await modal.locator('#qr--modal-messageSyntax img').count(), 0);
  assert.equal(await modal.locator('#qr--modal-messageSyntax .hljs-command').count(), 2);
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.editor_injected), undefined);
  await modal.getByLabel('Word wrap', { exact: true }).check();
  await modal.getByLabel('Tab size', { exact: true }).fill('2');
  await modal.getByLabel('Syntax highlight', { exact: true }).uncheck();
  assert.equal(await modal.locator('#qr--modal-messageSyntax').count(), 0);
  await modal.getByLabel('Syntax highlight', { exact: true }).check();
  await modal.getByLabel('Word wrap', { exact: true }).uncheck();
  await scriptInput.fill(Array.from({ length: 60 }, (_, i) => `/pass ${i} ${'long'.repeat(35)} |`).join('\n'));
  await scriptInput.evaluate(el => { el.scrollTop = 120; el.scrollLeft = 80; el.dispatchEvent(new Event('scroll')); });
  const scroll = await modal.evaluate(el => {
    const text = el.querySelector('#qr--modal-message'), pre = el.querySelector('#qr--modal-messageSyntax');
    return { top: text.scrollTop, preTop: pre.scrollTop, left: text.scrollLeft, preLeft: pre.scrollLeft, font: getComputedStyle(text).font, preFont: getComputedStyle(pre).font };
  });
  assert.equal(scroll.top, scroll.preTop); assert.equal(scroll.left, scroll.preLeft); assert.equal(scroll.font, scroll.preFont);
  await scriptInput.fill('/pass one |\n/pass two');
  await scriptInput.evaluate(el => el.setSelectionRange(0, el.value.length)); await scriptInput.press('Tab');
  assert.equal(await scriptInput.inputValue(), '\t/pass one |\n\t/pass two');
  await scriptInput.press('Shift+Tab'); assert.equal(await scriptInput.inputValue(), '/pass one |\n/pass two');
  await scriptInput.fill('/qr-g'); await modal.getByRole('option', { name: '/qr-get', exact: true }).waitFor();
  await scriptInput.press('Enter'); assert.equal(await scriptInput.inputValue(), '/qr-get');
  await scriptInput.fill('/send comp'); await modal.getByRole('option', { name: 'compact=', exact: true }).click(); assert.equal(await scriptInput.inputValue(), '/send compact=');
  await scriptInput.press('Control+Space'); await modal.getByRole('option', { name: 'true', exact: true }).click(); assert.equal(await scriptInput.inputValue(), '/send compact=true');
  await scriptInput.fill('/char-update char="Q'); await modal.getByRole('option', { name: 'QRTest', exact: true }).click(); assert.equal(await scriptInput.inputValue(), '/char-update char="QRTest"');
  await scriptInput.fill('/pass {{cha'); await modal.getByRole('option', { name: '{{char}}', exact: true }).click(); assert.equal(await scriptInput.inputValue(), '/pass {{char}}');
  await scriptInput.fill('/qr-'); await scriptInput.press('Escape');
  assert.equal(await modal.count(), 1); assert.equal(await modal.locator('#qr--modal-completions').count(), 0);
  await modal.getByLabel('Ctrl+Enter to execute', { exact: true }).uncheck();
  await scriptInput.fill('/setvar key=editor_shortcut BAD'); await scriptInput.press('Control+Enter');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.editor_shortcut), undefined);
  await modal.getByLabel('Ctrl+Enter to execute', { exact: true }).check();
  await scriptInput.fill('SHORTCUT_TEXT'); await scriptInput.press('Control+Enter');
  await page.waitForFunction(() => document.querySelector('#send_textarea')?.value === 'SHORTCUT_TEXT');
  await modal.getByLabel('Word wrap', { exact: true }).check();
  await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
  await panel.getByRole('button', { name: 'Edit Insert', exact: true }).click();
  assert.equal(await modal.getByLabel('Word wrap', { exact: true }).isChecked(), true);
  assert.equal(await modal.getByLabel('Tab size', { exact: true }).inputValue(), '2');
  const debugStatus = modal.locator('.mt-qr-debug [role=status]');
  const pausedAt = (command, depth) => page.waitForFunction(({ command, depth }) => {
    const status = document.querySelector('.mt-qr-debug [role=status]')?.textContent ?? '';
    return status.includes('Paused') && status.includes(`/${command} · call depth ${depth}`);
  }, { command, depth });
  await scriptInput.fill('/let outer PARENT |\n/run {: /pass INNER | /pass NESTED :} |\n/return DONE');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('let', 0);
  assert.equal(await modal.getByRole('button', { name: 'Save', exact: true }).isEnabled(), false);
  assert.equal(await scriptInput.getAttribute('readonly'), '');
  await modal.locator('#qr--modal-stepOver').click(); await pausedAt('run', 0);
  assert((await modal.locator('#qr--modal-debugState').innerText()).includes('PARENT'));
  await modal.locator('#qr--modal-step').click(); await pausedAt('pass', 1);
  await modal.locator('#qr--modal-stepOut').click(); await pausedAt('return', 0);
  assert((await modal.locator('#qr--modal-debugState').innerText()).includes('NESTED'));
  await modal.locator('#qr--modal-pause').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug')?.getAttribute('aria-busy') === 'false');
  assert.equal(await modal.getByLabel('Result', { exact: true }).inputValue(), 'DONE');
  assert((await debugStatus.innerText()).includes('Done'));
  // F9 sets a line breakpoint before that command's side effects.
  await scriptInput.fill('/setvar key=dbg_first one |\n/setvar key=dbg_late two');
  await scriptInput.evaluate(el => el.setSelectionRange(el.value.indexOf('\n') + 1, el.value.indexOf('\n') + 1));
  await scriptInput.press('F9');
  assert.equal(await modal.getByLabel('Breakpoint lines', { exact: false }).inputValue(), '2');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('setvar', 0);
  await modal.locator('#qr--modal-pause').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug [role=status]')?.textContent.includes('Paused') && document.querySelector('.mt-qr-debug [role=status]')?.textContent.includes('line 2'));
  const beforeBreakpoint = await page.evaluate(() => ({ ...window.SillyTavern.getContext().chatMetadata.variables }));
  assert.equal(beforeBreakpoint.dbg_first, 'one'); assert.equal(beforeBreakpoint.dbg_late, undefined);
  await modal.locator('#qr--modal-stop').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug')?.getAttribute('aria-busy') === 'false');
  // Stop interrupts /delay rather than waiting for its timer, and does not run later commands.
  await modal.getByLabel('Breakpoint lines', { exact: false }).fill('');
  await scriptInput.fill('/pass BEFORE |\n/breakpoint |\n/setvar key=dbg_source_breakpoint AFTER');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('pass', 0);
  await modal.locator('#qr--modal-pause').click(); await pausedAt('setvar', 0);
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.dbg_source_breakpoint), undefined);
  await modal.locator('#qr--modal-pause').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug')?.getAttribute('aria-busy') === 'false');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.dbg_source_breakpoint), 'AFTER');
  await scriptInput.fill('/delay 60000 | /setvar key=dbg_late nope');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('delay', 0);
  await modal.locator('#qr--modal-pause').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug [role=status]')?.textContent.includes('Running'));
  await modal.locator('#qr--modal-stop').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug')?.getAttribute('aria-busy') === 'false', null, { timeout: 3000 });
  assert((await debugStatus.innerText()).includes('Stopped'));
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.dbg_late), undefined);
  // /run carries source information and shared debugging through a different quick reply.
  await scriptInput.fill('/run value=CHILD Scripts.Args | /return {{pipe}}');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('run', 0);
  await modal.locator('#qr--modal-step').click(); await pausedAt('return', 1);
  assert((await debugStatus.innerText()).includes('Scripts.Args'));
  await modal.locator('#qr--modal-stepOut').click(); await pausedAt('return', 0);
  assert((await modal.locator('#qr--modal-debugState').innerText()).includes('CHILD'));
  await modal.locator('#qr--modal-pause').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug')?.getAttribute('aria-busy') === 'false');
  assert.equal(await modal.getByLabel('Result', { exact: true }).inputValue(), 'CHILD');
  await scriptInput.fill('/run Scripts.Failure | /setvar key=dbg_late bad');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('run', 0);
  await modal.locator('#qr--modal-pause').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug')?.getAttribute('aria-busy') === 'false');
  assert((await debugStatus.innerText()).includes('Failed'));
  assert((await modal.locator('#qr--modal-executeErrors').innerText()).includes('not-a-command'));
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.dbg_late), undefined);
  // Source offsets remain correct after escaped pipes preceding a closure.
  await scriptInput.fill('/let "ignored\\|pipe" {: /pass POSITION :} | /run "ignored\\|pipe" | /return FINAL');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('let', 0);
  await modal.locator('#qr--modal-stepOver').click(); await pausedAt('run', 0);
  await modal.locator('#qr--modal-step').click(); await pausedAt('pass', 1);
  const selectedCommand = await scriptInput.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd).trim());
  assert.equal(selectedCommand, '/pass POSITION');
  await modal.locator('#qr--modal-pause').click();
  await page.waitForFunction(() => document.querySelector('.mt-qr-debug')?.getAttribute('aria-busy') === 'false');
  await page.screenshot({ path: path.join(fixture, 'desktop-debugger.png'), fullPage: true });
  // Closing a paused editor releases its interpreter and stops the draft.
  await scriptInput.fill('/setvar key=dbg_late CANCELLED');
  await modal.locator('#qr--modal-debug').click(); await pausedAt('setvar', 0);
  await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await page.evaluate(() => window.quickReplyApi.getQrByLabel('Main', 'Insert').message), 'Hello {{char}}');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables.dbg_late), undefined);
  // Export/import, collisions and malformed data.
  const downloadEvent = page.waitForEvent('download'); await page.locator('#qr--set-export').click();
  const exportFile = path.join(fixture, 'export.json'); await (await downloadEvent).saveAs(exportFile);
  const exported = JSON.parse(fs.readFileSync(exportFile, 'utf8')); assert.equal(exported.version, 2);
  const chooser = page.waitForEvent('filechooser'); await page.locator('#qr--set-import').click(); await chooser;
  // Close this chooser through the DOM to exercise cancellation, then start a fresh import.
  await page.evaluate(() => document.querySelector('body > input[type=file]')?.dispatchEvent(new Event('cancel'))); await idle();
  const importChooser = page.waitForEvent('filechooser'); await page.locator('#qr--set-import').click();
  await (await importChooser).setFiles(exportFile);
  await page.locator('dialog.popup .popup-input').fill('Imported'); await page.locator('dialog.popup .popup-button-ok').click(); await idle();
  assert.equal(await page.locator('#qr--set').inputValue(), 'Imported');
  const invalidChooser = page.waitForEvent('filechooser'); await page.locator('#qr--set-import').click();
  await (await invalidChooser).setFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"name":"Main","qrList":[null]}') }); await idle();
  assert.equal(await page.locator('#qr--set').inputValue(), 'Imported');
  assert.equal(await page.locator('body > input[type=file]').count(), 0);
  // A failed save restores the previous checkbox state and leaves the file intact.
  await page.locator('#qr--set').selectOption('Main');
  await page.route('**/api/quick-replies/Main', route => route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"QR_WRITE_FAILED"}' }) : route.continue());
  await page.locator('#qr--onlyBorderColor').click(); await idle();
  assert.equal(await page.locator('#qr--onlyBorderColor').isChecked(), true);
  assert((await panel.getByRole('alert').innerText()).includes('QR_WRITE_FAILED'));
  await page.unroute('**/api/quick-replies/Main');
  // Failed reload must preserve the last successfully loaded reply list.
  await page.route('**/api/quick-replies', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"QR_LOAD_FAILED"}' }));
  await panel.getByRole('button', { name: 'Reload', exact: true }).click(); await idle();
  assert.equal(await panel.locator('[data-qr-id]').count(), 4);
  await page.unroute('**/api/quick-replies');
  await panel.getByRole('button', { name: 'Reload', exact: true }).click(); await idle();
  // Renaming updates global links and context references, deleting removes links.
  await page.locator('#qr--set').selectOption('Auto');
  await page.locator('#qr--set-rename').click(); await page.locator('dialog.popup .popup-input').fill('AutoRenamed'); await page.locator('dialog.popup .popup-button-ok').click(); await idle();
  assert.equal(await page.locator('#qr--chat-setList select').inputValue(), 'AutoRenamed');
  assert.equal(await page.locator('#qr--character-setList select').inputValue(), 'AutoRenamed');
  await page.locator('#qr--set-delete').click(); await page.locator('dialog.popup .popup-button-ok').click(); await idle();
  assert.equal(await page.locator('#qr--chat-setList .qr--item').count(), 0);
  assert.equal(await page.locator('#qr--character-setList .qr--item').count(), 0);
  // Popout and return, with keyboard accessible controls.
  await page.locator('#extensions-settings-button .drawer-toggle').click(); await settled();
  await page.locator('#qr--popoutTrigger').press('Enter'); await idle();
  assert.equal(await page.locator('#qr--bar').count(), 0);
  assert.equal(await page.locator('#qr--popout .qr--button').count(), 4);
  await page.locator('#qr--popout .qr--close').press('Enter'); await idle();
  await page.locator('#extensions-settings-button .drawer-toggle').click(); await settled();
  await page.evaluate(() => window.toastr.remove());
  await page.screenshot({ path: path.join(fixture, 'desktop.png'), fullPage: true });
  await page.reload(); await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.name === 'QRTest')));
  await page.locator('#extensions-settings-button .drawer-toggle').click(); await page.locator('#qr--settings > .inline-drawer > .inline-drawer-toggle').click();
  await page.locator('#qr--set').selectOption('Main'); await idle(); await settled();
  assert.equal(await panel.locator('[data-qr-id]').count(), 4);
  const stored = await fetch(`${url}/api/quick-replies`).then(r => r.json());
  assert.deepEqual(stored.find(s => s.name === 'Main').data.qrList.map(qr => qr.id), reorderedIds);
  await page.setViewportSize({ width: 390, height: 844 }); await settled();
  await page.screenshot({ path: path.join(fixture, 'mobile.png'), fullPage: true });
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Quick reply panel fits mobile width');
  assert.equal(await page.locator('#qr--popoutTrigger').isVisible(), false);
  await panel.getByRole('button', { name: 'Edit Insert', exact: true }).click();
  await modal.locator('.mt-qr-debug').scrollIntoViewIfNeeded();
  const mobileModal = await modal.evaluate(el => {
    const rect = el.getBoundingClientRect(), body = el.querySelector('.mt-modal-body').getBoundingClientRect();
    return { overlay: { y: rect.y, height: rect.height }, body: { y: body.y, bottom: body.bottom, height: body.height }, viewport: innerHeight };
  });
  assert(mobileModal.body.y >= 0 && mobileModal.body.bottom <= mobileModal.viewport + 1, JSON.stringify(mobileModal));
  assert.equal(await modal.locator('#qr--modal-step').evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap');
  await page.screenshot({ path: path.join(fixture, 'mobile-debugger.png'), fullPage: true });
  assert(await modal.locator('.mt-qr-debug').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Debugger fits mobile width');
  await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ quickReply: 'native ST styles, macros/scopes/automation, API/CRUD, single-QR import/export/clipboard/transfer rollback, syntax/scroll/indent/preferences/completion/shortcuts, debugger/breakpoints/nested stepping/stop/errors, contexts/ordering, set import/export, rename/delete, popout, persistence, desktop/mobile', fixture, errors }));
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(fixture, 'failure.png'), fullPage: true }); console.log('QR state:', await page.evaluate(() => ({ modal: document.querySelector('.mt-modal')?.textContent, popup: document.querySelector('dialog.popup')?.textContent, error: document.querySelector('[role=alert]')?.textContent }))); }
  throw error;
} finally {
  try { if (browser) await browser.close(); }
  finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    if (process.env.KEEP_BROWSER_ARTIFACTS !== '1') cleanupFixture(fixture);
  }
}
