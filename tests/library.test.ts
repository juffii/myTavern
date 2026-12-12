import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/server/library';
import { STData } from '../src/server/stdata';
import { normalizeCard } from '../src/core/st/card';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('mytavern-library-')) throw new Error('Unsafe fixture cleanup');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

/** SillyTavern's directory with a character, a world and a preset; a library over it. */
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-library-')); roots.push(root);
  const stDir = path.join(root, 'st');
  const st = new STData(stDir);
  fs.mkdirSync(st.dir('characters'), { recursive: true });
  await st.createCharacter(normalizeCard({ name: 'Seraphina', description: 'From ST' }, 'Seraphina.png'));
  await st.saveWorld('Eldoria', { entries: { 0: { uid: 0, key: ['glade'], content: 'ST lore' } } } as any);
  await st.savePreset('Turing', { temperature: 1 } as any);
  const snapshot = () => Object.fromEntries(['characters/Seraphina.png', 'worlds/Eldoria.json', 'OpenAI Settings/Turing.json']
    .map(f => [f, fs.readFileSync(path.join(stDir, f)).toString('base64')]));
  const before = snapshot();
  const library = new Library(path.join(root, 'app', 'library'), path.join(root, 'app', 'backups'), stDir);
  return { library, root, stDir, unchanged: () => expect(snapshot()).toEqual(before) };
}

