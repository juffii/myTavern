// Lyra in the real app: the built card's script registers the tools, which read and write cards, world-
// books and presets of an isolated fixture, search them, play-test a card in the sandboxed app and run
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

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-card-writer-'));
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
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', name: 'Main Prompt', content: 'You help.', role: 'system', system_prompt: true }, { identifier: 'chatHistory', name: 'Chat History', marker: true, system_prompt: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 256,
});

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' } });
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject); child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default', trustedScripts: ['Lyra.png'], maxSteps: 4 }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE'); browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url); await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length === 3);
  await page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    await c.selectCharacterById(c.characters.findIndex(x => x.name === 'Lyra'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'list_files'), null, { timeout: 15000 });
  const call = (name, args) => page.evaluate(async ([name, args]) => {
    const r = await window.SillyTavern.getContext().ToolManager.invokeFunctionTool(name, args);
    return r instanceof Error ? `ERROR ${r.message}` : r;
  }, [name, args]);
  const get = p => page.evaluate(async p => (await fetch(p, { cache: 'no-cache' })).json(), p);
  const has = (text, part, label) => assert(text.includes(part), `${label}: expected「${part}」in\n${text}`);

  // listing
  has(await call('list_files', {}), 'characters/ 3 cards', 'root');
  has(await call('list_files', { path: 'characters' }), 'Lyra/ ← this chat', 'cards');
  const cardList = await call('list_files', { path: 'characters/测试卡' });
  for (const part of ['character.yaml', 'greetings/ 1', 'regex/ 1', '隐藏.txt → prompt', 'scripts/ 1', 'MVU.js', 'Bound worldbook: worldbooks/测试书/ (2 entries)']) has(cardList, part, 'card listing');
  has(await call('list_files', { path: 'worldbooks/测试书', match: '人' }), '2 entries, 1 match\n人物.txt selective', 'match');
  has(await call('list_files', { path: 'worldbooks/测试书', match: '人|世界' }), '2 entries, 2 match', 'match either name');
  has(await call('list_files', { path: 'worldbooks/Lyra' }), `${built.world.length} entries`, 'own worldbook');
  has(await call('read_file', { path: 'worldbooks/Lyra/MVU/Schema.md' }), 'registerMvuSchema', 'read a doc');
  // EJS source the tools read stays source when the chat is sent; ordinary messages are still templates
  assert.deepEqual(await page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    const data = { messages: [{ role: 'tool', content: "<%= 1 + 1 %><% await getwi('没有这个条目') %>" }, { role: 'user', content: '<%= 1 + 1 %>' }] };
    await c.eventSource.emit(c.eventTypes.CHAT_COMPLETION_SETTINGS_READY, data);
    return data.messages.map(m => m.content);
  }), ["<%= 1 + 1 %><% await getwi('没有这个条目') %>", '2']);
  has(await call('read_file', { path: 'worldbooks/Lyra/MVU/Schema.md', limit: 3 }), 'not read: continue with offset: 4', 'partial read says what is left');
  has(await call('list_files', { path: 'presets/Lyra' }), 'Lyra.txt', 'own preset');

  // read-before-write, edit, settings
  has(await call('edit_file', { path: 'worldbooks/测试书/世界观.txt', old: '旧的', new: '新的' }), 'with read_file before changing it', 'unread edit');
  assert.equal(await call('read_file', { path: 'worldbooks/测试书/世界观.txt' }), '---\nstrategy:\n  type: constant\nposition:\n  order: 10\n---\n旧的世界观');
  has(await call('edit_file', { path: 'worldbooks/测试书/世界观.txt', old: '旧的', new: '新的' }), 'Edited worldbooks/测试书/世界观.txt', 'edit');
  has(await call('edit_file', { path: 'worldbooks/测试书/世界观.txt', old: 'position:\n  order: 10', new: 'position:\n  type: at_depth\n  depth: 0\n  order: 20' }), 'Edited', 'edit settings');
  let book = await get('/api/worlds/测试书');
  assert.deepEqual([book.entries[0].content, book.entries[0].order, book.entries[0].position, book.entries[0].depth], ['新的世界观', 20, 4, 0]);
  assert.equal(await call('read_file', { path: 'worldbooks/测试书/人物.txt' }), '---\nstrategy:\n  type: selective\n  keys: [阿明]\nlifecycle: persistent\n---\n阿明是猎人');
  has(await call('write_file', { path: 'worldbooks/测试书/人物.txt', content: '---\nstrategy:\n  type: selective\n  keys: [阿明, 猎人]\nposition: { order: 100 }\nlifecycle: persistent\n---\n阿明是猎人' }), 'Settings normalized', 'normalized');
  book = await get('/api/worlds/测试书');
  assert.deepEqual([book.entries[1].key, book.entries[1].mytavern], [['阿明', '猎人'], { lifecycle: 'persistent' }]);
  has(await call('write_file', { path: 'worldbooks/测试书/新条目.txt', content: '---\nstrategy: { type: selective }\n---\n没有关键词' }), 'warning: selective with no keys', 'save check');
  has(await call('write_file', { path: 'worldbooks/测试书/坏条目.txt', content: '---\nposition: { depht: 2 }\n---\nx' }), 'unknown setting `position.depht`', 'unknown nested setting');

  // new card, greetings, regexes, scripts
  has(await call('write_file', { path: 'characters/新卡/character.yaml', content: 'name: 新卡\ncreator: me\nversion: "1"\nworldbook: 新卡书\n' }), 'Created the character card characters/新卡/', 'create card');
  let card = await get('/api/characters/新卡.png');
  assert.deepEqual([card.data.creator, card.data.character_version, card.data.extensions.world], ['me', '1', '新卡书']);
  has(await call('write_file', { path: 'characters/新卡/greetings/0.txt', content: '【首页】' }), 'Replaced characters/新卡/greetings/0.txt', 'greeting 0');
  has(await call('write_file', { path: 'characters/新卡/greetings/2.txt', content: 'x' }), 'the next one is greetings/1.txt', 'greeting gap');
  await call('write_file', { path: 'characters/新卡/greetings/1.txt', content: '第二个开场' });
  has(await call('delete_file', { path: 'characters/新卡/greetings/0.txt' }), 'moved up one number', 'greeting delete');
  card = await get('/api/characters/新卡.png');
  assert.deepEqual([card.data.first_mes, card.data.alternate_greetings], ['第二个开场', []]);
  const frontend = '---\nfind_regex: 【首页】\nsource: { ai_output: true }\ndestination: { display: false, prompt: false }\n---\n<body><script>let a = ;</script></body>';
  const regexSaved = await call('write_file', { path: 'characters/新卡/regex/首页.txt', content: frontend });
  has(regexSaved, 'not wrapped in a ``` code block', 'frontend fence');
  has(regexSaved, 'is written into the message text', 'frontend scope');
  card = await get('/api/characters/新卡.png');
  assert.deepEqual([card.data.extensions.regex_scripts[0].scriptName, card.data.extensions.regex_scripts[0].markdownOnly], ['首页', false]);
  has(await call('try_run', { path: 'characters/新卡/regex/首页.txt', input: '前文【首页】后文' }), '前文<body>', 'try regex');
  has(await call('try_run', { path: 'characters/测试卡/regex/隐藏.txt', input: 'a<hide>b</hide>c' }), 'only what is sent to the AI changes). The result:\nac', 'try prompt regex');
  has(await call('move_file', { from: 'characters/新卡/regex/首页.txt', to: 'characters/新卡/regex/开局页.txt' }), 'Renamed', 'rename regex');
  card = await get('/api/characters/新卡.png');
  assert.equal(card.data.extensions.regex_scripts[0].scriptName, '开局页');

  // MVU: schema script, initvar, check and try_run
  const schema = "import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';\nexport const Schema = z.object({ 好感度: z.coerce.number().transform(v => _.clamp(v, 0, 100)) });\n$(() => { registerMvuSchema(Schema); });";
  await call('write_file', { path: 'characters/新卡/scripts/变量结构.js', content: `---\n---\n${schema}` });
  await call('write_file', { path: 'characters/新卡/scripts/MVU.js', content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';" });
  await call('write_file', { path: 'worldbooks/新卡书/[initvar]变量初始化勿开.txt', content: '---\nenabled: false\nstrategy: { type: constant }\n---\n好感度: 150\n' });
  await call('write_file', { path: 'worldbooks/新卡书/变量列表.txt', content: '---\nstrategy: { type: constant }\nposition: { type: at_depth, depth: 0 }\n---\n<status><%= getMessageVar("stat_data.好感度") %></status>' });
  await call('write_file', { path: 'worldbooks/新卡书/[mvu_update]变量更新规则.txt', content: '---\nstrategy: { type: constant }\n---\n变量更新规则:' });
  let checked = await call('check', { paths: ['characters/新卡'] });
  assert(!checked.includes('do not fit the schema'), checked);
  // the syntax check loads acorn from the CDN; offline it says so instead
  assert(checked.includes('error characters/新卡/regex/开局页.txt: <script> line 9') || checked.includes('acorn could not be loaded'), checked);
  has(await call('try_run', { path: 'characters/新卡/scripts/变量结构.js', input: '好感度: 130' }), '好感度: 100', 'try schema');
  has(await call('try_run', { path: 'worldbooks/新卡书/变量列表.txt', input: 'stat_data:\n  好感度: 7' }), '<status>7</status>', 'try EJS');
  await call('read_file', { path: 'worldbooks/新卡书/[initvar]变量初始化勿开.txt' });
  await call('edit_file', { path: 'worldbooks/新卡书/[initvar]变量初始化勿开.txt', old: '150', new: '"很高"' });
  checked = await call('check', { paths: ['characters/新卡'] });
  has(checked, 'the initial variables do not fit the schema', 'check initvar against the schema');
  // a greeting's <initvar> belongs inside <UpdateVariable>, and is checked against the schema too
  await call('read_file', { path: 'characters/新卡/greetings/0.txt' });
  has(await call('write_file', { path: 'characters/新卡/greetings/0.txt', content: '开场\n<initvar>\n好感度: 5\n</initvar>' }), 'is not inside <UpdateVariable>', 'bare initvar');
  await call('read_file', { path: 'characters/新卡/greetings/0.txt' });
  assert(!(await call('write_file', { path: 'characters/新卡/greetings/0.txt', content: '开场\n<UpdateVariable>\n<initvar>\n好感度: 很低\n</initvar>\n</UpdateVariable>' })).includes('is not inside'));
  has(await call('check', { paths: ['characters/新卡'] }), 'characters/新卡/greetings/0.txt: the initial variables do not fit the schema', 'greeting initvar against the schema');
  await call('write_file', { path: 'worldbooks/新卡书/阶段.txt', content: "---\nstrategy: { type: constant }\n---\n<%= getvar('stat_data.好感', { defaults: 0 }) %>" });
  has(await call('check', { paths: ['characters/新卡'] }), 'it reads stat_data.好感, which is not in the schema ((root) has no 好感; it has: 好感度)', 'EJS paths against the schema');
  await call('delete_file', { path: 'worldbooks/新卡书/阶段.txt' });
  const escaped = await call('write_file', { path: 'characters/新卡/regex/状态栏.txt', content: '---\nfind_regex: <StatusPlaceHolderImpl/>\nsource: { ai_output: true }\ndestination: { display: true, prompt: false }\n---\n```\n<body><script>\nconst a = 1;\ndocument.body.textContent = `\\${a}`;\n</script></body>\n```' });
  assert(escaped.includes('<script> line 12: a template literal has \\${…}') || escaped.includes('acorn could not be loaded'), escaped);
  has(await call('move_file', { from: 'characters/新卡/scripts/MVU.js', to: 'characters/新卡/scripts/框架/MVU.js' }), 'Moved', 'script into folder');
  card = await get('/api/characters/新卡.png');
  assert.deepEqual(card.data.extensions.tavern_helper.scripts.map(s => s.type === 'folder' ? `${s.name}/${s.scripts.map(x => x.name)}` : s.name), ['变量结构', '框架/MVU']);
  // fields the files do not show are kept
  await call('read_file', { path: 'characters/测试卡/scripts/MVU.js' });
  await call('edit_file', { path: 'characters/测试卡/scripts/MVU.js', old: 'example.invalid', new: 'example.org' });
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
  has(await call('write_file', { path: 'worldbooks/测试书/地点/城镇/酒馆.txt', content: '---\nstrategy: { type: selective, keys: [酒馆] }\n---\n热闹的酒馆' }), 'Created worldbooks/测试书/地点/城镇/酒馆.txt', 'entry in nested folders');
  has(await call('list_files', { path: 'worldbooks/测试书' }), '地点/ 1\n  城镇/ 1\n    酒馆.txt selective', 'nested listing');
  book = await get('/api/worlds/测试书');
  assert.deepEqual(Object.values(book.entries).find(e => e.comment === '酒馆').mytavern, { folder: '地点/城镇' });
  has(await call('move_file', { from: 'worldbooks/测试书/人物.txt', to: 'worldbooks/测试书/地点/人物.txt' }), 'Moved to 地点/人物.txt', 'entry into a folder');
  has(await call('move_file', { from: 'worldbooks/测试书/地点', to: 'worldbooks/测试书/世界/地点' }), 'Moved the folder with its 2 entries to 世界/地点/', 'move a folder');
  assert.equal(await call('read_file', { path: 'worldbooks/测试书/世界/地点/人物.txt' }), '---\nstrategy:\n  type: selective\n  keys: [阿明, 猎人]\nlifecycle: persistent\n---\n阿明是猎人', 'a moved entry keeps its settings');
  has(await call('move_file', { from: 'worldbooks/测试书/世界', before: 'worldbooks/测试书/世界观.txt' }), 'Reordered', 'folder in front of an entry');
  has(await call('list_files', { path: 'worldbooks/测试书' }), 'entries\n世界/ 2\n  地点/ 2\n    城镇/ 1\n      酒馆.txt', 'folder first');
  has(await call('move_file', { from: 'worldbooks/测试书/世界/地点/人物.txt', before: 'worldbooks/测试书/世界观.txt' }), 'before must be in the folder', 'before in another folder');
  await page.evaluate(() => window.TavernHelper.updateWorldbookWith('测试书', wb => wb));
  book = await get('/api/worlds/测试书');
  assert.deepEqual(book.entries[1].mytavern, { lifecycle: 'persistent', folder: '世界/地点' }, 'Tavern Helper keeps the folder');
  has(await call('move_file', { from: 'worldbooks/测试书/世界/地点/人物.txt', to: 'worldbooks/测试书/人物.txt' }), 'Moved to 人物.txt', 'back to the top level');
  has(await call('delete_file', { path: 'worldbooks/测试书/世界/地点/城镇/酒馆.txt' }), 'Deleted', 'delete the last entry of a folder');
  assert(!(await call('list_files', { path: 'worldbooks/测试书' })).includes('世界/'), 'a folder without entries is gone');
  // the extension is the entry's type, kept in its title; .txt is left off
  has(await call('write_file', { path: 'worldbooks/测试书/结构.json', content: '---\nstrategy: { type: constant }\n---\n{"hp": 1,}' }), 'is not valid JSON', 'a .json entry is checked');
  book = await get('/api/worlds/测试书');
  assert(Object.values(book.entries).some(e => e.comment === '结构.json'), 'the title keeps .json');
  has(await call('move_file', { from: 'worldbooks/测试书/结构.json', to: 'worldbooks/测试书/结构.yaml' }), 'Moved to 结构.yaml', 'renaming changes the type');
  has(await call('list_files', { path: 'worldbooks/测试书' }), '结构.yaml constant', 'listed with its type');
  has(await call('delete_file', { path: 'worldbooks/测试书/结构.yaml' }), 'Deleted', 'delete the typed entry');
  // a picture of the workspace becomes an image entry: read_file shows it, its content is the caption
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  fs.mkdirSync(path.join(fixture, 'app', 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'app', 'workspace', '地图.png'), pngBytes);
  has(await call('move_file', { from: 'workspace/地图.png', to: 'worldbooks/测试书/地图.png' }), 'an image entry', 'a workspace picture into a book');
  assert(!fs.existsSync(path.join(fixture, 'app', 'workspace', '地图.png')), 'the picture left the workspace');
  has(await call('list_files', { path: 'worldbooks/测试书' }), '地图.png image 0 KB', 'listed as an image');
  has(JSON.stringify(await call('read_file', { path: 'worldbooks/测试书/地图.png' })), 'data:image/png;base64,', 'read_file shows the picture');
  has(await call('write_file', { path: 'worldbooks/测试书/地图.png', content: '---\nstrategy: { type: selective, keys: [地图] }\n---\n王国地图' }), 'Replaced', 'write the caption');
  book = await get('/api/worlds/测试书');
  const mapEntry = Object.values(book.entries).find(e => e.comment === '地图.png');
  assert.equal(mapEntry.content, '王国地图');
  assert(mapEntry.mytavern.image.startsWith('data:image/png;base64,'), 'the picture is kept when the caption is written');
  has(await call('delete_file', { path: 'worldbooks/测试书/地图.png' }), 'Deleted', 'delete the image entry');

  // presets
  has(await call('write_file', { path: 'presets/Default/尾部提醒.txt', content: '---\nposition: { type: in_chat, depth: 0 }\nlifecycle: persistent\n---\n记得用工具。' }), 'Created', 'new prompt');
  await page.evaluate(() => window.TavernHelper.updatePresetWith('Default', p => p));
  has(await call('move_file', { from: 'presets/Default/尾部提醒.txt', before: 'presets/Default/Chat History.txt' }), 'Reordered', 'reorder prompt');
  has(await call('list_files', { path: 'presets/Default' }), 'Main Prompt.txt', 'preset listing');
  has(await call('write_file', { path: 'presets/Default/新标记.txt', content: '---\nmarker: chatHistory\n---\n' }), 'cannot be created or changed', 'marker');
  const preset = await page.evaluate(() => window.SillyTavern.getContext().getPresetManager().getPresetSettings('Default'));
  assert.deepEqual(preset.prompt_order[0].order.map(o => preset.prompts.find(p => p.identifier === o.identifier).name), ['Main Prompt', '尾部提醒', 'Chat History']);
  assert.deepEqual(preset.prompts.find(p => p.name === '尾部提醒').mytavern, { lifecycle: 'persistent' }, 'lifecycle kept through updatePresetWith');

  // search: text or /regex/, a card brings its bound book along
  has(await call('search', { pattern: '阿明', path: 'worldbooks/测试书' }), 'worldbooks/测试书/人物.txt', 'search a book');
  has(await call('search', { pattern: '/猎人$/', path: 'characters/测试卡' }), 'worldbooks/测试书/人物.txt\n  7: 阿明是猎人', 'search a card with its book');
  has(await call('search', { pattern: 'registerMvuSchema', path: 'worldbooks/Lyra' }), 'worldbooks/Lyra/MVU/Schema.md', 'search the knowledge base');
  has(await call('search', { pattern: '没有这段文字' }), 'was not found', 'search everything');

  // append: a long file written in parts
  await call('read_file', { path: 'worldbooks/测试书/新条目.txt' });
  has(await call('write_file', { path: 'worldbooks/测试书/新条目.txt', content: '，第二段', append: true }), 'Appended 4 characters to worldbooks/测试书/新条目.txt', 'append');
  book = await get('/api/worlds/测试书');
  assert.equal(Object.values(book.entries).find(e => e.comment === '新条目').content, '没有关键词，第二段');

  // preset parameters, and a new preset copied from one
  has(await call('read_file', { path: 'presets/Default/parameters.yaml' }), 'openai_max_context: 16000', 'read parameters');
  has(await call('edit_file', { path: 'presets/Default/parameters.yaml', old: 'openai_max_tokens: 256', new: 'openai_max_tokens: 512' }), 'Edited', 'edit parameters');
  assert.equal((await get('/api/presets/Default')).openai_max_tokens, 512);
  has(await call('write_file', { path: 'presets/Default/parameters.yaml', content: 'temperature: hot' }), 'temperature must be a number', 'bad parameter');
  has(await call('write_file', { path: 'presets/游玩/parameters.yaml', content: 'copy_from: Default\ntemperature: 0.8' }), 'Created the preset 游玩 (a copy of Default)', 'new preset');
  const copied = await get('/api/presets/游玩');
  assert.deepEqual([copied.temperature, copied.openai_max_tokens, copied.prompts.length], [0.8, 512, (await get('/api/presets/Default')).prompts.length]);

  // slash commands
  has(await call('run_command', { command: '/pass 42' }), 'Done. Result:\n42', 'run a command');
  has(await call('run_command', { command: 'pass 42' }), 'starting with /', 'not a command');

  // the workspace: plain text files of Lyra's own; commands run only from a tool call of the model
  has(await call('write_file', { path: 'workspace/笔记/计划.md', content: '第一步' }), 'workspace/笔记/计划.md', 'write a workspace file');
  has(await call('list_files', {}), 'workspace/ 1 files', 'root lists the workspace');
  has(await call('list_files', { path: 'workspace' }), '笔记/ 1\n  计划.md 3 chars', 'workspace listing');
  assert.equal(await call('read_file', { path: 'workspace/笔记/计划.md' }), '第一步');
  has(await call('edit_file', { path: 'workspace/笔记/计划.md', old: '第一步', new: '第一步，第二步' }), 'Edited', 'edit a workspace file');
  has(await call('move_file', { from: 'workspace/笔记/计划.md', to: 'workspace/计划.md' }), 'workspace/计划.md', 'move a workspace file');
  has(await call('search', { pattern: '第二步', path: 'workspace' }), 'workspace/计划.md', 'search the workspace');
  has(await call('delete_file', { path: 'workspace/计划.md' }), 'workspace/计划.md', 'delete a workspace file');
  has(await call('shell', { command: 'echo hi' }), 'tool call', 'no command outside a tool call');

  // the play-test sandbox: preview the next prompt (nothing sent), then play a turn with the mock connection
  has(await call('preview_prompt', { card: 'characters/测试卡', preset: 'Default' }), 'not one to play with', 'not the chat\'s own preset');
  const preview = await call('preview_prompt', { card: 'characters/测试卡', preset: '游玩', input: '阿明在吗', match: '新的世界观' });
  has(preview, "The next turn's prompt", 'preview');
  has(preview, '测试书/世界观', 'preview lore');
  has(preview, '测试书/人物', 'preview keyword lore');
  has(preview, '[Where "新的世界观" appears]', 'preview match');
  const turn = await call('playtest', { card: 'characters/测试卡', preset: '游玩', input: '你好' });
  has(turn, 'Turn 1', 'playtest turn');
  has(turn, '[AI reply]', 'playtest reply');
  has(turn, '[Cache] This is the first turn', 'playtest cache, first turn');
  // the whole turn is kept in the workspace, and so is the last preview
  has(turn, 'in workspace/playtest/测试卡/turn-1.txt', 'playtest saved');
  const saved = await call('read_file', { path: 'workspace/playtest/测试卡/turn-1.txt' });
  for (const part of ['[Player input]\n你好', '[AI reply]', '[Variables after the turn]', '[Request sent]', '----- #0 system -----']) has(saved, part, 'saved turn');
  has(preview, 'in workspace/playtest/测试卡/preview.txt', 'preview saved');
  has(await call('read_file', { path: 'workspace/playtest/测试卡/preview.txt' }), '阿明在吗', 'saved preview');
  const turn2 = await call('playtest', { card: 'characters/测试卡', preset: '游玩', input: '继续' });
  has(turn2, 'Turn 2', 'playtest continues');
  has(turn2, "the same up to the previous turn's player input", 'playtest cache kept');
  await call('playtest', { card: 'characters/缓存卡', preset: '游玩', input: '你好' });
  const broken = await call('playtest', { card: 'characters/缓存卡', preset: '游玩', input: '继续' });
  has(broken, "comes before the previous turn's player input", 'playtest cache broken');
  has(broken, 'worldbook entry 缓存书/深度提醒', 'playtest cache source');
  has(await call('playtest', { card: 'characters/测试卡', preset: '游玩', restart: true }), 'Started a playtest', 'playtest restart');
  // the sandbox wrote nothing: no chat for the test card, settings untouched
  assert.deepEqual(await get(`/api/characters/${encodeURIComponent('测试卡.png')}/chats`), []);
  assert.equal((await get('/api/settings')).presetName, 'Default');
  has(await call('read_chat', { card: 'characters/测试卡' }), 'has no chats yet', 'read_chat without chats');

  // task list
  const firstTodo = await call('todo', { todos: [{ content: '写变量结构', status: 'completed' }, { content: '写状态栏', status: 'in_progress' }] });
  has(firstTodo, '[>] 写状态栏', 'todo');
  has(firstTodo, 'Just marked done: "写变量结构"', 'todo completion check');
  assert.ok(!(await call('todo', { todos: [{ content: '写变量结构', status: 'completed' }, { content: '写状态栏', status: 'in_progress' }] })).includes('Just marked done'), 'todo: an item already done is not checked again');
  const todo = await page.evaluate(() => ({ prompt: window.SillyTavern.getContext().extensionPrompts['lyra-todo']?.value, vars: window.TavernHelper.getVariables({ type: 'chat' }) }));
  has(todo.prompt, '[x] 写变量结构\n[>] 写状态栏', 'todo prompt');
  assert.equal(todo.vars.Lyra.todo.length, 2);

  // Lyra's own scripts: syntax errors are refused, changes apply after the reply
  has(await call('write_file', { path: 'characters/Lyra/scripts/探针.js', content: 'let = ;' }), 'with a syntax error it is not saved', 'own script syntax');
  has(await call('write_file', { path: 'characters/Lyra/scripts/探针.js', content: 'window.parent.__cardWriterProbe = (window.parent.__cardWriterProbe ?? 0) + 1;' }), 'takes effect after this reply', 'own script deferred');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__cardWriterProbe), undefined, 'not restarted during the turn');
  await page.locator('#send_textarea').fill('列出文件');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.__cardWriterProbe === 1, null, { timeout: 15000 });
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'list_files'), null, { timeout: 15000 });
  const chat = await page.evaluate(() => window.SillyTavern.getContext().chat);
  assert(chat.some(m => m.extra?.tool_invocations?.some(t => t.name === 'list_files')), 'the agent loop called one of Lyra\'s tools');
  await page.waitForTimeout(1500);
  has(await call('read_chat', { card: 'characters/Lyra' }), ' messages', 'read_chat lists chats');
  has(await call('read_chat', { card: 'characters/Lyra', chat: 'latest' }), '列出文件', 'read_chat shows messages');

  // pictures: read_file shows a workspace picture to the model; the loop stores it and the model receives it
  fs.mkdirSync(path.join(fixture, 'app', 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'app', 'workspace', 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const picture = JSON.parse(await call('read_file', { path: 'workspace/shot.png' }));
  assert.deepEqual(picture.map(p => p.type), ['text', 'image_url']);
  assert.match(picture[1].image_url.url, /^data:image\/png;base64,/);
  has(picture[0].text, 'workspace/shot.png', 'picture text');
  const before = await page.evaluate(() => window.SillyTavern.getContext().chat.length);
  await page.locator('#send_textarea').fill('[[mock-tool read_file {"path":"workspace/shot.png"}]]');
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
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} finally {
  await browser?.close(); const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve(); if (child.exitCode === null) child.kill(); await exited;
  cleanupFixture(fixture);
}
