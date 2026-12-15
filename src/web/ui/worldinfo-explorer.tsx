/**
 * The world info explorer, laid out like Windows File Explorer: a tree of every world book and its
 * folders on the left; an address bar (back / forward / up, the path, search) and a toolbar above;
 * the open folder's contents in a details list (sorted by clicking a column) with a status bar below.
 * An opened entry replaces the list with its settings (worldinfo-entry.tsx).
 *
 * Folders are the entries' `mytavern.folder` (core/worldinfo/folders.ts). Items are selected with
 * clicks (Ctrl / Shift for several) and the keyboard, moved by dragging them onto a folder or book
 * (Ctrl copies), with cut / copy / paste, or — in the list's own order (the # column) — dragged
 * between entries. Books are loaded when opened or expanded, saved shortly after each change, and shown
 * anew when changed elsewhere (a tool call, a script, another page).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { debounce, isEqual, type DebouncedFunc } from 'lodash-es';
import type { WorldBook, WorldEntry } from '@core/st/types';
import { normalizeWorldBook } from '@core/st/card';
import { lifecycleOf } from '@core/prompt/lifecycle';
import { TEXT_TYPES, entryTitle, entryType, extensionOf, imageTypeOfMime, isImageType, setEntryImage, type EntryType } from '@core/worldinfo/file-types';
import { folderEnd, folderName, folderOf, folderTree, foldersOf, isWithin, normalizeFolder, outermost, parentFolder, rebaseFolder, relocate, setFolder, withFolder, type FolderNode, type TreeItem } from '@core/worldinfo/folders';
import { st } from '../st/state';
import { worldNames, loadWorldInfo, saveWorldInfo, createNewWorldInfo, deleteWorldInfo, renameWorldInfo, newWorldEntry, freeUid, watchWorlds, type WorldWrite } from '../st/data';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { download, escapeHtml, getFileText, pickFile } from '../st/util';
import { t } from '../i18n';
import { notify, saveSettings, refreshSession } from '../store';
import { useLocalStorage, useVersion } from './kit';
import { userKey } from '../account';
import { api } from '../api';
import { activeTokenizerModel } from '../st/tokenizers';
import { countTextsAsync } from '../st/token-counts';
import { LastScanCell, LastScanDot, lastTrace, traceTone } from './worldinfo-trace';
import { EntryPage, readDataUrl, inChatOf, inHistoryOf, lifecycleLabel, positionLabel, roleLabel, statusIcon, strategyLabel } from './worldinfo-entry';

// ---- places and items -----------------------------------------------------------------------------------------

/** Where the explorer is: every book (book ''), a folder of a book, or an opened entry. */
interface Place {
  book: string;
  folder: string;
  uid?: number;
}
/** A row: a book (on the top level), a folder or an entry. Keys: b<book>, f<folder>, e<uid>. */
type Item = { kind: 'book'; key: string; name: string } | { kind: 'folder'; key: string; path: string; count: number } | { kind: 'entry'; key: string; entry: WorldEntry; folder: string };

const treeItemOf = (key: string): TreeItem | null => (key[0] === 'e' ? { uid: Number(key.slice(1)) } : key[0] === 'f' ? { folder: key.slice(1) } : null);
const keyOf = (item: TreeItem) => ('uid' in item ? `e${item.uid}` : `f${item.folder}`);
const treeItems = (keys: Iterable<string>) => [...keys].map(treeItemOf).filter((i): i is TreeItem => !!i);
const holds = (items: TreeItem[]) => (e: WorldEntry) => items.some(i => ('uid' in i ? e.uid === i.uid : isWithin(folderOf(e), i.folder)));
const entryList = (book: WorldBook | undefined) => Object.values(book?.entries ?? {}) as WorldEntry[];

/** Copies of `items` (from `source`, the entries of their book) added to `target` in the folder `into`; copied folders get a free name. */
function copyInto(target: WorldEntry[], source: WorldEntry[], items: TreeItem[], into: string): WorldEntry[] {
  const list = [...target];
  const used: Record<number, true> = Object.fromEntries(list.map(e => [e.uid, true]));
  const taken = new Set(foldersOf(list));
  const added: TreeItem[] = [];
  let index = 1e9;
  const copy = (e: WorldEntry, folder: string) => {
    const uid = freeUid(used);
    used[uid] = true;
    list.push({ ...withFolder(structuredClone(e), folder), uid, displayIndex: index++ });
    return uid;
  };
  const top = outermost(items);
  const folders = top.flatMap(i => ('folder' in i ? [i.folder] : []));
  for (const item of top) {
    if ('uid' in item) {
      const e = source.find(x => x.uid === item.uid);
      // an entry inside a copied folder comes with it
      if (e && !folders.some(f => isWithin(folderOf(e), f))) added.push({ uid: copy(e, into) });
      continue;
    }
    const name = folderName(item.folder);
    let to = normalizeFolder(`${into}/${name}`);
    for (let n = 2; taken.has(to); n++) to = normalizeFolder(`${into}/${name} (${n})`);
    taken.add(to);
    const inside = source.filter(e => isWithin(folderOf(e), item.folder)).sort((a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid));
    for (const e of inside) copy(e, rebaseFolder(folderOf(e), item.folder, to));
    if (inside.length) added.push({ folder: to });
  }
  return added.length ? relocate(list, added, into) : list;
}

// ---- glyphs ---------------------------------------------------------------------------------------------------

/** Small marks drawn in CSS (mytavern.css, .mt-wi-glyph-*) in the theme's colors. */
type Glyph = 'books' | 'book' | 'folder' | 'folder-open' | 'entry' | 'image';
function GlyphMark({ glyph }: { glyph: Glyph }) {
  return <span className={`mt-wi-glyph mt-wi-glyph-${glyph}`} aria-hidden="true"></span>;
}

/** The Type column: what Explorer would call the file. */
const typeLabel = (type: EntryType) => (type === 'txt' ? t('Text') : type === 'md' ? 'Markdown' : isImageType(type) ? t('${0} image').replace('${0}', type.toUpperCase()) : type.toUpperCase());

// ---- columns --------------------------------------------------------------------------------------------------

type ColumnId = 'name' | 'type' | 'enabled' | 'strategy' | 'position' | 'depth' | 'role' | 'lifecycle' | 'order' | 'probability' | 'tokens' | 'scan';
const COLUMNS: Array<{ id: ColumnId; label: string }> = [
  { id: 'name', label: 'Name' },
  { id: 'type', label: 'Type' },
  { id: 'enabled', label: 'Enable' },
  { id: 'strategy', label: 'Strategy' },
  { id: 'position', label: 'Position' },
  { id: 'depth', label: 'Depth' },
  { id: 'role', label: 'Role' },
  { id: 'lifecycle', label: 'Lifespan' },
  { id: 'order', label: 'Order' },
  { id: 'probability', label: 'Trigger %' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'scan', label: 'Last scan' },
];
/** A column clicked once sorts up, twice down, a third time not at all: the book's own order. */
interface Sort {
  col: ColumnId | null;
  desc: boolean;
}

/** Entries by a column, then (as ST sorts) order descending and UID ascending. */
function comparator(sort: Sort, tokens: Map<number, number | undefined>, book: string): (a: WorldEntry, b: WorldEntry) => number {
  if (!sort.col) return (a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid) || a.uid - b.uid;
  const value: Record<ColumnId, (e: WorldEntry) => number | string> = {
    name: e => e.comment ?? '',
    type: e => entryType(e.comment ?? ''),
    enabled: e => (e.disable ? 1 : 0),
    strategy: e => (e.disable ? 3 : e.constant ? 0 : e.vectorized ? 2 : 1),
    position: e => (e.constant ? Number(e.position) : -1),
    depth: e => (inChatOf(e) ? Number(e.depth ?? 4) : -1),
    role: e => (inHistoryOf(e) ? Number(e.role ?? 0) : -1),
    lifecycle: e => (inHistoryOf(e) ? (lifecycleOf(e) === 'persistent' ? 1 : 0) : -1),
    order: e => Number(e.order ?? 100),
    probability: e => Number(e.probability ?? 100),
    tokens: e => tokens.get(e.uid) ?? 0,
    scan: e => {
      const trace = lastTrace(book, e.uid);
      return trace ? ['on', 'near', 'off'].indexOf(traceTone(trace)) : 3;
    },
  };
  const get = value[sort.col];
  return (a, b) => {
    const x = get(a), y = get(b);
    const primary = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
    return (sort.desc ? -primary : primary) || b.order - a.order || a.uid - b.uid;
  };
}

// ---- token counts --------------------------------------------------------------------------------------------

/** Counts by model, book and uid, with the text they were counted for: a row scrolled back or a book opened again isn't counted again. */
const tokenCache = new Map<string, { text: string; count: number }>();

/**
 * Token counts of some entries, counted in the counting worker (st/token-counts.ts), a hundred at a time: the page
 * stays free, a large book shows its first counts early, and nothing asks the server entry by entry.
 */
function useEntryTokens(book: string, entries: WorldEntry[]): Map<number, number | undefined> {
  const model = activeTokenizerModel();
  const [, recount] = useState(0);
  const cacheKey = (e: WorldEntry) => `${model}\n${book}\n${e.uid}`;
  const current = (e: WorldEntry) => {
    const c = tokenCache.get(cacheKey(e));
    return c && c.text === (e.content ?? '') ? c.count : undefined;
  };
  const missing = entries.filter(e => current(e) === undefined);
  const missingKey = `${model}\n${book}\n${missing.map(e => e.uid).join(',')}`;
  useEffect(() => {
    if (!missing.length) return;
    let alive = true;
    void (async () => {
      for (let i = 0; i < missing.length && alive; i += 100) {
        const part = missing.slice(i, i + 100);
        const texts = part.map(e => e.content ?? '');
        try {
          const counts = await countTextsAsync(texts.filter(Boolean), model);
          let k = 0;
          part.forEach((e, at) => {
            const count = texts[at] ? counts[k++] : 0;
            if (typeof count === 'number') tokenCache.set(cacheKey(e), { text: texts[at], count });
          });
        } catch (error) {
          console.warn('[worldinfo] Could not count tokens', error);
        }
        if (alive) recount(x => x + 1);
      }
    })();
    return () => {
      alive = false;
    };
  }, [missingKey]);
  return new Map(entries.map(e => [e.uid, current(e)]));
}

