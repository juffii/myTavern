import { describe, expect, it } from 'vitest';
import { LIST_LINES, OUTPUT_LIMIT, listing, readLines, spill, tree } from '../examples/lyra/src/limits';
import type { FileRec } from '../examples/lyra/src/store';

const file = (rel: string, size = 100): FileRec => ({ rel, text: '', kind: 'entry', flags: ['disabled'], size });

describe('Glob listings', () => {
  it('shows a small book as the whole tree with folder counts', () => {
    const files = [file('a/x.md'), file('a/b/y.md'), file('z.md')];
    expect(listing(files, '', 'worldbooks/B/')).toEqual(tree(files, ''));
    expect(tree(files, '')).toEqual(['a/ 2', '  x.md disabled 100 chars', '  b/ 1', '    y.md disabled 100 chars', 'z.md disabled 100 chars']);
  });

  it('folds a large book to one level, with counts and how to go on', () => {
    const files = [
      ...Array.from({ length: 2708 }, (_, i) => file(`archive/books/${i}.md`)),
      ...Array.from({ length: 900 }, (_, i) => file(`characters/${i}.md`)),
      file('index.md'),
    ];
    const out = listing(files, '', 'worldbooks/Teyvat/');
    expect(out).toHaveLength(4);
    expect(out[0]).toMatch(/one level is shown; list a folder, such as worldbooks\/Teyvat\/archive, or narrow the pattern/);
    expect(out.slice(1)).toEqual(['archive/ 2708', 'characters/ 900', 'index.md disabled 100 chars']);
  });

  it('shows the first lines of one level that is itself too long', () => {
    const files = Array.from({ length: LIST_LINES + 50 }, (_, i) => file(`${i}.md`));
    const out = listing(files, '', 'worldbooks/B/');
    expect(out).toHaveLength(LIST_LINES + 2);
    expect(out.at(-1)).toMatch(/^… 50 more not shown: narrow the pattern/);
  });
});

describe('read_file parts', () => {
  const text = Array.from({ length: 3000 }, (_, i) => `line ${i + 1} ${'x'.repeat(20)}`).join('\n');

  it('keeps a ranged read within the limit and says where to continue', () => {
    const out = readLines(text, 1, 99999)!;
    expect(out.length).toBeLessThan(OUTPUT_LIMIT + 300);
    const next = Number(out.match(/continue with offset: (\d+)/)![1]);
    expect(out).toMatch(new RegExp(`^\\(lines 1-${next - 1} of 3000`));
    expect(readLines(text, next, 5)).toMatch(new RegExp(`^\\(lines ${next}-${next + 4} of 3000`));
  });

  it('shows the start of one line longer than the limit', () => {
    const out = readLines(`short\n${'y'.repeat(50000)}\nend`, 2)!;
    expect(out).toMatch(/line 2 is 50000 characters/);
    expect(out).toMatch(/continue with offset: 3/);
    expect(out.length).toBeLessThan(OUTPUT_LIMIT + 400);
  });

  it('numbers each line, padded to the widest number shown', () => {
    expect(readLines('a\nb\nc')).toBe('1\ta\n2\tb\n3\tc');
    expect(readLines(text, 8, 3)).toMatch(/\n 8\tline 8 x+\n 9\tline 9 x+\n10\tline 10 x+\n/);
  });

  it('returns null past the end', () => {
    expect(readLines('a\nb', 5)).toBeNull();
  });
});

describe('spilling a large result', () => {
  it('leaves a result within the limit as it is', async () => {
    expect(await spill('search', 'small', async () => { throw new Error('not saved'); })).toBe('small');
  });

  it('saves a large result whole and returns its start and path', async () => {
    const saved: Record<string, string> = {};
    const big = Array.from({ length: 5000 }, (_, i) => `row ${i}`).join('\n');
    const out = await spill('list_files', big, async (p, t) => { saved[p] = t; return `D:/scratch/${p}`; });
    const path = Object.keys(saved)[0];
    expect(path).toMatch(/^tool-results\/list_files-\d+-\d+\.txt$/);
    expect(saved[path]).toBe(big);
    expect(out).toContain(`D:/scratch/${path}`);
    expect(out.length).toBeLessThan(2500);
    expect(out).toContain('row 0');
  });

  it('without a folder to save to keeps the start only', async () => {
    const out = await spill('shell', 'z'.repeat(OUTPUT_LIMIT * 2));
    expect(out.length).toBeLessThan(OUTPUT_LIMIT + 200);
    expect(out).toMatch(/The rest is not shown/);
  });
});
