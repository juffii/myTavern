// Lyra in the real app: the built card's script registers the tools, which read and write cards, world-
// books and presets of an isolated fixture, search them, play a card in a tab of its own and run
// commands; a self-edited script restarts after the reply.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard, normalizeWorldEntry } from '../../src/core/st/card.ts';
import { buildCard } from '../../examples/lyra/build.ts';
import { readCardFromPng } from '../../src/server/png.ts';
import { stDefaultPreset } from '../../src/server/st/index.ts';
import { UPSTREAM, installUpstream, requireUpstream } from './upstream.mjs';

// Lyra's tools are her Tavern Helper script: Tavern Helper is installed as in SillyTavern
requireUpstream('lyra', UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-lyra-'));
const stDir = path.join(fixture, 'st'), data = new STData(stDir);
const built = await buildCard();
await data.createCharacter(normalizeCard(built.card, 'Lyra.png'));
await data.saveWorld('Lyra', { entries: Object.fromEntries(built.world.map(e => [e.uid, e])) });
await data.savePreset('Lyra', built.preset);
await data.createCharacter(normalizeCard({
  name: '测试卡', first_mes: 'Hi', extensions: {
    world: '测试书',
    regex_scripts: [{ id: 'r1', scriptName: '隐藏', findRegex: '/<hide>.*?<\\/hide>/gs', replaceString: '', placement: [2], markdownOnly: false, promptOnly: true, runOnEdit: true }],
    tavern_helper: { scripts: [{ type: 'script', enabled: true, name: 'MVU', id: 's1', content: "import 'https://example.invalid/mvu.js';", info: '', button: { enabled: true, buttons: [] }, data: { keep: 1 } }], variables: {} },
  },
}, '测试卡.png'));
await data.saveWorld('测试书', { entries: {
  0: normalizeWorldEntry({ uid: 0, comment: '世界观', content: '旧的世界观', constant: true, order: 10 }, 0),
  1: normalizeWorldEntry({ uid: 1, comment: '人物', key: ['阿明'], content: '阿明是猎人', mytavern: { lifecycle: 'persistent' } }, 1),
} });
// a book that breaks the prompt cache: a single-turn entry at depth 2 moves every turn
await data.createCharacter(normalizeCard({ name: '缓存卡', first_mes: 'Hi', extensions: { world: '缓存书' } }, '缓存卡.png'));
await data.saveWorld('缓存书', { entries: {
  0: normalizeWorldEntry({ uid: 0, comment: '深度提醒', content: '深度条目：每轮换到新的位置', constant: true, position: 4, depth: 2, order: 10 }, 0),
} });
// a card that needs Tavern Helper (its script marks a chat variable) and Prompt Template (an EJS entry)
await data.createCharacter(normalizeCard({ name: '脚本卡', first_mes: 'Hi', extensions: {
  world: '脚本书',
  tavern_helper: { scripts: [{ type: 'script', enabled: true, name: '标记', id: 's2', content: "await insertOrAssignVariables({ 脚本运行: '是' }, { type: 'chat' });", info: '', button: { enabled: true, buttons: [] }, data: {} }], variables: {} },
} }, '脚本卡.png'));
await data.saveWorld('脚本书', { entries: {
  0: normalizeWorldEntry({ uid: 0, comment: '模板', content: '模板结果：<%= 6 * 7 %>', constant: true, position: 4, depth: 0, order: 10 }, 0),
} });
// a preset as ST writes them, every setting present
await data.savePreset('Default', {
  ...stDefaultPreset(),
  reasoning_effort: 'auto',
  prompts: [{ identifier: 'main', name: 'Main Prompt', content: 'You help.', role: 'system', system_prompt: true }, { identifier: 'chatHistory', name: 'Chat History', marker: true, system_prompt: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 256,
});

installUpstream(path.join(fixture, 'app'), UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);
// Lyra works without asking here (permissions have their own tests): myTavern allows her everything,
// and her own mode is bypassPermissions
fs.mkdirSync(path.join(fixture, 'app', 'default-user', 'storage', 'lyra'), { recursive: true });
fs.writeFileSync(path.join(fixture, 'app', 'default-user', 'storage', 'lyra', 'settings.json'), JSON.stringify({ mode: 'bypassPermissions' }));
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' } });
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject); child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', appPermissions: { 'character:Lyra.png': { name: 'Lyra', grants: [{ kind: '*', name: '*', access: '*' }] } }, presetName: 'Default', maxSteps: 4, extensionSettings: { variables: { global: {} }, tavern_helper: { script: { enabled: { global: true, presets: [], characters: ['Lyra.png', '脚本卡.png'] }, popuped: { presets: [], characters: ['Lyra.png', '测试卡.png', '脚本卡.png'] } } } } }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE'); browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url); await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length === 4);
  await page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    await c.selectCharacterById(c.characters.findIndex(x => x.name === 'Lyra'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'Read'), null, { timeout: 15000 });
  const call = (name, args) => page.evaluate(async ([name, args]) => {
    const r = await window.SillyTavern.getContext().ToolManager.invokeFunctionTool(name, args);
    return r instanceof Error ? `ERROR ${r.message}` : r;
  }, [name, args]);
  const get = p => page.evaluate(async p => (await fetch(p, { cache: 'no-cache' })).json(), p);
  const has = (text, part, label) => assert(text.includes(part), `${label}: expected「${part}」in\n${text}`);
  // Read numbers each line as cat -n does; the file's own text without them
  const plain = text => text.replace(/^ *\d+\t/gm, '');
  // Lyra's own folders, read and written without asking: her home and the chat's scratch folder
  const folders = () => page.evaluate(async () => {
    const f = window.SillyTavern.getContext().files;
    return { ...(await f.folders()), home: await f.storage('lyra') };
  });
  const { scratch, home } = await folders();
  const contextNow = () => page.evaluate(() => window.SillyTavern.getContext().extensionPrompts['lyra-context']?.value ?? '');
  await page.waitForFunction(() => (window.SillyTavern.getContext().extensionPrompts['lyra-context']?.value ?? '').includes('<environment>'), null, { timeout: 15000 });
  for (const part of ['Working directory: none', `Scratch folder of this chat: ${scratch}`, `Your home: ${home}`, "Today's date: "]) has(await contextNow(), part, 'the environment');

  // listing
  has(await call('Glob', {}), 'characters/ 4 character cards', 'root');
  has(await call('Glob', { pattern: 'characters' }), 'Lyra/ ← this chat', 'cards');
  const cardList = await call('Glob', { pattern: 'characters/测试卡' });
  for (const part of ['character.yaml', 'greetings/ 1', 'regex/ 1', '隐藏.txt → prompt', 'scripts/ 1', 'MVU.js', 'Bound worldbook: worldbooks/测试书/ (2 entries)']) has(cardList, part, 'card listing');
  has(await call('Glob', { pattern: 'worldbooks/测试书/*人*' }), 'worldbooks/测试书/ 1 match\n  人物.txt selective', 'glob');
  has(await call('Glob', { pattern: '*.txt', path: 'worldbooks/测试书' }), '2 matches', 'glob with a path');
  has(await call('Glob', { pattern: 'worldbooks/测试书/{人物,世界观}.txt' }), '2 matches', 'glob either name');
  has(await call('Glob', { pattern: 'characters/测*' }), '测试卡/', 'glob names of a root');
  has(await call('Glob', { pattern: 'worldbooks/Lyra' }), `${built.world.length} entries`, 'own worldbook');
  has(await call('Read', { file_path: 'worldbooks/Lyra/Scripting/Registering AI tools.md' }), 'registerFunctionTool', 'read a doc');
  // EJS source the tools read stays source when the chat is sent; ordinary messages are still templates
  assert.deepEqual(await page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    const data = { messages: [{ role: 'tool', content: "<%= 1 + 1 %><% await getwi('没有这个条目') %>" }, { role: 'user', content: '<%= 1 + 1 %>' }] };
    await c.eventSource.emit(c.eventTypes.CHAT_COMPLETION_SETTINGS_READY, data);
    return data.messages.map(m => m.content);
  }), ["<%= 1 + 1 %><% await getwi('没有这个条目') %>", '2']);
  has(await call('Read', { file_path: 'worldbooks/Lyra/Scripting/Registering AI tools.md', limit: 3 }), 'not read: continue with offset: 4', 'partial read says what is left');
  has(await call('Glob', { pattern: 'presets/Lyra' }), 'Lyra.txt', 'own preset');

  // read-before-write, edit, settings
  has(await call('Edit', { file_path: 'worldbooks/测试书/世界观.txt', old_string: '旧的', new_string: '新的' }), 'with Read before changing it', 'unread edit');
  assert.equal(await call('Read', { file_path: 'worldbooks/测试书/世界观.txt' }), '1\t---\n2\tstrategy:\n3\t  type: constant\n4\tposition:\n5\t  order: 10\n6\t---\n7\t旧的世界观', 'Read numbers the lines');
  const edited = await call('Edit', { file_path: 'worldbooks/测试书/世界观.txt', old_string: '旧的', new_string: '新的' });
  has(edited, 'Edited worldbooks/测试书/世界观.txt', 'edit');
  has(edited, 'The change in place (lines 4-7 of 7):\n4\tposition:\n5\t  order: 10\n6\t---\n7\t新的世界观', 'Edit shows the change in place');
  has(await call('Edit', { file_path: 'worldbooks/测试书/世界观.txt', old_string: 'position:\n  order: 10', new_string: 'position:\n  type: at_depth\n  depth: 0\n  order: 20' }), 'Edited', 'edit settings');
  let book = await get('/api/worlds/测试书');
  assert.deepEqual([book.entries[0].content, book.entries[0].order, book.entries[0].position, book.entries[0].depth], ['新的世界观', 20, 4, 0]);
  assert.equal(plain(await call('Read', { file_path: 'worldbooks/测试书/人物.txt' })), '---\nstrategy:\n  type: selective\n  keys: [阿明]\nlifecycle: persistent\n---\n阿明是猎人');
  has(await call('Write', { file_path: 'worldbooks/测试书/人物.txt', content: '---\nstrategy:\n  type: selective\n  keys: [阿明, 猎人]\nposition: { order: 100 }\nlifecycle: persistent\n---\n阿明是猎人' }), 'Settings normalized', 'normalized');
  book = await get('/api/worlds/测试书');
  assert.deepEqual([book.entries[1].key, book.entries[1].mytavern], [['阿明', '猎人'], { lifecycle: 'persistent' }]);
  has(await call('Write', { file_path: 'worldbooks/测试书/新条目.txt', content: '---\nstrategy: { type: selective }\n---\n没有关键词' }), 'warning: selective with no keys', 'save check');
  has(await call('Write', { file_path: 'worldbooks/测试书/坏条目.txt', content: '---\nposition: { depht: 2 }\n---\nx' }), 'unknown setting `position.depht`', 'unknown nested setting');

  // new card, greetings, regexes, scripts
  has(await call('Write', { file_path: 'characters/新卡/character.yaml', content: 'name: 新卡\ncreator: me\nversion: "1"\nworldbook: 新卡书\n' }), 'Created the character card characters/新卡/', 'create card');
  let card = await get('/api/characters/新卡.png');
  assert.deepEqual([card.data.creator, card.data.character_version, card.data.extensions.world], ['me', '1', '新卡书']);
  has(await call('Write', { file_path: 'characters/新卡/greetings/0.txt', content: '【首页】' }), 'Replaced characters/新卡/greetings/0.txt', 'greeting 0');
  has(await call('Write', { file_path: 'characters/新卡/greetings/2.txt', content: 'x' }), 'the next one is greetings/1.txt', 'greeting gap');
  await call('Write', { file_path: 'characters/新卡/greetings/1.txt', content: '第二个开场' });
  has(await call('Delete', { file_path: 'characters/新卡/greetings/0.txt' }), 'moved up one number', 'greeting delete');
  card = await get('/api/characters/新卡.png');
  assert.deepEqual([card.data.first_mes, card.data.alternate_greetings], ['第二个开场', []]);
  const frontend = '---\nfind_regex: 【首页】\nsource: { ai_output: true }\ndestination: { display: false, prompt: false }\n---\n<body><script>let a = ;</script></body>';
  const regexSaved = await call('Write', { file_path: 'characters/新卡/regex/首页.txt', content: frontend });
  has(regexSaved, 'not wrapped in a ``` code block', 'frontend fence');
  has(regexSaved, 'is written into the message text', 'frontend scope');
  card = await get('/api/characters/新卡.png');
  assert.deepEqual([card.data.extensions.regex_scripts[0].scriptName, card.data.extensions.regex_scripts[0].markdownOnly], ['首页', false]);
  has(await call('Move', { file_path: 'characters/新卡/regex/首页.txt', destination: 'characters/新卡/regex/开局页.txt' }), 'Renamed', 'rename regex');
  card = await get('/api/characters/新卡.png');
  assert.equal(card.data.extensions.regex_scripts[0].scriptName, '开局页');

  // scripts and variable entries are ordinary files: the checks on saving know no framework
  const schema = "import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';\nexport const Schema = z.object({ 好感度: z.coerce.number().transform(v => _.clamp(v, 0, 100)) });\n$(() => { registerMvuSchema(Schema); });";
  const checked = [
    await call('Write', { file_path: 'characters/新卡/scripts/变量结构.js', content: `---\n---\n${schema}` }),
    await call('Write', { file_path: 'characters/新卡/scripts/MVU.js', content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';" }),
    await call('Write', { file_path: 'worldbooks/新卡书/[initvar]变量初始化勿开.txt', content: '---\nenabled: false\nstrategy: { type: constant }\n---\n好感度: 150\n' }),
    await call('Write', { file_path: 'worldbooks/新卡书/变量列表.txt', content: '---\nstrategy: { type: constant }\nposition: { type: at_depth, depth: 0 }\n---\n<status><%= getMessageVar("stat_data.好感度") %></status>' }),
    await call('Write', { file_path: 'worldbooks/新卡书/[mvu_update]变量更新规则.txt', content: '---\nstrategy: { type: constant }\n---\n变量更新规则:' }),
  ].join('\n');
  assert(!/(warning|error):.*(schema|initvar|mvu)/i.test(checked), checked);
  // the syntax check loads acorn from the CDN; offline it says so instead
  assert(regexSaved.includes('<script> line 9') || regexSaved.includes('acorn could not be loaded'), regexSaved);
  // parsing data with a card's schema script in the page, as mt-eval would, minus mt-eval
  const parsed = await page.evaluate(async () => {
    const c = SillyTavern.getContext();
    await c.getCharacters();
    // unshallowCharacter puts a new entry in the card's place, as ST's does
    const index = c.characters.findIndex(x => x.name === '新卡');
    await c.unshallowCharacter?.(index);
    const scripts = c.characters[index].data.extensions.tavern_helper.scripts.flatMap(s => (s.type === 'folder' ? s.scripts : [s]));
    const code = scripts.find(s => s.content.includes('registerMvuSchema')).content
      .replace(/import\s*\{[^}]*\}\s*from\s*["'][^"']*mvu_zod[^"']*["'];?/, 'const registerMvuSchema = () => {};');
    const url = URL.createObjectURL(new Blob([`${code}\nexport { Schema as __schema };`], { type: 'text/javascript' }));
    const { __schema: Schema } = await import(url);
    const ok = Schema.safeParse(YAML.parse('好感度: 130'));
    const bad = Schema.safeParse(YAML.parse('好感度: 很高'));
    return { data: ok.data, again: _.isEqual(Schema.parse(ok.data), ok.data), error: bad.success ? '' : z.prettifyError(bad.error) };
  });
  assert.deepEqual([parsed.data, parsed.again, !!parsed.error], [{ 好感度: 100 }, true, true], JSON.stringify(parsed));
  // file history: every change keeps the text before it, under the file's tree path; writing a version back restores it
  const initvar = 'worldbooks/新卡书/[initvar]变量初始化勿开.txt';
  await call('Read', { file_path: initvar });
  await call('Edit', { file_path: initvar, old_string: '150', new_string: '"很高"' });
  const versions = await call('Glob', { pattern: `${home}/history/worldbooks/新卡书/**` });
  has(versions, 'Edit.txt', 'the history keeps the text before the edit');
  has(versions, 'Write (absent).txt', 'and that the file did not exist before it was written');
  const editedFrom = versions.match(/(\d{4}-\d\d-\d\dT[\d-]+ Edit\.txt)/)[1];
  const old = plain(await call('Read', { file_path: `${home}/history/${initvar}/${editedFrom}` }));
  has(old, '好感度: 150', 'a version is read like any file');
  has(await call('Write', { file_path: initvar, content: old }), 'Replaced', 'write a version back');
  has(await call('Read', { file_path: initvar }), '好感度: 150', 'restored text');
  await call('Write', { file_path: 'worldbooks/新卡书/阶段.txt', content: "---\nstrategy: { type: constant }\n---\n<%= getvar('stat_data.好感', { defaults: 0 }) %>" });
  await call('Delete', { file_path: 'worldbooks/新卡书/阶段.txt' });
  const escaped = await call('Write', { file_path: 'characters/新卡/regex/状态栏.txt', content: '---\nfind_regex: <StatusPlaceHolderImpl/>\nsource: { ai_output: true }\ndestination: { display: true, prompt: false }\n---\n```\n<body><script>\nconst a = 1;\ndocument.body.textContent = `\\${a}`;\n</script></body>\n```' });
  assert(escaped.includes('<script> line 12: a template literal has \\${…}') || escaped.includes('acorn could not be loaded'), escaped);
  has(await call('Move', { file_path: 'characters/新卡/scripts/MVU.js', destination: 'characters/新卡/scripts/框架/MVU.js' }), 'Moved', 'script into folder');
  card = await get('/api/characters/新卡.png');
  assert.deepEqual(card.data.extensions.tavern_helper.scripts.map(s => s.type === 'folder' ? `${s.name}/${s.scripts.map(x => x.name)}` : s.name), ['变量结构', '框架/MVU']);
  // fields the files do not show are kept
  await call('Read', { file_path: 'characters/测试卡/scripts/MVU.js' });
  await call('Edit', { file_path: 'characters/测试卡/scripts/MVU.js', old_string: 'example.invalid', new_string: 'example.org' });
  card = await get('/api/characters/测试卡.png');
  assert.deepEqual([card.data.extensions.tavern_helper.scripts[0].id, card.data.extensions.tavern_helper.scripts[0].data], ['s1', { keep: 1 }]);

  // the card carries its worldbook: on save, and as it is now on export
  card = await get('/api/characters/新卡.png');
  assert(card.data.character_book.entries.length >= 1, 'saved card embeds its worldbook');
  const exported = await get('/api/characters/新卡.png/export?format=json');
  assert.deepEqual(exported.data.character_book.entries.map(e => e.comment).sort(), ['[initvar]变量初始化勿开', '[mvu_update]变量更新规则', '变量列表']);
  const png = readCardFromPng(Buffer.from(await (await fetch(`${url}/api/characters/${encodeURIComponent('新卡.png')}/export?format=png`)).arrayBuffer()));
  assert.equal(png.data.character_book.entries.length, 3);
  // Tavern Helper's worldbook and preset functions keep myTavern's lifecycle setting
  await page.evaluate(async () => {
    await window.TavernHelper.updateWorldbookWith('测试书', wb => wb);
    await window.TavernHelper.updateLorebookEntriesWith('测试书', entries => entries);
  });
  book = await get('/api/worlds/测试书');
  assert.deepEqual(book.entries[1].mytavern, { lifecycle: 'persistent' });

  // worldbook folders: nested paths, moving entries and whole folders
  has(await call('Write', { file_path: 'worldbooks/测试书/地点/城镇/酒馆.txt', content: '---\nstrategy: { type: selective, keys: [酒馆] }\n---\n热闹的酒馆' }), 'Created worldbooks/测试书/地点/城镇/酒馆.txt', 'entry in nested folders');
  has(await call('Glob', { pattern: 'worldbooks/测试书' }), '地点/ 1\n  城镇/ 1\n    酒馆.txt selective', 'nested listing');
  book = await get('/api/worlds/测试书');
  assert.deepEqual(Object.values(book.entries).find(e => e.comment === '酒馆').mytavern, { folder: '地点/城镇' });
  has(await call('Move', { file_path: 'worldbooks/测试书/人物.txt', destination: 'worldbooks/测试书/地点/人物.txt' }), 'Moved to 地点/人物.txt', 'entry into a folder');
  has(await call('Move', { file_path: 'worldbooks/测试书/地点', destination: 'worldbooks/测试书/世界/地点' }), 'Moved the folder with its 2 entries to 世界/地点/', 'move a folder');
  assert.equal(plain(await call('Read', { file_path: 'worldbooks/测试书/世界/地点/人物.txt' })), '---\nstrategy:\n  type: selective\n  keys: [阿明, 猎人]\nlifecycle: persistent\n---\n阿明是猎人', 'a moved entry keeps its settings');
  has(await call('Move', { file_path: 'worldbooks/测试书/世界', before: 'worldbooks/测试书/世界观.txt' }), 'Reordered', 'folder in front of an entry');
  has(await call('Glob', { pattern: 'worldbooks/测试书' }), 'entries\n世界/ 2\n  地点/ 2\n    城镇/ 1\n      酒馆.txt', 'folder first');
  has(await call('Move', { file_path: 'worldbooks/测试书/世界/地点/人物.txt', before: 'worldbooks/测试书/世界观.txt' }), 'before must be in the folder', 'before in another folder');
  await page.evaluate(() => window.TavernHelper.updateWorldbookWith('测试书', wb => wb));
  book = await get('/api/worlds/测试书');
  assert.deepEqual(book.entries[1].mytavern, { lifecycle: 'persistent', folder: '世界/地点' }, 'Tavern Helper keeps the folder');
  has(await call('Move', { file_path: 'worldbooks/测试书/世界/地点/人物.txt', destination: 'worldbooks/测试书/人物.txt' }), 'Moved to 人物.txt', 'back to the top level');
  has(await call('Delete', { file_path: 'worldbooks/测试书/世界/地点/城镇/酒馆.txt' }), 'Deleted', 'delete the last entry of a folder');
  assert(!(await call('Glob', { pattern: 'worldbooks/测试书' })).includes('世界/'), 'a folder without entries is gone');
  // the extension is the entry's type, kept in its title; .txt is left off
  has(await call('Write', { file_path: 'worldbooks/测试书/结构.json', content: '---\nstrategy: { type: constant }\n---\n{"hp": 1,}' }), 'is not valid JSON', 'a .json entry is checked');
  book = await get('/api/worlds/测试书');
  assert(Object.values(book.entries).some(e => e.comment === '结构.json'), 'the title keeps .json');
  has(await call('Move', { file_path: 'worldbooks/测试书/结构.json', destination: 'worldbooks/测试书/结构.yaml' }), 'Moved to 结构.yaml', 'renaming changes the type');
  has(await call('Glob', { pattern: 'worldbooks/测试书' }), '结构.yaml constant', 'listed with its type');
  has(await call('Delete', { file_path: 'worldbooks/测试书/结构.yaml' }), 'Deleted', 'delete the typed entry');
  // a picture on disk becomes an image entry: Read shows it, its content is the caption
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(scratch, '地图.png'), pngBytes);
  has(await call('Move', { file_path: `${scratch}/地图.png`, destination: 'worldbooks/测试书/地图.png' }), 'an image entry', 'a picture on disk into a book');
  assert(!fs.existsSync(path.join(scratch, '地图.png')), 'the picture left its folder');
  has(await call('Glob', { pattern: 'worldbooks/测试书' }), '地图.png image 0 KB', 'listed as an image');
  has(JSON.stringify(await call('Read', { file_path: 'worldbooks/测试书/地图.png' })), 'data:image/png;base64,', 'Read shows the picture');
  has(await call('Write', { file_path: 'worldbooks/测试书/地图.png', content: '---\nstrategy: { type: selective, keys: [地图] }\n---\n王国地图' }), 'Replaced', 'write the caption');
  book = await get('/api/worlds/测试书');
  const mapEntry = Object.values(book.entries).find(e => e.comment === '地图.png');
  assert.equal(mapEntry.content, '王国地图');
  assert(mapEntry.mytavern.image.startsWith('data:image/png;base64,'), 'the picture is kept when the caption is written');
  has(await call('Delete', { file_path: 'worldbooks/测试书/地图.png' }), 'Deleted', 'delete the image entry');

  // presets
  has(await call('Write', { file_path: 'presets/Default/尾部提醒.txt', content: '---\nposition: { type: in_chat, depth: 0 }\nlifecycle: persistent\n---\n记得用工具。' }), 'Created', 'new prompt');
  await page.evaluate(() => window.TavernHelper.updatePresetWith('Default', p => p));
  has(await call('Move', { file_path: 'presets/Default/尾部提醒.txt', before: 'presets/Default/Chat History.txt' }), 'Reordered', 'reorder prompt');
  has(await call('Glob', { pattern: 'presets/Default' }), 'Main Prompt.txt', 'preset listing');
  has(await call('Write', { file_path: 'presets/Default/新标记.txt', content: '---\nmarker: chatHistory\n---\n' }), 'cannot be created or changed', 'marker');
  const preset = await page.evaluate(() => window.SillyTavern.getContext().getPresetManager().getPresetSettings('Default'));
  assert.deepEqual(preset.prompt_order[0].order.map(o => preset.prompts.find(p => p.identifier === o.identifier).name), ['Main Prompt', '尾部提醒', 'Chat History']);
  assert.deepEqual(preset.prompts.find(p => p.name === '尾部提醒').mytavern, { lifecycle: 'persistent' }, 'lifecycle kept through updatePresetWith');

  // Grep: a regular expression; a card brings its bound book along
  has(await call('Grep', { pattern: '阿明', path: 'worldbooks/测试书' }), 'worldbooks/测试书/人物.txt', 'grep a book');
  has(await call('Grep', { pattern: '猎人$', path: 'characters/测试卡', output_mode: 'content' }), 'worldbooks/测试书/人物.txt\n  7: 阿明是猎人', 'grep a card with its book');
  has(await call('Grep', { pattern: 'REGISTERFUNCTIONTOOL', path: 'worldbooks/Lyra', '-i': true }), 'worldbooks/Lyra/Scripting/Registering AI tools.md', 'grep the docs, ignoring case');
  has(await call('Grep', { pattern: '没有这段文字' }), 'No matches for', 'grep everything');
  // a long result goes on page by page
  const broad = await call('Grep', { pattern: 'the', path: 'worldbooks/Lyra', output_mode: 'content' });
  const nextPage = Number(broad.match(/continue with offset: (\d+)/)[1]);
  has(await call('Grep', { pattern: 'the', path: 'worldbooks/Lyra', output_mode: 'content', offset: nextPage }), `(result lines ${nextPage + 1}-`, 'grep pages on');

  // append: a long file written in parts
  await call('Read', { file_path: 'worldbooks/测试书/新条目.txt' });
  has(await call('Write', { file_path: 'worldbooks/测试书/新条目.txt', content: '，第二段', append: true }), 'Appended 4 characters to worldbooks/测试书/新条目.txt', 'append');
  book = await get('/api/worlds/测试书');
  assert.equal(Object.values(book.entries).find(e => e.comment === '新条目').content, '没有关键词，第二段');

  // preset parameters, and a new preset copied from one
  has(await call('Read', { file_path: 'presets/Default/parameters.yaml' }), 'openai_max_context: 16000', 'read parameters');
  has(await call('Edit', { file_path: 'presets/Default/parameters.yaml', old_string: 'openai_max_tokens: 256', new_string: 'openai_max_tokens: 512' }), 'Edited', 'edit parameters');
  assert.equal((await get('/api/presets/Default')).openai_max_tokens, 512);
  has(await call('Write', { file_path: 'presets/Default/parameters.yaml', content: 'temperature: hot' }), 'temperature must be a number', 'bad parameter');
  has(await call('Write', { file_path: 'presets/游玩/parameters.yaml', content: 'copy_from: Default\ntemperature: 0.8' }), 'Created the preset 游玩 (a copy of Default)', 'new preset');
  const copied = await get('/api/presets/游玩');
  assert.deepEqual([copied.temperature, copied.openai_max_tokens, copied.prompts.length], [0.8, 512, (await get('/api/presets/Default')).prompts.length]);

  // slash commands
  has(await call('SlashCommand', { command: '/pass 42' }), 'Done. Result:\n42', 'run a command');
  has(await call('SlashCommand', { command: 'pass 42' }), 'starting with /', 'not a command');

  // files on disk, by absolute path: Lyra's own folders need no asking; commands run only from a tool call of the model
  has(await call('Read', { file_path: '笔记.md' }), 'is not in the file tree', 'a relative path without a working directory');
  has(await call('Write', { file_path: `${scratch}/笔记/计划.md`, content: '第一步' }), `Created ${scratch}/笔记/计划.md`, 'write a file');
  has(await call('Glob', { pattern: '**/*.md', path: scratch }), `${scratch}/笔记/计划.md`, 'glob a folder');
  has(await call('Glob', { pattern: `${scratch}/**/计划.md` }), `${scratch}/笔记/计划.md`, 'an absolute pattern');
  has(await call('Glob', { path: `${scratch}/笔记` }), '计划.md 9 bytes', 'a folder listing');
  assert.equal(await call('Read', { file_path: `${scratch}/笔记/计划.md` }), '1\t第一步');
  has(await call('Edit', { file_path: `${scratch}/笔记/计划.md`, old_string: '第一步', new_string: '第一步，第二步' }), 'Edited', 'edit a file');
  has(await call('Move', { file_path: `${scratch}/笔记/计划.md`, destination: `${scratch}/计划.md` }), `Moved ${scratch}/笔记/计划.md to ${scratch}/计划.md`, 'move a file');
  has(await call('Grep', { pattern: '第二步', path: scratch }), `${scratch}/计划.md`, 'grep a folder');
  has(await call('Grep', { pattern: '第二步', path: scratch, output_mode: 'content' }), `${scratch}/计划.md:1:第一步，第二步`, 'grep lines');
  // a file written with \r\n is edited with \n and keeps its \r\n; the history keeps it by its path
  fs.writeFileSync(path.join(scratch, 'crlf.txt'), 'a\r\nb\r\n');
  await call('Read', { file_path: `${scratch}/crlf.txt` });
  has(await call('Edit', { file_path: `${scratch}/crlf.txt`, old_string: 'a\nb', new_string: 'a\nc' }), 'Edited', 'edit across a line end');
  assert.equal(fs.readFileSync(path.join(scratch, 'crlf.txt'), 'utf8'), 'a\r\nc\r\n', 'the line ends are kept');
  has(await call('Glob', { pattern: `${home}/history/files/**/crlf.txt/*` }), 'Edit.txt', 'the history of a file on disk');
  has(await call('Delete', { file_path: `${scratch}/计划.md` }), `Deleted ${scratch}/计划.md`, 'delete a file');
  has(await call('Bash', { command: 'echo hi' }), 'tool call', 'no command outside a tool call');

  // Grep: counts, a glob on file names, and a long line as the text around the match, which Read reads by characters
  has(await call('Grep', { pattern: '阿明', path: 'worldbooks/测试书', output_mode: 'count' }), 'worldbooks/测试书/人物.txt: 2', 'grep counts');
  has(await call('Grep', { pattern: '第二段', path: 'worldbooks/测试书', glob: '*人物*' }), 'No matches for', 'grep filters by file name');
  await call('Write', { file_path: `${scratch}/long.js`, content: `${'a'.repeat(3000)}needle${'b'.repeat(3000)}` });
  has(await call('Grep', { pattern: 'needle', path: `${scratch}/long.js`, output_mode: 'content' }), `${scratch}/long.js:1:[char 2900] …`, 'a long line is shown around its match');
  has(await call('Read', { file_path: `${scratch}/long.js`, char_offset: 2990, char_limit: 30 }), `(characters 2990-3019 of 6006)\n${'a'.repeat(10)}needle${'b'.repeat(14)}\n… (continue with char_offset: 3020)`, 'read by characters');
  await call('Delete', { file_path: `${scratch}/long.js` });

  // working copies: a card and its book out to a folder (the chat's scratch folder's tree/ by default) as real files, changed there as a script would, and back
  fs.writeFileSync(path.join(scratch, '插图.png'), pngBytes);
  await call('Move', { file_path: `${scratch}/插图.png`, destination: 'worldbooks/测试书/插图.png' });
  const cardCopy = await call('Export', { path: 'characters/测试卡' });
  const copies = `${scratch}/tree`;
  has(cardCopy, `of characters/测试卡 to ${copies}/characters/测试卡`, 'export a card');
  has(cardCopy, 'With its bound worldbook: exported', 'the bound book comes along');
  has(cardCopy, '1 image entry was left out', 'pictures are not copied');
  const person = path.join(copies, 'worldbooks', '测试书', '人物.txt');
  assert.equal(fs.readFileSync(person, 'utf8'), plain(await call('Read', { file_path: 'worldbooks/测试书/人物.txt' })), 'a copy is the text Read shows');
  assert(fs.existsSync(path.join(copies, 'characters', '测试卡', 'scripts', 'MVU.js')), 'the card\'s script is a file');
  assert(fs.readdirSync(path.join(home, 'copies')).length === 1, 'the map of the copies is kept in her home');
  assert.deepEqual(fs.readdirSync(copies).sort(), ['characters', 'worldbooks'], 'the folder holds only the copies');
  has(await call('Read', { file_path: `${copies}/worldbooks/测试书/人物.txt` }), '阿明是猎人', 'a copy is read like any file');
  has(await call('Import', { path: 'worldbooks/测试书' }), '0 created, 0 updated, 0 deleted', 'nothing to import yet');
  // another folder: given to Export and Import alike
  const repo = `${home}/卡片仓库`;
  has(await call('Export', { path: 'worldbooks/测试书', folder: repo }), `to ${repo}/worldbooks/测试书`, 'export into a folder');
  fs.writeFileSync(path.join(repo, 'worldbooks', '测试书', '世界观.txt'), fs.readFileSync(path.join(repo, 'worldbooks', '测试书', '世界观.txt'), 'utf8').replace('新的世界观', '新的世界观（仓库）').replace(/\n/g, '\r\n'));
  has(await call('Import', { path: 'worldbooks/测试书', folder: repo }), '0 created, 1 updated', 'import from that folder');
  assert.equal(Object.values((await get('/api/worlds/测试书')).entries).find(e => e.comment === '世界观').content, '新的世界观（仓库）', 'a copy written with \\r\\n comes back with \\n');
  await call('Read', { file_path: 'worldbooks/测试书/世界观.txt' });
  await call('Edit', { file_path: 'worldbooks/测试书/世界观.txt', old_string: '新的世界观（仓库）', new_string: '新的世界观' });
  has(await call('Export', { path: 'worldbooks/测试书' }), 'Exported', 'the default folder again');
  fs.writeFileSync(person, fs.readFileSync(person, 'utf8').replace('阿明是猎人', '阿明是渔夫'));
  fs.mkdirSync(path.join(copies, 'worldbooks', '测试书', '地点'), { recursive: true });
  fs.writeFileSync(path.join(copies, 'worldbooks', '测试书', '地点', '码头.md'), '---\nstrategy:\n  keys: [码头]\n---\n码头在镇子东边');
  fs.writeFileSync(path.join(copies, 'worldbooks', '测试书', '地点', '坏的.md'), '---\nstrategyy: {}\n---\nx');
  const dry = await call('Import', { path: 'worldbooks/测试书', dry_run: true });
  for (const part of ['Nothing was changed', '- update worldbooks/测试书/人物.txt', '- create worldbooks/测试书/地点/码头.md']) has(dry, part, 'dry run');
  assert.equal(Object.values((await get('/api/worlds/测试书')).entries).find(e => e.comment === '人物').content, '阿明是猎人', 'a dry run changes nothing');
  const imported = await call('Import', { path: 'worldbooks/测试书' });
  has(imported, '1 created, 1 updated, 0 deleted', 'import');
  has(imported, '- worldbooks/测试书/地点/坏的.md: ', 'a file that cannot be saved is reported, the others are saved');
  book = await get('/api/worlds/测试书');
  const pier = Object.values(book.entries).find(e => e.comment === '码头.md');
  assert.deepEqual([Object.values(book.entries).find(e => e.comment === '人物').content, pier.content, pier.key, pier.mytavern?.folder], ['阿明是渔夫', '码头在镇子东边', ['码头'], '地点']);
  assert.deepEqual(Object.values(book.entries).find(e => e.comment === '人物').mytavern, { lifecycle: 'persistent' }, 'fields the file does not show are kept');
  // an imported file is known as saved: it can be edited without another read
  has(await call('Edit', { file_path: 'worldbooks/测试书/人物.txt', old_string: '渔夫', new_string: '铁匠' }), 'Edited', 'edit after import');
  // changed on both sides: the copy is not written over myTavern's text, and an export does not drop the copy's change unasked
  fs.writeFileSync(person, fs.readFileSync(person, 'utf8').replace('渔夫', '樵夫'));
  has(await call('Import', { path: 'worldbooks/测试书' }), 'worldbooks/测试书/人物.txt: changed in myTavern since the export', 'conflict');
  has(await call('Export', { path: 'worldbooks/测试书' }), 'changes that were never imported', 'export keeps unimported changes');
  has(await call('Export', { path: 'worldbooks/测试书', discard: true }), 'Exported', 'export with discard');
  has(fs.readFileSync(person, 'utf8'), '阿明是铁匠', 'the copy is myTavern\'s text again');
  // a file deleted from the copy stays unless asked
  fs.unlinkSync(path.join(copies, 'worldbooks', '测试书', '地点', '码头.md')); // fs.rmSync of Node 24 leaves a file with a Chinese name on Windows
  has(await call('Import', { path: 'worldbooks/测试书' }), '[Gone from the copy: 1]', 'a deleted copy is reported');
  has(await call('Import', { path: 'worldbooks/测试书', delete: true }), '0 created, 0 updated, 1 deleted', 'and deleted when asked');
  assert(!Object.values((await get('/api/worlds/测试书')).entries).some(e => e.comment === '码头.md'));
  // a new card from files alone
  fs.mkdirSync(path.join(copies, 'characters', '文件卡', 'greetings'), { recursive: true });
  fs.writeFileSync(path.join(copies, 'characters', '文件卡', 'character.yaml'), 'creator: Lyra\nversion: "0.1"\n');
  fs.writeFileSync(path.join(copies, 'characters', '文件卡', 'description.txt'), '从文件来的卡');
  fs.writeFileSync(path.join(copies, 'characters', '文件卡', 'greetings', '0.txt'), '你好，我是新卡');
  has(await call('Import', { path: 'characters/文件卡' }), '3 created', 'a new card from its files');
  const fresh = (await get(`/api/characters/${encodeURIComponent('文件卡.png')}`)).data;
  assert.deepEqual([fresh.description, fresh.first_mes, fresh.creator], ['从文件来的卡', '你好，我是新卡', 'Lyra']);

  // Lyra's tab through Eval: preview the next prompt (nothing sent), then play turns call by call
  const opened = await call('Eval', { character: 'characters/测试卡', preset: 'presets/游玩', code: 'await tab.start(); const p = await tab.preview("阿明在吗"); return { lore: p.lore, prompt: p.messages.some(m => m.content.includes("新的世界观")) }' });
  has(opened, 'Opened the tab: 测试卡 with the preset 游玩', 'Eval opens the tab');
  has(opened, '测试书/世界观', 'preview lore');
  has(opened, '测试书/人物', 'preview keyword lore');
  has(opened, '"prompt": true', 'preview prompt');
  has(await call('Eval', { code: 'return 1 +' }), 'the code does not parse', 'a syntax error');
  has(await call('Eval', { code: 'throw new Error("故意的")' }), 'The code threw: Error: 故意的', 'an error thrown');
  has(await call('Eval', { code: 'print("消息数", document.querySelectorAll("#chat .mes").length)' }), 'Printed:\n消息数 1', "the page's own document, after a preview put the chat back");
  const turn1 = await call('Eval', { code: 'const t = await tab.send("你好"); return { reply: !!t.reply, error: t.error, cache: t.cache }' });
  has(turn1, 'In the tab: 测试卡', 'a later call goes on in the same tab');
  has(turn1, '"reply": true', 'a turn');
  has(turn1, '"cache": null', 'the first turn has no cache to compare');
  has(await call('Eval', { code: 'const t = await tab.send("继续"); return { complete: t.cache && t.cache.complete }' }), '"complete": true', 'the cache is kept between calls');
  has(await call('Eval', { character: 'characters/测试卡', preset: 'presets/Default', code: 'return 1' }), "is the preset of this chat (Lyra's own)", "Lyra's own preset is refused");
  // the chat is saved like any other (the preview left nothing in it), and the settings stay in the tab
  const waitFor = async (what, get, ok) => {
    for (let i = 0; i < 50; i++) { const v = await get(); if (ok(v)) return v; await new Promise(r => setTimeout(r, 200)); }
    assert.fail(what);
  };
  await waitFor('the chat saved', () => get(`/api/characters/${encodeURIComponent('测试卡.png')}/chats`), l => l.length === 1 && l[0].messageCount === 5);
  has(await call('Glob', { pattern: 'chats/测试卡' }), '.txt 5 messages', 'the chat under chats/');
  assert.equal((await get('/api/settings')).presetName, 'Default');
  // what ST's whole settings save carries stays in the tab too: a global worldbook chosen there, and
  // the built-in extensions the tab runs without
  has(await call('Eval', { code: 'await ctx.executeSlashCommandsWithOptions("/world silent=true 测试书"); await new Promise(r => setTimeout(r, 1500)); return (await ctx.executeSlashCommandsWithOptions("/getglobalbooks")).pipe' }), '测试书', 'a global worldbook chosen in the tab');
  const kept = await get('/api/settings');
  assert.ok(!(kept.globalLorebooks ?? []).includes('测试书'), `the tab's global worldbooks are not saved: ${JSON.stringify(kept.globalLorebooks)}`);
  assert.ok(!(kept.extensionSettings?.disabledExtensions ?? []).includes('context-manager'), `the extensions the tab turns off are not saved: ${JSON.stringify(kept.extensionSettings?.disabledExtensions)}`);
  has(await call('Eval', { code: 'await ctx.executeSlashCommandsWithOptions("/world silent=true state=off 测试书"); return (await ctx.executeSlashCommandsWithOptions("/getglobalbooks")).pipe' }), '[]', 'the tab as it was');
  // without a preset, the open tab's goes on; the cache broken
  const broken = await call('Eval', { character: 'characters/缓存卡', code: 'await tab.start(); await tab.send("你好"); const t = await tab.send("继续"); return t.cache' });
  has(broken, 'Opened the tab: 缓存卡 with the preset 游玩', 'another character card loads the tab anew');
  has(broken, '"complete": false', 'the cache broken');
  has(broken, '缓存书/深度提醒', 'where the cache breaks');
  // a worldbook the tab saves reaches Lyra's page, which reads it anew
  has(await call('Grep', { pattern: '标签页改的', path: 'worldbooks/缓存书' }), 'No matches for', 'not yet changed');
  await call('Eval', { code: 'const b = await ctx.loadWorldInfo("缓存书"); const e = Object.values(b.entries).find(e => e.comment === "深度提醒"); e.content += "（标签页改的）"; await ctx.saveWorldInfo("缓存书", b); return e.content' });
  await waitFor("the change seen in Lyra's page", () => call('Grep', { pattern: '标签页改的', path: 'worldbooks/缓存书' }), r => r.includes('深度提醒'));
  // the tab skips third-party extensions, but not Tavern Helper and Prompt Template: the card's script and EJS run
  const scripted = await call('Eval', { character: 'characters/脚本卡', code: 'const s = await tab.start({ greeting: 0 }); const p = await tab.preview("你好"); return { ejs: p.messages.some(m => m.content.includes("模板结果：42")), vars: s.variables }' });
  has(scripted, '"ejs": true', 'EJS ran in the tab');
  has(scripted, '脚本运行', "the card's script ran in the tab");
  // the browser refuses to open the tab: a notice asks for a click, which opens it
  await page.evaluate(() => {
    const open = window.open;
    let first = true;
    window.open = function (...args) { if (first) { first = false; return null; } return open.apply(window, args); };
  });
  const asked = call('Eval', { restart: true, code: 'return 1' });
  await page.locator('#toast-container .toast-info').click();
  has(await asked, 'Opened the tab: 脚本卡', 'a click on the notice opens the tab');
  // the user closed the tab: the next call opens it again
  await page.evaluate(() => window.SillyTavern.getContext().tab.close());
  has(await call('Eval', { code: 'return 1' }), 'Opened the tab: 脚本卡', 'a closed tab opens again');

  // mt-eval: a page like the tab, from a command; a session goes on between commands
  const mtEval = (args, code) => new Promise(resolve => {
    const run = spawn(process.execPath, ['scripts/mt-eval.mjs', ...args, '-e', code], { windowsHide: true, env: { ...process.env, MYTAVERN_URL: url, MYTAVERN_AUTH: '', MYTAVERN_DATA: path.join(fixture, 'app', 'default-user'), MYTAVERN_BROWSER: executablePath } });
    let out = '';
    run.stdout.on('data', d => { out += d; });
    run.stderr.on('data', d => { out += d; });
    run.on('exit', status => resolve({ status, out }));
  });
  const first = await mtEval(['--session', 'play', '--character', '测试卡', '--preset', '游玩', '--start'], 'const t = await tab.send("你好"); return { reply: !!t.reply, cache: t.cache }');
  assert.equal(first.status, 0, first.out);
  has(first.out, '"reply": true', 'a turn from a command');
  has((await mtEval(['--session', 'play'], 'const t = await tab.send("继续"); return { complete: t.cache && t.cache.complete }')).out, '"complete": true', 'the session goes on');
  has((await mtEval(['--session', 'play', '--close'], '')).out, 'Closed the session play', 'close a session');

  // task list
  const firstTodo = await call('TodoWrite', { todos: [{ content: '写变量结构', status: 'completed' }, { content: '写状态栏', status: 'in_progress' }] });
  has(firstTodo, '[>] 写状态栏', 'todo');
  has(firstTodo, 'Just marked done: "写变量结构"', 'todo completion check');
  assert.ok(!(await call('TodoWrite', { todos: [{ content: '写变量结构', status: 'completed' }, { content: '写状态栏', status: 'in_progress' }] })).includes('Just marked done'), 'todo: an item already done is not checked again');
  const todo = await page.evaluate(() => ({ prompt: window.SillyTavern.getContext().extensionPrompts['lyra-todo']?.value, vars: window.TavernHelper.getVariables({ type: 'chat' }) }));
  has(todo.prompt, '[x] 写变量结构\n[>] 写状态栏', 'todo prompt');
  assert.equal(todo.vars.Lyra.todo.length, 2);

  // Lyra's own scripts: syntax errors are refused, changes apply after the reply
  has(await call('Write', { file_path: 'characters/Lyra/scripts/探针.js', content: 'let = ;' }), 'with a syntax error it is not saved', 'own script syntax');
  has(await call('Write', { file_path: 'characters/Lyra/scripts/探针.js', content: 'window.parent.__lyraProbe = (window.parent.__lyraProbe ?? 0) + 1;' }), 'takes effect after this reply', 'own script deferred');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__lyraProbe), undefined, 'not restarted during the turn');
  await page.evaluate(() => {
    const c = window.SillyTavern.getContext();
    c.eventSource.once(c.eventTypes.CHAT_COMPLETION_PROMPT_READY, data => { window.__lyraPrompt = data.chat.map(m => String(typeof m.content === 'string' ? m.content : JSON.stringify(m.content))); });
  });
  await page.locator('#send_textarea').fill('列出文件');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__lyraProbe === 1, null, { timeout: 15000 });
  // the memory index sits before the chat (after the docs index when the preset sends it), where it stays as the chat grows
  const sent = await page.evaluate(() => window.__lyraPrompt);
  const where = part => sent.findIndex(m => m.includes(part));
  assert(where('<memory-index>') >= 0 && where('<memory-index>') < where('列出文件') && where('<docs-index>') <= where('<memory-index>'), `the memory index is before the chat: ${sent.map(m => m.slice(0, 40)).join(' | ')}`);
  has(sent[where('<memory-index>')], '(nothing saved yet)', 'an empty memory');
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'Read'), null, { timeout: 15000 });
  const chat = await page.evaluate(() => window.SillyTavern.getContext().chat);
  assert(chat.some(m => m.extra?.tool_invocations?.some(t => t.name === 'Read')), 'the agent loop called one of Lyra\'s tools');
  await page.waitForTimeout(1500);
  const lyraChats = await call('Glob', { pattern: 'chats/Lyra/*.txt' });
  const chatFile = lyraChats.match(/^\s+(.+?\.txt) \d+ messages, last /m)?.[1];
  assert(chatFile, lyraChats);
  has(await call('Read', { file_path: `chats/Lyra/${chatFile}` }), '列出文件', 'a chat is read as a file');
  has(await call('Read', { file_path: `chats/Lyra/${chatFile.replace(/\.txt$/, '.variables.yaml')}` }), 'chat:', 'and its variables');
  has(await call('Grep', { pattern: '列出文件', path: 'chats/Lyra' }), chatFile, 'chats are searched');
  has(await call('Write', { file_path: `chats/Lyra/${chatFile}`, content: 'x' }), 'read-only', 'chats are read-only');

  // pictures: Read shows a picture on disk to the model; the loop stores it and the model receives it
  fs.writeFileSync(path.join(scratch, 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const picture = JSON.parse(await call('Read', { file_path: `${scratch}/shot.png` }));
  assert.deepEqual(picture.map(p => p.type), ['text', 'image_url']);
  assert.match(picture[1].image_url.url, /^data:image\/png;base64,/);
  has(picture[0].text, `${scratch}/shot.png`, 'picture text');
  const before = await page.evaluate(() => window.SillyTavern.getContext().chat.length);
  await page.locator('#send_textarea').fill(`[[mock-tool Read ${JSON.stringify({ file_path: `${scratch}/shot.png` })}]]`);
  await page.locator('#send_but').click();
  await page.waitForFunction(n => {
    const chat = window.SillyTavern.getContext().chat;
    return chat.length > n && /张图片/.test(chat.at(-1).mes ?? '') && !document.body.classList.contains('mt-generating');
  }, before, { timeout: 20000 });
  const picTurn = await page.evaluate(n => window.SillyTavern.getContext().chat.slice(n), before);
  const record = picTurn.find(m => m.extra?.tool_invocations?.length).extra.tool_invocations[0];
  assert.match(record.images[0], /^\/user\/images\/tool-results\/tool_\d+_0\.png$/, 'the picture is stored, the chat keeps a link');
  has(picTurn.at(-1).mes, '工具结果带来 1 张图片：image/png', 'the model received the picture');
  assert.equal((await fetch(`${url}${record.images[0]}`)).headers.get('content-type'), 'image/png');
  await page.waitForFunction(() => document.querySelectorAll('#chat .mt_tool_pictures img').length > 0, null, { timeout: 10000 });

  // calls of one step: the read-only ones run together, the write alone, and the results keep the written order
  await call('Write', { file_path: `${scratch}/并行源.md`, content: '第一步' });
  const beforeBatch = await page.evaluate(() => window.SillyTavern.getContext().chat.length);
  const mock = (name, args) => `[[mock-tool ${name} ${JSON.stringify(args)}]]`;
  await page.locator('#send_textarea').fill([mock('Read', { file_path: `${scratch}/并行源.md` }), mock('Grep', { pattern: '阿明', path: 'worldbooks/测试书' }), mock('Write', { file_path: `${scratch}/并行.md`, content: '一' }), mock('Glob', { path: scratch })].join(' '));
  await page.locator('#send_but').click();
  await page.waitForFunction(n => {
    const chat = window.SillyTavern.getContext().chat;
    return chat.length > n && !document.body.classList.contains('mt-generating') && chat.slice(n).some(m => (m.extra?.tool_invocations?.length ?? 0) >= 4);
  }, beforeBatch, { timeout: 20000 });
  const batch = (await page.evaluate(n => window.SillyTavern.getContext().chat.slice(n), beforeBatch)).find(m => m.extra?.tool_invocations?.length).extra.tool_invocations;
  assert.deepEqual(batch.map(c => c.name), ['Read', 'Grep', 'Write', 'Glob'], 'results in the written order');
  has(batch[0].result, '第一步', 'a read of the batch');
  has(batch[1].result, 'worldbooks/测试书/', 'a search of the batch');
  has(batch[2].result, `Created ${scratch}/并行.md`, 'the write between');
  has(batch[3].result, '并行.md', 'a read after the write sees it');

  // memory: saved with the file tools in her home; this chat keeps the index it opened with, the next chat gets the new one
  const memoryNow = () => page.evaluate(() => window.SillyTavern.getContext().extensionPrompts['lyra-memory']?.value ?? '');
  has(await memoryNow(), `${home}/memory/MEMORY.md`, 'the memory index names its file');
  has(await call('Write', { file_path: `${home}/memory/play-setup.md`, content: '作者用「游玩」预设玩测试卡。' }), 'Created', 'save a memory');
  has(await call('Write', { file_path: `${home}/memory/MEMORY.md`, content: '- play-setup.md: 作者玩测试卡用的预设 {{user}}' }), 'Created', 'index it');
  // the user's instructions in her home's LYRA.md come into every chat, from the next one on
  has(await call('Write', { file_path: `${home}/LYRA.md`, content: '回答前先说「好的」。' }), 'Created', 'the user\'s LYRA.md');
  has(await memoryNow(), '(nothing saved yet)', 'the index of this chat does not change under it');
  await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/newchat'));
  await page.waitForFunction(() => (window.SillyTavern.getContext().extensionPrompts['lyra-memory']?.value ?? '').includes('play-setup.md'), null, { timeout: 15000 });
  has(await memoryNow(), '- play-setup.md: 作者玩测试卡用的预设 { {user}}', 'the next chat has the index, with its macros inert');
  await page.waitForFunction(() => (window.SillyTavern.getContext().extensionPrompts['lyra-context']?.value ?? '').includes('LYRA.md'), null, { timeout: 15000 });
  has(await contextNow(), '回答前先说「好的」。', 'the next chat has the user\'s instructions');
  assert.notEqual((await folders()).scratch, scratch, 'a new chat has its own scratch folder');

  // the web: pages on this computer or network cannot be read; a provider without its key says so; with LIVE_WEB=1, the real web
  has(await call('WebFetch', { url: 'http://127.0.0.1/admin' }), 'An IP address cannot be visited', 'no private pages');
  has(await call('WebFetch', { url: 'http://localhost/' }), 'localhost cannot be visited', 'no localhost');
  const patchSettings = body => fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await patchSettings({ webSearch: { provider: 'tavily' } });
  has(await call('WebSearch', { query: '纳西妲' }), 'No API key for tavily', 'a provider without its key');
  await patchSettings({ webSearch: { provider: 'duckduckgo' } });
  if (process.env.LIVE_WEB) {
    const page = await call('WebFetch', { url: 'https://example.com/' });
    for (const part of ['# Example Domain', 'https://example.com/', 'documentation examples']) has(page, part, 'read a page as Markdown');
    const wiki = await call('WebFetch', { url: 'https://en.wikipedia.org/wiki/Lyra' });
    for (const part of ['# Lyra - Wikipedia', '(main text, as Markdown; whole: true gives the whole page)', '](https://en.wikipedia.org/wiki/', '/tool-results/WebFetch-']) has(wiki, part, 'a long article as Markdown, saved whole');
    has(await call('WebSearch', { query: 'Genshin Impact Nahida wiki' }), 'Results for "Genshin Impact Nahida wiki" (duckduckgo):\n1. ', 'search the web');
  }

  // a subagent: the mock calls Agent, whose brief makes the subagent's mock call Write
  const brief = `[[mock-tool Write ${JSON.stringify({ file_path: 'worldbooks/测试书/子代理.txt', content: '---\n---\n子代理写的条目' })}]]`;
  const agentBefore = await page.evaluate(() => window.SillyTavern.getContext().chat.length);
  await page.locator('#send_textarea').fill(`[[mock-tool Agent ${JSON.stringify({ description: '写一个条目', prompt: brief })}]]`);
  await page.locator('#send_but').click();
  await page.waitForFunction(n => {
    const chat = window.SillyTavern.getContext().chat;
    return chat.length > n + 1 && !document.body.classList.contains('mt-generating') && chat.some(m => m.extra?.tool_invocations?.some(t => t.name === 'Agent'));
  }, agentBefore, { timeout: 30000 });
  const agentCall = await page.evaluate(() => window.SillyTavern.getContext().chat.flatMap(m => m.extra?.tool_invocations ?? []).find(t => t.name === 'Agent'));
  for (const part of ['（模拟回复）', '2 requests, 1 tool calls', 'Files it changed (read them again before you edit them): worldbooks/测试书/子代理.txt', 'Its whole transcript: ', '/agents/']) has(agentCall.result, part, 'the subagent report');
  assert.equal(Object.values((await get('/api/worlds/测试书')).entries).find(e => e.comment === '子代理').content, '子代理写的条目', 'the subagent wrote the entry');
  const transcriptFile = agentCall.result.match(/Its whole transcript: (\S+\.md)/)[1];
  const transcriptText = fs.readFileSync(transcriptFile, 'utf8');
  for (const part of ['# Subagent: 写一个条目', '## Task', '### Write (completed)', '## Report']) has(transcriptText, part, 'the transcript');
  // its write is recorded on the agent call, to be undone with the reply
  const recorded = await page.evaluate(() => JSON.stringify(window.SillyTavern.getContext().chat.map(m => m.extra?.mytavern)));
  has(recorded, '"resource":{"kind":"world","name":"测试书"}', 'the subagent\'s change is recorded');
  // the subagent's reads are its own: Lyra has not read the entry it wrote
  has(await call('Edit', { file_path: 'worldbooks/测试书/子代理.txt', old_string: '子代理', new_string: '改过' }), 'with Read before changing it', 'reads are per conversation');
  const usage = fs.readdirSync(path.join(fixture, 'app', 'default-user', 'usage')).map(f => fs.readFileSync(path.join(fixture, 'app', 'default-user', 'usage', f), 'utf8')).join('');
  has(usage, '"source":"agent"', 'the subagent\'s requests are logged as agent');
  // another character: Lyra's script stops and her tools go with it
  const switched = page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    await c.selectCharacterById(c.characters.findIndex(x => x.name === '测试卡'));
  });
  // the card's embedded regex: ST asks whether to allow it
  await page.locator('dialog[open] .popup-button-ok').click();
  await switched;
  await page.waitForFunction(() => !window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'Read'), null, { timeout: 15000 });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} finally {
  await browser?.close(); const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve(); if (child.exitCode === null) child.kill(); await exited;
  cleanupFixture(fixture);
}
