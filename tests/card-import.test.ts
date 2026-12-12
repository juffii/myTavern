import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import { Library } from '../src/server/library';
import { byafChat, byafMacros, cardFormat, importCardFile, normalizeZipEntryPath } from '../src/server/card-import';
import { readCardFromPng, writeCardToPng } from '../src/server/png';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('mytavern-cardimport-')) throw new Error('Unsafe fixture cleanup');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-cardimport-')); roots.push(root);
  const library = new Library(path.join(root, 'library'), undefined, '');
  return { library, root: path.join(root, 'library') };
}

const png = (color = '#f00') => sharp({ create: { width: 4, height: 4, channels: 3, background: color } }).png().toBuffer();
const zip = (files: Record<string, string | Buffer>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : new Uint8Array(v)]))));
const card = (library: Library, avatar: string) => readCardFromPng(fs.readFileSync(library.avatarPath(avatar)));

describe('character card import (ST /api/characters/import)', () => {
  it('takes the format from the extension, else PNG bytes', async () => {
    expect(cardFormat('a.charx', Buffer.from(''))).toBe('charx');
    expect(cardFormat('a.YML', Buffer.from(''))).toBe('yml');
    expect(cardFormat('a', await png())).toBe('png');
    expect(cardFormat('a.txt', Buffer.from('{}'))).toBe('json');
    expect(normalizeZipEntryPath('./assets\\icon.png')).toBe('assets/icon.png');
    expect(normalizeZipEntryPath('../evil.png')).toBeNull();
  });

  it('imports V2 JSON without its favorite mark, and a free file name', async () => {
    const { library } = fixture();
    const json = Buffer.from(JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', chat: 'old', data: { name: 'Aqua', description: 'Goddess', extensions: { fav: true } } }));
    const first = await importCardFile(library, json, 'json');
    const second = await importCardFile(library, json, 'json');
    expect([first.avatar, second.avatar]).toEqual(['Aqua.png', 'Aqua1.png']);
    const raw = card(library, 'Aqua.png');
    expect(raw.data.description).toBe('Goddess');
    expect(raw.data.extensions.fav).toBe(false);
    expect(raw.chat).toBeUndefined();
  });

  it('imports V1 and gradio JSON through ST\'s character form', async () => {
    const { library } = fixture();
    await importCardFile(library, Buffer.from(JSON.stringify({ name: 'Old', description: 'v1', creator_notes: 'Creator\'s notes go here.' })), 'json');
    expect(card(library, 'Old.png').data).toMatchObject({ name: 'Old', description: 'v1', creator_notes: '', extensions: { talkativeness: 0.5, depth_prompt: { depth: 4 } } });
    await importCardFile(library, Buffer.from(JSON.stringify({ char_name: 'Pyg', char_persona: 'persona', char_greeting: 'hi', world_scenario: 'here' })), 'json');
    expect(card(library, 'Pyg.png').data).toMatchObject({ name: 'Pyg', description: 'persona', first_mes: 'hi', scenario: 'here' });
    await expect(importCardFile(library, Buffer.from('{"entries":{}}'), 'json')).rejects.toThrow('Unknown character card format');
  });

  it('imports YAML as ST does (name, context, greeting)', async () => {
    const { library } = fixture();
    const { avatar } = await importCardFile(library, Buffer.from('name: Yam\ncontext: A cook\ngreeting: Hello\n'), 'yaml');
    expect(card(library, avatar).data).toMatchObject({ name: 'Yam', description: 'A cook', first_mes: 'Hello' });
  });

  it('writes a PNG card over a preserved name and keeps its picture', async () => {
    const { library } = fixture();
    const image = writeCardToPng(await png('#0f0'), { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'New Name' } });
    await importCardFile(library, Buffer.from(JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Keep' } })), 'json');
    const { avatar } = await importCardFile(library, image, 'png', { preservedName: 'Keep.png' });
    expect(avatar).toBe('Keep.png');
    expect(card(library, 'Keep.png').data.name).toBe('New Name');
  });

  it('writes a RisuAI card\'s emotion images as sprites and drops them from the card', async () => {
    const { library, root } = fixture();
    const pixel = (await png()).toString('base64');
    await importCardFile(library, Buffer.from(JSON.stringify({ spec: 'chara_card_v3', data: { name: 'Risu', extensions: { risuai: { emotions: [['joy', pixel]], additionalAssets: [] } } } })), 'json');
    expect(fs.existsSync(path.join(root, 'characters', 'Risu', 'joy.png'))).toBe(true);
    expect(card(library, 'Risu.png').data.extensions.risuai).toEqual({});
  });

  it('imports CHARX: icon, sprites, backgrounds and other images where ST puts them', async () => {
    const { library, root } = fixture();
    const icon = await png('#00f');
    const charx = zip({
      'card.json': JSON.stringify({
        spec: 'chara_card_v3', spec_version: '3.0',
        data: {
          name: 'Zip', description: 'From a zip', character_book: { entries: [{ keys: ['k'], content: 'lore' }] },
          assets: [
            { type: 'icon', uri: 'embeded://assets/icon/main.png', name: 'main', ext: 'png' },
            { type: 'emotion', uri: 'embeded://assets/emotion/Happy Face.png', name: 'Happy Face.png', ext: 'png' },
            { type: 'background', uri: '__asset:assets/bg/room.webp', name: 'Room', ext: 'webp' },
            { type: 'other', uri: 'embedded://assets/other/map.png', name: 'Map', ext: 'png' },
            { type: 'x-risu-asset', uri: 'ccdefault:', name: 'skip', ext: 'png' },
          ],
        },
      }),
      'assets/icon/main.png': icon,
      'assets/emotion/Happy Face.png': await png(),
      'assets/bg/room.webp': Buffer.from('webp'),
      'assets/other/map.png': await png(),
    });
    // a self-extracting archive keeps the ZIP after its program
    const { avatar, character } = await importCardFile(library, Buffer.concat([Buffer.from('MZ stub'), charx]), 'charx');
    expect(avatar).toBe('Zip.png');
    expect(character.data.character_book?.entries).toHaveLength(1);
    expect(fs.existsSync(path.join(root, 'characters', 'Zip', 'happy-face.png'))).toBe(true);
    expect(fs.readFileSync(path.join(root, 'characters', 'Zip', 'backgrounds', 'room.webp'), 'utf8')).toBe('webp');
    expect(fs.existsSync(path.join(root, 'user', 'images', 'Zip', 'map.png'))).toBe(true);
    const { data } = await sharp(fs.readFileSync(library.avatarPath(avatar))).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([0, 0, 255]);
  });

  it('imports BYAF: the card, its scenarios as chats, their backgrounds and the other pictures', async () => {
    const { library, root } = fixture();
    const scenario = (title: string, greeting: string, bg?: string) => JSON.stringify({
      title, narrative: 'In {character}\'s house', firstMessages: [{ text: greeting }], exampleMessages: [{ text: '#{user}: hi\n#{character}: hello' }], formattingInstructions: 'Be {character}',
      backgroundImage: bg,
      messages: [
        { type: 'human', text: 'Hi', createdAt: '1' },
        { type: 'ai', outputs: [{ text: 'old', createdAt: '2', activeTimestamp: '2020-01-01' }, { text: 'new', createdAt: '3', activeTimestamp: '2021-01-01' }] },
      ],
    });
    const byaf = zip({
      'manifest.json': JSON.stringify({ characters: ['characters/c1/character.json'], scenarios: ['scenarios/a.json', 'scenarios/b.json'], author: { name: 'Auth', backyardURL: 'https://backyard.ai/x' } }),
      'characters/c1/character.json': JSON.stringify({ name: 'Byte', displayName: 'Byte the Bot', persona: '{character} is a bot', isNSFW: true, loreItems: [{ key: 'a, b', value: 'lore' }], images: [{ path: 'images/main.png' }, { path: 'images/alt.png', label: 'Smile' }] }),
      'characters/c1/images/main.png': await png(),
      'characters/c1/images/alt.png': await png('#0f0'),
      'scenarios/a.json': scenario('First', 'Hello {user}', 'bgs/room.png'),
      'scenarios/b.json': scenario('', 'Other greeting', 'bgs/room.png'),
      'bgs/room.png': await png('#888'),
    });
    const { avatar } = await importCardFile(library, byaf, 'byaf', { userName: 'Me' });
    expect(avatar).toBe('Byte the Bot.png');
    const raw = card(library, avatar);
    expect(raw.data).toMatchObject({ name: 'Byte', description: '{{char}} is a bot', scenario: 'In {{char}}\'s house', first_mes: 'Hello {{user}}', system_prompt: 'Be {{char}}', creator: 'Auth', creator_notes: 'https://backyard.ai/x', tags: ['nsfw'], alternate_greetings: ['Other greeting'] });
    expect(raw.data.mes_example).toBe('<START>\n{{user}}: hi\n{{char}}: hello');
    expect(raw.data.character_book.entries[0].keys).toEqual(['a', 'b']);
    const chats = fs.readdirSync(library.chatDir(avatar));
    expect(chats).toHaveLength(2);
    expect(raw.chat).toBe(chats.find(f => f.startsWith('First - '))!.replace(/\.jsonl$/, ''));
    const lines = fs.readFileSync(path.join(library.chatDir(avatar), chats[0]), 'utf8').split('\n').map(l => JSON.parse(l));
    expect(lines[0].chat_metadata.chat_backgrounds).toEqual(['/user/images/Byte the Bot/Byte the Bot_bg.png']);
    expect(lines.slice(1).map(m => [m.name, m.mes])).toEqual([['Byte', expect.any(String)], ['Me', 'Hi'], ['Byte', 'new']]);
    expect(lines[3]).toMatchObject({ swipes: ['old', 'new'], swipe_id: 1 });
    expect(fs.existsSync(path.join(root, 'user', 'images', 'Byte the Bot', 'Byte the Bot_bg.png'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'characters', 'Byte', 'Smile.png'))).toBe(true);
  });

  it('turns Backyard placeholders into ST macros and keeps message order', () => {
    expect(byafMacros('#{user}: a {character} {{char}}')).toBe('{{user}}: a {{char}} {{char}}');
    const chat = byafChat({ messages: [{ type: 'human', text: 'a', createdAt: 1 }, { type: 'human', text: 'b', createdAt: 2 }, { type: 'ai', outputs: [{ text: 'c', createdAt: 3, activeTimestamp: 3 }] }] }, 'U', 'C', []);
    expect(chat.split('\n').slice(1).map(l => JSON.parse(l).mes)).toEqual(['a', 'b', 'c']);
  });
});
