import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { importBackup, ImportError, isSTSettings, planImport } from '../src/server/sync/import';
import { readZipEntries } from '../src/server/sync/zip';
import { SettingsStore } from '../src/server/settings';
import { SyncStore } from '../src/server/sync/state';
import type { UserContext } from '../src/server/user-context';
import type { STData } from '../src/server/stdata';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const r = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-import-')); roots.push(r); return r; };
const put = (root: string, rel: string, text: string) => {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
};
const read = (root: string, rel: string) => { try { return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8'); } catch { return null; } };

/** A zip of `files` (names as given, `..` and all). */
async function zip(files: Record<string, string>): Promise<Buffer> {
  const z = new JSZip();
  for (const [name, text] of Object.entries(files)) z.file(name, text, { createFolders: false });
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const stream = (data: Buffer) => new Blob([new Uint8Array(data)]).stream();

/** A user as the import sees one: its folder, its pages, its sync; the context it opens again is a real settings store. */
function user(root: string) {
  const published: string[] = [];
  const u = { root, handle: 'import-test', sync: { busy: null, store: new SyncStore(root) }, live: { publish: (e: string) => published.push(e) } };
  const opened = async () => {
    const settings = new SettingsStore(root);
    await settings.load({ available: false } as STData);
    return { settings, library: { listPresets: async () => ['Default'] }, updateCacheRules() {} } as unknown as UserContext;
  };
  return { u: u as unknown as UserContext, published, openUser: opened };
}

describe('reading a backup zip', () => {
  it('lists the entries with their sizes', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'b.zip'), await zip({ 'characters/A.png': 'abc', 'chats/A/c.jsonl': 'x'.repeat(10000) }));
    const entries = await readZipEntries(path.join(dir, 'b.zip'));
    expect(entries.map(e => [e.name, e.size])).toEqual([['characters/A.png', 3], ['chats/A/c.jsonl', 10000]]);
  });

  it('refuses entries that leave the folder', async () => {
    for (const bad of ['../evil.txt', 'chats/../../evil.txt', '/abs/evil.txt', 'C:/evil.txt', 'chats\\..\\..\\evil.txt']) {
      expect(() => planImport([{ name: bad, method: 0, compressedSize: 1, size: 1, crc: 0, offset: 0, directory: false, symlink: false }], { secrets: false }), bad).toThrow(ImportError);
    }
  });

  it('leaves out the sync state, other devices\' safety copies, links and (unticked) secrets; unwraps a folder', () => {
    const e = (name: string, extra: Partial<{ symlink: boolean }> = {}) => ({ name, method: 0, compressedSize: 1, size: 1, crc: 0, offset: 0, directory: false, symlink: false, ...extra });
    const entries = ['default-user/characters/A.png', 'default-user/settings.json', 'default-user/secrets.json', 'default-user/sync/secrets.json', 'default-user/backups/sync/x/files/a', 'default-user/backups/chats/a.jsonl', 'default-user/link'].map(n => e(n, { symlink: n.endsWith('link') }));
    expect(planImport(entries, { secrets: false }).files.map(f => f.rel)).toEqual(['characters/A.png', 'settings.json', 'backups/chats/a.jsonl']);
    expect(planImport(entries, { secrets: true }).files.map(f => f.rel)).toContain('secrets.json');
  });

  it('tells SillyTavern\'s settings.json from myTavern\'s', () => {
    expect(isSTSettings({ power_user: {}, oai_settings: {} })).toBe(true);
    expect(isSTSettings({ version: 2, profiles: [], powerUser: {} })).toBe(false);
    expect(isSTSettings([])).toBe(false);
  });
});

