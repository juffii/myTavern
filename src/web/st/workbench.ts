/**
 * The workbench (ui/workbench/): VS Code's window beside the chat, for the chat's folders. Its explorer
 * shows the working directory and the added folders, its editor area holds files (CodeMirror), diffs of
 * a tool's changes under review, and the preview (st/preview.ts); its bottom panel the chat's background
 * commands and the preview's console. A chat with a working directory opens it (unless the user closed
 * it there); on a phone it fills the screen, one view at a time.
 *
 * This module keeps what it shows; the components draw it.
 */
import type { ChangeItem } from '@core/agent/review';
import { tavern_events } from '@core/events';
import { eventSource } from './bus';
import { chatFolders, FOLDERS_CHANGED } from './files';
import { st } from './state';
import { t } from '../i18n';

export type WorkbenchTab =
  | { id: string; kind: 'file'; path: string }
  | { id: string; kind: 'diff'; review: FileReview; item: ChangeItem }
  | { id: 'preview'; kind: 'preview' };

export type PanelView = 'processes' | 'console';
/** what a phone shows: the chat, or one part of the workbench */
export type PhoneView = 'chat' | 'files' | 'editor' | 'processes';

/** A tool's change to files on disk under review (st/permissions.ts showAsk), answered here or in its panel. */
export interface FileReview {
  id: string;
  items: ChangeItem[];
  /** all or nothing */
  whole: boolean;
  picked(itemId: string): boolean;
  pick(itemId: string, on: boolean): void;
  answer(allow: boolean, reason?: string): void;
}

const OPEN_KEY = 'mytavern-workbench-open';
const LAYOUT_KEY = 'mytavern-workbench-layout';

