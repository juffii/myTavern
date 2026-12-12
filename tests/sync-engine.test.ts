import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../src/server/sync/engine';
import { undoRun } from '../src/server/sync/local';
import { SyncStore } from '../src/server/sync/state';
import type { SyncOptions } from '../src/server/sync/paths';
import { chatFile, contents, folder, folderDriver, put, read, syncBackups, type FolderRemoteOptions } from './sync-helpers';

const roots: string[] = [];
const make = (files: Record<string, string> = {}) => { const r = folder(files); roots.push(r); return r; };
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

const NONE: SyncOptions = { secrets: false, extensions: false };
/** One run from `here` against the folder `there`. */
async function sync(here: string, there: string, o: FolderRemoteOptions & { local?: SyncOptions; busy?: Set<string>; room?: number | null; remoteRoom?: number | null } = {}) {
  return runSync({
    root: here, store: new SyncStore(here), driver: folderDriver('r1', there, { ...o, busy: undefined, room: o.remoteRoom ?? null }),
    options: o.local ?? NONE, busy: () => o.busy ?? new Set(), room: async () => o.room ?? null,
  });
}
const HOUR = 3_600_000;

describe('a sync between two folders', () => {
  it('brings each side what the other has, then has nothing to do', async () => {
    const b = make({ 'characters/Mine.png': 'mine', 'settings.json': '{"a":1}' });
    const a = make({ 'characters/Theirs.png': 'theirs', 'chats/Theirs/c.jsonl': chatFile('hi') });
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ ok: true, received: 2, sent: 2, conflicts: 0 });
    expect(contents(a)).toEqual(contents(b));
    const again = await sync(b, a);
    expect(again.result).toMatchObject({ ok: true, received: 0, sent: 0, deletedHere: 0, deletedThere: 0 });
    expect(again.result.run).toBeUndefined();
  });

  it('carries a change made on either side, and leaves the other folders alone', async () => {
    const b = make({ 'worlds/W.json': '1', 'vectors/v.json': 'b only' });
    const a = make({ 'worlds/W.json': '1', 'OpenAI Settings/P.json': 'p1', 'backups/x.txt': 'a only' });
    await sync(b, a);
    put(b, 'worlds/W.json', '2');
    put(a, 'OpenAI Settings/P.json', 'p2');
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ received: 1, sent: 1 });
    expect(read(a, 'worlds/W.json')).toBe('2');
    expect(read(b, 'OpenAI Settings/P.json')).toBe('p2');
    expect(read(a, 'vectors/v.json')).toBeNull();
    expect(read(b, 'backups/x.txt')).toBeNull();
  });

  it('carries a deletion, keeping the deleted file in the other side\'s backups', async () => {
    const b = make({ 'characters/Gone.png': 'gone', 'characters/Stay.png': 'stay' });
    const a = make();
    await sync(b, a);
    fs.rmSync(path.join(b, 'characters', 'Gone.png'));
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ deletedThere: 1 });
    expect(read(a, 'characters/Gone.png')).toBeNull();
    expect(syncBackups(a)).toEqual(['characters/Gone.png']);
  });

  it('brings back a file deleted on one side and changed on the other', async () => {
    const b = make({ 'worlds/W.json': 'v1' });
    const a = make();
    await sync(b, a);
    fs.rmSync(path.join(b, 'worlds', 'W.json'));
    put(a, 'worlds/W.json', 'v2');
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ ok: true, received: 1, deletedThere: 0 });
    expect(read(b, 'worlds/W.json')).toBe('v2');
  });

  it('lets the newer version of a card win, on corrected clocks, and keeps the other', async () => {
    const b = make({ 'characters/C.png': 'base' });
    const a = make();
    await sync(b, a);
    const now = Date.now();
    // the other side's clock is an hour ahead: its edit made 10 minutes ago reads as 50 minutes from now
    put(a, 'characters/C.png', 'theirs, earlier', now - 10 * 60_000);
    put(b, 'characters/C.png', 'mine, later', now - 60_000);
    const { result } = await sync(b, a, { skew: HOUR });
    expect(result).toMatchObject({ ok: true, conflicts: 1, sent: 1 });
    expect(read(a, 'characters/C.png')).toBe('mine, later');
    expect(read(b, 'characters/C.png')).toBe('mine, later');
    // the losing version is in the backups of the side it was overwritten on
    expect(syncBackups(a)).toEqual(['characters/C.png']);
    const kept = fs.readdirSync(path.join(a, 'backups', 'sync')).map(run => read(a, `backups/sync/${run}/files/characters/C.png`)).filter(Boolean);
    expect(kept).toEqual(['theirs, earlier']);
  });

  it('takes the longer chat when the other is its start, without a copy', async () => {
    const b = make({ 'chats/C/c.jsonl': chatFile('one') });
    const a = make();
    await sync(b, a);
    put(b, 'chats/C/c.jsonl', chatFile('one', 'two'));
    put(a, 'chats/C/c.jsonl', chatFile('one', 'two', 'three'));
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ ok: true, received: 1, conflicts: 0 });
    expect(read(b, 'chats/C/c.jsonl')).toBe(chatFile('one', 'two', 'three'));
    expect(Object.keys(contents(b))).toEqual(['chats/C/c.jsonl']);
  });

  it('keeps both chats when they went apart, on both sides', async () => {
    const b = make({ 'chats/C/c.jsonl': chatFile('one') });
    const a = make();
    await sync(b, a);
    put(b, 'chats/C/c.jsonl', chatFile('one', 'mine'));
    put(a, 'chats/C/c.jsonl', chatFile('one', 'theirs'));
    const { result } = await sync(b, a, { device: 'Desk' });
    expect(result).toMatchObject({ ok: true, conflicts: 1 });
    const files = Object.keys(contents(b)).sort();
    expect(files).toHaveLength(2);
    const fork = files.find(f => f !== 'chats/C/c.jsonl')!;
    expect(fork).toMatch(/^chats\/C\/c \(Desk \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.jsonl$/);
    expect(read(b, 'chats/C/c.jsonl')).toBe(chatFile('one', 'mine'));
    expect(read(b, fork)).toBe(chatFile('one', 'theirs'));
    expect(contents(a)).toEqual(contents(b));
    expect((await sync(b, a)).result).toMatchObject({ received: 0, sent: 0, conflicts: 0 });
  });

  it('adds a forked group chat to its group on both sides', async () => {
    const group = (chats: string[]) => JSON.stringify({ id: 'g1', name: 'G', members: [], chats, chat_id: chats[0] }, null, 4);
    const b = make({ 'groups/g1.json': group(['gc']), 'group chats/gc.jsonl': chatFile('one') });
    const a = make();
    await sync(b, a);
    put(b, 'group chats/gc.jsonl', chatFile('one', 'mine'));
    put(a, 'group chats/gc.jsonl', chatFile('one', 'theirs'));
    const { result } = await sync(b, a);
    expect(result.ok).toBe(true);
    const chats = JSON.parse(read(b, 'groups/g1.json')!).chats as string[];
    expect(chats).toHaveLength(2);
    expect(chats[1]).toMatch(/^gc \(Desktop .*\)$/);
    expect(read(b, `group chats/${chats[1]}.jsonl`)).toBe(chatFile('one', 'theirs'));
    expect(contents(a)).toEqual(contents(b));
  });

  it('skips a chat a reply is being written into, and syncs it later', async () => {
    const b = make({ 'chats/C/c.jsonl': chatFile('one') });
    const a = make();
    await sync(b, a);
    put(b, 'chats/C/c.jsonl', chatFile('one', 'two'));
    const busy = await sync(b, a, { busy: new Set(['chats/C/c.jsonl']) });
    expect(busy.result).toMatchObject({ ok: true, sent: 0, skipped: 1 });
    expect(read(a, 'chats/C/c.jsonl')).toBe(chatFile('one'));
    expect((await sync(b, a)).result).toMatchObject({ sent: 1, skipped: 0 });
    expect(read(a, 'chats/C/c.jsonl')).toBe(chatFile('one', 'two'));
  });

  it('sends the secrets and extensions only with the options on', async () => {
    const b = make({ 'secrets.json': '{"k":"v"}', 'extensions/x/index.js': 'x', 'settings.json': '{}' });
    const a = make();
    await sync(b, a);
    expect(Object.keys(contents(a))).toEqual(['settings.json']);
    const all = { secrets: true, extensions: true };
    await runSync({ root: b, store: new SyncStore(b), driver: folderDriver('r1', a, { options: all }), options: all, busy: () => new Set(), room: async () => null });
    expect(Object.keys(contents(a)).sort()).toEqual(['extensions/x/index.js', 'secrets.json', 'settings.json']);
  });

  it('stops before writing what would go over the quota', async () => {
    const b = make();
    const a = make({ 'characters/Big.png': 'x'.repeat(2000) });
    const { result, changes } = await sync(b, a, { room: 1000 });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/storage quota/);
    expect(changes).toEqual([]);
    expect(read(b, 'characters/Big.png')).toBeNull();
    const there = await sync(a, b, { remoteRoom: 1000 });
    expect(there.result.error).toMatch(/quota there/);
    expect(read(b, 'characters/Big.png')).toBeNull();
  });
});

