import { describe, expect, it } from 'vitest';
import { assignCopyPaths, copyPathOf, hashText, planImport, safeName, treePathOf, type Manifest } from '../examples/lyra/src/copies';
import { finder, leadingFlags, matchLines } from '../examples/lyra/src/find';

describe('search lines', () => {
  it('finds text without regard to case and a regex with its flags', () => {
    expect(matchLines('Alpha\nbeta\nALPHA beta', finder('alpha')).lines).toEqual(['  1: Alpha', '  3: ALPHA beta']);
    expect(matchLines('Alpha\nbeta\nALPHA beta', finder('/^alpha$/i'))).toEqual({ count: 1, lines: ['  1: Alpha'] });
    expect(() => finder('/(/')).toThrow();
    // ripgrep's leading flag group, which JavaScript rejects
    expect(leadingFlags('(?i)popup|callGenericPopup')).toEqual({ pattern: 'popup|callGenericPopup', flags: 'i' });
    expect(leadingFlags('(?si)a.b')).toEqual({ pattern: 'a.b', flags: 'si' });
    expect(leadingFlags('(?:a|b)c')).toEqual({ pattern: '(?:a|b)c', flags: '' });
    expect(leadingFlags('(?i)')).toEqual({ pattern: '(?i)', flags: '' });
    const lead = leadingFlags('(?i)^alpha');
    expect(matchLines('Alpha\nbeta\nALPHA beta', finder(`/${lead.pattern}/${lead.flags}`)).count).toBe(2);
  });

  it('adds context lines, joins groups that touch and separates those that do not', () => {
    const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1}${[2, 4, 11].includes(i) ? ' hit' : ''}`).join('\n');
    expect(matchLines(text, finder('hit'), 1).lines).toEqual([
      '  2- line 2', '  3: line 3 hit', '  4- line 4', '  5: line 5 hit', '  6- line 6',
      '  --', '  11- line 11', '  12: line 12 hit',
    ]);
  });

  it('shows a long line as the text around each match, with where it starts in the file', () => {
    const line = `${'a'.repeat(5000)}NEEDLE${'b'.repeat(5000)}NEEDLE${'c'.repeat(100)}`;
    const { count, lines } = matchLines(`first\n${line}`, finder('needle'));
    expect(count).toBe(1);
    expect(lines).toHaveLength(2);
    const at = Number(lines[0].match(/^ {2}2 \[char (\d+)\]: …/)![1]);
    expect(at).toBe('first\n'.length + 5000 - 120);
    expect(lines[0]).toContain(`${'a'.repeat(120)}NEEDLE${'b'.repeat(120)}…`);
    expect(lines[1]).toMatch(/NEEDLEc{100}$/);
    expect(lines.join('\n').length).toBeLessThan(700);
  });

  it('says so when a long line has more matches than it shows', () => {
    const line = Array.from({ length: 6 }, () => `${'x'.repeat(1000)}hit`).join('');
    expect(matchLines(line, finder('hit')).lines.at(-1)).toMatch(/more matches further along this line/);
  });
});

describe('copy paths', () => {
  it('keeps ordinary names and replaces what a file name cannot hold', () => {
    expect(copyPathOf('worldbooks/道渊/人物/陆师弟.md')).toBe('worldbooks/道渊/人物/陆师弟.md');
    expect(safeName('Who? <A>: "B"|*')).toBe('Who？ ＜A＞： ＂B＂｜＊');
    expect(safeName('ends.')).toBe('ends._');
    expect(safeName('NUL.txt')).toBe('NUL.txt_');
    expect(treePathOf('worldbooks/B/new.md')).toBe('worldbooks/B/new.md');
  });

  it('gives names that would share a file their own', () => {
    expect(assignCopyPaths(['worldbooks/B/a.txt', 'worldbooks/B/A.txt', 'worldbooks/B/a?.txt', 'worldbooks/B/a？.txt'])).toEqual([
      'worldbooks/B/a.txt', 'worldbooks/B/A~2.txt', 'worldbooks/B/a？.txt', 'worldbooks/B/a？~2.txt',
    ]);
    expect(assignCopyPaths(['worldbooks/B/a.txt'], ['worldbooks/B/A.txt'])).toEqual(['worldbooks/B/a~2.txt']);
  });
});

describe('import plan', () => {
  const m = (entries: Record<string, [string, string]>): Manifest => Object.fromEntries(Object.entries(entries).map(([copy, [path, text]]) => [copy, { path, hash: hashText(text) }]));
  const scope = 'worldbooks/B';

  it('writes what the copy changed, creates what it added and leaves the rest', () => {
    const manifest = m({ 'worldbooks/B/a.txt': ['worldbooks/B/a.txt', 'A'], 'worldbooks/B/b.txt': ['worldbooks/B/b.txt', 'B'] });
    const plan = planImport(
      [{ copy: 'worldbooks/B/a.txt', text: 'A2' }, { copy: 'worldbooks/B/b.txt', text: 'B' }, { copy: 'worldbooks/B/dir/c.md', text: 'C' }],
      [{ path: 'worldbooks/B/a.txt', text: 'A' }, { path: 'worldbooks/B/b.txt', text: 'B' }], manifest, scope);
    expect(plan.unchanged).toBe(1);
    expect(plan.steps).toEqual([
      { kind: 'update', copy: 'worldbooks/B/a.txt', path: 'worldbooks/B/a.txt', text: 'A2' },
      { kind: 'create', copy: 'worldbooks/B/dir/c.md', path: 'worldbooks/B/dir/c.md', text: 'C' },
    ]);
  });

  it('maps a changed name back through the manifest', () => {
    const manifest = m({ 'worldbooks/B/a？.txt': ['worldbooks/B/a?.txt', 'A'] });
    const plan = planImport([{ copy: 'worldbooks/B/a？.txt', text: 'A2' }], [{ path: 'worldbooks/B/a?.txt', text: 'A' }], manifest, scope);
    expect(plan.steps).toEqual([{ kind: 'update', copy: 'worldbooks/B/a？.txt', path: 'worldbooks/B/a?.txt', text: 'A2' }]);
  });

  it('puts a new file in a renamed folder under the folder\'s real name, and takes its own name as written', () => {
    const manifest = m({ 'worldbooks/B/D1｜/x.md': ['worldbooks/B/D1|/x.md', 'X'] });
    const plan = planImport(
      [{ copy: 'worldbooks/B/D1｜/新：条目.md', text: 'N' }, { copy: 'worldbooks/B/D1｜/sub/y.md', text: 'Y' }, { copy: 'worldbooks/B/D2｜/z.md', text: 'Z' }],
      [{ path: 'worldbooks/B/D1|/x.md', text: 'X' }], manifest, scope, false, ['worldbooks/B/D1｜/x.md']);
    expect(plan.steps.map(s => s.path)).toEqual(['worldbooks/B/D1|/新：条目.md', 'worldbooks/B/D1|/sub/y.md', 'worldbooks/B/D2｜/z.md']);
  });

  it('does not write over what changed in myTavern since the export', () => {
    const manifest = m({ 'worldbooks/B/a.txt': ['worldbooks/B/a.txt', 'A'], 'worldbooks/B/b.txt': ['worldbooks/B/b.txt', 'B'], 'worldbooks/B/c.txt': ['worldbooks/B/c.txt', 'C'] });
    const plan = planImport(
      [{ copy: 'worldbooks/B/a.txt', text: 'mine' }, { copy: 'worldbooks/B/b.txt', text: 'mine' }, { copy: 'worldbooks/B/c.txt', text: 'same' }, { copy: 'worldbooks/B/d.txt', text: 'new' }],
      [{ path: 'worldbooks/B/a.txt', text: 'theirs' }, { path: 'worldbooks/B/c.txt', text: 'same' }, { path: 'worldbooks/B/d.txt', text: 'there already' }], manifest, scope);
    expect(plan.steps.map(s => [s.kind, s.path, (s as { why?: string }).why])).toEqual([
      ['conflict', 'worldbooks/B/a.txt', 'changed in myTavern since the export'],
      ['conflict', 'worldbooks/B/b.txt', 'deleted in myTavern since the export'],
      ['conflict', 'worldbooks/B/d.txt', 'exists in myTavern and this copy was not exported from it'],
    ]);
    // both sides made the same change: nothing to write, and the manifest follows
    expect(plan.unchanged).toBe(1);
    expect(plan.adopt).toEqual({ 'worldbooks/B/c.txt': { path: 'worldbooks/B/c.txt', hash: hashText('same') } });
  });

  it('fills a file that is empty in myTavern without calling it a conflict', () => {
    const plan = planImport([{ copy: 'characters/C/description.txt', text: 'text' }], [{ path: 'characters/C/description.txt', text: '' }], {}, 'characters/C');
    expect(plan.steps.map(s => s.kind)).toEqual(['update']);
  });

  it('reports copies that are gone, and deletes them only when asked and unchanged in myTavern', () => {
    const manifest = m({
      'worldbooks/B/a.txt': ['worldbooks/B/a.txt', 'A'], 'worldbooks/B/b.txt': ['worldbooks/B/b.txt', 'B'],
      'worldbooks/B/kept.txt': ['worldbooks/B/kept.txt', 'K'], 'worldbooks/Other/x.txt': ['worldbooks/Other/x.txt', 'X'],
    });
    const tree = [{ path: 'worldbooks/B/a.txt', text: 'A' }, { path: 'worldbooks/B/b.txt', text: 'changed' }, { path: 'worldbooks/B/kept.txt', text: 'K' }];
    expect(planImport([], tree, manifest, scope, false, ['worldbooks/B/kept.txt'])).toMatchObject({ unchanged: 1, steps: [{ kind: 'missing', path: 'worldbooks/B/a.txt' }, { kind: 'missing', path: 'worldbooks/B/b.txt' }] });
    expect(planImport([], tree, manifest, scope, true, ['worldbooks/B/kept.txt']).steps.map(s => [s.kind, s.path])).toEqual([['delete', 'worldbooks/B/a.txt'], ['conflict', 'worldbooks/B/b.txt']]);
  });
});