interface Layout { width: number; explorer: number; panelHeight: number; explorerShown: boolean }
const layoutDefaults: Layout = { width: 760, explorer: 220, panelHeight: 200, explorerShown: true };
function loadLayout(): Layout {
  try { return { ...layoutDefaults, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') }; } catch { return { ...layoutDefaults }; }
}

export const workbench = {
  open: false,
  layout: loadLayout(),
  tabs: [] as WorkbenchTab[],
  active: null as string | null,
  panel: null as PanelView | null,
  phone: 'files' as PhoneView,
  /** files with changes not saved, by path */
  dirty: new Set<string>(),
};

let version = 0;
const listeners = new Set<() => void>();
export const workbenchVersion = () => version;
export function onWorkbenchChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function workbenchChanged(): void {
  version++;
  for (const fn of listeners) fn();
}

export function saveLayout(patch: Partial<Layout>): void {
  Object.assign(workbench.layout, patch);
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(workbench.layout));
  workbenchChanged();
}

let mounted: Promise<void> | null = null;
/** The workbench's components, made the first time it opens. */
function mount(): Promise<void> {
  if (!mounted) mounted = import('../ui/workbench').then(m => m.mountWorkbench());
  return mounted;
}

/**
 * Open or close the workbench. The user's choice is kept for chats with a working directory; `user`
 * false for the app's own opening (a preview, a review), which keeps it.
 */
export async function setWorkbenchOpen(open: boolean, user = true): Promise<void> {
  if (user && chatFolders(st.session).cwd) localStorage.setItem(OPEN_KEY, open ? '1' : '0');
  workbench.open = open;
  if (open) await mount();
  document.body.classList.toggle('mt-workbench-open', open);
  workbenchChanged();
}

/** Show `view` on a phone (the workbench opens unless it is the chat). */
export async function showPhoneView(view: PhoneView): Promise<void> {
  workbench.phone = view;
  if (view !== 'chat' && !workbench.open) await setWorkbenchOpen(true, false);
  workbenchChanged();
}

function activate(id: string): void {
  workbench.active = id;
  if (workbench.phone !== 'editor') workbench.phone = 'editor';
  workbenchChanged();
}

export async function openFileTab(path: string): Promise<void> {
  await setWorkbenchOpen(true, false);
  const id = `file:${path.toLowerCase()}`;
  if (!workbench.tabs.some(t => t.id === id)) workbench.tabs.push({ id, kind: 'file', path });
  activate(id);
}

export async function openPreviewTab(): Promise<void> {
  await setWorkbenchOpen(true, false);
  if (!workbench.tabs.some(t => t.kind === 'preview')) workbench.tabs.push({ id: 'preview', kind: 'preview' });
  activate('preview');
}

/** Close a tab; the preview's page stops (st/preview.ts closes it). */
export function closeTab(id: string): void {
  const i = workbench.tabs.findIndex(t => t.id === id);
  if (i < 0) return;
  const [tab] = workbench.tabs.splice(i, 1);
  if (tab.kind === 'file') workbench.dirty.delete(tab.path);
  if (workbench.active === id) workbench.active = workbench.tabs[Math.min(i, workbench.tabs.length - 1)]?.id ?? null;
  if (tab.kind === 'preview') void import('./preview').then(m => { if (m.previewState.open) m.preview.close(); });
  workbenchChanged();
}

export function setActiveTab(id: string): void {
  if (workbench.tabs.some(t => t.id === id)) activate(id);
}

export function setPanel(view: PanelView | null): void {
  workbench.panel = view;
  workbenchChanged();
}

export function setDirty(path: string, dirty: boolean): void {
  if (dirty === workbench.dirty.has(path)) return;
  if (dirty) workbench.dirty.add(path);
  else workbench.dirty.delete(path);
  workbenchChanged();
}

// ---- reviews --------------------------------------------------------------------------------------

/** A review of files on disk: each change gets a diff tab, closed once it is answered. */
export function showFileReview(review: FileReview, done: Promise<void>): void {
  void (async () => {
    await setWorkbenchOpen(true, false);
    const ids: string[] = [];
    for (const item of review.items) {
      const id = `diff:${review.id}:${item.id}`;
      ids.push(id);
      workbench.tabs.push({ id, kind: 'diff', review, item });
    }
    if (ids.length) activate(ids[0]);
    await done;
    workbench.tabs = workbench.tabs.filter(t => !ids.includes(t.id));
    if (workbench.active && ids.includes(workbench.active)) workbench.active = workbench.tabs.at(-1)?.id ?? null;
    workbenchChanged();
  })();
}

// ---- following the chat --------------------------------------------------------------------------

/** The open chat's working directory opens the workbench, unless the user closed it in such a chat. */
function follow(): void {
  const cwd = chatFolders(st.session).cwd;
  const wanted = !!cwd && localStorage.getItem(OPEN_KEY) !== '0';
  const busy = workbench.tabs.some(t => t.kind !== 'file');
  if (wanted && !workbench.open) void setWorkbenchOpen(true, false);
  else if (!cwd && workbench.open && !busy) void setWorkbenchOpen(false, false);
  else workbenchChanged();
}

export function installWorkbench(): void {
  eventSource.on(tavern_events.CHAT_CHANGED, follow);
  eventSource.on(FOLDERS_CHANGED, follow);
  const button = document.getElementById('mt-workbench-button');
  for (const attr of ['title', 'aria-label']) button?.querySelector('.drawer-icon')?.setAttribute(attr, t('Workbench'));
  button?.addEventListener('click', () => {
    if (window.matchMedia('(max-width: 700px)').matches) void showPhoneView(workbench.open && workbench.phone !== 'chat' ? 'chat' : 'files');
    else void setWorkbenchOpen(!workbench.open);
  });
  onWorkbenchChange(() => {
    const icon = button?.querySelector('.drawer-icon');
    icon?.classList.toggle('openIcon', workbench.open);
    icon?.classList.toggle('closedIcon', !workbench.open);
    document.body.classList.toggle('mt-workbench-phone-chat', workbench.phone === 'chat');
  });
  follow();
}

// ---- changes on disk ----------------------------------------------------------------------------

const diskListeners = new Set<(paths: string[]) => void>();
let watched = '';
let source: EventSource | null = null;

/** Paths that changed under the watched folders (a .git folder for a change inside it). */
export function onDiskChange(fn: (paths: string[]) => void): () => void {
  diskListeners.add(fn);
  return () => { diskListeners.delete(fn); };
}

/** Watch these folders (the explorer's roots), and no others. */
export function watchFolders(dirs: string[]): void {
  const key = dirs.join('\n');
  if (key === watched) return;
  watched = key;
  source?.close();
  source = null;
  if (!dirs.length) return;
  source = new EventSource(`/api/files/watch?${dirs.map(d => `path=${encodeURIComponent(d)}`).join('&')}`);
  source.addEventListener('change', e => {
    const { paths } = JSON.parse((e as MessageEvent).data) as { paths: string[] };
    for (const fn of diskListeners) fn(paths);
  });
}