describe('importing a backup', () => {
  it('replaces the data, keeps a copy of what was there, and leaves the keys unless ticked', async () => {
    const root = tmp();
    put(root, 'characters/Old.png', 'old card');
    put(root, 'chats/Old/c.jsonl', 'old chat');
    put(root, 'settings.json', JSON.stringify({ version: 2, profiles: [], presetName: 'Mine' }));
    put(root, 'secrets.json', '{"k":"mine"}');
    put(root, 'backups/chats/kept.jsonl', 'a backup');
    put(root, 'sync/config.json', '{"remotes":[]}');
    const data = await zip({
      'characters/New.png': 'new card', 'worlds/W.json': '{}', 'secrets.json': '{"k":"theirs"}',
      'settings.json': JSON.stringify({ version: 2, profiles: [], presetName: 'Theirs' }), 'sync/config.json': '{"remotes":["theirs"]}',
    });
    const { u, published, openUser } = user(root);
    const result = await importBackup(u, stream(data), { secrets: false, openUser });
    expect(result).toMatchObject({ ok: true, stSettings: false, secrets: false });
    expect(published).toContain('reload');
    expect(read(root, 'characters/New.png')).toBe('new card');
    expect(read(root, 'characters/Old.png')).toBeNull();
    expect(read(root, 'chats/Old/c.jsonl')).toBeNull();
    expect(JSON.parse(read(root, 'settings.json')!).presetName).toBe('Theirs');
    expect(read(root, 'secrets.json')).toBe('{"k":"mine"}');
    expect(read(root, 'sync/config.json')).toBe('{"remotes":[]}');
    expect(read(root, 'backups/chats/kept.jsonl')).toBe('a backup');
    // the copy of what was there: its cards and chats, not the backups or the sync state
    const copy = new JSZip();
    await copy.loadAsync(fs.readFileSync(path.join(root, ...result.backup.split('/'))));
    expect(Object.keys(copy.files).filter(n => !copy.files[n].dir).sort()).toEqual(['characters/Old.png', 'chats/Old/c.jsonl', 'secrets.json', 'settings.json']);
    expect(fs.readdirSync(path.join(root, 'sync', 'tmp'))).toEqual([]);

    const ticked = await importBackup(u, stream(data), { secrets: true, openUser });
    expect(ticked.secrets).toBe(true);
    expect(read(root, 'secrets.json')).toBe('{"k":"theirs"}');
  });

  it('runs SillyTavern\'s settings through the ST import, keeping myTavern\'s settings', async () => {
    const root = tmp();
    put(root, 'settings.json', JSON.stringify({ version: 2, profiles: [{ id: 'mine', name: 'My connection', provider: 'openai', baseUrl: 'https://x', model: 'm' }], activeProfile: 'mine', presetName: 'Default', maxSteps: 9 }));
    const stSettings = {
      power_user: { personas: { 'me.png': 'Me' } }, user_avatar: 'me.png',
      world_info_settings: { world_info_depth: 7, world_info: { globalSelect: ['Lore'] } },
      oai_settings: { chat_completion_source: 'openai', openai_model: 'gpt-4o', preset_settings_openai: 'Default' },
    };
    const data = await zip({ 'settings.json': JSON.stringify(stSettings), 'secrets.json': JSON.stringify({ api_key_openai: [{ id: 'a', value: 'sk-st', label: 'ST key', active: true }] }), 'characters/STCard.png': 'card', 'User Avatars/me.png': 'pic' });
    const { u, openUser } = user(root);
    const result = await importBackup(u, stream(data), { secrets: true, openUser });
    expect(result).toMatchObject({ ok: true, stSettings: true, profiles: ['gpt-4o'] });
    const settings = JSON.parse(read(root, 'settings.json')!);
    // myTavern's own settings stay; the ST import adds its connection and overwrites what it overwrites
    expect(settings.maxSteps).toBe(9);
    expect(settings.profiles.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(['My connection', 'gpt-4o']));
    expect(settings.worldInfo.depth).toBe(7);
    expect(settings.globalLorebooks).toEqual(['Lore']);
    expect(settings.personaAvatar).toBe('me.png');
    // the key went into myTavern's own secrets file, not ST's format over it
    const secrets = JSON.parse(read(root, 'secrets.json')!);
    expect(Object.values(secrets)).toEqual(['sk-st']);
    expect(read(root, 'characters/STCard.png')).toBe('card');

    // unticked: the connection comes without its key
    const root2 = tmp();
    put(root2, 'settings.json', JSON.stringify({ version: 2, profiles: [] }));
    const second = user(root2);
    await importBackup(second.u, stream(data), { secrets: false, openUser: second.openUser });
    expect(read(root2, 'secrets.json') === null || Object.keys(JSON.parse(read(root2, 'secrets.json')!)).length === 0).toBe(true);
  });

  it('refuses a zip with an entry that leaves the folder, changing nothing', async () => {
    const root = tmp();
    put(root, 'characters/Old.png', 'old');
    const { u, openUser } = user(root);
    await expect(importBackup(u, stream(await zip({ 'characters/A.png': 'a', '../escape.txt': 'bad' })), { secrets: false, openUser })).rejects.toBeInstanceOf(ImportError);
    expect(read(root, 'characters/Old.png')).toBe('old');
    expect(fs.existsSync(path.join(path.dirname(root), 'escape.txt'))).toBe(false);
    await expect(importBackup(u, stream(Buffer.from('not a zip at all, just text')), { secrets: false, openUser })).rejects.toBeInstanceOf(ImportError);
    expect(read(root, 'characters/Old.png')).toBe('old');
  });
});
