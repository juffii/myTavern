import { describe, expect, it } from 'vitest';
import { clockOffset, compareChats, forkPath, newer, planSync, type BaseEntry, type FileEntry } from '../src/server/sync/merge';

const f = (hash: string, mtime = 1000): FileEntry => ({ hash, size: hash.length, mtime });
const b = (hash: string): BaseEntry => ({ hash, size: hash.length });
const plan = (base: Record<string, string>, local: Record<string, string | FileEntry>, remote: Record<string, string | FileEntry>, busy: string[] = []) =>
  planSync(
    new Map(Object.entries(base).map(([k, v]) => [k, b(v)])),
    new Map(Object.entries(local).map(([k, v]) => [k, typeof v === 'string' ? f(v) : v])),
    new Map(Object.entries(remote).map(([k, v]) => [k, typeof v === 'string' ? f(v) : v])),
    new Set(busy),
  );
const kinds = (p: ReturnType<typeof plan>) => Object.fromEntries(p.actions.map(a => [a.path, a.kind]));

describe('three-way plan', () => {
  it('leaves files nobody changed alone', () => {
    expect(plan({ a: '1' }, { a: '1' }, { a: '1' }).actions).toEqual([]);
  });

  it('sends a change made on one side only to the other', () => {
    expect(kinds(plan({ a: '1', b: '1' }, { a: '2', b: '1' }, { a: '1', b: '3' }))).toEqual({ a: 'push', b: 'pull' });
  });

  it('sends new files both ways', () => {
    expect(kinds(plan({}, { mine: 'x' }, { theirs: 'y' }))).toEqual({ mine: 'push', theirs: 'pull' });
  });

  it('carries a deletion to the side where the file did not change', () => {
    expect(kinds(plan({ a: '1', b: '1' }, { b: '1' }, { a: '1' }))).toEqual({ a: 'delete-remote', b: 'delete-local' });
  });

  it('keeps a file deleted on one side and changed on the other, and brings it back', () => {
    expect(kinds(plan({ a: '1', b: '1' }, { a: '2' }, { b: '3' }))).toEqual({ a: 'push', b: 'pull' });
  });

  it('only records the same change made on both sides, and a deletion on both', () => {
    const p = plan({ a: '1', b: '1' }, { a: '2' }, { a: '2' });
    expect(p.actions).toEqual([{ kind: 'agree', path: 'a', entry: b('2') }, { kind: 'agree', path: 'b', entry: null }]);
  });

  it('makes a conflict of different changes on both sides', () => {
    const p = plan({ a: '1' }, { a: '2' }, { a: '3' });
    expect(p.actions).toEqual([{ kind: 'conflict', path: 'a', local: f('2'), remote: f('3') }]);
    // both added without a base, differently: a conflict too
    expect(kinds(plan({}, { n: 'x' }, { n: 'y' }))).toEqual({ n: 'conflict' });
  });

  it('skips busy paths, and only when they changed', () => {
    const p = plan({ 'chats/A/c.jsonl': '1', 'chats/A/d.jsonl': '1' }, { 'chats/A/c.jsonl': '2', 'chats/A/d.jsonl': '1' }, { 'chats/A/c.jsonl': '1', 'chats/A/d.jsonl': '1' }, ['chats/A/c.jsonl', 'chats/A/d.jsonl']);
    expect(p.actions).toEqual([]);
    expect(p.skipped).toEqual(['chats/A/c.jsonl']);
  });
});

describe('times and clocks', () => {
  it('lets the newer version win, the local one on a tie', () => {
    expect(newer(f('a', 2000), f('b', 1000))).toBe('local');
    expect(newer(f('a', 1000), f('b', 2000))).toBe('remote');
    expect(newer(f('a', 1000), f('b', 1000))).toBe('local');
  });

  it('measures the clock difference from the middle of the request', () => {
    // sent at 1000, answered at 1200: the remote said 3600100, so it is an hour ahead
    expect(clockOffset(1000, 1200, 3_600_000 + 1100)).toBe(3_600_000);
    expect(clockOffset(5000, 5000, 4000)).toBe(-1000);
  });

  it('a remote an hour ahead does not win with a change made earlier', () => {
    const offset = clockOffset(0, 0, 3_600_000);
    // the remote saved at its 10:30 (= 09:30 here), the local at 10:00 here: the local one is newer
    const remote = f('r', 10.5 * 3_600_000 - offset);
    const local = f('l', 10 * 3_600_000);
    expect(newer(local, remote)).toBe('local');
  });
});

describe('chats changed on both sides', () => {
  const header = JSON.stringify({ user_name: 'U', character_name: 'C', chat_metadata: { a: 1 } });
  const msg = (n: number, extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'C', is_user: false, mes: `message ${n}`, send_date: n, ...extra });
  const chat = (...lines: string[]) => [header, ...lines].join('\n');

  it('takes the longer one when one is the start of the other', () => {
    expect(compareChats(chat(msg(1), msg(2), msg(3)), chat(msg(1), msg(2)))).toBe('local-longer');
    expect(compareChats(chat(msg(1)), chat(msg(1), msg(2)))).toBe('remote-longer');
  });

  it('ignores the header and the order of keys', () => {
    const otherHeader = JSON.stringify({ user_name: 'U', character_name: 'C', chat_metadata: { a: 2 } });
    const reordered = JSON.stringify({ send_date: 1, mes: 'message 1', is_user: false, name: 'C' });
    expect(compareChats(chat(msg(1)), [otherHeader, reordered, msg(2)].join('\n'))).toBe('remote-longer');
    expect(compareChats(chat(msg(1)), [otherHeader, msg(1)].join('\n'))).toBe('same-messages');
  });

  it('calls it a fork when they went apart', () => {
    expect(compareChats(chat(msg(1), msg(2)), chat(msg(1), msg(3)))).toBe('fork');
    // an edited message is a fork too
    expect(compareChats(chat(msg(1)), chat(msg(1, { mes: 'edited' }), msg(2)))).toBe('fork');
    expect(compareChats('not json', chat(msg(1)))).toBe('fork');
  });

  it('names the other side\'s copy after the device and the time, uniquely', () => {
    const date = new Date(2026, 11, 12, 10, 30);
    expect(forkPath('chats/Alice/Chat 1.jsonl', 'Laptop', date, () => false)).toBe('chats/Alice/Chat 1 (Laptop 2026-12-12 10-30).jsonl');
    expect(forkPath('group chats/g.jsonl', 'Desk/Top:', date, () => false)).toBe('group chats/g (DeskTop 2026-12-12 10-30).jsonl');
    expect(forkPath('chats/A/c.jsonl', 'X', date, p => p === 'chats/A/c (X 2026-12-12 10-30).jsonl')).toBe('chats/A/c (X 2026-12-12 10-30) 2.jsonl');
  });
});
