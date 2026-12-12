import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inSyncSet, isChatPath, resolveSyncPath, scanFolder, SyncPathError, wellFormed } from '../src/server/sync/paths';

const none = { secrets: false, extensions: false };
const all = { secrets: true, extensions: true };
let root: string;
const put = (rel: string, text = 'x') => {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
};

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-sync-paths-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the paths a sync covers', () => {
  it('refuses traversal, absolute paths and odd separators', () => {
    for (const bad of ['../x', 'chats/../../x', '/etc/passwd', 'C:/Windows/x', 'chats\\a.jsonl', 'chats//a', 'chats/./a', '', 'a\0b']) expect(wellFormed(bad), bad).toBe(false);
    expect(wellFormed('chats/Alice/Chat 1.jsonl')).toBe(true);
  });

  it('covers the default folders and settings.json, and nothing else by default', () => {
    for (const ok of ['characters/A.png', 'chats/A/c.jsonl', 'group chats/g.jsonl', 'groups/g.json', 'worlds/W.json', 'OpenAI Settings/P.json', 'QuickReplies/q.json', 'User Avatars/u.png', 'backgrounds/b.jpg', 'themes/t.json', 'user/files/f.txt', 'user/images/i.png', 'settings.json']) {
      expect(inSyncSet(ok, none), ok).toBe(true);
    }
    for (const never of ['thumbnails/x.webp', 'vectors/a.json', 'backups/x', 'usage/2026.jsonl', 'generations/j.json', 'logs/x', 'scratch/x', 'storage/x', 'mt-eval/x', 'hidden.json', 'builtin.json', 'startup-modules.json', 'previews.json', 'sync/config.json', 'sync/secrets.json', 'user/workflows/w.json', 'secrets.json', 'script-secrets.json', 'extensions/x/manifest.json']) {
      expect(inSyncSet(never, none), never).toBe(false);
    }
  });

  it('adds the secrets files and extensions only when ticked, never the excluded folders', () => {
    expect(inSyncSet('secrets.json', all)).toBe(true);
    expect(inSyncSet('script-secrets.json', all)).toBe(true);
    expect(inSyncSet('extensions/x/index.js', all)).toBe(true);
    for (const never of ['vectors/a.json', 'backups/x', 'sync/secrets.json', 'thumbnails/x']) expect(inSyncSet(never, all), never).toBe(false);
  });

  it('never covers files being written', () => {
    expect(inSyncSet('chats/A/c.jsonl.0f8fad5b-d9cb-469f-a165-70867728950e.tmp', all)).toBe(false);
    expect(inSyncSet('chats/A/.c.jsonl.mt-sync-abc123.tmp', all)).toBe(false);
  });

  it('tells chat files', () => {
    expect(isChatPath('chats/A/c.jsonl')).toBe(true);
    expect(isChatPath('group chats/g.jsonl')).toBe(true);
    expect(isChatPath('chats/A/sub/c.jsonl')).toBe(false);
    expect(isChatPath('worlds/w.json')).toBe(false);
  });
});

describe('paths on disk', () => {
  it('resolves a path inside the folder, and refuses one outside the set', async () => {
    put('chats/A/c.jsonl');
    expect(await resolveSyncPath(root, 'chats/A/c.jsonl', none)).toBe(path.join(root, 'chats', 'A', 'c.jsonl'));
    await expect(resolveSyncPath(root, '../outside.txt', none)).rejects.toBeInstanceOf(SyncPathError);
    await expect(resolveSyncPath(root, 'vectors/x.json', none)).rejects.toBeInstanceOf(SyncPathError);
  });

  it('refuses a link on the way out of the folder, and scanning does not follow it', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-sync-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
      fs.mkdirSync(path.join(root, 'chats'), { recursive: true });
      // a junction needs no rights on Windows; a symlink elsewhere
      fs.symlinkSync(outside, path.join(root, 'chats', 'Linked'), process.platform === 'win32' ? 'junction' : 'dir');
      put('chats/Real/c.jsonl');
      await expect(resolveSyncPath(root, 'chats/Linked/secret.txt', none)).rejects.toBeInstanceOf(SyncPathError);
      await expect(resolveSyncPath(root, 'chats/Linked/new.jsonl', none)).rejects.toBeInstanceOf(SyncPathError);
      expect([...(await scanFolder(root, none)).keys()]).toEqual(['chats/Real/c.jsonl']);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('scans the set with sizes and times, leaving temporary files and other folders out', async () => {
    put('settings.json', '{}');
    put('characters/A.png', 'png');
    put('characters/A.png.0f8fad5b-d9cb-469f-a165-70867728950e.tmp');
    put('vectors/x.json');
    put('secrets.json', '{}');
    const scan = await scanFolder(root, none);
    expect([...scan.keys()].sort()).toEqual(['characters/A.png', 'settings.json']);
    expect(scan.get('characters/A.png')!.size).toBe(3);
    expect([...(await scanFolder(root, all)).keys()].sort()).toEqual(['characters/A.png', 'secrets.json', 'settings.json']);
  });
});