describe('an interrupted run', () => {
  it('is completed by the next run, without taking its own work for changes', async () => {
    const b = make({ 'characters/1.png': '1', 'characters/2.png': '2', 'characters/3.png': '3', 'characters/4.png': '4' });
    const a = make({ 'worlds/A.json': 'a1', 'worlds/B.json': 'b1' });
    const cut = await sync(b, a, { failAfterWrites: 2 });
    expect(cut.result.ok).toBe(false);
    expect(cut.result.error).toBe('connection lost');
    // what came here is here, and recorded: the other side changing it again is a plain change, not a conflict
    expect(read(b, 'worlds/A.json')).toBe('a1');
    put(a, 'worlds/A.json', 'a2');
    // a temporary file left by a write cut off half way is neither sent nor kept
    put(b, 'characters/.1.png.mt-sync-dead00.tmp', 'half');
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ ok: true, conflicts: 0, received: 1, sent: 2 });
    expect(contents(a)).toEqual(contents(b));
    expect(read(b, 'characters/.1.png.mt-sync-dead00.tmp')).toBeNull();
    expect(Object.keys(contents(b)).some(f => f.includes('(')), 'no forked copies').toBe(false);
  });

  it('agrees on what both sides already have when the base was lost', async () => {
    const b = make({ 'worlds/W.json': 'same', 'chats/C/c.jsonl': chatFile('x') });
    const a = make({ 'worlds/W.json': 'same', 'chats/C/c.jsonl': chatFile('x') });
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ ok: true, received: 0, sent: 0, conflicts: 0 });
    expect(Object.keys(new SyncStore(b).state('r1').base).sort()).toEqual(['chats/C/c.jsonl', 'worlds/W.json']);
  });
});

