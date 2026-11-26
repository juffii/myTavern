/**
 * A floating window: draggable by its title, resizable from every edge, snapped full-height to the left
 * or right edge, collapsible; its place and size are remembered per `storageId`. Full width on phones.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { currentWindowLayer, nextWindowLayer } from './kit';
import './floating-dialog.css';
import { t } from '../i18n';

function quoteColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeQuoteColor').trim() || '#e18a24';
}

/** Black or white text, whichever reads on the quote color. */
function quoteTextColor(): string {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return '#fff';
  ctx.fillStyle = quoteColor();
  const hex = ctx.fillStyle;
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  const [r, g, b] = m ? m.slice(1).map(x => parseInt(x, 16)) : (hex.match(/\d+(\.\d+)?/g) ?? ['255', '255', '255']).map(Number);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#000' : '#fff';
}

const isMobile = () => /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

type Rect = { left: number; top: number; width: number; height: number };
type Handle = 'tl' | 'tm' | 'tr' | 'mr' | 'br' | 'bm' | 'bl' | 'ml';
const HANDLES: Array<{ name: Handle; cursor: string; style: React.CSSProperties }> = [
  { name: 'tl', cursor: 'nw-resize', style: { top: -4, left: -4, width: 12, height: 12 } },
  { name: 'tm', cursor: 'ns-resize', style: { top: -4, left: 8, right: 8, height: 8 } },
  { name: 'tr', cursor: 'ne-resize', style: { top: -4, right: -4, width: 12, height: 12 } },
  { name: 'mr', cursor: 'ew-resize', style: { top: 8, bottom: 8, right: -4, width: 8 } },
  { name: 'br', cursor: 'nw-resize', style: { bottom: -4, right: -4, width: 12, height: 12 } },
  { name: 'bm', cursor: 'ns-resize', style: { bottom: -4, left: 8, right: 8, height: 8 } },
  { name: 'bl', cursor: 'ne-resize', style: { bottom: -4, left: -4, width: 12, height: 12 } },
  { name: 'ml', cursor: 'ew-resize', style: { top: 8, bottom: 8, left: -4, width: 8 } },
];
const MIN_W = 300;
const MIN_H = 200;
const SNAP_DISTANCE = 100;

function readJson<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function clampRect(r: Rect, headerHeight: number, collapsed: boolean): Rect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.max(MIN_W, Math.min(r.width, vw * 0.95));
  const height = Math.max(MIN_H, Math.min(r.height, vh * 0.95));
  const shown = collapsed ? headerHeight : height;
  return { width, height, left: Math.min(Math.max(0, r.left), Math.max(0, vw - width)), top: Math.min(Math.max(0, r.top), Math.max(0, vh - shown)) };
}