// ---- dragging and the clipboard -------------------------------------------------------------------------------

/** What is being dragged: entries and folders of a book. */
let dragging: { book: string; items: TreeItem[] } | null = null;
/** Cut or copied entries and folders, with a copy of their entries (for pasting into another book). */
let clipboard: { book: string; mode: 'cut' | 'copy'; items: TreeItem[]; entries: WorldEntry[] } | null = null;

type DropPos = 'before' | 'after' | 'into';
type Where = (e: React.DragEvent, el: HTMLElement) => DropPos | null;

/** Files dragged in from the computer (not entries or folders of the explorer). */
const draggingFiles = (e: React.DragEvent) => !dragging && e.dataTransfer.types.includes('Files');

/**
 * A drop target; `where` says where the dragged items would go, or null for nowhere. With `onFiles`,
 * files dragged in from the computer can be dropped too.
 */
function useDrop(where: Where, onDrop: (pos: DropPos, copy: boolean) => void, onFiles?: (files: File[]) => void) {
  const [pos, setPos] = useState<DropPos | null>(null);
  return {
    pos,
    handlers: {
      onDragOver: (e: React.DragEvent<HTMLElement>) => {
        if (onFiles && draggingFiles(e)) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
          if (pos !== 'into') setPos('into');
          return;
        }
        const p = dragging ? where(e, e.currentTarget) : null;
        if (p !== pos) setPos(p);
        if (!p) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move';
      },
      onDragLeave: (e: React.DragEvent<HTMLElement>) => !e.currentTarget.contains(e.relatedTarget as Node) && setPos(null),
      onDrop: (e: React.DragEvent<HTMLElement>) => {
        const p = pos;
        setPos(null);
        if (onFiles && !dragging && e.dataTransfer.files.length) {
          e.preventDefault();
          e.stopPropagation();
          onFiles([...e.dataTransfer.files]);
          return;
        }
        if (!dragging || !p) return;
        e.preventDefault();
        e.stopPropagation();
        onDrop(p, e.ctrlKey);
        dragging = null;
      },
    },
  };
}

const halfOf = (e: React.DragEvent, el: HTMLElement): DropPos => {
  const r = el.getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
};

// ---- context menu ---------------------------------------------------------------------------------------------

type MenuItem = { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; hint?: string } | 'separator';
/** Where a menu opens: a mouse event, or a point (a long press) */
type MenuAt = { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void };

// ---- touch ----------------------------------------------------------------------------------------------------

const LONG_PRESS_MS = 500;
/** A finger held still this long is a long press; one that moves farther is scrolling. */
const LONG_PRESS_SLOP = 10;
/** Without hover and right-click, a touch screen can't drag rows (the long press is taken). */
const coarsePointer = () => window.matchMedia('(pointer: coarse)').matches;

/**
 * Touch presses on a row: a long press stands in for right-click, and the click that follows a press tells
 * whether a finger made it. Mouse and pen presses pass through untouched.
 */
function useTouchPress(onLongPress: (at: MenuAt) => void) {
  const state = useRef({ timer: 0, x: 0, y: 0, touch: false, fired: false });
  const cancel = () => clearTimeout(state.current.timer);
  useEffect(() => cancel, []);
  return {
    /** the press that ends in this click was a finger's */
    touched: () => state.current.touch,
    /** the press was long: its click is spent */
    held: () => state.current.fired,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        const s = state.current;
        cancel();
        s.touch = e.pointerType === 'touch';
        s.fired = false;
        s.x = e.clientX;
        s.y = e.clientY;
        if (s.touch) s.timer = window.setTimeout(() => {
          s.fired = true;
          onLongPress({ clientX: s.x, clientY: s.y });
        }, LONG_PRESS_MS);
      },
      onPointerMove: (e: React.PointerEvent) => {
        const s = state.current;
        if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > LONG_PRESS_SLOP) cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
    },
  };
}

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setAt({ x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
  }, [x, y]);
  useEffect(() => {
    const close = (e: Event) => !(e.target instanceof Node && ref.current?.contains(e.target)) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('scroll', close, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', onClose);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="mt-wi-menu" role="menu" style={{ left: at.x, top: at.y }} onContextMenu={e => e.preventDefault()}>
      {items.map((item, i) =>
        item === 'separator' ? (
          <div key={i} className="mt-wi-menu-separator" />
        ) : (
          <div
            key={i}
            role="menuitem"
            className={`mt-wi-menu-item${item.disabled ? ' disabled' : ''}${item.danger ? ' danger' : ''}`}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onClick();
            }}
          >
            <span>{item.label}</span>
            {item.hint ? <small>{item.hint}</small> : null}
          </div>
        ),
      )}
    </div>,
    document.body,
  );
}

// ---- virtual list ---------------------------------------------------------------------------------------------

interface VirtualApi {
  /** scrolls just enough to show the row */
  reveal(key: string): void;
}
/** rendered beyond the visible part, in pixels */
const OVERSCAN = 600;

/**
 * Renders only the rows near the visible part of the list (the window clipped by every ancestor that
 * clips), with spacers for the rest. Heights are measured as rows render (estimated until then).
 * `pinned` rows stay rendered when scrolled away, such as the one being dragged.
 */
