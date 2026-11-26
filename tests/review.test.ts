import { describe, expect, it } from 'vitest';
import { changeItems, lineDiff, mergeApproved } from '../src/core/agent/review';
import { normalizeWorldEntry } from '../src/core/st/card';
import type { WorldBook } from '../src/core/st/types';

const entry = (uid: number, patch: Record<string, unknown> = {}) => normalizeWorldEntry({ uid, key: ['k'], content: `content ${uid}`, comment: `E${uid}`, ...patch }, uid);

describe('change list', () => {
  const before: WorldBook = { entries: { 0: entry(0), 1: entry(1), 2: entry(2) }, name: 'Book' };
  const after: WorldBook = { entries: { 0: entry(0), 1: entry(1, { content: 'changed', key: ['k', 'k2'] }), 3: entry(3, { mytavern: { folder: 'Places' } }) }, name: 'Book' };

  it('splits a world book write into its entries', () => {
    const items = changeItems('world', before, after);
    expect(items.map(i => [i.id, i.change, i.label])).toEqual([
      ['entry:1', 'edit', 'E1'],
      ['entry:3', 'add', 'Places/E3'],
      ['entry:2', 'remove', 'E2'],
    ]);
    // an edit shows the settings that changed, then the content
    expect(items[0].before).toBe('key: ["k"]\n---\ncontent 1');
    expect(items[0].after).toBe('key: ["k","k2"]\n---\nchanged');
    // an added entry shows the settings that are not the defaults
    expect(items[1].after).toContain('comment: "E3"');
    expect(items[1].after).not.toContain('probability');
  });

  it('applies only the approved parts', () => {
    expect(mergeApproved('world', before, after, ['entry:1', 'entry:2', 'entry:3'])).toEqual(after);
    expect(mergeApproved('world', before, after, [])).toEqual(before);
    const some = mergeApproved('world', before, after, ['entry:3']);
    expect(Object.keys(some.entries)).toEqual(['0', '1', '2', '3']);
    expect(some.entries[1].content).toBe('content 1');
  });

  it('splits presets into prompts, order, extensions and parameters', () => {
    const p0 = { prompts: [{ identifier: 'main', name: 'Main', content: 'A' }, { identifier: 'jb', content: 'J' }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }], temperature: 1, extensions: { regex_scripts: [] } };
    const p1 = { prompts: [{ identifier: 'main', name: 'Main', content: 'B' }, { identifier: 'new', content: 'N' }, { identifier: 'jb', content: 'J' }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: false }] }], temperature: 0.7, extensions: { regex_scripts: [{ id: 'r' }] } };
    const items = changeItems('preset', p0, p1);
    expect(items.map(i => i.id)).toEqual(['prompt:main', 'prompt:new', 'prompt_order', 'ext:regex_scripts', 'settings']);
    expect(items.find(i => i.id === 'settings')!.after).toBe('temperature: 0.7');
    expect(items.find(i => i.id === 'prompt_order')!.after).toBe('[character 100001]\n✗ main');
    expect(mergeApproved('preset', p0, p1, items.map(i => i.id))).toEqual(p1);
    // a new prompt goes after the one it follows
    expect(mergeApproved('preset', p0, p1, ['prompt:new']).prompts.map(p => p.identifier)).toEqual(['main', 'new', 'jb']);
    expect(mergeApproved('preset', p0, p1, ['settings']).temperature).toBe(0.7);
  });

  it('splits cards into fields, embedded entries and extension data', () => {
    const c0 = { avatar: 'A.png', name: 'A', data: { name: 'A', description: 'old', first_mes: 'hi', alternate_greetings: ['g1'], tags: [], extensions: { world: 'W', regex_scripts: [] }, character_book: { name: 'b', entries: [{ id: 1, keys: ['x'], content: 'x', comment: 'X' }] } } } as any;
    const c1 = structuredClone(c0);
    c1.data.description = 'new';
    c1.data.alternate_greetings.push('g2');
    c1.data.extensions.regex_scripts = [{ id: 'r' }];
    c1.data.character_book.entries.push({ id: 2, keys: ['y'], content: 'y', comment: 'Y' });
    c1.name = 'B';
    c1.data.name = 'B';
    const items = changeItems('character', c0, c1);
    expect(items.map(i => i.id)).toEqual(['field:description', 'field:alternate_greetings', 'book_entry:2', 'ext:regex_scripts', 'card']);
    expect(items[1].after).toBe('--- greeting 1 ---\ng1\n--- greeting 2 ---\ng2');
    expect(mergeApproved('character', c0, c1, items.map(i => i.id))).toEqual(c1);
    const some = mergeApproved('character', c0, c1, ['field:description', 'card']);
    expect([some.name, some.data.name, some.data.description, some.data.alternate_greetings.length]).toEqual(['B', 'B', 'new', 1]);
  });

  it('diffs text line by line', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([{ op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: '+', text: 'x' }, { op: ' ', text: 'c' }]);
  });
});