describe('library over SillyTavern', () => {
  it('shows SillyTavern characters, world books and presets, and myTavern\'s own first', async () => {
    const { library, unchanged } = await fixture();
    expect((await library.listCharacters()).map(c => c.name)).toEqual(['Seraphina']);
    expect(await library.listWorlds()).toEqual(['Eldoria']);
    expect(await library.listPresets()).toEqual(['Turing']);
    expect((await library.getCharacter('Seraphina.png')).data.description).toBe('From ST');
    await library.saveWorld('Mine', { entries: {} } as any);
    await library.savePreset('Turing', { temperature: 0.5 } as any);
    expect(await library.listWorlds()).toEqual(['Eldoria', 'Mine']);
    expect(await library.listPresets()).toEqual(['Turing']);
    expect((await library.getPreset('Turing'))?.temperature).toBe(0.5);
    unchanged();
  });

  it('saves changes to a SillyTavern character as myTavern\'s copy and keeps its chats here', async () => {
    const { library, root, unchanged } = await fixture();
    const card = await library.getCharacter('Seraphina.png');
    await library.saveCharacter('Seraphina.png', { ...card, data: { ...card.data, description: 'Edited' } });
    expect((await library.getCharacter('Seraphina.png')).data.description).toBe('Edited');
    expect(fs.existsSync(path.join(root, 'app/library/characters/Seraphina.png'))).toBe(true);
    await library.writeChat('Seraphina.png', 'chat 1', { user_name: 'User', character_name: 'Seraphina', chat_metadata: {} } as any, []);
    expect(fs.existsSync(path.join(root, 'app/library/chats/Seraphina/chat 1.jsonl'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'st/chats'))).toBe(false);
    expect((await library.listCharacters())[0]).toMatchObject({ name: 'Seraphina', chatCount: 1 });
    expect((await library.recentChats(5)).map(c => c.avatar)).toEqual(['Seraphina.png']);
    // a new character never takes a SillyTavern card's file name
    expect(await library.createCharacter(normalizeCard({ name: 'Seraphina' }, 'x.png'))).toBe('Seraphina1.png');
    unchanged();
  });

  it('counts usage stats over myTavern\'s chats only, words of Chinese text by character', async () => {
    const { library, stDir } = await fixture();
    await new STData(stDir).writeChat('Seraphina.png', 'st chat', { user_name: 'User', character_name: 'Seraphina', chat_metadata: {} } as any, [{ name: 'User', is_user: true, mes: 'not counted' } as any]);
    const header = { user_name: 'User', character_name: 'Seraphina', chat_metadata: {} } as any;
    await library.writeChat('Seraphina.png', 'chat', header, [
      { name: 'User', is_user: true, mes: '你好，我迷路了', send_date: '2026-08-01T10:00:00Z' },
      { name: 'Seraphina', is_user: false, mes: 'Welcome. 别怕', swipes: ['a', 'b', 'c'], gen_started: '2026-08-01T10:01:00Z', gen_finished: '2026-08-01T10:01:05Z' },
      { name: 'System', is_user: false, is_system: true, mes: 'note' },
    ] as any);
    expect(await library.usageStats()).toEqual({
      total_gen_time: 5000, user_msg_count: 1, non_user_msg_count: 1, user_word_count: 6, non_user_word_count: 3, total_swipe_count: 2,
      date_first_chat: Date.parse('2026-08-01T10:00:00Z'), date_last_chat: Date.parse('2026-08-01T10:01:00Z'),
    });
  });

  it('only hides SillyTavern items that are deleted or renamed', async () => {
    const { library, unchanged } = await fixture();
    expect(await library.renameWorld('Eldoria', 'Eldoria 2')).toBe('Eldoria 2');
    expect(await library.listWorlds()).toEqual(['Eldoria 2']);
    expect((await library.getWorld('Eldoria 2'))?.entries[0].content).toBe('ST lore');
    expect(await library.getWorld('Eldoria')).toBeNull();
    await library.deletePreset('Turing');
    expect(await library.listPresets()).toEqual([]);
    const renamed = await library.renameCharacter('Seraphina.png', 'Sera');
    expect((await library.listCharacters()).map(c => c.avatar)).toEqual([renamed]);
    await library.deleteCharacter(renamed, true);
    expect(await library.listCharacters()).toEqual([]);
    unchanged();
    // hidden items stay hidden after a restart
    const again = new Library(library.root, undefined, library.source.root);
    expect(await again.listWorlds()).toEqual(['Eldoria 2']);
    expect(await again.listPresets()).toEqual([]);
  });

  it('keeps the chats deleted with a character under chats-deleted', async () => {
    const { library, root, unchanged } = await fixture();
    const header = { user_name: 'User', character_name: 'Seraphina', chat_metadata: {} } as any;
    for (const file of ['one', 'two']) await library.writeChat('Seraphina.png', file, header, [{ name: 'User', is_user: true, mes: file } as any]);
    await library.deleteCharacter('Seraphina.png', true);
    expect(fs.existsSync(library.chatDir('Seraphina.png'))).toBe(false);
    const kept = path.join(root, 'app', 'backups', 'chats-deleted', 'Seraphina');
    expect(fs.readdirSync(kept).map(f => f.replace(/\.\d{4}-\d{2}-\d{2}-\d{2}\.jsonl$/, '')).sort()).toEqual(['one', 'two']);
    unchanged();
  });
});

describe('backgrounds (ST /api/backgrounds/upload, rename, delete)', () => {
  it('renames within its extension rules and deletes with a backup', async () => {
    const { library, root } = await fixture();
    await library.saveBackground('sky.png', Buffer.from('a'));
    await library.saveBackground('sea.jpg', Buffer.from('b'));
    expect(await library.renameBackground('sky.png', 'sea.jpg')).toBe(false);
    expect(await library.renameBackground('missing.png', 'x.png')).toBe(false);
    expect(await library.renameBackground('sky.png', 'notes.txt')).toBe(false);
    expect(await library.renameBackground('sky.png', 'Sky at night.png')).toBe(true);
    expect(await library.listBackgrounds()).toEqual(['sea.jpg', 'Sky at night.png']);
    expect(await library.deleteBackground('sea.jpg')).toBe(true);
    expect(await library.deleteBackground('sea.jpg')).toBe(false);
    expect(await library.listBackgrounds()).toEqual(['Sky at night.png']);
    expect(fs.readdirSync(path.join(root, 'app', 'backups', 'backgrounds'))).toHaveLength(1);
  });
});
