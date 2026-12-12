/**
 * The workbench's explorer: the chat's working directory and added folders as roots (VS Code's
 * multi-root workspace), read as folders open, kept current by watching them (server/files.ts), with
 * each file's git state. The user's own actions here (new, rename, delete) are not a tool's: nothing is
 * asked.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, type FileEntry } from '../../api';
import { st } from '../../st/state';
import { chatFolders } from '../../st/files';
import { closeTab, onDiskChange, openFileTab, watchFolders, workbench } from '../../st/workbench';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from '../../st/popup';
import { notify } from '../../store';
import { t } from '../../i18n';

type GitMark = 'M' | 'A' | 'D' | 'R' | 'U' | 'C' | 'I';
interface Listing { path: string; entries: FileEntry[] | null; error?: string }

const key = (p: string) => p.replace(/\/+$/, '').toLowerCase();
const join = (dir: string, name: string) => `${dir.replace(/\/+$/, '')}/${name}`;
const parentOf = (p: string) => p.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || p;
const nameOf = (p: string) => p.split('/').filter(Boolean).pop() ?? p;
const MARK_TITLES: Record<GitMark, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', U: 'Untracked', C: 'Conflict', I: 'Ignored' };
const PAGE = /\.(html?|svg)$/i;

function iconOf(name: string): string {
  if (/\.(png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i.test(name)) return 'fa-file-image';
  if (/\.(js|mjs|cjs|jsx|ts|tsx|mts|cts|html?|css|scss|vue|svelte|py|rs|go|java|c|cpp|h|sh)$/i.test(name)) return 'fa-file-code';
  if (/\.(md|txt)$/i.test(name)) return 'fa-file-lines';
  return 'fa-file';
}

/** Close the tabs of `path` and what is under it (it was renamed or deleted). */
function closeTabsUnder(path: string): void {
  const k = key(path);
  for (const tab of [...workbench.tabs]) if (tab.kind === 'file' && (key(tab.path) === k || key(tab.path).startsWith(`${k}/`))) closeTab(tab.id);
}

interface Menu { x: number; y: number; path: string; dir: boolean; root: boolean }

