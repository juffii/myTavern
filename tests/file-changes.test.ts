import { describe, expect, it } from 'vitest';
import { ABSENT, changesFrom, currentTurn, newFileChange, planFileRewind, type FileChange } from '../examples/lyra/src/file-changes';

const write = (path: string, before: string | null, beforeHash: string, after: string, turn = 0, turnDate = 'd0'): FileChange =>
  newFileChange({ path, type: 'write', before, beforeHash, after, turn, turnDate });

describe('rewinding files', () => {
  it('puts each file back as it was before its first change', () => {
    const a1 = write('D:/p/a.js', 'D:/s/1', 'h0', 'h1');
    const a2 = write('D:/p/a.js', 'D:/s/2', 'h1', 'h2');
    const b = write('D:/p/b.js', null, ABSENT, 'hb');
    const now: Record<string, string> = { 'D:/p/a.js': 'h2', 'D:/p/b.js': 'hb' };
    const { files } = planFileRewind([a1, a2, b], p => now[p]);
    expect(files.map(f => [f.path, f.from, f.conflict, f.done])).toEqual([
      ['D:/p/a.js', 'D:/s/1', false, false],
      ['D:/p/b.js', null, false, false],
    ]);
  });

  it('leaves a file changed since as a conflict, and one already back as done', () => {
    const a = write('D:/p/a.js', 'D:/s/1', 'h0', 'h1');
    const b = write('D:/p/b.js', 'D:/s/2', 'g0', 'g1');
    const { files } = planFileRewind([a, b], p => (p.endsWith('a.js') ? 'other' : 'g0'));
    expect(files.map(f => [f.conflict, f.done])).toEqual([[true, false], [false, true]]);
  });

  it('compares paths with a drive letter without case, and moves folders back newest first', () => {
    const a = write('D:/p/a.js', null, ABSENT, 'h1');
    const b = write('d:/p/A.js', 'D:/s/2', 'h1', 'h2');
    const m1 = newFileChange({ path: 'D:/p/x', type: 'move', to: 'D:/p/y', before: null, after: ABSENT, turn: 0, turnDate: 'd0' });
    const m2 = newFileChange({ path: 'D:/p/y', type: 'move', to: 'D:/p/z', before: null, after: ABSENT, turn: 0, turnDate: 'd0' });
    const plan = planFileRewind([a, b, m1, m2], () => 'h2');
    expect(plan.files).toHaveLength(1);
    expect(plan.files[0].from).toBeNull();
    expect(plan.folders).toEqual([{ from: 'D:/p/z', to: 'D:/p/y' }, { from: 'D:/p/y', to: 'D:/p/x' }]);
  });

  it('finds the changes made from a message on, after user messages still in the chat', () => {
    const messages = [{ is_user: true, send_date: 'd0' }, { is_user: false }, { is_user: true, send_date: 'd2' }, { is_user: false }];
    expect(currentTurn(messages)).toEqual({ turn: 2, turnDate: 'd2' });
    expect(currentTurn([{ is_user: false }])).toEqual({ turn: -1, turnDate: '' });
    const late = write('D:/p/b.js', null, ABSENT, 'h2', 2, 'd2');
    const early = write('D:/p/a.js', null, ABSENT, 'h1', 0, 'd0');
    // the message of its turn was replaced since
    const gone = write('D:/p/c.js', null, ABSENT, 'h3', 2, 'old');
    // oldest first, by when they were made
    expect(changesFrom([early, late, gone], messages, 0).map(c => c.path)).toEqual(['D:/p/b.js', 'D:/p/a.js']);
    expect(changesFrom([late, early, gone], messages, 1).map(c => c.path)).toEqual(['D:/p/b.js']);
    expect(changesFrom([late], messages.slice(0, 2), 0)).toEqual([]);
  });
});
