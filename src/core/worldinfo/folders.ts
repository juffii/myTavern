/**
 * Folders of a world book. ST's format has none, so an entry keeps its folder in `mytavern.folder`
 * ("a/b", empty or missing = the book's root); folders exist only through the entries in them.
 * Folders only organize: activation, order and insertion never look at them.
 *
 * Order: an entry sorts by displayIndex, a folder by the smallest displayIndex inside it, so one
 * displayIndex sequence orders entries and folders together. Walking the tree depth-first gives
 * the book's display order; numbering entries in that order keeps every folder contiguous.
 */
import type { WorldEntry } from '../st/types';

type Configured = { [key: string]: unknown; mytavern?: unknown };

/** "a / b/" → "a/b"; empty for the root. */
export const normalizeFolder = (path: unknown): string =>
  (typeof path === 'string' ? path : '').replaceAll('\\', '/').split('/').map(s => s.trim()).filter(Boolean).join('/');

export const folderOf = (entry: Configured): string => normalizeFolder((entry.mytavern as { folder?: unknown } | undefined)?.folder);

export function setFolder(entry: Configured, folder: string): void {
  const own = { ...(entry.mytavern as Record<string, unknown> | undefined) };
  const path = normalizeFolder(folder);
  if (path) own.folder = path;
  else delete own.folder;
  if (Object.keys(own).length) entry.mytavern = own;
  else delete entry.mytavern;
}

export const withFolder = <T extends Configured>(entry: T, folder: string): T => {
  const copy = { ...entry };
  setFolder(copy, folder);
  return copy;
};

export const parentFolder = (folder: string): string => folder.slice(0, Math.max(0, folder.lastIndexOf('/')));
export const folderName = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1);
/** Whether `folder` is `root` or inside it; every folder is inside the root (''). */
export const isWithin = (folder: string, root: string): boolean => !root || folder === root || folder.startsWith(`${root}/`);
/** `folder` (within `from`) moved to `to`. */
export const rebaseFolder = (folder: string, from: string, to: string): string => normalizeFolder(`${to}/${folder.slice(from.length)}`);

/** Every folder the entries are in, ancestors included, sorted. */
export function foldersOf(entries: Iterable<Configured>, extra: Iterable<string> = []): string[] {
  const out = new Set<string>();
  const add = (path: string) => {
    for (let p = path; p; p = parentFolder(p)) out.add(p);
  };
  for (const e of entries) add(folderOf(e));
  for (const f of extra) add(normalizeFolder(f));
  return [...out].sort((a, b) => a.localeCompare(b));
}

export interface FolderNode {
  /** '' for the root */
  path: string;
  name: string;
  /** entries and folders in display order */
  children: Array<{ folder: FolderNode } | { entry: WorldEntry }>;
  /** entries in this folder and below */
  count: number;
}

const indexOf = (e: WorldEntry) => e.displayIndex ?? e.uid;

/**
 * The book as a tree. Without `compare`, entries and folders interleave by displayIndex; with it,
 * each folder lists its subfolders by name, then its entries by `compare`. `extra` adds folders
 * that have no entries yet (they sort last).
 */
export function folderTree(entries: WorldEntry[], compare?: (a: WorldEntry, b: WorldEntry) => number, extra: Iterable<string> = []): FolderNode {
  const nodes = new Map<string, FolderNode & { key: number; folders: FolderNode[]; entries: WorldEntry[] }>();
  const node = (path: string) => {
    let n = nodes.get(path);
    if (!n) {
      n = { path, name: folderName(path), children: [], count: 0, key: Infinity, folders: [], entries: [] };
      nodes.set(path, n);
      if (path) node(parentFolder(path)).folders.push(n);
    }
    return n;
  };
  node('');
  for (const f of extra) node(normalizeFolder(f));
  for (const e of entries) {
    const path = folderOf(e);
    node(path).entries.push(e);
    for (let p: string | null = path; p !== null; p = p ? parentFolder(p) : null) {
      const n = node(p);
      n.count++;
      n.key = Math.min(n.key, indexOf(e));
    }
  }
  for (const n of nodes.values()) {
    if (compare) {
      n.folders.sort((a, b) => a.name.localeCompare(b.name));
      n.children = [...n.folders.map(folder => ({ folder })), ...[...n.entries].sort(compare).map(entry => ({ entry }))];
    } else {
      const keyed = [
        ...n.folders.map(f => ({ key: (f as typeof n).key, tie: 0, name: f.name, item: { folder: f } })),
        ...n.entries.map(e => ({ key: indexOf(e), tie: 1, name: '', item: { entry: e } })),
      ];
      keyed.sort((a, b) => a.key - b.key || a.tie - b.tie || a.name.localeCompare(b.name) || ('entry' in a.item && 'entry' in b.item ? a.item.entry.uid - b.item.entry.uid : 0));
      n.children = keyed.map(k => k.item);
    }
  }
  return nodes.get('')!;
}

