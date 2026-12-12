/**
 * The workbench (st/workbench.ts) around the chat, as VS Code with Claude Code's panel: the explorer at the
 * left edge of the page, the chat in the middle, and on the right the editor area's tabs (files, diffs of
 * changes under review, the preview) with the bottom panel (background commands, the preview's console).
 * The explorer's right edge, the editor's left edge and the panel's top edge can be dragged. On a phone it fills the
 * screen and shows one part at a time, with a bar to switch between them and back to the chat.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { st } from '../../st/state';
import { chatFolders } from '../../st/files';
import {
  closeTab, onWorkbenchChange, saveLayout, setActiveTab, setPanel, setWorkbenchOpen, showPhoneView, workbench, workbenchVersion,
  type PanelView, type PhoneView, type WorkbenchTab,
} from '../../st/workbench';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from '../../st/popup';
import { notify } from '../../store';
import { t } from '../../i18n';
import { Explorer } from './explorer';
import { DiffView, FileEditor } from './editor';
import { Console, PreviewTab, Processes, usePreviewProblems } from './panels';

const PHONE = '(max-width: 700px)';
const nameOf = (p: string) => p.split('/').filter(Boolean).pop() ?? p;

function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const m = window.matchMedia(PHONE);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

/** Drag from `e` and report each pointer position; the frames under it do not take the moves meanwhile. */
function drag(e: React.PointerEvent, move: (x: number, y: number) => void, done: () => void): void {
  e.preventDefault();
  document.body.classList.add('mt-wb-dragging');
  const onMove = (ev: PointerEvent) => move(ev.clientX, ev.clientY);
  const onUp = () => {
    document.body.classList.remove('mt-wb-dragging');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    done();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function tabTitle(tab: WorkbenchTab): { title: string; icon: string; tip: string } {
  if (tab.kind === 'file') return { title: nameOf(tab.path), icon: 'fa-file-lines', tip: tab.path };
  if (tab.kind === 'diff') return { title: nameOf(tab.item.label), icon: 'fa-code-compare', tip: tab.item.label };
  return { title: t('Preview'), icon: 'fa-display', tip: t('Preview') };
}

async function closeAsked(tab: WorkbenchTab): Promise<void> {
  if (tab.kind === 'diff') return notify('info', t('A change under review closes once it is accepted or rejected.'));
  if (tab.kind === 'file' && workbench.dirty.has(tab.path)) {
    const sure = await callGenericPopup(t`${nameOf(tab.path)} has changes that are not saved. Close it anyway?`, POPUP_TYPE.CONFIRM);
    if (sure !== POPUP_RESULT.AFFIRMATIVE) return;
  }
  closeTab(tab.id);
}

function TabStrip() {
  return (
    <div className="mt-wb-tabstrip" role="tablist">
      {workbench.tabs.map(tab => {
        const { title, icon, tip } = tabTitle(tab);
        const dirty = tab.kind === 'file' && workbench.dirty.has(tab.path);
        return (
          <div key={tab.id} className={`mt-wb-tab ${workbench.active === tab.id ? 'active' : ''} ${tab.kind === 'diff' ? 'mt-wb-tab-diff' : ''}`} role="tab"
            aria-selected={workbench.active === tab.id} title={tip}
            onClick={() => setActiveTab(tab.id)} onAuxClick={e => { if (e.button === 1) void closeAsked(tab); }}>
            <i className={`fa-solid fa-fw ${icon}`}></i>
            <span className="mt-wb-name">{title}</span>
            {tab.kind === 'diff' ? null : (
              <i className={`fa-solid fa-fw ${dirty ? 'fa-circle mt-wb-dirty' : 'fa-xmark'} mt-wb-tab-close interactable`} title={t('Close')}
                onClick={e => { e.stopPropagation(); void closeAsked(tab); }} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function TabBody({ tab }: { tab: WorkbenchTab }) {
  if (tab.kind === 'file') return <FileEditor path={tab.path} />;
  if (tab.kind === 'diff') return <DiffView review={tab.review} item={tab.item} />;
  return <PreviewTab />;
}

function Welcome() {
  const { cwd } = chatFolders(st.session);
  return (
    <div className="mt-wb-welcome">
      <i className="fa-solid fa-code fa-2x mt-faint"></i>
      {cwd ? <p title={cwd}>{cwd}</p> : null}
      <small className="mt-faint">{t('Open a file from the explorer. Changes an AI makes to files are shown here for you to accept or reject, and its pages in the preview.')}</small>
    </div>
  );
}

function Panel({ view }: { view: PanelView }) {
  return (
    <div className="mt-wb-panel-body">
      {view === 'processes' ? <Processes /> : <Console />}
    </div>
  );
}

function PanelTabs({ view, phone }: { view: PanelView | null; phone: boolean }) {
  const problems = usePreviewProblems();
  return (
    <div className="mt-wb-section-bar">
      <div className="flex-container flexNoGap" role="tablist">
        <div className={`mt-wb-panel-tab ${view === 'processes' ? 'active' : ''}`} role="tab" aria-selected={view === 'processes'} onClick={() => setPanel('processes')}>{t('Background commands')}</div>
        <div className={`mt-wb-panel-tab ${view === 'console' ? 'active' : ''}`} role="tab" aria-selected={view === 'console'} onClick={() => setPanel('console')}>
          {t('Console')}{problems ? <span className="mt-wb-badge mt-wb-badge-inline">{problems}</span> : null}
        </div>
      </div>
      {phone ? null : <div className="mt-wb-icon fa-solid fa-xmark" title={t('Close the panel')} onClick={() => setPanel(null)}></div>}
    </div>
  );
}

/**
 * The status bar under the editor, as VS Code's: the preview's problems on the left (opening the
 * console), the switches of the explorer and the panel on the right. The top bar's </> button opens and
 * closes the whole workbench.
 */
function StatusBar() {
  const problems = usePreviewProblems();
  const L = workbench.layout;
  return (
    <div className="mt-wb-statusbar">
      <div className={`mt-wb-status-item ${problems ? 'mt-wb-status-problems' : ''}`} role="button" tabIndex={0} title={t('Console')}
        onClick={() => setPanel(workbench.panel === 'console' ? null : 'console')}>
        <i className="fa-solid fa-circle-exclamation"></i><span>{problems}</span>
      </div>
      <div className="flex1"></div>
      <div className={`mt-wb-icon fa-solid fa-table-columns ${L.explorerShown ? 'active' : ''}`} role="button" tabIndex={0}
        title={L.explorerShown ? t('Hide the explorer') : t('Show the explorer')} onClick={() => saveLayout({ explorerShown: !L.explorerShown })}></div>
      <div className={`mt-wb-icon fa-solid fa-terminal ${workbench.panel ? 'active' : ''}`} role="button" tabIndex={0}
        title={workbench.panel ? t('Hide the panel') : t('Show the panel')} onClick={() => setPanel(workbench.panel ? null : 'processes')}></div>
    </div>
  );
}

function Workbench() {
  useSyncExternalStore(onWorkbenchChange, workbenchVersion);
  const phone = usePhone();
  const box = useRef<HTMLDivElement>(null);
  const w = workbench;
  const L = w.layout;

  // the explorer is a sidebar at the left edge of the page, as in VS Code; the chat sits between it and the editor
  const sidebar = w.open && !phone && L.explorerShown;
  useEffect(() => {
    document.body.style.setProperty('--mt-workbench-width', `${L.width}px`);
    document.body.style.setProperty('--mt-wb-left', sidebar ? `${L.explorer}px` : '0px');
  }, [L.width, L.explorer, sidebar]);

  /** what the chat keeps at least between the explorer and the editor */
  const CHAT_MIN = 320;
  const resizeWidth = (e: React.PointerEvent) => {
    let width = L.width;
    const left = sidebar ? L.explorer : 0;
    drag(e, x => {
      width = Math.round(Math.min(Math.max(window.innerWidth - x, 320), window.innerWidth - left - CHAT_MIN));
      document.body.style.setProperty('--mt-workbench-width', `${width}px`);
    }, () => saveLayout({ width }));
  };
  const resizeExplorer = (e: React.PointerEvent) => {
    let explorer = L.explorer;
    drag(e, x => {
      explorer = Math.round(Math.min(Math.max(x, 140), 600, window.innerWidth - L.width - CHAT_MIN));
      document.body.style.setProperty('--mt-wb-left', `${explorer}px`);
    }, () => saveLayout({ explorer }));
  };
  const resizePanel = (e: React.PointerEvent) => {
    const rect = box.current!.getBoundingClientRect();
    let panelHeight = L.panelHeight;
    drag(e, (_x, y) => {
      panelHeight = Math.round(Math.min(Math.max(rect.bottom - y, 80), rect.height - 140));
      box.current!.style.setProperty('--mt-wb-panel', `${panelHeight}px`);
    }, () => saveLayout({ panelHeight }));
  };

  const view: PhoneView = w.phone;
  const showExplorer = phone && view === 'files';
  const showEditor = !phone || view === 'editor';
  // a phone shows the panel as a view of its own
  const panel: PanelView | null = phone ? null : w.panel;
  const tabs = (
    <div className="mt-wb-editor">
      <div className="mt-wb-editor-bar">
        <TabStrip />
      </div>
      <div className="mt-wb-tab-bodies">
        {w.tabs.map(tab => (
          <div key={tab.id} className={`mt-wb-tab-body ${w.active === tab.id ? '' : 'displayNone'}`} role="tabpanel">
            <TabBody tab={tab} />
          </div>
        ))}
        {!w.tabs.length ? <Welcome /> : null}
      </div>
    </div>
  );

  return (
    <>
    {sidebar ? (
      <div className="mt-wb-sidebar" aria-label={t('Explorer')}>
        <Explorer />
        <div className="mt-wb-resizer mt-wb-resizer-right" onPointerDown={resizeExplorer} title={t('Drag to resize')}></div>
      </div>
    ) : null}
    <div ref={box} className={`mt-workbench ${w.open ? '' : 'displayNone'} ${phone ? 'mt-wb-phone' : ''}`}
      style={{ '--mt-wb-panel': `${L.panelHeight}px` } as React.CSSProperties} aria-label={t('Workbench')}>
      {phone ? (
        <div className="mt-wb-phonebar" role="tablist">
          {([['chat', 'fa-comments', t('Chat')], ['files', 'fa-folder-tree', t('Files')], ['editor', 'fa-code', t('Editor')], ['processes', 'fa-list-check', t('Commands')]] as const).map(([id, icon, label]) => (
            <div key={id} className={`mt-wb-phone-tab ${view === id ? 'active' : ''}`} role="tab" aria-selected={view === id} onClick={() => void showPhoneView(id)}>
              <i className={`fa-solid ${icon}`}></i><span>{label}</span>
            </div>
          ))}
        </div>
      ) : <div className="mt-wb-resizer" onPointerDown={resizeWidth} title={t('Drag to resize')}></div>}
      <div className="mt-wb-main">
        {showExplorer ? <Explorer /> : null}
        <div className={`mt-wb-center ${showEditor ? '' : 'displayNone'}`}>
          {tabs}
          {panel ? (
            <div className="mt-wb-panel">
              <div className="mt-wb-resizer-h" onPointerDown={resizePanel}></div>
              <PanelTabs view={panel} phone={false} />
              <Panel view={panel} />
            </div>
          ) : null}
        </div>
        {phone && view === 'processes' ? (
          <div className="mt-wb-center mt-wb-panel mt-wb-phone-panel">
            <PanelTabs view={w.panel ?? 'processes'} phone />
            <Panel view={w.panel ?? 'processes'} />
          </div>
        ) : null}
      </div>
      {phone ? null : <StatusBar />}
    </div>
    </>
  );
}

/** Make the workbench (once); st/workbench.ts shows and hides it. */
export function mountWorkbench(): void {
  const host = document.createElement('div');
  host.id = 'mt-workbench-host';
  document.body.appendChild(host);
  createRoot(host).render(<Workbench />);
}
