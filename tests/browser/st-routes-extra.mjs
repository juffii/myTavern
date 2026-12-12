/**
 * More of SillyTavern's own server endpoints, answered as ST answers them over myTavern's data: prompt
 * post-processing, the token count and logit bias of chat completion, assets (list, download from a whitelisted
 * host, delete, a character's assets, the /assets/ files), template presets, themes, Quick Reply sets and MovingUI
 * presets saved the ST way, recent chats, background folders and the image metadata index, character stats, chat
 * backups, and the model and credit lists' answers without a key. Server only: no browser, nothing from the
 * internet (the asset download is served by this test on localhost, which ST's whitelist has).
 */
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { prepareFixture } from './prepare.ts';
import { cleanupFixture } from './cleanup.mjs';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-st-routes-extra-'));
const { stDir, appDir, userDir } = await prepareFixture(fixture);
// a character's own music, as ST keeps it beside its card
fs.mkdirSync(path.join(userDir, 'characters', 'RefactorTest', 'bgm'), { recursive: true });
fs.writeFileSync(path.join(userDir, 'characters', 'RefactorTest', 'bgm', 'theme.mp3'), 'mp3');

// the site an asset is downloaded from
const files = http.createServer((req, res) => {
  if (req.url === '/song.mp3') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.end('SONG_BYTES'); return; }
  res.writeHead(404); res.end();
});
// both loopback addresses: `localhost` may resolve to either
files.listen(0);
await once(files, 'listening');
const filesPort = files.address().port;

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
child.stderr.on('data', d => process.stderr.write('[server] ' + d));
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 30000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const answer = async res => {
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, text, json, buf, headers: res.headers };
  };
  const post = async (route, body) => answer(await fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }));
  const get = async route => answer(await fetch(url + route));
  const put = async (route, body) => answer(await fetch(url + route, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  let r;

  // ---- prompt post-processing ----------------------------------------------------------------------------------
  r = await post('/api/backends/chat-completions/process', { type: 'merge', messages: [{ role: 'system', content: 'S1' }, { role: 'system', content: 'S2' }, { role: 'user', name: 'Bob', content: 'hi' }, { role: 'user', content: 'there' }, { role: 'assistant', content: 'yo' }] });
  assert.deepEqual(r.json, { messages: [{ role: 'system', content: 'S1\n\nS2' }, { role: 'user', content: 'Bob: hi\n\nthere' }, { role: 'assistant', content: 'yo' }] });
  r = await post('/api/backends/chat-completions/process', { type: 'strict', messages: [{ role: 'system', content: 'S' }, { role: 'assistant', content: 'A' }, { role: 'system', content: 'late' }] });
  assert.deepEqual(r.json.messages, [{ role: 'system', content: 'S' }, { role: 'user', content: "Let's get started." }, { role: 'assistant', content: 'A' }, { role: 'user', content: 'late' }]);
  r = await post('/api/backends/chat-completions/process', { type: 'single', char_name: 'C', user_name: 'U', messages: [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }] });
  assert.deepEqual(r.json.messages, [{ role: 'user', content: 'U: u\n\nC: a' }]);
  r = await post('/api/backends/chat-completions/process', { type: 'merge', messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:x' } }] }, { role: 'user', content: 'more' }] });
  assert.deepEqual(r.json.messages, [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:x' } }, { type: 'text', text: 'more' }] }], 'images survive the merge');
  assert.deepEqual((await post('/api/backends/chat-completions/process', { type: '', messages: [{ role: 'user', name: 'x', content: 'y' }] })).json.messages, [{ role: 'user', name: 'x', content: 'y' }]);
  assert.deepEqual([(r = await post('/api/backends/chat-completions/process', { type: 'nope', messages: [] })).status, r.json], [400, { error: 'Unknown processing type' }]);
  assert.deepEqual([(r = await post('/api/backends/chat-completions/process', { type: 'merge' })).status, r.json], [400, { error: 'Invalid messages format' }]);

  // ---- token count and logit bias (tiktoken: no download) ------------------------------------------------------
  const ids = async text => (await post('/api/tokenizers/openai/encode?model=gpt-4o', { text })).json.ids;
  const [user, hello, bob, x] = await Promise.all(['user', 'hello world', 'Bob', 'x'].map(ids));
  assert.deepEqual((await post('/api/tokenizers/openai/count?model=gpt-4o', [{ role: 'user', content: 'hello world' }])).json, { token_count: 3 + user.length + hello.length + 3 });
  assert.equal((await post('/api/tokenizers/openai/count?model=gpt-4o', [{ role: 'user', name: 'Bob', content: 'x' }])).json.token_count, 3 + user.length + bob.length + 1 + x.length + 3, 'a name costs one more');
  const old = await Promise.all(['user', 'x'].map(t => post('/api/tokenizers/openai/encode?model=gpt-3.5-turbo-0301', { text: t }).then(a => a.json.ids.length)));
  assert.equal((await post('/api/tokenizers/openai/count?model=gpt-3.5-turbo-0301', [{ role: 'user', content: 'x' }])).json.token_count, 4 + old[0] + old[1] + 3 + 9, "0301's overheads");
  const odd = [{ role: 'user', content: 'héllo' }];
  assert.equal((await post('/api/tokenizers/openai/count?model=nerdstash', odd)).json.token_count, Math.ceil(Buffer.byteLength(JSON.stringify(odd)) / 3.35), 'no tiktoken encoding: ST\'s guess');
  r = await post('/api/backends/chat-completions/bias?model=gpt-4o', [{ text: 'hello world', value: 5 }, { text: '[7, 8]', value: -1 }, { text: '', value: 3 }]);
  assert.deepEqual(r.json, { ...Object.fromEntries(hello.map(id => [id, 5])), 7: -1, 8: -1 });
  assert.deepEqual((await post('/api/backends/chat-completions/bias?model=claude-3-opus', [{ text: 'a', value: 1 }])).json, {}, 'no bias for Claude');
  assert.equal((await post('/api/backends/chat-completions/bias?model=gpt-4o', { text: 'a' })).status, 400);

  // ---- assets --------------------------------------------------------------------------------------------------
  assert.deepEqual((await post('/api/assets/get')).json, {}, 'no assets folder yet');
  const song = `http://localhost:${filesPort}/song.mp3`;
  r = await post('/api/assets/download', { url: song, category: 'bgm', filename: 'song.mp3' });
  assert.deepEqual([r.status, r.text], [200, 'OK']);
  assert.equal(fs.readFileSync(path.join(userDir, 'assets', 'bgm', 'song.mp3'), 'utf8'), 'SONG_BYTES');
  r = await post('/api/assets/get');
  assert.deepEqual(r.json.bgm, ['assets/bgm/song.mp3']); assert.deepEqual(r.json.live2d, []); assert.deepEqual(r.json.vrm, { model: [], animation: [] }); assert.equal(r.json.temp, undefined);
  assert.equal((await get('/assets/bgm/song.mp3')).text, 'SONG_BYTES', 'served at /assets/');
  r = await post('/api/assets/download', { url: song, category: 'character', filename: 'song.mp3' });
  assert.deepEqual([r.status, r.text, r.headers.get('content-type')], [200, 'SONG_BYTES', 'audio/mpeg'], 'a character asset comes back in the answer');
  assert(!fs.existsSync(path.join(userDir, 'assets', 'character', 'song.mp3')));
  assert.equal((await post('/api/assets/download', { url: `http://127.0.0.1:${filesPort}/song.mp3`, category: 'bgm', filename: 'x.mp3' })).status, 404, 'a host not in whitelistImportDomains');
  assert.equal((await post('/api/assets/download', { url: 'not a url', category: 'bgm', filename: 'x.mp3' })).status, 400);
  assert.equal((await post('/api/assets/download', { url: song, category: 'nope', filename: 'x.mp3' })).status, 400);
  assert.deepEqual([(r = await post('/api/assets/download', { url: song, category: 'bgm', filename: 'a b.mp3' })).status, r.text], [400, "Illegal character in filename; only alphanumeric, '_', '-' are accepted."]);
  assert.equal((await post('/api/assets/download', { url: song, category: 'bgm', filename: 'x.js' })).text, 'Forbidden file extension.');
  assert.equal((await post('/api/assets/download', { url: `http://localhost:${filesPort}/missing.mp3`, category: 'bgm', filename: 'm.mp3' })).status, 500);
  assert.equal((await post('/api/assets/delete', { category: 'bgm', filename: 'song.mp3' })).status, 200);
  assert.equal((await post('/api/assets/delete', { category: 'bgm', filename: 'song.mp3' })).status, 400, 'an asset that is not there');
  assert.equal((await post('/api/assets/delete', { category: 'bgm', filename: '../x.mp3' })).status, 400);
  assert.deepEqual((await post('/api/assets/character?name=RefactorTest&category=bgm')).json, ['/characters/RefactorTest/bgm/theme.mp3']);
  assert.deepEqual((await post('/api/assets/character?name=RefactorTest&category=ambient')).json, []);
  assert.equal((await post('/api/assets/character?category=bgm')).status, 400);
  assert.equal((await post('/api/assets/character?name=RefactorTest&category=nope')).status, 400);

  // ---- template presets ----------------------------------------------------------------------------------------
  assert.deepEqual((await post('/api/presets/save', { apiId: 'instruct', name: 'My Instruct', preset: { name: 'My Instruct', input_sequence: '### I' } })).json, { name: 'My Instruct' });
  assert.equal((await get('/api/templates/instruct')).json.find(t => t.name === 'My Instruct').data.input_sequence, '### I');
  assert.equal((await post('/api/presets/save', { apiId: 'sysprompt', name: 'Sys', preset: { name: 'Sys', content: 'c' } })).status, 200);
  assert.equal((await post('/api/presets/delete', { apiId: 'instruct', name: 'My Instruct' })).status, 200);
  assert.equal((await post('/api/presets/delete', { apiId: 'instruct', name: 'My Instruct' })).status, 404);
  assert.equal((await post('/api/presets/save', { apiId: 'novel', name: 'N', preset: {} })).status, 400);
  assert.deepEqual((await post('/api/presets/restore', { apiId: 'context', name: 'Default' })).json, { isDefault: false, preset: {} });

  // ---- themes, Quick Reply sets, MovingUI presets ----------------------------------------------------------------
  assert.equal((await post('/api/themes/save', { name: 'Dusk', main_text_color: 'rgb(1, 2, 3)' })).text, 'OK');
  assert.equal((await get('/api/themes')).json.find(t => t.name === 'Dusk').data.main_text_color, 'rgb(1, 2, 3)');
  assert.equal((await post('/api/themes/save', {})).status, 400);
  assert.equal((await post('/api/themes/delete', { name: 'Dusk' })).status, 200);
  assert.equal((await post('/api/themes/delete', { name: 'Dusk' })).status, 404);
  assert.equal((await post('/api/quick-replies/save', { version: 2, name: 'ST Set', qrList: [{ id: 1, label: 'Hi', message: '/echo hi' }] })).text, 'OK');
  assert.equal((await get('/api/quick-replies')).json.find(s => s.name === 'ST Set').data.qrList[0].message, '/echo hi');
  assert.equal((await post('/api/quick-replies/delete', { name: 'ST Set' })).status, 200);
  assert.equal((await get('/api/quick-replies')).json.some(s => s.name === 'ST Set'), false);
  assert.equal((await post('/api/quick-replies/delete', { name: 'ST Set' })).status, 200, 'ST answers 200 for a set that is not there');
  assert.equal((await post('/api/moving-ui/save', { name: 'Layout', movingUIState: { sheld: { top: 1 } } })).text, 'OK');
  assert.deepEqual((await get('/api/templates/movingUI')).json.find(t => t.name === 'Layout').data.movingUIState, { sheld: { top: 1 } });

  // ---- recent chats --------------------------------------------------------------------------------------------
  const header = { user_name: 'User', character_name: 'RefactorTest', chat_metadata: { integrity: 'R', note: 'meta' } };
  const msgs = (n, tag) => Array.from({ length: n }, (_, i) => ({ name: i % 2 ? 'RefactorTest' : 'User', is_user: i % 2 === 0, mes: `${tag} word${i} more`, send_date: '2026-01-01T00:00:00.000Z' }));
  await put('/api/chats/RefactorTest.png/r1', { header, messages: msgs(2, 'r1') });
  await new Promise(resolve => setTimeout(resolve, 30));
  await put('/api/chats/RefactorTest.png/r2', { header, messages: msgs(4, 'r2') });
  // a second save of r1 later: its earlier version is kept with the chat backups
  await new Promise(resolve => setTimeout(resolve, 30));
  await put('/api/chats/RefactorTest.png/r1', { header, messages: msgs(3, 'r1') });
  r = await post('/api/chats/recent', {});
  assert.deepEqual(r.json.slice(0, 2).map(c => [c.file_name, c.avatar, c.chat_items]), [['r1.jsonl', 'RefactorTest.png', 3], ['r2.jsonl', 'RefactorTest.png', 4]]);
  assert.equal(r.json[0].chat_metadata, undefined);
  r = await post('/api/chats/recent', { max: 1, metadata: true, pinned: [{ file_name: 'r2.jsonl', avatar: 'RefactorTest.png' }] });
  assert.deepEqual(r.json.map(c => c.file_name), ['r2.jsonl', 'r1.jsonl'], 'the pinned chat first, max plus the pinned');
  assert.equal(r.json[0].chat_metadata.note, 'meta');

  // ---- backgrounds' folders and image metadata ----------------------------------------------------------------
  const bg = new FormData();
  bg.append('avatar', new Blob([await sharp({ create: { width: 64, height: 32, channels: 3, background: '#cc0000' } }).png().toBuffer()], { type: 'image/png' }), 'bg1.png');
  assert.equal((await answer(await fetch(url + '/api/backgrounds/upload', { method: 'POST', body: bg }))).text, 'bg1.png');
  const folder = (await post('/api/image-metadata/folders/create', { name: ' Warm ' })).json;
  assert.equal(folder.name, 'Warm'); assert.equal(folder.thumbnailFile, ''); assert.match(folder.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual((await post('/api/image-metadata/folders/assign', { id: folder.id, paths: ['backgrounds/bg1.png', 'backgrounds/missing.png'] })).json, { ok: true });
  assert.deepEqual((await post('/api/backgrounds/folders')).json, { folders: [folder], imageFolderMap: { 'bg1.png': [folder.id] } });
  r = await post('/api/image-metadata', { path: 'backgrounds/bg1.png', type: 'bg' });
  assert.equal(r.json.aspectRatio, 2); assert.equal(r.json.isAnimated, false); assert.equal(r.json.dominantColor, '#cc0000'); assert.deepEqual(r.json.folderIds, [folder.id]);
  assert.equal(r.json.thumbnailResolution, 160 * 90); assert.match(r.json.hash, /^[0-9a-f]{64}$/);
  r = await post('/api/image-metadata', { paths: ['backgrounds/bg1.png', '../outside.png', 'backgrounds/none.png'] });
  assert.equal(r.json['backgrounds/bg1.png'].aspectRatio, 2); assert.match(r.json['../outside.png'].error, /outside the user data directory/); assert.equal(r.json['backgrounds/none.png'].error, 'File not found or could not process.');
  assert.equal((await post('/api/image-metadata', { path: 'backgrounds/none.png' })).status, 404);
  assert.equal((await post('/api/image-metadata', {})).status, 400);
  assert.equal((await post('/api/image-metadata/folders/assign', { id: folder.id, paths: ['characters/x.png'] })).status, 500, 'only backgrounds go into folders');
  assert.equal((await post('/api/image-metadata/folders/update', { id: folder.id, name: 'Hot' })).json.name, 'Hot');
  assert.equal((await post('/api/image-metadata/folders/update', { id: 'nope', name: 'x' })).status, 404);
  assert.deepEqual((await post('/api/image-metadata/folders/set-thumbnails', { updates: [{ id: folder.id, thumbnailFile: 'bg1.png' }] })).json, { ok: true });
  // a background renamed or deleted takes its metadata along, as in ST
  assert.equal((await post('/api/backgrounds/rename', { old_bg: 'bg1.png', new_bg: 'bg2.png' })).text, 'ok');
  r = await post('/api/image-metadata/all', { prefix: 'backgrounds/' });
  assert.deepEqual(Object.keys(r.json.images), ['backgrounds/bg2.png']); assert.equal(r.json.folders, undefined);
  assert.equal((await post('/api/image-metadata/folders/get')).json[0].thumbnailFile, 'bg2.png');
  assert.deepEqual((await post('/api/image-metadata/folders/unassign', { id: folder.id, paths: ['backgrounds/bg2.png'] })).json, { ok: true });
  assert.deepEqual((await post('/api/backgrounds/folders')).json.imageFolderMap, {});
  assert.equal((await post('/api/backgrounds/delete', { bg: 'bg2.png' })).text, 'ok');
  assert.deepEqual((await post('/api/image-metadata/all')).json.images, {});
  assert.deepEqual((await post('/api/image-metadata/cleanup')).json, { removed: [], count: 0 });
  assert.deepEqual((await post('/api/image-metadata/folders/delete', { id: folder.id })).json, { ok: true });
  assert.equal((await post('/api/image-metadata/folders/delete', { id: folder.id })).status, 404);

  // ---- character stats -------------------------------------------------------------------------------------------
  r = await post('/api/stats/get');
  const mine = r.json['RefactorTest.png'];
  assert.equal(mine.user_msg_count + mine.non_user_msg_count, 7, 'every message of both chats');
  assert.equal(mine.user_word_count, 4 * 3, 'three words a message'); assert(mine.chat_size > 0 && r.json.timestamp > 0);
  assert(fs.existsSync(path.join(userDir, 'stats.json')));
  assert.equal((await post('/api/stats/update', { mine: 1 })).text, 'OK');
  r = await post('/api/stats/get');
  assert.equal(r.json.mine, 1); assert(r.json.timestamp > 0); assert.equal(r.json['RefactorTest.png'], undefined);
  assert.equal((await post('/api/stats/recreate')).text, 'OK');
  assert.equal((await post('/api/stats/get')).json['RefactorTest.png'].chat_size, mine.chat_size);

  // ---- chat backups ----------------------------------------------------------------------------------------------
  r = await post('/api/backups/chat/get');
  const backup = r.json.find(b => b.file_name.startsWith('chat_chats%2FRefactorTest%2Fr1.'));
  assert(backup, JSON.stringify(r.json.map(b => b.file_name)));
  assert.equal(backup.chat_items, 2, 'the version before the second save'); assert.equal(backup.file_id, backup.file_name.replace(/\.jsonl$/, ''));
  r = await post('/api/backups/chat/download', { name: backup.file_name });
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-disposition'), `attachment; filename="${encodeURI(backup.file_name)}"`);
  assert.equal(r.text.split('\n').length, 3);
  assert.equal((await post('/api/backups/chat/download', { name: 'settings.json' })).status, 400, 'only chat backups');
  assert.equal((await post('/api/backups/chat/download', { name: 'chat_..%2F..%2Fsettings.json' })).status, 400);
  assert.equal((await post('/api/backups/chat/delete', { name: backup.file_name })).status, 200);
  assert.equal((await post('/api/backups/chat/delete', { name: backup.file_name })).status, 404);
  assert.equal((await post('/api/backups/chat/get')).json.some(b => b.file_name === backup.file_name), false);

  // ---- model and credit lists without a key: ST's 400 -----------------------------------------------------------
  for (const route of ['/api/openrouter/credits', '/api/nanogpt/credits', '/api/openai/electronhub/models', '/api/openai/chutes/models/embedding', '/api/openai/nanogpt/models/embedding', '/api/openai/siliconflow/models/embedding', '/api/openai/workers-ai/models/embedding']) {
    assert.equal((await post(route)).status, 400, route);
  }
  assert.deepEqual([(r = await post('/api/nanogpt/models/providers', {})).status, r.json], [400, { supportsProviderSelection: false, providers: [] }]);

  console.log('ST routes (more): prompt processing, token counts, assets, templates, themes, recent chats, image metadata, stats and chat backups answer as SillyTavern does.');
} finally {
  files.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