describe('undo', () => {
  it('restores what the last run overwrote and deleted, removes what it brought, and the next run carries that over', async () => {
    const b = make({ 'characters/C.png': 'old', 'worlds/Doomed.json': 'w' });
    const a = make();
    await sync(b, a);
    put(a, 'characters/C.png', 'new');
    put(a, 'chats/C/new.jsonl', chatFile('hello'));
    fs.rmSync(path.join(a, 'worlds', 'Doomed.json'));
    const { result } = await sync(b, a);
    expect(result).toMatchObject({ received: 2, deletedHere: 1 });
    expect(result.run).toBeTruthy();
    const undone = await undoRun(b, result.run!);
    expect(undone.changes.map(c => `${c.type} ${c.path}`).sort()).toEqual(['create worlds/Doomed.json', 'delete chats/C/new.jsonl', 'save characters/C.png']);
    expect(read(b, 'characters/C.png')).toBe('old');
    expect(read(b, 'worlds/Doomed.json')).toBe('w');
    expect(read(b, 'chats/C/new.jsonl')).toBeNull();
    // nothing is lost by the undo either: what it replaced is in its own run folder
    expect(fs.existsSync(path.join(b, 'backups', 'sync', undone.run, 'files', 'chats', 'C', 'new.jsonl'))).toBe(true);
    const next = await sync(b, a);
    expect(next.result).toMatchObject({ ok: true, conflicts: 0 });
    expect(contents(a)).toEqual(contents(b));
    expect(read(a, 'characters/C.png')).toBe('old');
    expect(read(a, 'chats/C/new.jsonl')).toBeNull();
  });
});
