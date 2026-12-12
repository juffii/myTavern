/**
 * SillyTavern's own server endpoints that extensions call with fetch (LittleWhiteBox, Tavern Helper, …): the
 * card merge, picture, field, rename, copy, export and delete endpoints, the chat saves with ST's integrity
 * check, chat search, rename and delete, the group endpoints, the preset save, delete and restore, the world
 * info import and delete, and the extension branch list, switch and move. Each must answer as ST does, over
 * myTavern's own files. Server only: no browser.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { prepareFixture } from './prepare.ts';
import { readCardFromPng } from '../../src/server/png.ts';
import { cleanupFixture } from './cleanup.mjs';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-st-routes-'));
const { stDir, appDir, userDir } = await prepareFixture(fixture);

// an extension checked out from a Git repository with a second branch, shallow as ST installs it
const git = (args, cwd) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const work = path.join(fixture, 'ext-work'), remote = path.join(fixture, 'ext-remote.git');
fs.mkdirSync(work);
git(['init', '-q', '-b', 'main'], work);
git(['config', 'user.email', 'test@example.invalid'], work); git(['config', 'user.name', 'Test'], work);
fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify({ display_name: 'Branchy', js: 'index.js' }));
fs.writeFileSync(path.join(work, 'index.js'), '');
git(['add', '.'], work); git(['commit', '-q', '-m', 'first'], work);
fs.writeFileSync(path.join(work, 'index.js'), '// second');
git(['commit', '-q', '-am', 'second'], work);
git(['checkout', '-q', '-b', 'dev'], work);
fs.writeFileSync(path.join(work, 'dev.txt'), 'dev');
git(['add', '.'], work); git(['commit', '-q', '-m', 'dev work'], work);
git(['checkout', '-q', 'main'], work);
git(['clone', '-q', '--bare', work, remote]);
const extensionsDir = path.join(userDir, 'extensions');
fs.mkdirSync(extensionsDir, { recursive: true });
git(['clone', '-q', '--depth', '1', pathToFileURL(remote).href, path.join(extensionsDir, 'branchy')]);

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
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, text, json, headers: res.headers };
  };
  const post = async (route, body) => answer(await fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  const postForm = async (route, form) => answer(await fetch(url + route, { method: 'POST', body: form }));
  const put = async (route, body) => answer(await fetch(url + route, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  const card = async avatar => (await post('/api/characters/get', { avatar_url: avatar }));
  const png = (w, h) => sharp({ create: { width: w, height: h, channels: 4, background: '#c00' } }).png().toBuffer();

  // ---- characters --------------------------------------------------------------------------------
  // a second card through ST's own form
  const created = new FormData();
  created.append('ch_name', 'Second'); created.append('description', 'second card'); created.append('first_mes', 'Hi.');
  assert.equal((await postForm('/api/characters/create', created)).text, 'Second.png');

  // merge-attributes, one card (SillyTavern's card shows through: the merge writes the user's copy)
  let r = await post('/api/characters/merge-attributes', { avatar: 'RefactorTest.png', data: { creator: 'Merged', extensions: { only_me: 1, gone: 'x' } } });
  assert.equal(r.status, 200, r.text); assert.equal(r.text, 'OK');
  let c = (await card('RefactorTest.png')).json;
  assert.equal(c.data.creator, 'Merged'); assert.equal(c.data.extensions.only_me, 1); assert.equal(c.data.description, 'Test character.', 'what the update leaves out stays');
  assert.equal(c.avatar, 'RefactorTest.png');
  assert(fs.existsSync(path.join(userDir, 'characters', 'RefactorTest.png')), 'the merge saved the user\'s copy of the card');
  r = await post('/api/characters/merge-attributes', { avatar: 'RefactorTest.png', data: { extensions: { gone: '__@@UNSET@@__' } } });
  assert.equal(r.status, 200);
  c = (await card('RefactorTest.png')).json;
  assert.equal(c.data.extensions.gone, undefined, 'the sentinel removes the key'); assert.equal(c.data.extensions.only_me, 1);
  r = await post('/api/characters/merge-attributes', { avatar: 'RefactorTest.png', name: '__@@UNSET@@__', spec: 'nope' });
  assert.equal(r.status, 400); assert.deepEqual(r.json, { message: 'Validation failed for RefactorTest.png', error: 'spec' });
  assert.equal((await post('/api/characters/merge-attributes', { avatar: '../RefactorTest.png', data: {} })).status, 400, 'a path in the name is refused');
  r = await post('/api/characters/merge-attributes', { avatar: 'Nope.png', data: {} });
  assert.equal(r.status, 500); assert.equal(r.json.message, 'Unexpected error while saving character.');
  // merge-attributes, many cards: every card where filter.path is set; a listed card that is missing fails alone
  r = await post('/api/characters/merge-attributes', { avatars: [], data: { data: { tags: ['bulk'] } }, filter: { path: 'data.extensions.only_me' } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.updated, ['RefactorTest.png']); assert(r.json.skipped.includes('Second.png')); assert.deepEqual(r.json.failed, []);
  assert.deepEqual((await card('RefactorTest.png')).json.data.tags, ['bulk']);
  r = await post('/api/characters/merge-attributes', { avatars: ['Second.png', 'Missing.png'], data: { data: { creator: 'Bulk' } } });
  assert.deepEqual(r.json, { updated: ['Second.png'], skipped: [], failed: ['Missing.png'] });
  assert.equal((await card('Second.png')).json.data.creator, 'Bulk');
  assert.deepEqual((await post('/api/characters/merge-attributes', { avatars: ['x.txt'], data: {} })).json, { message: 'Invalid avatar filename: x.txt' });
  assert.deepEqual((await post('/api/characters/merge-attributes', { avatars: [], data: [] })).json, { message: 'No valid update data provided.' });

  // edit-attribute
  r = await post('/api/characters/edit-attribute', { avatar_url: 'Second.png', ch_name: 'Second', field: 'creator', value: 'Attr' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await card('Second.png')).json.data.creator, 'Attr');
  r = await post('/api/characters/edit-attribute', { avatar_url: 'Second.png', ch_name: 'Second', field: 'json_data', value: 1 });
  assert.deepEqual([r.status, r.text], [400, 'Error: cannot edit json_data field.']);
  assert.equal((await post('/api/characters/edit-attribute', { avatar_url: 'Second.png', ch_name: 'Second', field: 'no_such_field', value: 1 })).text, 'Error: invalid field.');
  assert.equal((await post('/api/characters/edit-attribute', { avatar_url: 'Second.png', field: 'creator', value: 1 })).text, 'Error: invalid name.');

  // edit-avatar: the picture changes, the card's data stays; ?crop= cuts it
  const picture = new FormData();
  picture.append('avatar_url', 'Second.png'); picture.append('avatar', new Blob([await png(64, 32)], { type: 'image/png' }), 'new.png');
  r = await postForm('/api/characters/edit-avatar', picture);
  assert.equal(r.status, 200, r.text); assert.equal(r.text, 'OK');
  let file = fs.readFileSync(path.join(userDir, 'characters', 'Second.png'));
  assert.deepEqual([(await sharp(file).metadata()).width, (await sharp(file).metadata()).height], [64, 32]);
  assert.equal(readCardFromPng(file).data.creator, 'Attr', 'the card data is kept');
  const cropped = new FormData();
  cropped.append('avatar_url', 'Second.png'); cropped.append('avatar', new Blob([await png(64, 32)], { type: 'image/png' }), 'new.png');
  r = await postForm(`/api/characters/edit-avatar?crop=${encodeURIComponent(JSON.stringify({ x: 0, y: 0, width: 16, height: 16 }))}`, cropped);
  assert.equal(r.status, 200, r.text);
  file = fs.readFileSync(path.join(userDir, 'characters', 'Second.png'));
  assert.equal((await sharp(file).metadata()).width, 16);
  const noFile = new FormData(); noFile.append('avatar_url', 'Second.png');
  assert.deepEqual([(r = await postForm('/api/characters/edit-avatar', noFile)).status, r.text], [400, 'Error: no file uploaded']);
  const noCard = new FormData(); noCard.append('avatar_url', 'Nope.png'); noCard.append('avatar', new Blob([await png(4, 4)]), 'a.png');
  assert.deepEqual([(r = await postForm('/api/characters/edit-avatar', noCard)).status, r.text], [400, 'Error: character file does not exist']);

  // duplicate: ST's `_<n>` names
  assert.deepEqual((await post('/api/characters/duplicate', { avatar_url: 'Second.png' })).json, { path: 'Second_1.png' });
  assert.deepEqual((await post('/api/characters/duplicate', { avatar_url: 'Second_1.png' })).json, { path: 'Second_2.png' });
  assert.equal((await post('/api/characters/duplicate', { avatar_url: 'Nope.png' })).status, 404);
  assert.equal((await card('Second_2.png')).json.data.creator, 'Attr');

  // export: without the favorite mark and the chat
  await post('/api/characters/merge-attributes', { avatar: 'Second.png', fav: true, data: { extensions: { fav: true } } });
  r = await post('/api/characters/export', { avatar_url: 'Second.png', format: 'json' });
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /application\/json/);
  assert.equal(r.json.fav, false); assert.equal(r.json.data.extensions.fav, false); assert.equal(r.json.chat, undefined); assert.equal(r.json.data.creator, 'Attr');
  const exported = await fetch(url + '/api/characters/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ avatar_url: 'Second.png', format: 'png' }) });
  assert.equal(exported.headers.get('content-type'), 'image/png'); assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="Second.png"');
  const exportedCard = readCardFromPng(Buffer.from(await exported.arrayBuffer()));
  assert.equal(exportedCard.data.extensions.fav, false); assert.equal(exportedCard.chat, undefined);
  assert.equal((await post('/api/characters/export', { avatar_url: 'Second.png', format: 'xml' })).status, 400);
  assert.equal((await post('/api/characters/export', { avatar_url: 'Nope.png', format: 'png' })).status, 404);

  // rename and delete
  assert.deepEqual((await post('/api/characters/rename', { avatar_url: 'Second_2.png', new_name: 'Renamed' })).json, { avatar: 'Renamed.png' });
  assert.equal((await card('Renamed.png')).json.name, 'Renamed');
  assert.equal((await card('Second_2.png')).status, 404);
  assert.equal((await post('/api/characters/rename', { avatar_url: 'Renamed.png' })).status, 400);
  assert.equal((await post('/api/characters/delete', { avatar_url: 'Renamed.png', delete_chats: true })).status, 200);
  assert.equal((await card('Renamed.png')).status, 404);
  assert.equal((await post('/api/characters/delete', { avatar_url: 'Renamed.png' })).status, 400, 'a card that is not there');
  assert.equal((await post('/api/characters/delete', { avatar_url: 'a:b.png' })).status, 403, 'a name sanitize changes');

  // ---- chats -------------------------------------------------------------------------------------
  const header = integrity => ({ user_name: 'User', character_name: 'RefactorTest', chat_metadata: { integrity } });
  const messages = [{ name: 'User', is_user: true, mes: 'the dragon breathes fire', send_date: '2026-01-01' }, { name: 'RefactorTest', is_user: false, mes: 'Indeed.', send_date: '2026-01-02' }];
  assert.equal((await put('/api/chats/RefactorTest.png/c1', { header: header('AAA'), messages })).status, 200);
  r = await post('/api/chats/save', { avatar_url: 'RefactorTest.png', file_name: 'c1', chat: [header('BBB'), ...messages] });
  assert.deepEqual([r.status, r.json], [400, { error: 'integrity' }], 'a page that read another chat may not save over it');
  assert.deepEqual((await post('/api/chats/save', { avatar_url: 'RefactorTest.png', file_name: 'c1', chat: [header('BBB'), ...messages], force: true })).json, { ok: true });
  assert.deepEqual((await post('/api/chats/save', { avatar_url: 'RefactorTest.png', file_name: 'c1', chat: [header('BBB'), ...messages] })).json, { ok: true });
  assert.deepEqual((await post('/api/chats/save', { avatar_url: 'RefactorTest.png', file_name: 'c1', chat: [{ chat_metadata: {} }, ...messages] })).json, { ok: true }, 'a chat without an id is not checked');
  assert.equal((await put('/api/chats/RefactorTest.png/c1', { header: header('CCC'), messages })).status, 200, "the page's own save is not checked");

  r = await post('/api/chats/search', { avatar_url: 'RefactorTest.png', query: 'DRAGON fire' });
  assert.equal(r.json.length, 1); assert.equal(r.json[0].file_name, 'c1'); assert.equal(r.json[0].message_count, 2); assert.equal(r.json[0].preview_message, 'Indeed.'); assert.equal(r.json[0].last_mes, '2026-01-02');
  assert.deepEqual((await post('/api/chats/search', { avatar_url: 'RefactorTest.png', query: 'unicorn' })).json, []);
  assert.equal((await post('/api/chats/search', { avatar_url: 'RefactorTest.png', query: 'c1' })).json.length, 1, 'a chat whose name matches');
  assert.equal((await post('/api/chats/search', { avatar_url: 'RefactorTest.png' })).json.length, 1);

  assert.deepEqual((await post('/api/chats/rename', { avatar_url: 'RefactorTest.png', original_file: 'c1.jsonl', renamed_file: 'c2.jsonl' })).json, { ok: true, sanitizedFileName: 'c2' });
  assert.deepEqual([(r = await post('/api/chats/rename', { avatar_url: 'RefactorTest.png', original_file: 'c1.jsonl', renamed_file: 'c3.jsonl' })).status, r.json], [400, { error: true }]);
  assert.deepEqual((await post('/api/chats/delete', { avatar_url: 'RefactorTest.png', chatfile: 'c2' })).json, { ok: true });
  assert.equal((await post('/api/chats/delete', { avatar_url: 'RefactorTest.png', chatfile: 'c2.jsonl' })).status, 400);

  // ---- groups ------------------------------------------------------------------------------------
  r = await post('/api/groups/create', { name: 'Party', members: ['RefactorTest.png'] });
  const group = r.json;
  assert.match(group.id, /^\d+$/); assert.deepEqual(group.chats, [group.id]); assert.equal(group.chat_id, group.id); assert.equal(group.auto_mode_delay, 5); assert.equal(group.generation_mode_join_prefix, '');
  const gheader = integrity => ({ user_name: 'unused', character_name: 'unused', chat_metadata: { integrity } });
  assert.deepEqual((await post('/api/chats/group/save', { id: group.id, chat: [gheader('G1'), messages[0]] })).json, { ok: true });
  assert.equal((await post('/api/chats/group/get', { id: group.id })).json.length, 2);
  assert.deepEqual([(r = await post('/api/chats/group/save', { id: group.id, chat: [gheader('G2'), messages[0]] })).status, r.json], [400, { error: 'integrity' }]);
  assert.deepEqual((await post('/api/chats/group/save', { id: group.id, chat: [gheader('G2'), ...messages], force: true })).json, { ok: true });
  assert.equal((await post('/api/chats/group/save', { chat: [] })).status, 400);
  let listed = (await post('/api/groups/all', {})).json.find(g => g.id === group.id);
  assert(listed.chat_size > 0 && listed.date_last_chat > 0 && typeof listed.date_added === 'number', JSON.stringify(listed));
  assert.equal(listed.create_date, new Date(listed.date_added).toISOString());
  r = await post('/api/chats/group/info', { id: group.id });
  assert.equal(r.json.file_id, group.id); assert.equal(r.json.chat_items, 2); assert.equal(r.json.match, true);
  assert.equal((await post('/api/chats/search', { group_id: group.id, query: 'dragon' })).json.length, 1);
  assert.deepEqual((await post('/api/groups/edit', { ...listed, name: 'Renamed party', chat_metadata: { old: true } })).json, { ok: true });
  listed = (await post('/api/groups/all', {})).json.find(g => g.id === group.id);
  assert.equal(listed.name, 'Renamed party'); assert.equal(listed.chat_metadata, undefined, 'the old group-level metadata is dropped');
  assert.equal((await post('/api/groups/edit', { id: '../x', name: 'x', members: [], chats: [] })).status, 400);
  // a group chat renamed and deleted through ST's endpoints: the group follows
  assert.deepEqual((await post('/api/chats/rename', { is_group: true, original_file: `${group.id}.jsonl`, renamed_file: 'party chat.jsonl' })).json, { ok: true, sanitizedFileName: 'party chat' });
  assert.deepEqual((await post('/api/groups/all', {})).json.find(g => g.id === group.id).chats, ['party chat']);
  assert.deepEqual((await post('/api/chats/group/delete', { id: 'party chat' })).json, { ok: true });
  assert.equal((await post('/api/chats/group/delete', { id: 'party chat' })).status, 400);
  assert.deepEqual((await post('/api/groups/all', {})).json.find(g => g.id === group.id).chats, []);
  // a chat no group lists is written and deleted by its name, as in ST
  assert.deepEqual((await post('/api/chats/group/save', { id: 'orphan', chat: [gheader('O'), messages[0]] })).json, { ok: true });
  assert(fs.existsSync(path.join(userDir, 'group chats', 'orphan.jsonl')));
  assert.deepEqual((await post('/api/chats/group/get', { id: 'orphan' })).json.map(line => line.mes ?? line.chat_metadata.integrity), ['O', messages[0].mes], 'read back by its name');
  assert.deepEqual((await post('/api/chats/group/delete', { id: 'orphan' })).json, { ok: true });
  assert.deepEqual((await post('/api/groups/delete', { id: group.id })).json, { ok: true });
  assert.equal((await post('/api/groups/all', {})).json.some(g => g.id === group.id), false);
  assert.deepEqual((await post('/api/groups/delete', { id: group.id })).json, { ok: true }, 'a group that is gone is still ok');

  // ---- presets -----------------------------------------------------------------------------------
  assert.deepEqual((await post('/api/presets/save', { apiId: 'openai', name: 'From ST', preset: { temperature: 0.5 } })).json, { name: 'From ST' });
  assert.equal((await answer(await fetch(url + '/api/presets/From%20ST'))).json.temperature, 0.5);
  assert.equal((await post('/api/presets/save', { apiId: 'kobold', name: 'K', preset: {} })).status, 400, 'a kind of preset myTavern has no folder for');
  assert.equal((await post('/api/presets/save', { apiId: 'openai', name: 'NoBody' })).status, 400);
  assert.equal((await post('/api/presets/delete', { apiId: 'textgenerationwebui', name: 'From ST' })).status, 400);
  assert.equal((await post('/api/presets/delete', { apiId: 'openai', name: 'From ST' })).status, 200);
  assert.equal((await post('/api/presets/delete', { apiId: 'openai', name: 'From ST' })).status, 404);
  r = await post('/api/presets/restore', { apiId: 'openai', name: 'Default' });
  assert.equal(r.json.isDefault, true); assert(Array.isArray(r.json.preset.prompts) && r.json.preset.prompts.length > 0);
  assert.deepEqual((await post('/api/presets/restore', { apiId: 'openai', name: 'Mine' })).json, { isDefault: false, preset: {} });

  // ---- world info --------------------------------------------------------------------------------
  const book = new FormData();
  book.append('avatar', new Blob([JSON.stringify({ entries: { 0: { uid: 0, key: ['x'], content: 'IMPORTED' } } })], { type: 'application/json' }), 'Imported Book.json');
  assert.deepEqual((await postForm('/api/worldinfo/import', book)).json, { name: 'Imported Book' });
  assert.equal((await post('/api/worldinfo/get', { name: 'Imported Book' })).json.entries[0].content, 'IMPORTED');
  const bad = new FormData(); bad.append('avatar', new Blob(['{"nope":1}']), 'Bad.json');
  assert.deepEqual([(r = await postForm('/api/worldinfo/import', bad)).status, r.text], [400, 'Is not a valid world info file']);
  assert.equal((await post('/api/worldinfo/delete', { name: 'Imported Book' })).status, 200);
  assert.equal((await post('/api/worldinfo/get', { name: 'Imported Book' })).text, '{}');
  assert.equal((await post('/api/worldinfo/delete', { name: 'Imported Book' })).status, 500);

  // ---- extensions --------------------------------------------------------------------------------
  r = await post('/api/extensions/branches', { extensionName: '/branchy' });
  assert.equal(r.status, 200, r.text);
  const names = r.json.map(b => b.name);
  assert(names.includes('main') && names.includes('origin/dev'), names.join());
  assert.equal(r.json.find(b => b.name === 'main').current, true);
  assert.match(r.json.find(b => b.name === 'origin/dev').commit, /^[0-9a-f]{7,}$/);
  assert.equal(git(['rev-parse', '--is-shallow-repository'], path.join(extensionsDir, 'branchy')), 'false', 'the shallow clone was unshallowed');
  assert.equal((await post('/api/extensions/switch', { extensionName: 'branchy', branch: 'origin/dev' })).status, 204);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], path.join(extensionsDir, 'branchy')), 'dev');
  assert.equal((await post('/api/extensions/switch', { extensionName: 'branchy', branch: 'main' })).status, 204);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], path.join(extensionsDir, 'branchy')), 'main');
  assert.deepEqual([(r = await post('/api/extensions/switch', { extensionName: 'branchy', branch: 'nope' })).status, r.text], [404, 'Branch nope does not exist locally']);
  assert.equal((await post('/api/extensions/switch', { extensionName: 'branchy' })).status, 400);
  assert.equal((await post('/api/extensions/branches', { extensionName: 'missing' })).status, 404);
  assert.equal((await post('/api/extensions/move', { extensionName: 'branchy', source: 'local', destination: 'global' })).status, 204);
  assert(fs.existsSync(path.join(appDir, '_extensions', 'branchy', 'manifest.json')) && !fs.existsSync(path.join(extensionsDir, 'branchy')));
  assert((await answer(await fetch(url + '/api/extensions/discover'))).json.some(e => e.name === 'third-party/branchy' && e.type === 'global'));
  assert.equal((await post('/api/extensions/move', { extensionName: 'branchy', source: 'local', destination: 'global' })).status, 404);
  assert.equal((await post('/api/extensions/move', { extensionName: 'branchy', source: 'global', destination: 'global' })).status, 409);
  assert.equal((await post('/api/extensions/move', { extensionName: 'branchy', source: 'global', destination: 'local' })).status, 204);
  assert(fs.existsSync(path.join(extensionsDir, 'branchy', 'manifest.json')));

  console.log('ST routes: cards, chats, groups, presets, world info and extension branches answer as SillyTavern does.');
} finally {
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
  cleanupFixture(fixture);
}
