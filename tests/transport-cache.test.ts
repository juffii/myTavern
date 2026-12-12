import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/server/library';
import { STData, summarizeChat } from '../src/server/stdata';
import { GenerationLog } from '../src/server/log';
import { SettingsStore } from '../src/server/settings';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('mytavern-transport-')) throw new Error('Unsafe fixture cleanup');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
const tempRoot = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-transport-')); roots.push(root); return root; };

const chatLines = (last: string) => [JSON.stringify({ user_name: 'User', character_name: 'A', chat_metadata: {} }), JSON.stringify({ name: 'A', is_user: false, mes: last })].join('\n') + '\n';

describe('chat list summaries', () => {
  it('reads a chat file again only when its time or size changed', async () => {
    const root = tempRoot();
    const file = path.join(root, 'chat.jsonl');
    const when = new Date('2026-01-01T00:00:00Z');
    fs.writeFileSync(file, chatLines('first'));
    fs.utimesSync(file, when, when);
    expect((await summarizeChat(file, fs.statSync(file))).lastMessage).toBe('first');

    // the same size and time: the summary read before
    fs.writeFileSync(file, chatLines('fifth'));
    fs.utimesSync(file, when, when);
    const read = vi.spyOn(fsp, 'readFile');
    expect((await summarizeChat(file, fs.statSync(file))).lastMessage).toBe('first');
    expect(read).not.toHaveBeenCalled();

    // written since: read again
    fs.writeFileSync(file, chatLines('a later reply'));
    expect((await summarizeChat(file, fs.statSync(file))).lastMessage).toBe('a later reply');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('hands out copies: a caller changing one does not change the next list', async () => {
    const root = tempRoot();
    const data = new STData(root);
    fs.mkdirSync(data.chatDir('A.png'), { recursive: true });
    fs.writeFileSync(path.join(data.chatDir('A.png'), 'one.jsonl'), chatLines('hello'));
    const [first] = await data.listChats('A.png');
    first.lastMessage = 'changed by a caller';
    expect((await data.listChats('A.png'))[0].lastMessage).toBe('hello');
  });
});

describe('preset stamp', () => {
  it('changes when a preset file is written, added or hidden, and not otherwise', async () => {
    const root = tempRoot();
    const stDir = path.join(root, 'st');
    const st = new STData(stDir);
    fs.mkdirSync(st.dir('characters'), { recursive: true });
    await st.savePreset('Theirs', { temperature: 1 } as any);
    const library = new Library(path.join(root, 'app', 'library'), undefined, stDir);
    await library.savePreset('Mine', { temperature: 0.5 } as any);

    const first = await library.presetStamp();
    expect(await library.presetStamp()).toBe(first);

    await library.savePreset('Mine', { temperature: 0.75 } as any);
    const written = await library.presetStamp();
    expect(written).not.toBe(first);

    await library.savePreset('Theirs', { temperature: 2 } as any);
    const shadowed = await library.presetStamp();
    expect(shadowed).not.toBe(written);
    expect(shadowed).toContain(path.join(root, 'app', 'library', 'OpenAI Settings', 'Theirs.json'));

    await library.deletePreset('Theirs');
    expect(await library.presetStamp()).not.toContain('Theirs');
  });
});

describe('generation log', () => {
  it('writes each detail file off the request, in order, all there after flush', async () => {
    const dir = path.join(tempRoot(), 'log');
    const log = new GenerationLog('summary', dir);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const write = vi.spyOn(fs, 'writeFileSync');
    for (const text of ['first reply', 'second reply']) {
      const entry = log.start({ source: 'test', provider: 'mock', model: 'm', messages: [{ role: 'user', content: 'PROMPT_TEXT' }] });
      entry.event({ type: 'text', delta: text });
      entry.end(false);
    }
    expect(write).not.toHaveBeenCalled();
    await log.flush();
    const files = fs.readdirSync(dir).sort();
    expect(files).toHaveLength(2);
    expect(fs.readFileSync(path.join(dir, files[0]), 'utf8')).toContain('first reply');
    expect(fs.readFileSync(path.join(dir, files[1]), 'utf8')).toContain('second reply');
    expect(fs.readFileSync(path.join(dir, files[1]), 'utf8')).toContain('PROMPT_TEXT');
  });
});

describe('settings public view', () => {
  it('reads secrets.json once however many profiles ask about keys', async () => {
    const root = tempRoot();
    const appDir = path.join(root, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    const store = new SettingsStore(appDir);
    await store.load(new STData(path.join(root, 'st')));
    const base = store.data.profiles[0];
    store.update({ profiles: [base, { ...base, id: 'second', name: 'Second' }, { ...base, id: 'third', name: 'Third' }] });
    store.setKey('second', 'sk-second');
    const syncRead = vi.spyOn(fs, 'readFileSync');
    const read = vi.spyOn(fsp, 'readFile');
    const view = await store.publicView();
    expect(view.profiles.map(p => p.hasKey)).toEqual([false, true, false]);
    const secretReads = (calls: unknown[][]) => calls.filter(([file]) => String(file).endsWith('secrets.json') && !String(file).endsWith('script-secrets.json')).length;
    expect(secretReads(syncRead.mock.calls)).toBe(0);
    expect(secretReads(read.mock.calls)).toBe(1);
  });
});
