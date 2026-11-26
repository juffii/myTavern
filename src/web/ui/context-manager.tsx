/**
 * Context manager UI: four separate views — context occupancy, usage statistics, context
 * compression and cache tools — opened from the wand menu, the status bar above the input and
 * `/ctx-open`. The extensions drawer holds the settings of the extension as a whole.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVersion } from './kit';
import { FloatingDialog } from './floating-dialog';
import { cmSettings, saveCmSettings, type ContextView } from '../st/context-manager';
import { Row, Switch, useColorMode, useContextManager } from './context-kit';
import { Hud, OccupancyView } from './context-occupancy';
import { UsageView } from './context-usage';
import { CompressView } from './context-compress';
import { CacheView } from './context-cache';
import './context-manager.css';
import { t } from '../i18n';

const VIEWS: Record<ContextView, { title: string; icon: string; width: number }> = {
  occupancy: { title: 'Context usage', icon: 'fa-layer-group', width: 520 },
  usage: { title: 'Usage Stats', icon: 'fa-chart-column', width: 1080 },
  compress: { title: 'Context compression', icon: 'fa-compress', width: 900 },
  cache: { title: 'Cache tools', icon: 'fa-bolt', width: 980 },
};
const ORDER: ContextView[] = ['occupancy', 'usage', 'compress', 'cache'];

/** Everything the extension shows; mounted in the extensions drawer, the rest is portalled out. */
export function ContextManagerRoot() {
  const [views, setViews] = useState<Partial<Record<ContextView, number>>>({});
  const openView = (view: ContextView) => setViews(current => ({ ...current, [view]: (current[view] ?? 0) + 1 }));
  const closeView = (view: ContextView) => setViews(current => {
    const next = { ...current };
    delete next[view];
    return next;
  });
  useEffect(() => {
    const open = (e: Event) => {
      const view = (e as CustomEvent).detail?.view;
      openView(ORDER.includes(view) ? view : 'occupancy');
    };
    window.addEventListener('mytavern:context-manager', open);
    return () => window.removeEventListener('mytavern:context-manager', open);
  }, []);
  return (
    <>
      <DrawerBlock />
      <Hud onOpen={() => openView('occupancy')} />
      <WandEntries onOpen={openView} />
      {ORDER.filter(view => views[view] !== undefined).map(view => <ViewWindow key={view} view={view} activation={views[view]!} onClose={() => closeView(view)} />)}
    </>
  );
}

function ViewWindow({ view, activation, onClose }: { view: ContextView; activation: number; onClose: () => void }) {
  const mode = useColorMode();
  const v = VIEWS[view];
  return (
    <FloatingDialog storageId={`context-${view}`} title={t(v.title)} defaultWidth={v.width} activation={activation} onClose={onClose} className={`mt-ctx-window mt-ctx-window-${view}`}>
      <div className="mt-ctx-root" data-mode={mode}>
        {view === 'occupancy' ? <OccupancyView /> : view === 'usage' ? <UsageView /> : view === 'compress' ? <CompressView /> : <CacheView />}
      </div>
    </FloatingDialog>
  );
}

function WandEntries({ onOpen }: { onOpen: (v: ContextView) => void }) {
  const wand = document.getElementById('extensionsMenu');
  if (!wand) return null;
  return createPortal(
    <div className="extension_container">
      {ORDER.map(id => (
        <div key={id} className="list-group-item flex-container flexGap5 interactable" tabIndex={0} role="listitem" onClick={() => { wand.style.display = 'none'; onOpen(id); }}>
          <div className={`fa-fw fa-solid ${VIEWS[id].icon} extensionsMenuExtensionButton`} />
          <span>{t(VIEWS[id].title)}</span>
        </div>
      ))}
    </div>,
    wand,
  );
}

/** Settings of the extension as a whole: the status beside the input. */
function DrawerBlock() {
  useContextManager();
  useVersion();
  const mode = useColorMode();
  const s = cmSettings();
  return (
    <div className="inline-drawer" id="mt_context_manager">
      <div className="inline-drawer-toggle inline-drawer-header">
        <b>{t('Context Manager')}</b>
        <div className="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div className="inline-drawer-content">
        <div className="mt-ctx-root mt-ctx-drawer" data-mode={mode}>
          <section className="mt-ctx-drawer-group">
            <h4><i className="fa-solid fa-fw fa-eye"></i>{t('Display')}</h4>
            <Row label={t('Show status left of the input box')} hint={t('Cache countdown and compression progress; the usage percentage once over 50%')}>
              <Switch checked={s.occupancy.hud} onChange={v => void saveCmSettings(x => { x.occupancy.hud = v; })} />
            </Row>
          </section>
        </div>
      </div>
    </div>
  );
}