/**
 * Where an entry added to `folder` goes in a list in display order: after the last entry within the
 * folder, or, for a folder with no entries yet, after its nearest ancestor's — so folders stay contiguous.
 */
export function folderEnd(ordered: WorldEntry[], folder: string): number {
  for (let f = normalizeFolder(folder); ; f = parentFolder(f)) {
    const last = ordered.findLastIndex(e => isWithin(folderOf(e), f));
    if (last >= 0 || !f) return last + 1;
  }
}

/** An entry (by uid) or a folder with everything in it. */
export type TreeItem = { uid: number } | { folder: string };

const holds = (item: TreeItem) => (e: WorldEntry) => ('uid' in item ? e.uid === item.uid : isWithin(folderOf(e), item.folder));

/** The items without folders inside another of them, nor repeats. */
export function outermost(items: TreeItem[]): TreeItem[] {
  const folders = items.flatMap(i => ('folder' in i ? [normalizeFolder(i.folder)] : []));
  const seen = new Set<string>();
  return items.filter(i => {
    const key = 'uid' in i ? `e${i.uid}` : `f${normalizeFolder(i.folder)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return 'uid' in i || !folders.some(f => f !== normalizeFolder(i.folder) && isWithin(normalizeFolder(i.folder), f));
  });
}

/**
 * Moves entries and folders into the folder `into` (a moved folder keeps its name unless `name` is
 * given, for one folder), in front of `before` (an item in `into`), where they were (`'stay'`, for a
 * rename), or at the end of `into`; they keep their order. Returns every entry in the new display
 * order, copied, with displayIndex renumbered.
 */
export function relocate(entries: WorldEntry[], what: TreeItem | TreeItem[], into: string, before: TreeItem | 'stay' | null = null, name?: string): WorldEntry[] {
  const target = normalizeFolder(into);
  const ordered = treeOrder(entries);
  // folders first: an entry inside a moved folder moves with it
  const items = outermost(Array.isArray(what) ? what : [what]).sort((a, b) => Number('uid' in a) - Number('uid' in b));
  const folderFor = new Map<WorldEntry, string>();
  for (const item of items) {
    const found = ordered.filter(holds(item));
    if (!found.length) throw new Error('uid' in item ? `no entry ${item.uid}` : `no folder ${item.folder}`);
    if ('uid' in item) {
      for (const e of found) if (!folderFor.has(e)) folderFor.set(e, target);
      continue;
    }
    const from = normalizeFolder(item.folder);
    const to = normalizeFolder(`${target}/${name ?? folderName(from)}`);
    if (isWithin(to, from) && to !== from) throw new Error(`${from} cannot move into itself`);
    for (const e of found) folderFor.set(e, rebaseFolder(folderOf(e), from, to));
  }
  const moving = ordered.filter(e => folderFor.has(e));
  const rest = ordered.filter(e => !folderFor.has(e));
  let at = -1;
  if (before === 'stay') at = ordered.indexOf(moving[0]);
  else if (before) at = rest.findIndex(holds(before));
  if (at < 0) at = folderEnd(rest, target);
  const out = [...rest];
  out.splice(at, 0, ...moving.map(e => withFolder(e, folderFor.get(e)!)));
  return out.map((e, i) => ({ ...e, displayIndex: i }));
}

/** Entries depth-first through the tree: the book's display order. */
export function treeOrder(entries: WorldEntry[]): WorldEntry[] {
  const out: WorldEntry[] = [];
  const walk = (n: FolderNode) => {
    for (const c of n.children) {
      if ('entry' in c) out.push(c.entry);
      else walk(c.folder);
    }
  };
  walk(folderTree(entries));
  return out;
}