export function Explorer() {
  const { cwd, dirs } = chatFolders(st.session);
  const roots = useMemo(() => [cwd, ...dirs].filter((d): d is string => !!d), [cwd, dirs.join('\n')]);
  const [listings, setListings] = useState<Map<string, Listing>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(roots.map(key)));
  const [marks, setMarks] = useState<Record<string, GitMark>>({});
  const [menu, setMenu] = useState<Menu | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const live = useRef({ listings, expanded });
  live.current = { listings, expanded };

  const load = async (dir: string) => {
    try {
      const l = await api.fileList(dir);
      setListings(m => new Map(m).set(key(dir), { path: dir, entries: l.entries }));
    } catch (err) {
      setListings(m => new Map(m).set(key(dir), { path: dir, entries: null, error: (err as Error).message }));
    }
  };
  const loadMarks = async () => {
    const all: Record<string, GitMark> = {};
    const seen = new Set<string>();
    for (const r of roots) {
      const g = await api.fileGitMarks(r).catch(() => null);
      if (!g || seen.has(key(g.root))) continue;
      seen.add(key(g.root));
      for (const [p, m] of Object.entries(g.marks)) all[key(p)] = m;
    }
    setMarks(all);
  };

  useEffect(() => {
    setExpanded(e => new Set([...e, ...roots.map(key)]));
    for (const r of roots) void load(r);
    void loadMarks();
    watchFolders(roots);
    let marksTimer: ReturnType<typeof setTimeout> | undefined;
    const off = onDiskChange(paths => {
      const { listings: now, expanded: open } = live.current;
      for (const k of new Set(paths.map(p => key(parentOf(p))))) {
        const l = now.get(k);
        if (l && open.has(k)) void load(l.path);
      }
      clearTimeout(marksTimer);
      marksTimer = setTimeout(() => void loadMarks(), 400);
    });
    return () => { off(); clearTimeout(marksTimer); };
  }, [roots]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  // the folders that hold a change, for their mark
  const changedFolders = useMemo(() => {
    const set = new Set<string>();
    for (const [p, m] of Object.entries(marks)) {
      if (m === 'I') continue;
      for (let d = parentOf(p); d && d.includes('/') && !set.has(d); d = parentOf(d)) set.add(d);
    }
    return set;
  }, [marks]);

  const toggle = (dir: string) => {
    const k = key(dir);
    const next = new Set(expanded);
    if (next.has(k)) next.delete(k);
    else {
      next.add(k);
      if (!listings.has(k)) void load(dir);
    }
    setExpanded(next);
  };

  const act = async (what: () => Promise<unknown>) => {
    try { await what(); } catch (err) { notify('error', (err as Error).message); }
  };
  const ask = async (question: string, value = '') => {
    const v = await callGenericPopup(question, POPUP_TYPE.INPUT, value);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const make = (dir: string, folder: boolean) => act(async () => {
    const name = await ask(folder ? t('Name of the new folder:') : t('Name of the new file:'));
    if (!name) return;
    const p = join(dir, name);
    if (await api.fileStat(p)) throw new Error(t`${p} exists already`);
    if (folder) await api.fileMkdir(p);
    else {
      await api.fileWrite(p, '');
      void openFileTab(p);
    }
    setExpanded(e => new Set(e).add(key(dir)));
    await load(dir);
  });
  const rename = (p: string) => act(async () => {
    const name = await ask(t('New name:'), nameOf(p));
    if (!name || name === nameOf(p)) return;
    const to = join(parentOf(p), name);
    if (await api.fileStat(to)) throw new Error(t`${to} exists already`);
    closeTabsUnder(p);
    await api.fileMove(p, to);
    await load(parentOf(p));
  });
  const remove = (p: string, dir: boolean) => act(async () => {
    const sure = await callGenericPopup(dir ? t`Delete the folder ${p} and everything in it?` : t`Delete ${p}?`, POPUP_TYPE.CONFIRM);
    if (sure !== POPUP_RESULT.AFFIRMATIVE) return;
    closeTabsUnder(p);
    await api.fileRemove(p, dir);
    await load(parentOf(p));
  });
  const preview = (p: string) => act(async () => (await import('../../st/preview')).openPreview(p));

  const row = (path: string, name: string, dir: boolean, depth: number, ignored: boolean, root = false) => {
    const k = key(path);
    const open = dir && expanded.has(k);
    const mark: GitMark | undefined = marks[k];
    const faint = ignored || mark === 'I';
    const changed = dir && !mark && changedFolders.has(k);
    return (
      <div className={`mt-wb-row ${selected === k ? 'selected' : ''} ${faint ? 'mt-faint' : ''} ${mark ? `mt-wb-mark-${mark}` : ''} ${changed ? 'mt-wb-mark-dir' : ''} ${root ? 'mt-wb-root' : ''}`}
        style={{ paddingLeft: 6 + depth * 12 }} title={path} role="treeitem" aria-expanded={dir ? open : undefined}
        onClick={() => { setSelected(k); if (dir) toggle(path); else void openFileTab(path); }}
        onContextMenu={e => { e.preventDefault(); setSelected(k); setMenu({ x: e.clientX, y: e.clientY, path, dir, root }); }}>
        <i className={`fa-solid fa-fw ${dir ? (open ? 'fa-chevron-down' : 'fa-chevron-right') : ''} mt-wb-chevron`}></i>
        <i className={`fa-solid fa-fw ${dir ? (open ? 'fa-folder-open' : 'fa-folder') : iconOf(name)}`}></i>
        <span className="mt-wb-name">{name}</span>
        {mark && mark !== 'I' ? <span className="mt-wb-mark" title={t(MARK_TITLES[mark])}>{mark}</span> : changed ? <span className="mt-wb-mark">•</span> : null}
      </div>
    );
  };

  const tree = (dir: string, depth: number, ignored: boolean): React.ReactNode => {
    const l = listings.get(key(dir));
    if (!l) return <div className="mt-wb-row mt-faint" style={{ paddingLeft: 6 + depth * 12 }}>…</div>;
    if (l.error) return <div className="mt-wb-row mt-warn" style={{ paddingLeft: 6 + depth * 12 }}>{l.error}</div>;
    if (!l.entries!.length) return <div className="mt-wb-row mt-faint" style={{ paddingLeft: 18 + depth * 12 }}>{t('Empty')}</div>;
    return l.entries!.map(e => {
      const p = join(dir, e.name);
      const dirNow = e.type === 'dir';
      const gone = ignored || marks[key(p)] === 'I';
      return (
        <Fragment key={key(p)}>
          {row(p, e.name, dirNow, depth, ignored)}
          {dirNow && expanded.has(key(p)) ? tree(p, depth + 1, gone) : null}
        </Fragment>
      );
    });
  };

  return (
    <div className="mt-wb-explorer" role="tree" aria-label={t('Explorer')}>
      <div className="mt-wb-section-bar">
        <small>{t('Explorer')}</small>
        <div className="flex-container flexNoGap">
          <div className={`mt-wb-icon fa-solid fa-file-circle-plus ${cwd ? '' : 'disabled'}`} title={t('New file')} onClick={() => cwd && void make(cwd, false)}></div>
          <div className={`mt-wb-icon fa-solid fa-folder-plus ${cwd ? '' : 'disabled'}`} title={t('New folder')} onClick={() => cwd && void make(cwd, true)}></div>
          <div className="mt-wb-icon fa-solid fa-rotate-right" title={t('Refresh')} onClick={() => { for (const l of listings.values()) if (expanded.has(key(l.path))) void load(l.path); void loadMarks(); }}></div>
          <div className="mt-wb-icon fa-solid fa-minus" title={t('Collapse all')} onClick={() => setExpanded(new Set(roots.map(key)))}></div>
        </div>
      </div>
      <div className="mt-wb-tree">
        {roots.length ? roots.map(r => (
          <Fragment key={key(r)}>
            {row(r, nameOf(r), true, 0, false, true)}
            {expanded.has(key(r)) ? tree(r, 1, false) : null}
          </Fragment>
        )) : <small className="mt-faint mt-wb-empty">{t('This chat has no folder. Open one in the Agent panel (Working directory) or with /add-dir.')}</small>}
      </div>
      {menu ? (
        <div className="mt-wb-menu list-group" style={{ left: menu.x, top: menu.y }} onMouseDown={e => e.stopPropagation()} role="menu">
          {menu.dir ? <div className="list-group-item interactable" role="menuitem" onClick={() => { setMenu(null); void make(menu.path, false); }}>{t('New file…')}</div> : null}
          {menu.dir ? <div className="list-group-item interactable" role="menuitem" onClick={() => { setMenu(null); void make(menu.path, true); }}>{t('New folder…')}</div> : null}
          {menu.dir || PAGE.test(menu.path) ? <div className="list-group-item interactable" role="menuitem" onClick={() => { setMenu(null); void preview(menu.path); }}>{t('Open in the preview')}</div> : null}
          {!menu.root ? <div className="list-group-item interactable" role="menuitem" onClick={() => { setMenu(null); void rename(menu.path); }}>{t('Rename…')}</div> : null}
          {!menu.root ? <div className="list-group-item interactable" role="menuitem" onClick={() => { setMenu(null); void remove(menu.path, menu.dir); }}>{t('Delete')}</div> : null}
          <div className="list-group-item interactable" role="menuitem" onClick={() => { setMenu(null); void navigator.clipboard?.writeText(menu.path); }}>{t('Copy path')}</div>
        </div>
      ) : null}
    </div>
  );
}