function VirtualRows<R>({ rows, keyOf: rowKey, estimate, pinned, render, api, onShown }: { rows: R[]; keyOf: (r: R) => string; estimate: number; pinned: Set<string>; render: (r: R) => ReactNode; api: React.RefObject<VirtualApi | null>; onShown?: (keys: string[]) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [view, setView] = useState({ top: 0, height: 1000 });
  const [, remeasured] = useState(0);
  const [observer] = useState(() => new ResizeObserver(changes => {
    let changed = false;
    for (const c of changes) {
      const el = c.target as HTMLElement;
      const h = el.offsetHeight;
      if (h && heights.current.get(el.dataset.vkey!) !== h) {
        heights.current.set(el.dataset.vkey!, h);
        changed = true;
      }
    }
    if (changed) remeasured(x => x + 1);
  }));
  const clipsOf = (list: HTMLElement) => {
    const clips: HTMLElement[] = [];
    for (let el = list.parentElement; el; el = el.parentElement) if (getComputedStyle(el).overflowY !== 'visible') clips.push(el);
    return clips;
  };
  useLayoutEffect(() => {
    const list = ref.current!;
    const clips = clipsOf(list);
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        let top = 0;
        let bottom = window.innerHeight;
        for (const el of clips) {
          const r = el.getBoundingClientRect();
          top = Math.max(top, r.top);
          bottom = Math.min(bottom, r.bottom);
        }
        const from = top - list.getBoundingClientRect().top;
        const height = Math.max(0, bottom - top);
        setView(v => (Math.abs(v.top - from) < 1 && Math.abs(v.height - height) < 1 ? v : { top: from, height }));
      });
    };
    update();
    // any scrolling ancestor (capture: scroll events don't bubble)
    document.addEventListener('scroll', update, { capture: true, passive: true });
    window.addEventListener('resize', update);
    const size = new ResizeObserver(update);
    size.observe(list);
    for (const el of clips) size.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('scroll', update, { capture: true });
      window.removeEventListener('resize', update);
      size.disconnect();
      observer.disconnect();
    };
  }, []);

  const keys = rows.map(rowKey);
  const offsets = [0];
  keys.forEach((k, i) => offsets.push(offsets[i] + (heights.current.get(k) ?? estimate)));
  useEffect(() => {
    api.current = {
      reveal(key) {
        const i = keys.indexOf(key);
        const list = ref.current;
        if (i < 0 || !list) return;
        // the ancestor that scrolls
        let el = list.parentElement;
        while (el && !(el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
        if (!el) return;
        const box = el.getBoundingClientRect();
        const top = list.getBoundingClientRect().top + offsets[i];
        const bottom = list.getBoundingClientRect().top + offsets[i + 1];
        const head = el.querySelector('.mt-wi-head')?.getBoundingClientRect().height ?? 0;
        if (top < box.top + head) el.scrollTop -= box.top + head - top;
        else if (bottom > box.bottom) el.scrollTop += bottom - box.bottom;
      },
    };
  });

  const lo = view.top - OVERSCAN;
  const hi = view.top + view.height + OVERSCAN;
  const shown = new Set<number>();
  for (let i = 0; i < rows.length && offsets[i] <= hi; i++) if (offsets[i + 1] >= lo) shown.add(i);
  for (const k of pinned) if (keys.includes(k)) shown.add(keys.indexOf(k));
  const indices = [...shown].sort((a, b) => a - b);
  const shownKey = indices.map(i => keys[i]).join('\n');
  useEffect(() => onShown?.(shownKey ? shownKey.split('\n') : []), [shownKey]);
  const out: ReactNode[] = [];
  let at = 0;
  for (const i of indices) {
    if (offsets[i] > offsets[at]) out.push(<div key={`gap-${keys[i]}`} style={{ height: offsets[i] - offsets[at] }} />);
    out.push(
      <div
        key={keys[i]}
        data-vkey={keys[i]}
        className="mt-wi-vrow"
        ref={el => {
          if (!el) return;
          observer.observe(el);
          return () => observer.unobserve(el);
        }}
      >
        {render(rows[i])}
      </div>,
    );
    at = i + 1;
  }
  if (offsets[rows.length] > offsets[at]) out.push(<div key="gap-end" style={{ height: offsets[rows.length] - offsets[at] }} />);
  return <div ref={ref}>{out}</div>;
}

// ---- the tree -------------------------------------------------------------------------------------------------

/** Tree expansion keys: `\u0000` for the root, `<book>\u0000` for a book, `<book>\u0000<folder>` for a folder. */
const nodeKey = (book: string | null, folder = '') => (book === null ? '\u0000' : `${book}\u0000${folder}`);

function TreeRow({ depth, glyph, label, title, current, expanded, expandable, onToggle, onOpen, onMenu, where, onDrop, onFiles, badge }: {
  depth: number;
  glyph: Glyph;
  label: string;
  title?: string;
  current: boolean;
  expanded: boolean;
  expandable: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onMenu: (at: MenuAt) => void;
  where: Where;
  onDrop: (copy: boolean) => void;
  onFiles?: (files: File[]) => void;
  badge?: ReactNode;
}) {
  const drop = useDrop(where, (_pos, copy) => onDrop(copy), onFiles);
  const press = useTouchPress(onMenu);
  // a closed node opens while something is held over it
  useEffect(() => {
    if (!drop.pos || expanded || !expandable) return;
    const timer = setTimeout(onToggle, 700);
    return () => clearTimeout(timer);
  }, [drop.pos, expanded, expandable]);
  return (
    <div
      className={`mt-wi-tree-row${current ? ' current' : ''}${drop.pos ? ' mt-wi-drop-into' : ''}`}
      style={{ paddingLeft: `${depth * 14 + 4}px` }}
      role="treeitem"
      aria-expanded={expandable ? expanded : undefined}
      aria-selected={current}
      title={title ?? label}
      onClick={() => !press.held() && onOpen()}
      onContextMenu={e => (press.touched() ? e.preventDefault() : onMenu(e))}
      {...press.handlers}
      {...drop.handlers}
    >
      <span
        className={`mt-wi-tree-chevron${expandable ? (expanded ? ' open' : ' closed') : ''}`}
        onClick={e => {
          e.stopPropagation();
          if (expandable) onToggle();
        }}
      ></span>
      <GlyphMark glyph={glyph} />
      <span className="mt-wi-tree-label">{label}</span>
      {badge}
    </div>
  );
}

// ---- list rows ----------------------------------------------------------------------------------------------

/** What a list row needs from the explorer. */
interface RowContext {
  bookName: string;
  folder: string;
  sort: Sort;
  searching: boolean;
  keys: string[];
  pinned: Set<string>;
  selected: Set<string>;
  selectedKeys: string[];
  cursor: string | null;
  cutKeys: Set<string>;
  globalBooks: string[];
  tokens: Map<number, number | undefined>;
  select: (key: string, e: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => void;
  open: (item: Item) => void;
  /** a finger's tap: opens the row, or while picking, selects or unselects it */
  tap: (item: Item) => void;
  /** a finger's long press: starts picking (or goes on), with the row selected; the keys picked */
  pick: (key: string) => string[];
  showMenu: (at: MenuAt, items: MenuItem[]) => void;
  itemsMenu: (keys: string[]) => MenuItem[];
  patchEntry: (uid: number, patch: Partial<WorldEntry>) => void;
  transfer: (from: string, items: TreeItem[], to: string, into: string, copy: boolean, before?: TreeItem | 'stay' | null) => Promise<void>;
  current: () => WorldEntry[];
  setEntries: (book: string, entries: WorldEntry[]) => void;
  accepts: (into: string, book: string) => boolean;
  alreadyIn: (into: string, book: string) => boolean;
  intoWhere: (book: string, into: string) => Where;
  importFiles: (files: File[], book?: string, into?: string) => Promise<void>;
  rerender: React.Dispatch<React.SetStateAction<number>>;
}

function Row({ item, ctx }: { item: Item; ctx: RowContext }) {
  const { bookName, folder, sort, searching, keys, pinned, selected, selectedKeys, cursor, cutKeys, globalBooks, tokens, select, open, tap, pick, showMenu, itemsMenu, patchEntry, transfer, current, setEntries, accepts, alreadyIn, intoWhere, importFiles, rerender } = ctx;
  const entry = item.kind === 'entry' ? item.entry : null;
  const reorder = !sort.col && !searching;
  const drop = useDrop(
    (e, el) => {
      if (item.kind === 'book') return dragging && (dragging.book !== item.name || !alreadyIn('', item.name)) ? 'into' : null;
      if (item.kind === 'folder') return intoWhere(bookName, item.path)(e, el);
      if (!reorder || !dragging || dragging.book !== bookName || !accepts(folder, bookName) || pinned.has(item.key)) return null;
      return halfOf(e, el);
    },
    (pos, copy) => {
      const d = dragging;
      if (!d) return;
      if (item.kind === 'book') return void transfer(d.book, d.items, item.name, '', copy);
      if (item.kind === 'folder') return void transfer(d.book, d.items, bookName, item.path, copy);
      // in front of this entry, or of the item after it
      const i = keys.indexOf(item.key);
      const next = pos === 'before' ? item.key : keys.slice(i + 1).find(k => !pinned.has(k));
      const anchorItem = next ? treeItemOf(next) : null;
      if (copy) {
        const copies = copyInto(current(), current(), d.items, folder);
        const added = copies.filter(e => !current().some(x => x.uid === e.uid)).map(e => ({ uid: e.uid }));
        setEntries(bookName, relocate(copies, added, folder, anchorItem));
      } else void transfer(d.book, d.items, bookName, folder, false, anchorItem);
    },
    item.kind === 'entry' ? undefined : files => void importFiles(files, item.kind === 'book' ? item.name : bookName, item.kind === 'folder' ? item.path : ''),
  );
  const press = useTouchPress(at => showMenu(at, itemsMenu(pick(item.key))));
  const isSelected = selected.has(item.key);
  const cells: ReactNode[] = [];
  if (item.kind === 'book') {
    cells.push(
      <span key="name" className="mt-wi-c-name">
        <GlyphMark glyph="book" />
        <span className="mt-wi-name-text">{item.name}</span>
      </span>,
      <span key="global" className="mt-wi-c-global">{globalBooks.includes(item.name) ? <span className="mt-wi-tag">{t('Global')}</span> : null}</span>,
    );
  } else if (item.kind === 'folder') {
    cells.push(
      <span key="name" className="mt-wi-c-name">
        <GlyphMark glyph="folder" />
        <span className="mt-wi-name-text">{folderName(item.path)}</span>
        {searching && parentFolder(item.path) !== folder ? <small className="mt-wi-where">{parentFolder(item.path)}</small> : null}
      </span>,
      <span key="type" className="mt-wi-c-type">{t('Folder')}</span>,
      <span key="enabled" className="mt-wi-c-enabled"></span>,
      <span key="info" className="mt-wi-c-folderinfo">{t('${0} items').replace('${0}', String(item.count))}</span>,
    );
  } else if (entry) {
    const inChat = inChatOf(entry);
    const inHistory = inHistoryOf(entry);
    cells.push(
      <span key="name" className="mt-wi-c-name">
        <GlyphMark glyph={isImageType(entryType(entry.comment ?? '')) ? 'image' : 'entry'} />
        <span className="mt-wi-name-text">{entry.comment || <em className="mt-wi-untitled">{t('(untitled)')}</em>}</span>
        <LastScanDot book={bookName} uid={entry.uid} />
        {searching && item.folder !== folder ? <small className="mt-wi-where">{item.folder || '/'}</small> : null}
      </span>,
      <span key="type" className="mt-wi-c-type">{typeLabel(entryType(entry.comment ?? ''))}</span>,
      <span key="enabled" className="mt-wi-c-enabled">
        <i
          className={`fa-solid ${entry.disable ? 'fa-toggle-off' : 'fa-toggle-on'} killSwitch`}
          title={t("Toggle entry's active state.")}
          onClick={e => {
            e.stopPropagation();
            patchEntry(entry.uid, { disable: !entry.disable });
          }}
          onDoubleClick={e => e.stopPropagation()}
        ></i>
      </span>,
      <span key="strategy" className="mt-wi-c-strategy" title={strategyLabel(entry)}>
        {statusIcon(entry)}{' '}
        <span className="mt-wi-strategy-text">{strategyLabel(entry)}</span>
      </span>,
      <span key="position" className="mt-wi-c-position">{entry.constant ? positionLabel(entry) : ''}</span>,
      <span key="depth" className="mt-wi-c-depth">{inChat ? (entry.depth ?? 4) : ''}</span>,
      <span key="role" className="mt-wi-c-role">{inHistory ? roleLabel(entry) : ''}</span>,
      <span key="lifecycle" className="mt-wi-c-lifecycle">{inHistory ? lifecycleLabel(entry) : ''}</span>,
      <span key="order" className="mt-wi-c-order">{entry.order}</span>,
      <span key="probability" className="mt-wi-c-probability">{entry.useProbability === false ? '' : entry.probability}</span>,
      <span key="tokens" className="mt-wi-c-tokens">{tokens.get(entry.uid) ?? ''}</span>,
      <LastScanCell key="scan" book={bookName} uid={entry.uid} />,
    );
  }
  return (
    <div
      className={`mt-wi-item ${item.kind === 'book' ? 'mt-wi-bookrow' : 'mt-wi-grid'}${isSelected ? ' selected' : ''}${cursor === item.key ? ' cursor' : ''}${entry?.disable ? ' disabled' : ''}${cutKeys.has(item.key) ? ' cut' : ''}${drop.pos ? ` mt-wi-drop-${drop.pos}` : ''}`}
      data-key={item.key}
      role="row"
      aria-selected={isSelected}
      draggable={item.kind !== 'book' && !coarsePointer()}
      onClick={e => {
        if (press.held()) return;
        if (press.touched()) tap(item);
        else select(item.key, e);
      }}
      onDoubleClick={() => !press.touched() && open(item)}
      onContextMenu={e => {
        if (press.touched()) return e.preventDefault();
        if (!selected.has(item.key)) select(item.key, {});
        showMenu(e, itemsMenu(selected.has(item.key) ? selectedKeys : [item.key]));
      }}
      onDragStart={e => {
        const keysToDrag = selected.has(item.key) ? selectedKeys : [item.key];
        if (!selected.has(item.key)) select(item.key, {});
        dragging = { book: bookName, items: treeItems(keysToDrag) };
        e.dataTransfer.effectAllowed = 'copyMove';
        e.dataTransfer.setData('text/plain', keysToDrag.join('\n'));
        rerender(x => x + 1);
      }}
      onDragEnd={() => {
        dragging = null;
        rerender(x => x + 1);
      }}
      {...press.handlers}
      {...drop.handlers}
    >
      {cells}
    </div>
  );
}


// ---- the explorer ---------------------------------------------------------------------------------------------

const ROW_HEIGHT = 30;
const PLACE_KEY = 'mytavern:wiSelected';

/**
 * `mine`, the panel's book with changes not saved yet (made from `base`), over `theirs`, the book as written
 * elsewhere since: an entry changed, added or removed here keeps that change, every other entry is theirs.
 */
function rebase(base: WorldBook, mine: WorldBook, theirs: WorldBook): WorldBook {
  const entries = { ...theirs.entries };
  for (const [uid, entry] of Object.entries(mine.entries)) {
    if (entry !== base.entries[uid] && !isEqual(entry, base.entries[uid])) entries[uid] = entry;
  }
  for (const uid of Object.keys(base.entries)) if (!(uid in mine.entries)) delete entries[uid];
  return { ...theirs, entries };
}

function storedBook(): string {
  try {
    const v = JSON.parse(localStorage.getItem(userKey(PLACE_KEY)) ?? '""');
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

/** Whether the World Info drawer is on screen (opened or pinned). */
function drawerShown(): boolean {
  const drawer = document.getElementById('WorldInfo');
  return !drawer || drawer.classList.contains('openDrawer') || drawer.classList.contains('pinnedOpen');
}

export function WorldExplorer() {
  useVersion();
  const [, rerender] = useState(0);
  // no book loads before the drawer first shows: they run to many MB, and a remote link would wait for them at startup
  const [shown, setShown] = useState(drawerShown);
  useEffect(() => {
    if (shown) return;
    const check = () => { if (drawerShown()) setShown(true); };
    const watcher = new MutationObserver(check);
    watcher.observe(document.getElementById('WorldInfo')!, { attributes: true, attributeFilter: ['class'] });
    check();
    return () => watcher.disconnect();
  }, [shown]);
  // ---- books: loaded when opened or expanded; each saved shortly after a change
  const [books, setBooks] = useState<Record<string, WorldBook>>({});
  const booksRef = useRef(books);
  booksRef.current = books;
  const loading = useRef(new Map<string, Promise<WorldBook>>());
  const savers = useRef(new Map<string, DebouncedFunc<(b: WorldBook) => void>>());
  // each book as last loaded or sent to be saved: the panel's copy differs from it while a change waits to be saved
  const based = useRef(new Map<string, WorldBook>());
  // what the panel sent to be saved, to know its own saves among the changes it hears of
  const sent = useRef(new WeakSet<object>());
  const loadBook = (name: string): Promise<WorldBook> => {
    const have = booksRef.current[name];
    if (have) return Promise.resolve(have);
    let p = loading.current.get(name);
    if (!p) {
      p = loadWorldInfo(name).then(b => {
        const book = b ? structuredClone(b) : { entries: {} };
        booksRef.current = { ...booksRef.current, [name]: book };
        based.current.set(name, book);
        setBooks(booksRef.current);
        loading.current.delete(name);
        return book;
      });
      loading.current.set(name, p);
    }
    return p;
  };
  const writeBook = (name: string, book: WorldBook) => {
    booksRef.current = { ...booksRef.current, [name]: book };
    setBooks(booksRef.current);
    let save = savers.current.get(name);
    if (!save) {
      save = debounce((b: WorldBook) => {
        sent.current.add(b);
        based.current.set(name, b);
        void saveWorldInfo(name, b).catch(err => notify('error', (err as Error).message));
      }, 600);
      savers.current.set(name, save);
    }
    save(book);
  };
  const flushAll = () => savers.current.forEach(s => s.flush());
  useEffect(() => () => flushAll(), []);
  // a book changed elsewhere (a tool call, a script, another page): shown as it now is, with the changes made
  // here and not saved yet kept on it, so neither the panel's old copy nor those changes overwrite the other
  useEffect(() => {
    const follow = async ({ name, saved, book }: WorldWrite) => {
      if (saved && sent.current.has(saved)) return;
      // the list of books may have changed
      rerender(x => x + 1);
      await loading.current.get(name)?.catch(() => null);
      if (!booksRef.current[name]) return;
      // a save in another page: read without the permission check, which would count against the tool call running here
      const now = worldNames.includes(name) ? (book ?? (await api.world(name).catch(() => null))) : null;
      const mine = booksRef.current[name];
      if (!mine) return;
      if (!now) {
        if (worldNames.includes(name)) return;
        // deleted or renamed
        savers.current.get(name)?.cancel();
        based.current.delete(name);
        const { [name]: _gone, ...rest } = booksRef.current;
        booksRef.current = rest;
        setBooks(rest);
        return;
      }
      const theirs = structuredClone(now);
      const base = based.current.get(name);
      const next = base && mine !== base ? rebase(base, mine, theirs) : theirs;
      based.current.set(name, theirs);
      booksRef.current = { ...booksRef.current, [name]: next };
      setBooks(booksRef.current);
      if (next !== theirs) savers.current.get(name)?.(next);
    };
    return watchWorlds(w => void follow(w).catch(err => console.warn('[myTavern] a changed world book could not be shown', err)));
  }, []);
  const setEntries = (name: string, entries: WorldEntry[]) => writeBook(name, { ...booksRef.current[name], entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
  // folders made here that have no entries yet, by book
  const [emptyFolders, setEmptyFolders] = useState<Record<string, string[]>>({});

  // ---- where we are
  const [history, setHistory] = useState<{ list: Place[]; at: number }>(() => ({ list: [{ book: worldNames.includes(storedBook()) ? storedBook() : '', folder: '' }], at: 0 }));
  const raw = history.list[history.at];
  const bookName = raw.book && worldNames.includes(raw.book) ? raw.book : '';
  const book = bookName ? books[bookName] : undefined;
  const all = useMemo(() => entryList(book), [book]);
  const folders = useMemo(() => foldersOf(all, emptyFolders[bookName] ?? []), [all, emptyFolders, bookName]);
  // a folder that no longer exists shows its nearest ancestor
  let folder = bookName ? raw.folder : '';
  while (folder && !folders.includes(folder)) folder = parentFolder(folder);
  const opened = raw.uid !== undefined ? book?.entries[raw.uid] : undefined;
  const go = (p: Place) => {
    // a search belongs to its folder
    if (p.book !== bookName || p.folder !== folder) setQuery('');
    setHistory(h => ({ list: [...h.list.slice(0, h.at + 1), p], at: h.at + 1 }));
  };
  const replace = (p: Place) => setHistory(h => ({ list: h.list.map((x, i) => (i === h.at ? p : x)), at: h.at }));
  const back = () => (setQuery(''), setHistory(h => ({ ...h, at: Math.max(0, h.at - 1) })));
  const forward = () => (setQuery(''), setHistory(h => ({ ...h, at: Math.min(h.list.length - 1, h.at + 1) })));
  const up = () => (opened ? go({ book: bookName, folder }) : folder ? go({ book: bookName, folder: parentFolder(folder) }) : bookName ? go({ book: '', folder: '' }) : undefined);
  useEffect(() => {
    if (bookName && shown) void loadBook(bookName);
    try {
      localStorage.setItem(userKey(PLACE_KEY), JSON.stringify(bookName));
    } catch {
      /* storage unavailable */
    }
  }, [bookName, shown]);
  // ST openWorldInfoEditor(name) (st-compat.ts)
  useEffect(() => {
    const onSelect = (e: Event) => {
      const name = String((e as CustomEvent).detail ?? '');
      setShown(true);
      go({ book: worldNames.includes(name) ? name : '', folder: '' });
    };
    window.addEventListener('mt-world-select', onSelect);
    return () => window.removeEventListener('mt-world-select', onSelect);
  }, []);

  // ---- tree
  const [expanded, setExpanded] = useLocalStorage<string[]>('mytavern:wiTreeOpen', [nodeKey(null)]);
  const expandedSet = new Set(expanded);
  const toggleNode = (key: string) => setExpanded(expandedSet.has(key) ? expanded.filter(k => k !== key) : [...expanded, key]);
  // the open place shows in the tree
  useEffect(() => {
    if (!bookName) return;
    const need = [nodeKey(null), nodeKey(bookName)];
    for (let f = parentFolder(folder); f; f = parentFolder(f)) need.push(nodeKey(bookName, f));
    if (need.some(k => !expandedSet.has(k))) setExpanded([...new Set([...expanded, ...need])]);
  }, [bookName, folder]);
  // which books have folders, for the tree's arrows: the server says, so no book downloads just to draw the tree
  // (together they run to tens of MB, and the open book would wait behind them on a remote link)
  const [knownFolders, setKnownFolders] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!shown) return;
    let alive = true;
    void api.worldFolders().then(known => alive && setKnownFolders(known), () => {});
    return () => {
      alive = false;
    };
  }, [worldNames.join('\u0000'), shown]);
  useEffect(() => {
    if (!shown) return;
    for (const k of expanded) {
      const [b] = k.split('\u0000');
      if (b && worldNames.includes(b)) void loadBook(b);
    }
  }, [expanded, shown]);
  const [treeWidth, setTreeWidth] = useLocalStorage('mytavern:wiTreeWidth', 220);
  const [treeShown, setTreeShown] = useState(false);

  // ---- list
  const [query, setQuery] = useState('');
  const searching = !!query.trim() && !!bookName && !opened;
  const [storedSort, setSort] = useLocalStorage<Sort>('mytavern:wiColumnSort', { col: null, desc: false });
  const sort: Sort = COLUMNS.some(c => c.id === storedSort.col) ? storedSort : { col: null, desc: false };
  const sortBy = (col: ColumnId) => setSort(sort.col !== col ? { col, desc: false } : sort.desc ? { col: null, desc: false } : { col, desc: true });
  const ordered = useMemo(() => folderTree(all, undefined, emptyFolders[bookName] ?? []), [all, emptyFolders, bookName]);
  const nodeOf = (path: string): FolderNode | undefined => {
    let n: FolderNode | undefined = ordered;
    for (const part of path ? path.split('/') : []) {
      const next: FolderNode | undefined = n?.children.flatMap(c => ('folder' in c ? [c.folder] : [])).find(f => f.name === part);
      n = next;
    }
    return n;
  };
  // the entries of the list, before sorting, for the token column
  const listEntries = useMemo(() => {
    if (!bookName) return [];
    if (searching) {
      const q = query.trim().toLowerCase();
      return all.filter(e => isWithin(folderOf(e), folder) && ((e.comment ?? '').toLowerCase().includes(q) || e.key.some(k => k.toLowerCase().includes(q)) || (e.content ?? '').toLowerCase().includes(q) || String(e.uid) === q));
    }
    return all.filter(e => folderOf(e) === folder);
  }, [all, bookName, folder, query, searching]);
  // tokens: of the rows on screen and the selected entries; of the whole list only when sorted by them
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shownKeys, setShownKeys] = useState<string[]>([]);
  const counted = sort.col === 'tokens' ? listEntries : listEntries.filter(e => selected.has(`e${e.uid}`) || shownKeys.includes(`e${e.uid}`));
  const tokens = useEntryTokens(bookName, counted);
  const tokenKey = sort.col === 'tokens' ? JSON.stringify([...tokens]) : '';
  // the Last scan column sorts by the open chat's latest scan
  const scanKey = sort.col === 'scan' ? st.session?.loreTraces.at(-1)?.at ?? 0 : 0;
  const rows = useMemo((): Item[] => {
    if (!bookName) return worldNames.map(name => ({ kind: 'book', key: `b${name}`, name }));
    const compare = comparator(sort, tokens, bookName);
    if (searching) {
      const q = query.trim().toLowerCase();
      const matchedFolders = folders.filter(f => isWithin(f, folder) && f !== folder && folderName(f).toLowerCase().includes(q));
      return [
        ...matchedFolders.map(path => ({ kind: 'folder' as const, key: `f${path}`, path, count: all.filter(e => isWithin(folderOf(e), path)).length })),
        ...[...listEntries].sort(compare).map(entry => ({ kind: 'entry' as const, key: `e${entry.uid}`, entry, folder: folderOf(entry) })),
      ];
    }
    const node = nodeOf(folder);
    if (!node) return [];
    const folderItem = (f: FolderNode): Item => ({ kind: 'folder', key: `f${f.path}`, path: f.path, count: f.count });
    const entryItem = (e: WorldEntry): Item => ({ kind: 'entry', key: `e${e.uid}`, entry: e, folder });
    if (!sort.col) return node.children.map(c => ('entry' in c ? entryItem(c.entry) : folderItem(c.folder)));
    // folders first, by name, like Explorer
    const subfolders = node.children.flatMap(c => ('folder' in c ? [c.folder] : [])).sort((a, b) => a.name.localeCompare(b.name) * (sort.col === 'name' && sort.desc ? -1 : 1));
    return [...subfolders.map(folderItem), ...[...listEntries].sort(compare).map(entryItem)];
  }, [bookName, folder, ordered, listEntries, sort, tokenKey, scanKey, searching, query, worldNames.length, worldNames.join('\u0000')]);

  // ---- selection
  const [cursor, setCursor] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const virtual = useRef<VirtualApi | null>(null);
  const [revealKey, setRevealKey] = useState<string | null>(null);
  useEffect(() => {
    if (!revealKey) return;
    virtual.current?.reveal(revealKey);
    setRevealKey(null);
  });
  // a new place starts with nothing selected; coming back from an entry selects it
  const lastPlace = useRef(raw);
  useEffect(() => {
    const was = lastPlace.current;
    lastPlace.current = raw;
    if (raw.uid !== undefined) return;
    const fromEntry = was.uid !== undefined && was.book === raw.book ? `e${was.uid}` : null;
    setSelected(new Set(fromEntry ? [fromEntry] : []));
    setPicking(false);
    setCursor(fromEntry);
    anchor.current = fromEntry;
    if (fromEntry) setRevealKey(fromEntry);
    requestAnimationFrame(() => !(document.activeElement as HTMLElement | null)?.closest('input, textarea, select') && listRef.current?.focus({ preventScroll: true }));
  }, [history.at, history.list]);
  const keys = rows.map(r => r.key);
  const select = (key: string, e: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => {
    if (e.shiftKey && anchor.current && keys.includes(anchor.current)) {
      const [a, b] = [keys.indexOf(anchor.current), keys.indexOf(key)].sort((x, y) => x - y);
      const range = keys.slice(a, b + 1);
      setSelected(new Set(e.ctrlKey || e.metaKey ? [...selected, ...range] : range));
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setSelected(next);
      anchor.current = key;
    } else {
      setSelected(new Set([key]));
      anchor.current = key;
    }
    setCursor(key);
  };
  const selectedKeys = keys.filter(k => selected.has(k));
  // touch: a long press starts picking rows, like a phone's file manager; taps then select or unselect
  const [pickingState, setPicking] = useState(false);
  const picking = pickingState && selectedKeys.length > 0;
  const pick = (key: string) => {
    const next = new Set(picking ? selected : []);
    next.add(key);
    setSelected(next);
    setPicking(true);
    setCursor(key);
    anchor.current = key;
    return keys.filter(k => next.has(k));
  };
  const stopPicking = () => {
    setSelected(new Set());
    setPicking(false);
  };

  // ---- commands on the open book
  const current = () => entryList(booksRef.current[bookName]);
  const open = (item: Item) => {
    if (item.kind === 'book') go({ book: item.name, folder: '' });
    else if (item.kind === 'folder') go({ book: bookName, folder: item.path });
    else go({ book: bookName, folder: item.folder, uid: item.entry.uid });
  };
  const tap = (item: Item) => {
    if (!picking) return open(item);
    const next = new Set(selected);
    if (next.has(item.key)) next.delete(item.key);
    else next.add(item.key);
    setSelected(next);
    setCursor(item.key);
  };
  const patchEntry = (uid: number, patch: Partial<WorldEntry>) => {
    const b = booksRef.current[bookName];
    if (b?.entries[uid]) writeBook(bookName, { ...b, entries: { ...b.entries, [uid]: { ...b.entries[uid], ...patch } } });
  };
  const askName = async (title: string, value = '') => {
    const r = await callGenericPopup(`<h3>${escapeHtml(title)}</h3>`, POPUP_TYPE.INPUT, value);
    return typeof r === 'string' ? r.trim() : '';
  };
  /** A new entry in the open folder, opened; a typed one is named "New entry.<type>" (a text entry has no name, as in ST). */
  const newEntry = (type: EntryType = 'txt') => {
    if (!bookName) return;
    const list = current();
    const uid = freeUid(booksRef.current[bookName]?.entries ?? {});
    const e = newWorldEntry(uid, { displayIndex: list.length } as Partial<WorldEntry>);
    if (type !== 'txt') e.comment = `${t('New entry')}.${type}`;
    setFolder(e, folder);
    setEntries(bookName, relocate([...list, e], { uid }, folder));
    go({ book: bookName, folder, uid });
  };
  const newFolder = async (book = bookName, parent = folder) => {
    if (!book) return;
    const input = await askName(t('New folder'));
    if (!input) return;
    if (input.includes('/') || input.includes('\\')) return notify('warning', t('A folder name cannot contain /'));
    const path = normalizeFolder(`${parent}/${input}`);
    if (foldersOf(entryList(booksRef.current[book]), emptyFolders[book] ?? []).includes(path)) return notify('warning', t('This folder already exists'));
    setEmptyFolders(m => ({ ...m, [book]: [...(m[book] ?? []), path] }));
    if (book === bookName && parent === folder) {
      setSelected(new Set([`f${path}`]));
      setCursor(`f${path}`);
      setRevealKey(`f${path}`);
    }
  };
  /** Moves (or copies) items of a book into a folder of a book, in front of `before` when in the same folder. */
  const transfer = async (from: string, items: TreeItem[], to: string, into: string, copy: boolean, before: TreeItem | 'stay' | null = null, rename?: string) => {
    items = outermost(items);
    if (!items.length) return;
    const source = entryList(await loadBook(from));
    const empty = items.flatMap(i => ('folder' in i && !source.some(e => isWithin(folderOf(e), i.folder)) ? [i.folder] : []));
    if (from === to && !copy) {
      const moving = items.filter(i => !('folder' in i) || !empty.includes(i.folder));
      if (moving.length) {
        try {
          setEntries(to, relocate(source, moving, into, before, rename));
        } catch (err) {
          return notify('error', (err as Error).message);
        }
      }
      // folders keep their empty subfolders and their open state in the tree
      for (const i of items) {
        if (!('folder' in i)) continue;
        const dest = normalizeFolder(`${into}/${rename ?? folderName(i.folder)}`);
        setEmptyFolders(m => ({ ...m, [to]: (m[to] ?? []).map(f => (isWithin(f, i.folder) ? rebaseFolder(f, i.folder, dest) : f)) }));
        setExpanded(expanded.map(k => (k.startsWith(`${to}\u0000`) && isWithin(k.slice(to.length + 1), i.folder) && k.slice(to.length + 1) ? `${to}\u0000${rebaseFolder(k.slice(to.length + 1), i.folder, dest)}` : k)));
      }
      return;
    }
    const target = entryList(await loadBook(to));
    setEntries(to, copyInto(target, source, items, into));
    if (!copy) {
      setEntries(from, entryList(booksRef.current[from]).filter(e => !holds(items)(e)));
      setEmptyFolders(m => ({ ...m, [from]: (m[from] ?? []).filter(f => !items.some(i => 'folder' in i && isWithin(f, i.folder))) }));
    }
  };
  /** Files from the computer as entries: pictures as image entries, text files by their extension. */
  const importFiles = async (files: File[], book = bookName, into = folder) => {
    if (!book || !files.length) return;
    const list = entryList(await loadBook(book));
    const used: Record<number, true> = Object.fromEntries(list.map(e => [e.uid, true]));
    const added: WorldEntry[] = [];
    const skipped: string[] = [];
    for (const f of files) {
      // a file without a known extension: a picture by its MIME type, else text when it is text
      const byMime = extensionOf(f.name) ? null : imageTypeOfMime(f.type);
      const type = extensionOf(f.name) ? entryType(f.name) : byMime ?? (!f.type || f.type.startsWith('text/') ? 'txt' : null);
      if (!type) {
        skipped.push(f.name);
        continue;
      }
      const uid = freeUid(used);
      used[uid] = true;
      const e = newWorldEntry(uid, { displayIndex: list.length + added.length } as Partial<WorldEntry>);
      e.comment = byMime ? `${f.name}.${byMime}` : entryTitle(f.name);
      try {
        if (isImageType(type)) setEntryImage(e, await readDataUrl(f));
        else e.content = await getFileText(f);
      } catch (err) {
        skipped.push(`${f.name} (${(err as Error).message})`);
        continue;
      }
      setFolder(e, into);
      added.push(e);
    }
    if (skipped.length) notify('warning', t('These files were not imported: ${0}').replace('${0}', skipped.join(', ')));
    if (!added.length) return;
    setEntries(book, relocate([...list, ...added], added.map(e => ({ uid: e.uid })), into));
    if (book === bookName && into === folder) {
      const keys = added.map(e => `e${e.uid}`);
      setSelected(new Set(keys));
      setCursor(keys[0]);
      setRevealKey(keys[0]);
    }
  };
  const chooseFiles = async () => importFiles(await pickFile('image/png,image/jpeg,image/webp,image/gif,.txt,.md,.json,.yaml,.yml,.html,.htm,.xml,text/*', true));
  const rename = async (key: string) => {
    if (key[0] === 'b') return renameBook(key.slice(1));
    if (key[0] === 'f') {
      const path = key.slice(1);
      const input = await askName(t('Rename folder'), folderName(path));
      if (!input || input === folderName(path)) return;
      if (input.includes('/') || input.includes('\\')) return notify('warning', t('A folder name cannot contain /'));
      if (folders.includes(normalizeFolder(`${parentFolder(path)}/${input}`))) return notify('warning', t('This folder already exists'));
      await transfer(bookName, [{ folder: path }], bookName, parentFolder(path), false, 'stay', input);
      const renamed = `f${normalizeFolder(`${parentFolder(path)}/${input}`)}`;
      setSelected(new Set([renamed]));
      setCursor(renamed);
      return;
    }
    const e = booksRef.current[bookName]?.entries[Number(key.slice(1))];
    if (!e) return;
    const input = await askName(t('Rename'), e.comment ?? '');
    if (input !== (e.comment ?? '')) patchEntry(e.uid, { comment: input });
  };
  const remove = async (keysToDelete: string[]) => {
    if (keysToDelete.some(k => k[0] === 'b')) return keysToDelete.length === 1 ? deleteBook(keysToDelete[0].slice(1)) : undefined;
    const items = treeItems(keysToDelete);
    if (!items.length) return;
    const doomed = current().filter(holds(items));
    const question = doomed.length === 1 && items.length === 1 && 'uid' in items[0]
      ? t('Delete world info entry with UID: ${0}?').replace('${0}', String(doomed[0].uid))
      : t('Delete ${0} entries?').replace('${0}', String(doomed.length));
    if (doomed.length && !(await callGenericPopup(`<h3>${escapeHtml(question)}</h3>${escapeHtml(t('This action is irreversible!'))}`, POPUP_TYPE.CONFIRM))) return;
    if (doomed.length) setEntries(bookName, current().filter(e => !doomed.includes(e)));
    setEmptyFolders(m => ({ ...m, [bookName]: (m[bookName] ?? []).filter(f => !items.some(i => 'folder' in i && isWithin(f, i.folder))) }));
    setSelected(new Set());
    if (opened && doomed.includes(opened)) go({ book: bookName, folder });
  };
  const setEnabled = (keysToSet: string[], enabled: boolean) => {
    const items = treeItems(keysToSet);
    setEntries(bookName, current().map(e => (holds(items)(e) ? { ...e, disable: !enabled } : e)));
  };
  const cut = (keysToCut: string[], mode: 'cut' | 'copy') => {
    const items = treeItems(keysToCut);
    if (!bookName || !items.length) return;
    clipboard = { book: bookName, mode, items, entries: structuredClone(current().filter(holds(items))) };
    rerender(x => x + 1);
  };
  const paste = async (book = bookName, into = folder) => {
    const c = clipboard;
    if (!c || !book) return;
    if (c.book === book && c.mode === 'cut') {
      if (worldNames.includes(c.book)) await transfer(c.book, c.items, book, into, false);
    } else {
      setEntries(book, copyInto(entryList(await loadBook(book)), c.entries, c.items, into));
      if (c.mode === 'cut' && worldNames.includes(c.book)) setEntries(c.book, entryList(await loadBook(c.book)).filter(e => !holds(c.items)(e)));
    }
    if (c.mode === 'cut') clipboard = null;
    rerender(x => x + 1);
  };
  const duplicate = (keysToCopy: string[]) => {
    const items = treeItems(keysToCopy);
    if (items.length) setEntries(bookName, copyInto(current(), current(), items, folder));
  };
  const moveToBook = async (keysToMove: string[]) => {
    const items = treeItems(keysToMove);
    const others = worldNames.filter(n => n !== bookName);
    if (!items.length || !others.length) return;
    const html = `<h3>${escapeHtml(t('Move/Copy Entry to Another Lorebook'))}</h3>
      <select id="mt_wi_move_target" class="text_pole">${others.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('')}</select>
      <label class="checkbox_label"><input id="mt_wi_move_copy" type="checkbox"><span>${escapeHtml(t('Copy'))}</span></label>`;
    let target = '';
    let copy = false;
    const ok = await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', {
      onClosing: () => {
        target = (document.getElementById('mt_wi_move_target') as HTMLSelectElement | null)?.value ?? '';
        copy = !!(document.getElementById('mt_wi_move_copy') as HTMLInputElement | null)?.checked;
        return true;
      },
    });
    if (!ok || !target) return;
    await transfer(bookName, items, target, '', copy);
    if (!copy && opened && holds(items)(opened)) go({ book: bookName, folder });
    await refreshSession();
  };
  const backfill = () => setEntries(bookName, current().map(e => (!e.comment?.trim() && e.key.length ? { ...e, comment: e.key.join(', ') } : e)));
  const applySorting = async () => {
    const list = current();
    const result = await callGenericPopup(
      `<h3>${escapeHtml(t('Apply Current Sorting'))}</h3><span>${escapeHtml(t('Apply your current sorting to the "Order" field. The Order values will go down from the chosen number.'))}</span>`,
      POPUP_TYPE.INPUT,
      '100',
    );
    if (!result || typeof result !== 'string') return;
    const start = Number(result);
    if (!Number.isFinite(start) || start < 0) return;
    if (start < list.length) notify('warning', t('A number lower than the entry count has been chosen. All entries below that will default to 0.'));
    const sorted = [...list].sort(comparator(sort, tokens, bookName));
    const order = new Map(sorted.map((e, i) => [e.uid, Math.max(start - i, 0)]));
    setEntries(bookName, list.map(e => ({ ...e, order: order.get(e.uid)! })));
  };
  const refresh = () => {
    flushAll();
    loading.current.clear();
    based.current.clear();
    booksRef.current = {};
    setBooks({});
    if (bookName) void loadBook(bookName);
  };

  // ---- commands on books
  const newBook = async () => {
    const name = await callGenericPopup(`<h3>${escapeHtml(t('Create a new World Info'))}</h3>${escapeHtml(t('Enter a name for the new file:'))}`, POPUP_TYPE.INPUT, 'New World');
    if (!name || typeof name !== 'string') return;
    if (!(await createNewWorldInfo(name))) return;
    go({ book: name, folder: '' });
  };
  const importBook = async () => {
    const files = await pickFile('.json,.lorebook', true);
    let last = '';
    for (const f of files) {
      try {
        const data = JSON.parse(await getFileText(f));
        const name = f.name.replace(/\.(json|lorebook)$/i, '');
        if (worldNames.includes(name) && !(await callGenericPopup(t('Overwrite existing World Info?', `World Info "${name}" already exists. Overwrite?`), POPUP_TYPE.CONFIRM))) continue;
        await saveWorldInfo(name, normalizeWorldBook(data.entries ? data : { entries: data }, name));
        delete booksRef.current[name];
        last = name;
        notify('success', t('World Info "${0}" imported successfully!').replace('${0}', name));
      } catch (err) {
        notify('error', `${f.name}: ${(err as Error).message}`);
      }
    }
    if (last) go({ book: last, folder: '' });
    rerender(x => x + 1);
  };
  const exportBook = async (name: string) => {
    savers.current.get(name)?.flush();
    const b = booksRef.current[name] ?? (await loadWorldInfo(name));
    if (b) download(JSON.stringify({ entries: b.entries }, null, 4), `${name}.json`, 'application/json');
  };
  const renameBook = async (name: string) => {
    const next = await callGenericPopup(t('Rename World Info'), POPUP_TYPE.INPUT, name);
    if (!next || typeof next !== 'string' || next === name) return;
    savers.current.get(name)?.flush();
    const r = await renameWorldInfo(name, next);
    const { [name]: moved, ...rest } = booksRef.current;
    booksRef.current = moved ? { ...rest, [r]: moved } : rest;
    setBooks(booksRef.current);
    setHistory(h => ({ ...h, list: h.list.map(p => (p.book === name ? { ...p, book: r } : p)) }));
    await refreshSession();
  };
  const duplicateBook = async (name: string) => {
    const b = await loadBook(name);
    const next = await callGenericPopup(t('Duplicate World Info'), POPUP_TYPE.INPUT, name);
    if (!next || typeof next !== 'string' || worldNames.includes(next)) return;
    await saveWorldInfo(next, structuredClone(b));
    go({ book: next, folder: '' });
  };
  const deleteBook = async (name: string) => {
    if (!(await callGenericPopup(`<h3>${escapeHtml(`Delete the World/Lorebook: "${name}"?`)}</h3>${escapeHtml(t('This action is irreversible!'))}`, POPUP_TYPE.CONFIRM))) return;
    savers.current.get(name)?.cancel();
    await deleteWorldInfo(name);
    const { [name]: _gone, ...rest } = booksRef.current;
    booksRef.current = rest;
    setBooks(rest);
    if (bookName === name) go({ book: '', folder: '' });
    await refreshSession();
    rerender(x => x + 1);
  };
  const globalBooks = st.settings?.globalLorebooks ?? [];
  const toggleGlobal = (name: string) => void saveSettings({ globalLorebooks: globalBooks.includes(name) ? globalBooks.filter(n => n !== name) : [...globalBooks, name] }, { reload: true });

  // ---- menus
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const showMenu = (e: MenuAt, items: MenuItem[]) => {
    e.preventDefault?.();
    e.stopPropagation?.();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };
  const bookMenu = (name: string): MenuItem[] => [
    { label: t('Open'), onClick: () => go({ book: name, folder: '' }) },
    { label: t('New folder'), onClick: () => void loadBook(name).then(() => newFolder(name, '')) },
    { label: t('Paste'), disabled: !clipboard, onClick: () => void paste(name, '') },
    'separator',
    { label: globalBooks.includes(name) ? t('Deactivate for all chats') : t('Activate for all chats'), onClick: () => toggleGlobal(name) },
    { label: t('Export World Info'), onClick: () => void exportBook(name) },
    { label: t('Duplicate World Info'), onClick: () => void duplicateBook(name) },
    { label: t('Rename World Info'), hint: 'F2', onClick: () => void renameBook(name) },
    { label: t('Delete World Info'), danger: true, onClick: () => void deleteBook(name) },
  ];
  const itemsMenu = (keysFor: string[]): MenuItem[] => {
    const items = rows.filter(r => keysFor.includes(r.key));
    if (items.length === 1 && items[0].kind === 'book') return bookMenu(items[0].name);
    const entries = current().filter(holds(treeItems(keysFor)));
    const single = items.length === 1;
    return [
      ...(single ? [{ label: t('Open'), hint: 'Enter', onClick: () => open(items[0]) } as MenuItem] : []),
      { label: t('Cut'), hint: 'Ctrl+X', onClick: () => cut(keysFor, 'cut') },
      { label: t('Copy'), hint: 'Ctrl+C', onClick: () => cut(keysFor, 'copy') },
      { label: t('Duplicate'), onClick: () => duplicate(keysFor) },
      { label: t('Move/Copy Entry to Another Lorebook'), disabled: worldNames.length < 2, onClick: () => void moveToBook(keysFor) },
      'separator',
      { label: t('Enable'), disabled: !entries.some(e => e.disable), onClick: () => setEnabled(keysFor, true) },
      { label: t('Disable'), disabled: !entries.some(e => !e.disable), onClick: () => setEnabled(keysFor, false) },
      'separator',
      ...(single ? [{ label: t('Rename'), hint: 'F2', onClick: () => void rename(keysFor[0]) } as MenuItem] : []),
      { label: t('Delete'), hint: 'Del', danger: true, onClick: () => void remove(keysFor) },
    ];
  };
  const backgroundMenu = (): MenuItem[] =>
    bookName
      ? [
          { label: t('New Entry'), onClick: () => newEntry() },
          { label: t('New folder'), onClick: () => void newFolder() },
          { label: t('Import files'), onClick: () => void chooseFiles() },
          { label: t('Paste'), hint: 'Ctrl+V', disabled: !clipboard, onClick: () => void paste() },
          'separator',
          { label: t('Select all'), hint: 'Ctrl+A', onClick: () => setSelected(new Set(keys)) },
        ]
      : [
          { label: t('Create a new World Info'), onClick: () => void newBook() },
          { label: t('Import World Info'), onClick: () => void importBook() },
        ];
  const folderMenu = (book: string, path: string): MenuItem[] => [
    { label: t('Open'), onClick: () => go({ book, folder: path }) },
    { label: t('New folder'), onClick: () => void newFolder(book, path) },
    { label: t('Paste'), disabled: !clipboard, onClick: () => void paste(book, path) },
    ...(book === bookName
      ? (['separator', { label: t('Rename'), onClick: () => void rename(`f${path}`) }, { label: t('Delete'), danger: true, onClick: () => void remove([`f${path}`]) }] as MenuItem[])
      : []),
  ];

  // ---- keyboard (the list)
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const at = cursor ? keys.indexOf(cursor) : -1;
    const moveTo = (i: number) => {
      const key = keys[Math.max(0, Math.min(keys.length - 1, i))];
      if (!key) return;
      select(key, { shiftKey: e.shiftKey, ctrlKey: false });
      if (!e.shiftKey) anchor.current = key;
      setRevealKey(key);
    };
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === 'ArrowDown') return handled(), moveTo(at + 1);
    if (e.key === 'ArrowUp' && !e.altKey) return handled(), moveTo(at < 0 ? 0 : at - 1);
    if (e.key === 'Home') return handled(), moveTo(0);
    if (e.key === 'End') return handled(), moveTo(keys.length - 1);
    if (e.key === 'Enter' && cursor) {
      const item = rows.find(r => r.key === cursor);
      if (item) return handled(), open(item);
    }
    if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowUp')) return handled(), up();
    if (e.altKey && e.key === 'ArrowLeft') return handled(), back();
    if (e.altKey && e.key === 'ArrowRight') return handled(), forward();
    if (e.key === 'F2' && selectedKeys.length === 1) return handled(), void rename(selectedKeys[0]);
    if (e.key === 'Delete' && selectedKeys.length) return handled(), void remove(selectedKeys);
    if (ctrl && e.key.toLowerCase() === 'a') return handled(), setSelected(new Set(keys));
    if (!bookName) return;
    if (ctrl && e.key.toLowerCase() === 'x' && selectedKeys.length) return handled(), cut(selectedKeys, 'cut');
    if (ctrl && e.key.toLowerCase() === 'c' && selectedKeys.length) return handled(), cut(selectedKeys, 'copy');
    if (ctrl && e.key.toLowerCase() === 'v') return handled(), void paste();
  };

  // ---- dropping
  const accepts = (into: string, book: string) =>
    !!dragging && (dragging.book !== book || dragging.items.every(i => !('folder' in i) || !isWithin(into, i.folder)));
  /** whether the dragged items are all in `into` already (dropping there would do nothing) */
  const alreadyIn = (into: string, book: string) =>
    !!dragging && dragging.book === book && dragging.items.every(i => ('uid' in i ? folderOf(booksRef.current[book]?.entries[i.uid] ?? {}) === into : parentFolder(i.folder) === into));
  const intoWhere = (book: string, into: string): Where => (e => (accepts(into, book) && (e.ctrlKey || !alreadyIn(into, book)) ? 'into' : null));
  const dropInto = (book: string, into: string) => (copy: boolean) => {
    const d = dragging;
    if (d) void transfer(d.book, d.items, book, into, copy);
  };

  // ---- rendering
  const pinned = new Set(dragging && dragging.book === bookName ? dragging.items.map(keyOf) : []);
  const cutKeys = new Set(clipboard?.mode === 'cut' && clipboard.book === bookName ? clipboard.items.map(keyOf) : []);
  const rowContext: RowContext = { bookName, folder, sort, searching, keys, pinned, selected, selectedKeys, cursor, cutKeys, globalBooks, tokens, select, open, tap, pick, showMenu, itemsMenu, patchEntry, transfer, current, setEntries, accepts, alreadyIn, intoWhere, importFiles, rerender };
  const renderRow = (item: Item) => <Row key={item.key} item={item} ctx={rowContext} />;

  // the tree's nodes
  const treeRows: ReactNode[] = [];
  const rootOpen = expandedSet.has(nodeKey(null));
  treeRows.push(
    <TreeRow
      key="root"
      depth={0}
      glyph="books"
      label={t('World Info')}
      current={!bookName}
      expanded={rootOpen}
      expandable
      onToggle={() => toggleNode(nodeKey(null))}
      onOpen={() => go({ book: '', folder: '' })}
      onMenu={e => showMenu(e, [{ label: t('Create a new World Info'), onClick: () => void newBook() }, { label: t('Import World Info'), onClick: () => void importBook() }])}
      where={() => null}
      onDrop={() => {}}
    />,
  );
  const folderRows = (name: string, node: FolderNode, depth: number) => {
    for (const c of node.children) {
      if (!('folder' in c)) continue;
      const f = c.folder;
      const key = nodeKey(name, f.path);
      const hasChildren = f.children.some(x => 'folder' in x);
      const isOpen = expandedSet.has(key);
      treeRows.push(
        <TreeRow
          key={key}
          depth={depth}
          glyph={name === bookName && folder === f.path ? 'folder-open' : 'folder'}
          label={f.name}
          title={f.path}
          current={name === bookName && folder === f.path}
          expanded={isOpen}
          expandable={hasChildren}
          onToggle={() => toggleNode(key)}
          onOpen={() => go({ book: name, folder: f.path })}
          onMenu={e => showMenu(e, folderMenu(name, f.path))}
          where={intoWhere(name, f.path)}
          onDrop={dropInto(name, f.path)}
          onFiles={files => void importFiles(files, name, f.path)}
        />,
      );
      if (isOpen && hasChildren) folderRows(name, f, depth + 1);
    }
  };
  if (rootOpen) {
    for (const name of worldNames) {
      const key = nodeKey(name);
      const isOpen = expandedSet.has(key);
      const loaded = books[name];
      treeRows.push(
        <TreeRow
          key={key}
          depth={1}
          glyph="book"
          label={name}
          current={name === bookName && !folder}
          expanded={isOpen}
          expandable={loaded ? foldersOf(entryList(loaded), emptyFolders[name] ?? []).length > 0 : knownFolders[name] !== false}
          onToggle={() => toggleNode(key)}
          onOpen={() => go({ book: name, folder: '' })}
          onMenu={e => showMenu(e, bookMenu(name))}
          where={e => (dragging && (dragging.book !== name || e.ctrlKey || !alreadyIn('', name)) ? 'into' : null)}
          onDrop={dropInto(name, '')}
          onFiles={files => void importFiles(files, name, '')}
          badge={globalBooks.includes(name) ? <span className="mt-wi-tag" title={t('Active World(s) for all chats')}>{t('Global')}</span> : null}
        />,
      );
      if (isOpen && loaded) folderRows(name, folderTree(entryList(loaded), sort.col ? () => 0 : undefined, emptyFolders[name] ?? []), 2);
    }
  }

  // the address bar's path
  const crumbs: Array<{ label: string; place: Place; book: string; folder: string | null }> = [{ label: t('World Info'), place: { book: '', folder: '' }, book: '', folder: null }];
  if (bookName) {
    crumbs.push({ label: bookName, place: { book: bookName, folder: '' }, book: bookName, folder: '' });
    let path = '';
    for (const part of folder ? folder.split('/') : []) {
      path = path ? `${path}/${part}` : part;
      crumbs.push({ label: part, place: { book: bookName, folder: path }, book: bookName, folder: path });
    }
  }
  const selectedEntries = current().filter(e => selected.has(`e${e.uid}`));
  const selectedTokens = selectedEntries.reduce((n, e) => n + (tokens.get(e.uid) ?? 0), 0);
  const nav = (mark: ReactNode, title: string, onClick: () => void, disabled: boolean, className = '') => (
    <button type="button" className={`menu_button mt-wi-nav ${className}`} title={title} aria-label={title} disabled={disabled} onClick={onClick}>
      {mark}
    </button>
  );
  const tool = (label: string, onClick: () => void, disabled = false, id?: string) => (
    <button type="button" id={id} className="menu_button mt-wi-tool" disabled={disabled} onClick={onClick}>
      {label}
    </button>
  );
  const dropdown = (label: string, id: string, items: MenuItem[]) => (
    <button type="button" id={id} className="menu_button mt-wi-tool" onClick={e => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setMenu({ x: r.left, y: r.bottom + 2, items });
    }}>
      {label} <span className="mt-wi-chev down small" />
    </button>
  );
  // an opened entry's neighbours in the list
  const entryRows = rows.filter(r => r.kind === 'entry');
  const entryAt = opened ? entryRows.findIndex(r => r.key === `e${opened.uid}`) : -1;
  const openSibling = (step: number) => {
    const i = entryAt + step;
    const r = entryRows[i];
    if (r && r.kind === 'entry') replace({ book: bookName, folder: r.folder, uid: r.entry.uid });
  };

  return (
    <div className={`mt-wi-explorer${treeShown ? ' tree-shown' : ''}${opened ? ' entry-open' : ''}${picking ? ' picking' : ''}`} onContextMenu={e => e.target === e.currentTarget && e.preventDefault()}>
      <div className="mt-wi-addressbar">
        {nav(<span className="mt-wi-chev left" />, t('Back'), back, history.at === 0)}
        {nav(<span className="mt-wi-chev right" />, t('Forward'), forward, history.at >= history.list.length - 1)}
        {nav(<span className="mt-wi-chev up" />, t('Up'), up, !bookName)}
        {nav(<GlyphMark glyph="folder" />, t('Folders'), () => setTreeShown(!treeShown), false, 'mt-wi-tree-button')}
        <div className="mt-wi-crumbs">
          {crumbs.map((c, i) => (
            <Crumb
              key={i}
              label={c.label}
              last={i === crumbs.length - 1}
              current={i === crumbs.length - 1 && !opened}
              onClick={() => go(c.place)}
              where={c.folder === null ? () => null : intoWhere(c.book, c.folder)}
              onDrop={c.folder === null ? () => {} : dropInto(c.book, c.folder)}
            />
          ))}
          {opened ? (
            <>
              <span className="mt-wi-crumb-sep"></span>
              <span className="mt-wi-crumb current">{opened.comment || t('(untitled)')}</span>
            </>
          ) : null}
        </div>
        <button type="button" id="world_refresh" className="menu_button mt-wi-tool" onClick={refresh}>
          {t('Refresh')}
        </button>
        <input
          type="search"
          id="world_info_search"
          className="text_pole textarea_compact mt-wi-search"
          placeholder={bookName ? t('Search ${0}').replace('${0}', folder ? folderName(folder) : bookName) : t('Search...')}
          disabled={!bookName}
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            if (opened) go({ book: bookName, folder });
          }}
        />
      </div>
      <div className="mt-wi-toolbar">
        {picking && !opened ? (
          <>
            {tool(t('Done'), stopPicking)}
            {tool(t('Select all'), () => setSelected(new Set(keys)), selectedKeys.length === keys.length)}
            <span className="mt-wi-toolbar-gap" />
          </>
        ) : null}
        {opened ? (
          <>
            {nav(<span className="mt-wi-chev up" />, t('Previous entry'), () => openSibling(-1), entryAt <= 0)}
            {nav(<span className="mt-wi-chev down" />, t('Next entry'), () => openSibling(1), entryAt < 0 || entryAt >= entryRows.length - 1)}
            <span className="mt-wi-toolbar-gap" />
            {tool(t('Duplicate'), () => duplicate([`e${opened.uid}`]))}
            {tool(t('Move or copy to another book'), () => void moveToBook([`e${opened.uid}`]), worldNames.length < 2)}
            {tool(t('Delete'), () => void remove([`e${opened.uid}`]))}
          </>
        ) : bookName ? (
          <>
            {dropdown(t('New (menu)', 'New'), 'mt_wi_new', [
              { label: t('Folder'), onClick: () => void newFolder() },
              'separator',
              { label: t('Text entry'), onClick: () => newEntry() },
              ...TEXT_TYPES.filter(type => type !== 'txt').map((type): MenuItem => ({ label: t('${0} entry').replace('${0}', typeLabel(type)), onClick: () => newEntry(type) })),
              'separator',
              { label: t('World Info'), onClick: () => void newBook() },
            ])}
            {dropdown(t('Import'), 'mt_wi_import', [
              { label: t('Files into this folder…'), onClick: () => void chooseFiles() },
              { label: t('World Info (JSON)…'), onClick: () => void importBook() },
            ])}
            <span className="mt-wi-toolbar-gap" />
            {tool(t('Cut'), () => cut(selectedKeys, 'cut'), !selectedKeys.length)}
            {tool(t('Copy'), () => cut(selectedKeys, 'copy'), !selectedKeys.length)}
            {tool(t('Paste'), () => void paste(), !clipboard)}
            <span className="mt-wi-toolbar-gap" />
            {tool(t('Rename'), () => void rename(selectedKeys[0]), selectedKeys.length !== 1)}
            {tool(t('Delete'), () => void remove(selectedKeys), !selectedKeys.length)}
            <span className="mt-wi-toolbar-gap" />
            <button type="button" className="menu_button mt-wi-tool" onClick={e => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 2, items: [
                { label: t('Fill empty Memo/Titles with Keywords'), onClick: backfill },
                { label: t('Apply current sorting as Order'), onClick: () => void applySorting() },
                'separator',
                ...bookMenu(bookName).slice(3),
              ] });
            }}>
              {t('More')} <span className="mt-wi-chev down small" />
            </button>
          </>
        ) : (
          <>
            {tool(t('New (menu)', 'New'), () => void newBook(), false, 'world_create_button')}
            {tool(t('Import'), () => void importBook(), false, 'world_import_button')}
            <span className="mt-wi-toolbar-gap" />
            {tool(t('Open'), () => selectedKeys[0] && go({ book: selectedKeys[0].slice(1), folder: '' }), selectedKeys.length !== 1)}
            {tool(t('Rename'), () => void renameBook(selectedKeys[0].slice(1)), selectedKeys.length !== 1)}
            {tool(t('Delete'), () => void deleteBook(selectedKeys[0].slice(1)), selectedKeys.length !== 1)}
          </>
        )}
      </div>
      <div className="mt-wi-panes">
        <div className="mt-wi-tree" role="tree" style={{ width: treeWidth }}>
          {treeRows}
        </div>
        <div
          className="mt-wi-splitter"
          onPointerDown={e => {
            const start = e.clientX;
            const width = treeWidth;
            const el = e.currentTarget;
            el.setPointerCapture(e.pointerId);
            const move = (ev: PointerEvent) => setTreeWidth(Math.max(140, Math.min(480, width + ev.clientX - start)));
            const stop = () => {
              el.removeEventListener('pointermove', move);
              el.removeEventListener('pointerup', stop);
            };
            el.addEventListener('pointermove', move);
            el.addEventListener('pointerup', stop);
          }}
        ></div>
        <div className="mt-wi-main">
          {opened ? (
            <div className="mt-wi-pagewrap">
              <EntryPage
                key={opened.uid}
                book={bookName}
                entry={opened}
                folders={folders}
                onChange={p => patchEntry(opened.uid, p)}
                onFolder={f => {
                  if (f === folderOf(opened)) return;
                  void transfer(bookName, [{ uid: opened.uid }], bookName, f, false).then(() => replace({ book: bookName, folder: f, uid: opened.uid }));
                }}
              />
            </div>
          ) : (
            <div
              ref={listRef}
              className="mt-wi-list"
              role="grid"
              tabIndex={0}
              aria-multiselectable
              onKeyDown={onKeyDown}
              onDragOver={e => {
                if (!bookName || !draggingFiles(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }}
              onDrop={e => {
                if (!bookName || dragging || !e.dataTransfer.files.length) return;
                e.preventDefault();
                void importFiles([...e.dataTransfer.files]);
              }}
              onClick={e => e.target === e.currentTarget && setSelected(new Set())}
              onContextMenu={e => {
                if ((e.target as HTMLElement).closest('.mt-wi-item, .mt-wi-head')) return;
                setSelected(new Set());
                showMenu(e, backgroundMenu());
              }}
            >
              <div className={`mt-wi-head ${bookName ? 'mt-wi-grid' : 'mt-wi-bookrow'}`} role="row">
                {bookName ? (
                  <>
                    {COLUMNS.map(c => (
                      <span key={c.id} className={`mt-wi-c-${c.id} mt-click${sort.col === c.id ? ' sorted' : ''}`} role="columnheader" onClick={() => sortBy(c.id)}>
                        {t(c.label)}
                        {sort.col === c.id ? <span className={`mt-wi-sort ${sort.desc ? 'down' : 'up'}`}></span> : null}
                      </span>
                    ))}
                  </>
                ) : (
                  <>
                    <span className="mt-wi-c-name">{t('Name')}</span>
                    <span className="mt-wi-c-global">{t('Global')}</span>
                  </>
                )}
              </div>
              {bookName && !book ? (
                <div className="mt-wi-empty"><i className="fa-solid fa-spinner fa-spin"></i> {t('Loading…')}</div>
              ) : rows.length ? (
                <VirtualRows rows={rows} keyOf={r => r.key} estimate={ROW_HEIGHT} pinned={pinned} render={renderRow} api={virtual} onShown={setShownKeys} />
              ) : (
                <div className="mt-wi-empty">{searching ? t('No results') : t('This folder is empty')}</div>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="mt-wi-statusbar">
        {opened ? (
          <span>UID {opened.uid}</span>
        ) : (
          <>
            <span>{t('${0} items').replace('${0}', String(rows.length))}</span>
            {selectedKeys.length ? <span>{t('${0} selected').replace('${0}', String(selectedKeys.length))}</span> : null}
            {selectedEntries.length ? <span>{t('${0} tokens').replace('${0}', selectedTokens.toLocaleString())}</span> : null}
            {clipboard ? <span className="mt-wi-clip">{(clipboard.mode === 'cut' ? t('${0} cut') : t('${0} copied')).replace('${0}', String(clipboard.items.length))}</span> : null}
          </>
        )}
      </div>
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  );
}

function Crumb({ label, last, current, onClick, where, onDrop }: { label: string; last: boolean; current: boolean; onClick: () => void; where: Where; onDrop: (copy: boolean) => void }) {
  const drop = useDrop(where, (_pos, copy) => onDrop(copy));
  return (
    <>
      <span className={`mt-wi-crumb mt-click${current ? ' current' : ''}${drop.pos ? ' mt-wi-drop-into' : ''}`} onClick={onClick} {...drop.handlers}>
        {label}
      </span>
      {last ? null : <span className="mt-wi-crumb-sep"></span>}
    </>
  );
}
