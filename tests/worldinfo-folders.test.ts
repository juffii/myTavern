/** World book folders: mytavern.folder, the display order through the tree, and moving entries and folders. */
import { describe, expect, it } from 'vitest';
import { normalizeWorldEntry } from '../src/core/st/card';
import type { WorldEntry } from '../src/core/st/types';
import { folderEnd, folderOf, folderTree, foldersOf, normalizeFolder, relocate, setFolder, treeOrder } from '../src/core/worldinfo/folders';
import { entryFileName, entryImage, entryTitle, entryType } from '../src/core/worldinfo/file-types';
import * as F from '../examples/lyra/src/format';

const entry = (uid: number, folder = '', displayIndex = uid) => {
  const e = normalizeWorldEntry({ uid, comment: `e${uid}`, displayIndex }, uid);
  setFolder(e, folder);
  return e;
};
const names = (list: WorldEntry[]) => list.map(e => `${folderOf(e) ? `${folderOf(e)}/` : ''}${e.comment}`);

describe('folders', () => {
  it('keeps the folder in mytavern.folder next to other settings', () => {
    const e = normalizeWorldEntry({ uid: 0, mytavern: { lifecycle: 'persistent' } }, 0);
    setFolder(e, ' a / b/ ');
    expect(e.mytavern).toEqual({ lifecycle: 'persistent', folder: 'a/b' });
    setFolder(e, '');
    expect(e.mytavern).toEqual({ lifecycle: 'persistent' });
    expect(normalizeFolder('\\x\\\\y')).toBe('x/y');
  });

  it('orders folders by their first entry and keeps them together', () => {
    const list = [entry(0, '', 3), entry(1, 'b', 1), entry(2, 'a', 2), entry(3, 'b/c', 0), entry(4, 'a', 5), entry(5, 'b', 4)];
    expect(names(treeOrder(list))).toEqual(['b/c/e3', 'b/e1', 'b/e5', 'a/e2', 'a/e4', 'e0']);
    const root = folderTree(list);
    expect(root.count).toBe(6);
    expect(root.children.map(c => ('folder' in c ? `${c.folder.path}/ ${c.folder.count}` : c.entry.comment))).toEqual(['b/ 3', 'a/ 2', 'e0']);
    expect(foldersOf(list, ['x/y'])).toEqual(['a', 'b', 'b/c', 'x', 'x/y']);
  });

  it('lists subfolders by name then entries by a sort rule', () => {
    const list = [entry(0, '', 0), entry(1, 'b', 1), entry(2, 'a', 2), entry(3, '', 3)];
    const root = folderTree(list, (x, y) => y.uid - x.uid, ['c']);
    expect(root.children.map(c => ('folder' in c ? c.folder.path : c.entry.comment))).toEqual(['a', 'b', 'c', 'e3', 'e0']);
  });

  it('puts a new entry at the end of its folder, or of its nearest ancestor', () => {
    const list = treeOrder([entry(0, 'a'), entry(1, 'a/b'), entry(2, 'z'), entry(3)]);
    expect(folderEnd(list, 'a')).toBe(2);
    expect(folderEnd(list, 'a/new')).toBe(2);
    expect(folderEnd(list, 'q')).toBe(4);
  });

  it('moves entries and folders', () => {
    const list = [entry(0, 'a'), entry(1, 'a'), entry(2, 'b'), entry(3, 'b/c'), entry(4)];
    expect(names(relocate(list, { uid: 4 }, 'a', { uid: 1 }))).toEqual(['a/e0', 'a/e4', 'a/e1', 'b/e2', 'b/c/e3']);
    expect(names(relocate(list, { uid: 0 }, 'b/c'))).toEqual(['a/e1', 'b/e2', 'b/c/e3', 'b/c/e0', 'e4']);
    expect(names(relocate(list, { folder: 'b' }, '', { folder: 'a' }))).toEqual(['b/e2', 'b/c/e3', 'a/e0', 'a/e1', 'e4']);
    expect(names(relocate(list, { folder: 'b/c' }, 'a', null, 'd'))).toEqual(['a/e0', 'a/e1', 'a/d/e3', 'b/e2', 'e4']);
    expect(names(relocate(list, { folder: 'a' }, '', 'stay', 'x'))).toEqual(['x/e0', 'x/e1', 'b/e2', 'b/c/e3', 'e4']);
    expect(relocate(list, { uid: 2 }, 'new').map(e => e.displayIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(() => relocate(list, { folder: 'b' }, 'b/c')).toThrow('into itself');
    // several at once keep their order; what is inside a moved folder moves with it
    expect(names(relocate(list, [{ uid: 4 }, { folder: 'b' }, { uid: 3 }, { folder: 'b/c' }], 'a', { uid: 1 }))).toEqual(['a/e0', 'a/b/e2', 'a/b/c/e3', 'a/e4', 'a/e1']);
  });
});

describe('entry types', () => {
  it('come from the title\'s extension, as a file manager reads a file name', () => {
    expect(['规则.md', '状态.YML', 'ui.htm', 'v1.2', '变量列表', 'a.json'].map(entryType)).toEqual(['md', 'yaml', 'html', 'txt', 'txt', 'json']);
    expect(['规则.md', '变量列表', 'v1.2', 'x.txt'].map(entryFileName)).toEqual(['规则.md', '变量列表.txt', 'v1.2.txt', 'x.txt']);
    expect(['规则.md', '变量列表.txt', 'x.txt.txt'].map(entryTitle)).toEqual(['规则.md', '变量列表', 'x.txt']);
  });
  it('an image entry keeps its picture in mytavern.image, read only when its name says image', () => {
    const picture = 'data:image/jpeg;base64,/9j/4AAQ';
    expect(['立绘.jpeg', 'map.PNG', 'a.gif'].map(entryType)).toEqual(['jpg', 'png', 'gif']);
    expect(entryImage({ comment: '立绘.jpg', mytavern: { image: picture } })).toBe(picture);
    expect(entryImage({ comment: '立绘.txt', mytavern: { image: picture } })).toBeNull();
    expect(entryImage({ comment: '立绘.png', mytavern: { image: 'not a picture' } })).toBeNull();
  });
});

describe('Lyra entry files', () => {
  it('keep the folder out of the settings block, from the file path', () => {
    const e = F.entryFromText('E', '---\nlifecycle: persistent\nother: { mytavern: { x: 1 } }\n---\nX', { uid: 0, folder: 'a/b' });
    expect(e.mytavern).toEqual({ x: 1, lifecycle: 'persistent', folder: 'a/b' });
    expect(F.entryText(e)).toBe('---\nstrategy:\n  type: selective\nlifecycle: persistent\nother:\n  mytavern:\n    x: 1\n---\nX');
  });
  it('keep an image entry\'s picture out of the text, and keep it when the text is written again', () => {
    const image = 'data:image/png;base64,iVBORw0KGgo=';
    const e = F.entryFromText('立绘.png', '---\nstrategy: { type: constant }\n---\n银发红瞳', { uid: 0, image });
    expect(F.entryText(e)).not.toContain('base64');
    const again = F.entryFromText(e.comment, F.entryText(e).replace('银发红瞳', '黑发'), { uid: 0, image: (e.mytavern as { image: string }).image });
    expect(again).toMatchObject({ content: '黑发', mytavern: { image } });
  });
});
