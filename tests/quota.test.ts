import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MB, StorageMeter, addsData, folderSize, quotaBytes, quotaMessage } from '../src/server/quota';

let data: string;
beforeAll(() => { data = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-quota-')); });
afterAll(() => fs.rmSync(data, { recursive: true, force: true }));

const write = (rel: string, bytes: number) => {
  const full = path.join(data, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.alloc(bytes));
};

describe('usage and quotas', () => {
  it('measures everything in the user\'s folder, its subfolders included', async () => {
    write('anna/settings.json', 100);
    write('anna/chats/Bob/one.jsonl', 2000);
    write('anna/user/files/deep/a.bin', 30000);
    expect(await folderSize(path.join(data, 'anna'))).toBe(32100);
    expect(await folderSize(path.join(data, 'nobody'))).toBe(0);
  });

  it('gives a user its own quota, else the default unless it is an admin', () => {
    expect(quotaBytes({ admin: false }, 100)).toBe(100 * MB);
    expect(quotaBytes({ admin: false }, 0)).toBe(0);
    expect(quotaBytes({ admin: true }, 100)).toBe(0);
    expect(quotaBytes({ admin: true, quotaMb: 5 }, 100)).toBe(5 * MB);
    expect(quotaBytes({ admin: false, quotaMb: 0 }, 100)).toBe(0);
    expect(quotaBytes({ admin: false, quotaMb: 2.5 }, 100)).toBe(2.5 * MB);
    expect(quotaBytes(undefined, 100)).toBe(0);
    expect(quotaMessage(101.24 * MB, 100 * MB)).toBe('Storage quota exceeded: 101.2 of 100 MB used');
  });

  it('knows the requests that add data from the ones that read, delete or only change settings', () => {
    for (const [method, url] of [
      ['POST', '/api/characters'], ['POST', '/api/characters/import'], ['POST', '/api/characters/create'], ['PUT', '/api/characters/A.png'], ['POST', '/api/characters/A.png/duplicate'],
      ['PUT', '/api/chats/A.png/chat1'], ['PATCH', '/api/chats/A.png/chat1'], ['POST', '/api/chats/save'], ['POST', '/api/chats/import'],
      ['PUT', '/api/worlds/Book'], ['PUT', '/api/presets/P'], ['POST', '/api/avatars/upload'], ['POST', '/api/backgrounds/upload'], ['POST', '/api/files/upload'],
      ['POST', '/api/images/upload'], ['POST', '/api/sprites/upload'], ['POST', '/api/vector/insert'], ['PUT', '/api/files/write'], ['POST', '/api/llm/stream'],
      ['POST', '/api/backends/chat-completions/generate'], ['POST', '/api/sd/generate'], ['POST', '/api/sd/comfy/generate'], ['POST', '/api/openai/generate-image'],
      // SillyTavern's own write endpoints
      ['POST', '/api/characters/edit-avatar'], ['POST', '/api/characters/edit-attribute'], ['POST', '/api/characters/merge-attributes'], ['POST', '/api/characters/duplicate'],
      ['POST', '/api/chats/group/save'], ['POST', '/api/groups/create'], ['POST', '/api/groups/edit'], ['POST', '/api/worldinfo/import'], ['POST', '/api/presets/save'],
      ['POST', '/api/assets/download'], ['POST', '/api/themes/save'], ['POST', '/api/quick-replies/save'], ['POST', '/api/moving-ui/save'], ['POST', '/api/stats/update'],
      ['POST', '/api/image-metadata/folders/create'], ['POST', '/api/image-metadata/folders/assign'],
    ]) expect(addsData(method, url), `${method} ${url}`).toBe(true);
    for (const [method, url] of [
      ['GET', '/api/characters'], ['POST', '/api/characters/all'], ['POST', '/api/chats/get'], ['DELETE', '/api/chats/A.png/chat1'], ['DELETE', '/api/characters/A.png'],
      ['POST', '/api/backgrounds/delete'], ['POST', '/api/files/delete'], ['PATCH', '/api/settings'], ['POST', '/api/users/logout'], ['POST', '/api/users/change-password'],
      ['POST', '/api/users/backup'], ['POST', '/api/vector/query'], ['POST', '/api/chats/A.png/chat1/rename'], ['POST', '/api/sd/models'],
      ['POST', '/api/groups/all'], ['POST', '/api/groups/delete'], ['POST', '/api/chats/delete'], ['POST', '/api/chats/rename'], ['POST', '/api/chats/search'],
      ['POST', '/api/characters/rename'], ['POST', '/api/characters/delete'], ['POST', '/api/characters/export'], ['POST', '/api/presets/delete'], ['POST', '/api/presets/restore'],
      ['POST', '/api/worldinfo/delete'], ['POST', '/api/assets/delete'], ['POST', '/api/assets/get'], ['POST', '/api/themes/delete'], ['POST', '/api/chats/recent'],
      ['POST', '/api/stats/get'], ['POST', '/api/backups/chat/delete'], ['POST', '/api/image-metadata/folders/delete'], ['POST', '/api/tokenizers/openai/count'],
    ]) expect(addsData(method, url), `${method} ${url}`).toBe(false);
  });
});

describe('the gauge', () => {
  it('measures a user once, then counts what requests declare until it is near the quota', async () => {
    write('bob/a.bin', 10 * 1024);
    const meter = new StorageMeter(data);
    const quota = 100 * 1024;
    expect(await meter.check('bob', quota, 1000)).toBeNull();
    expect(meter.known('bob')).toBe(10 * 1024);
    // far from the quota a new file is not seen at once: nobody walks the folder per request
    write('bob/b.bin', 50 * 1024);
    expect(await meter.check('bob', quota, 1000)).toBeNull();
    expect(meter.known('bob')).toBe(10 * 1024);
  });

  it('measures again once the declared bytes bring it near the quota, and refuses at the quota', async () => {
    const now = vi.spyOn(Date, 'now');
    try {
      let clock = 1_000_000;
      now.mockImplementation(() => clock);
      write('carol/a.bin', 60 * 1024);
      const meter = new StorageMeter(data);
      const quota = 100 * 1024;
      expect(await meter.check('carol', quota, 0)).toBeNull();
      write('carol/b.bin', 50 * 1024);
      // 60 KB measured + 35 KB declared is within 10%: measured again (after 15 s), and over it is
      clock += 16_000;
      expect(await meter.check('carol', quota, 35 * 1024)).toBe(110 * 1024);
      // the user deletes: the refusal measures again (its measurement is over 3 s old) and lets the next request in
      fs.rmSync(path.join(data, 'carol', 'b.bin'));
      clock += 4_000;
      expect(await meter.check('carol', quota, 0)).toBeNull();
      expect(meter.known('carol')).toBe(60 * 1024);
      // an estimate at the quota (what was let through since) is checked after a second
      expect(await meter.check('carol', quota, 30 * 1024)).toBeNull();
      write('carol/c.bin', 45 * 1024);
      clock += 1_500;
      expect(await meter.check('carol', quota, 20 * 1024)).toBe(105 * 1024);
    } finally {
      now.mockRestore();
    }
  });

  it('measures in the background, without making the request wait, when a measurement is 5 minutes old', async () => {
    const now = vi.spyOn(Date, 'now');
    try {
      let clock = 5_000_000;
      now.mockImplementation(() => clock);
      write('dave/a.bin', 1024);
      const meter = new StorageMeter(data);
      await meter.check('dave', 10 * MB, 0);
      write('dave/b.bin', 2048);
      clock += 6 * 60_000;
      expect(await meter.check('dave', 10 * MB, 0)).toBeNull();
      await vi.waitFor(() => expect(meter.known('dave')).toBe(3072));
      meter.forget('dave');
      expect(meter.known('dave')).toBeNull();
      expect(await meter.usage('dave')).toBe(3072);
    } finally {
      now.mockRestore();
    }
  });
});
