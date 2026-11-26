/**
 * Working copies: a character card, worldbook or preset written out as real files under workspace/tree/, where
 * shell commands and scripts can read and change them (Export), and brought back through the
 * file tree's own saving and checks (Import). The manifest remembers each copy's file in the
 * tree and its text at export, which is how import tells what the copy changed from what myTavern
 * changed meanwhile.
 */

/** the copies' folder in the workspace */
export const TREE_DIR = 'tree';
/** Lyra's own bookkeeping in the workspace, left out of listings */
export const STATE_DIR = '.lyra';
export const MANIFEST_PATH = `${STATE_DIR}/tree.json`;

/**
 * copy path (from the workspace root) → its file in the tree, the hash of the text they shared last, and
 * the copy's modification time then (a copy with the same time is unchanged without reading it)
 */
export type Manifest = Record<string, { path: string; hash: string; mtime?: number }>;

/** A short hash of a text (cyrb53) with its length: equal texts, not security. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}-${text.length.toString(36)}`;
}

const WIDE: Record<string, string> = { '<': '＜', '>': '＞', ':': '：', '"': '＂', '|': '｜', '?': '？', '*': '＊', '\\': '＼' };
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** One path segment as a file name every system takes: the characters Windows refuses become full-width ones. */
export function safeName(segment: string): string {
  let s = segment.replace(/[<>:"|?*\\]/g, ch => WIDE[ch]).replace(/[\u0000-\u001f]/g, '_');
  if (/[. ]$/.test(s) || RESERVED.test(s) || s === '.' || s === '..') s = `${s}_`;
  return s || '_';
}

/** Where a tree path (worldbooks/<book>/…, with or without a file) is copied to, from the workspace root. */
export const copyPathOf = (treePath: string): string =>
  [TREE_DIR, ...treePath.replaceAll('\\', '/').split('/').filter(Boolean).map(safeName)].join('/');

/**
 * The tree path of a copy the manifest does not know (a file made in the copy). Its folders are mapped
 * back by the manifest: a folder whose name was changed for the file system (D1｜ for D1|) holds exported
 * files, whose tree paths give its real name. The rest — new folders and the file's own name — is taken
 * as written.
 */
export function treePathOf(copyPath: string, folders: Map<string, string> = new Map()): string {
  const parts = copyPath.split('/');
  for (let n = parts.length - 1; n > 1; n--) {
    const known = folders.get(parts.slice(0, n).join('/'));
    if (known !== undefined) return [known, ...parts.slice(n)].join('/');
  }
  return parts.slice(1).join('/');
}

/** copy folder → tree folder, from every file the manifest knows */
export function folderMap(manifest: Manifest): Map<string, string> {
  const out = new Map<string, string>();
  for (const [copy, m] of Object.entries(manifest)) {
    const c = copy.split('/'), t = m.path.split('/');
    // the copy has tree/ in front; folders match segment by segment (only a file's own name gets ~2)
    if (c.length !== t.length + 1) continue;
    for (let i = 2; i < c.length; i++) out.set(c.slice(0, i).join('/'), t.slice(0, i - 1).join('/'));
  }
  return out;
}

/**
 * Copy paths for `treePaths`, one each: names that would land on one file (they differ only in case, or
 * only in characters a file name cannot hold) get `~2`, `~3`… before the extension.
 */
export function assignCopyPaths(treePaths: string[], taken: Iterable<string> = []): string[] {
  const used = new Set<string>([...taken].map(t => t.toLowerCase()));
  return treePaths.map(p => {
    const base = copyPathOf(p);
    let out = base;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = base.replace(/(\.[^./]+)?$/, ext => `~${n}${ext}`);
    used.add(out.toLowerCase());
    return out;
  });
}

export const within = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);

export interface CopyFile { copy: string; text: string }
export interface TreeFile { path: string; text: string }

export type ImportStep =
  | { kind: 'create' | 'update'; copy: string; path: string; text: string }
  | { kind: 'delete'; copy: string; path: string }
  | { kind: 'conflict'; copy: string; path: string; why: string }
  | { kind: 'missing'; copy: string; path: string };

/**
 * What importing does: `copies` are the files under the copy folder now, `tree` the files of the tree
 * within `scope` (a tree path) now. Unchanged copies are counted, not listed. A copy changed since the
 * export is written only when its file in the tree still has the exported text; a copy that is gone is
 * `missing` (deleted from the tree only when `remove` is set, and its file there is unchanged too).
 * `untouched` are copies that are there and known to be unchanged without their text.
 */
export function planImport(copies: CopyFile[], tree: TreeFile[], manifest: Manifest, scope: string, remove = false, untouched: string[] = []): { steps: ImportStep[]; unchanged: number; adopt: Manifest } {
  const steps: ImportStep[] = [];
  const adopt: Manifest = {};
  let unchanged = untouched.length;
  const treeText = new Map(tree.map(f => [f.path, f.text]));
  const folders = folderMap(manifest);
  const present = new Set([...copies.map(c => c.copy), ...untouched]);
  for (const { copy, text } of copies) {
    const known = manifest[copy];
    const hash = hashText(text);
    if (known) {
      if (hash === known.hash) { unchanged++; continue; }
      const now = treeText.get(known.path);
      if (now === undefined) steps.push({ kind: 'conflict', copy, path: known.path, why: 'deleted in myTavern since the export' });
      else if (hashText(now) === hash) { unchanged++; adopt[copy] = { path: known.path, hash }; }
      else if (hashText(now) !== known.hash) steps.push({ kind: 'conflict', copy, path: known.path, why: 'changed in myTavern since the export' });
      else steps.push({ kind: 'update', copy, path: known.path, text });
      continue;
    }
    const path = treePathOf(copy, folders);
    const now = treeText.get(path);
    if (now === undefined) steps.push({ kind: 'create', copy, path, text });
    else if (now === text) { unchanged++; adopt[copy] = { path, hash }; }
    else if (!now) steps.push({ kind: 'update', copy, path, text });
    else steps.push({ kind: 'conflict', copy, path, why: 'exists in myTavern and this copy was not exported from it' });
  }
  for (const [copy, known] of Object.entries(manifest)) {
    if (present.has(copy) || !within(known.path, scope)) continue;
    const now = treeText.get(known.path);
    if (now === undefined) continue; // gone on both sides
    if (!remove) steps.push({ kind: 'missing', copy, path: known.path });
    else if (hashText(now) !== known.hash) steps.push({ kind: 'conflict', copy, path: known.path, why: 'deleted in the copy but changed in myTavern since the export' });
    else steps.push({ kind: 'delete', copy, path: known.path });
  }
  return { steps, unchanged, adopt };
}

/** Run `job` over `items`, `width` at a time, in order of completion. */
export async function pool<T>(items: T[], width: number, job: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) await job(items[next++]);
  }));
}