export function FloatingDialog({ storageId, title, onClose, onGuide, children, className = '', defaultWidth, activation }: { storageId: string; title: string; onClose: () => void; onGuide?: () => void; children: ReactNode; className?: string; defaultWidth?: number; activation?: number }) {
  const mobile = useMemo(isMobile, []);
  const posKey = `mytavern:dialog:${storageId}:pos`;
  const sizeKey = `mytavern:dialog:${storageId}:size`;
  const [rect, setRect] = useState<Rect>(() => {
    const size = readJson<{ width?: number; height?: number }>(sizeKey) ?? {};
    const pos = readJson<{ left?: number; top?: number }>(posKey) ?? {};
    return clampRect(
      {
        width: size.width ?? defaultWidth ?? window.innerWidth * 0.6,
        height: size.height ?? window.innerHeight * 0.7,
        left: pos.left ?? window.innerWidth * 0.1,
        top: pos.top ?? Math.max(50, window.innerHeight * 0.15),
      },
      32,
      false,
    );
  });
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [z, setZ] = useState(nextWindowLayer);
  const headerRef = useRef<HTMLDivElement>(null);
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const preSnap = useRef<Rect | null>(null);
  const headerHeight = () => headerRef.current?.offsetHeight ?? 32;
  const textColor = useMemo(quoteTextColor, []);

  useEffect(() => {
    if (activation === undefined) return;
    setZ(nextWindowLayer());
    setCollapsed(false);
  }, [activation]);

  const save = (r: Rect) => {
    if (mobile) return;
    writeJson(posKey, { left: r.left, top: r.top });
    writeJson(sizeKey, { width: r.width, height: r.height });
  };

  useEffect(() => {
    const onResize = () => setRect(r => clampRect(r, headerHeight(), collapsed));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [collapsed]);

  const startDrag = (e: React.PointerEvent) => {
    if (mobile || e.button !== 0) return;
    e.preventDefault();
    setBusy(true);
    const start = { x: e.clientX, y: e.clientY, ...rectRef.current };
    let restored = false;
    const move = (ev: PointerEvent) => {
      let { left, top, width, height } = start;
      // dragging a snapped window restores its size under the pointer
      if (preSnap.current && !restored && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 5) {
        restored = true;
        width = preSnap.current.width;
        height = preSnap.current.height;
        start.left = ev.clientX - width / 2;
        start.top = ev.clientY - 10;
        start.width = width;
        start.height = height;
        preSnap.current = null;
      }
      left = start.left + ev.clientX - start.x;
      top = start.top + ev.clientY - start.y;
      width = start.width;
      height = start.height;
      setRect(clampRect({ left, top, width, height }, headerHeight(), collapsed));
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setBusy(false);
      // edge snap: full height against the left / right edge
      let r = rectRef.current;
      if (ev.clientX <= SNAP_DISTANCE || ev.clientX >= window.innerWidth - SNAP_DISTANCE) {
        preSnap.current = { ...r };
        r = { ...r, top: 0, height: window.innerHeight, left: ev.clientX <= SNAP_DISTANCE ? 0 : window.innerWidth - r.width };
        setRect(r);
      }
      save(r);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (handle: Handle) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setBusy(true);
    preSnap.current = null;
    const start = { x: e.clientX, y: e.clientY, ...rectRef.current };
    const maxW = window.innerWidth * 0.9;
    const maxH = window.innerHeight * 0.9;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      let { left, top, width, height } = start;
      if (handle.includes('r')) width = start.width + dx;
      if (handle === 'tl' || handle === 'ml' || handle === 'bl') width = start.width - dx;
      if (handle.startsWith('b')) height = start.height + dy;
      if (handle.startsWith('t')) height = start.height - dy;
      width = Math.max(MIN_W, Math.min(maxW, width));
      height = Math.max(MIN_H, Math.min(maxH, height));
      if (handle === 'tl' || handle === 'ml' || handle === 'bl') left = start.left + start.width - width;
      if (handle.startsWith('t')) top = start.top + start.height - height;
      setRect({ left, top, width, height });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setBusy(false);
      save(rectRef.current);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const style: React.CSSProperties = mobile
    ? { position: 'fixed', left: 0, top: 0, width: '100%', height: collapsed ? undefined : '90%', zIndex: z, userSelect: busy ? 'none' : 'auto' }
    : {
        position: 'fixed',
        left: 0,
        top: 0,
        transform: `translate3d(clamp(0px, ${rect.left}px, calc(100vw - min(${rect.width}px, 95vw) - 4px)), ${rect.top}px, 0)`,
        width: rect.width,
        maxWidth: '95vw',
        height: collapsed ? headerHeight() : rect.height,
        zIndex: z,
        userSelect: busy ? 'none' : 'auto',
      };

  return createPortal(
    <div className={`mt-dialog ${className}`} style={style} onPointerDownCapture={e => {
      // React portal events bubble through the parent tool; modal clicks must keep the modal above it.
      if (e.currentTarget.contains(e.target as Node) && z !== currentWindowLayer()) setZ(nextWindowLayer());
    }}>
      <div className={`mt-dialog-frame${mobile ? ' mobile' : ''}`} role="dialog" aria-label={title}>
        <div className="mt-dialog-header" ref={headerRef} style={{ color: `var(--mt-dialog-header-color, ${textColor})` }}>
          <div className="mt-dialog-title" style={{ touchAction: 'none' }} onPointerDown={startDrag}>
            {title}
          </div>
          <div className="mt-dialog-buttons">
            {onGuide ? (
              <div title={t('Help')} onClick={onGuide}>
                <i className="fa-solid fa-question"></i>
              </div>
            ) : null}
            <div
              title={collapsed ? t('Expand') : t('Collapse')}
              onClick={() => {
                setCollapsed(!collapsed);
                setTimeout(() => setRect(r => clampRect(r, headerHeight(), !collapsed)), 10);
              }}
            >
              <i className={`fa-solid ${collapsed ? 'fa-chevron-down' : 'fa-chevron-up'}`}></i>
            </div>
            <div title={t('Close')} onClick={onClose}>
              <i className="fa-solid fa-close"></i>
            </div>
          </div>
        </div>
        <div className="mt-dialog-body" style={{ display: collapsed ? 'none' : undefined }}>
          {children}
        </div>
      </div>
      {!mobile && !collapsed
        ? HANDLES.map(h => <div key={h.name} className="mt-dialog-handle" style={{ ...h.style, cursor: h.cursor, touchAction: 'none' }} onPointerDown={startResize(h.name)} />)
        : null}
    </div>,
    document.body,
  );
}
