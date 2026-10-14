/**
 * Tavern Helper toolbox windows (panel/toolbox): 提示词查看器, 变量管理器 and 日志查看器, in TH's
 * floating, draggable, resizable window (panel/component/Dialog.vue).
 */
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cloneDeep, debounce, escapeRegExp, isEqual, isPlainObject } from 'lodash-es';
import DOMPurify from 'dompurify';
import { createJSONEditor, Mode, ValidationSeverity, type JsonEditor as JsonEditorInstance, type ValidationError } from 'vanilla-jsoneditor';
import { countTokens } from '@core/tokens';
import { isEmptyMessage } from '@core/prompt/postprocess';
import { st, chat } from '../st/state';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { copyText } from '../st/util';
import { getConverter } from '../st/format';
import { eventSource, event_types } from '../st/bus';
import { getVariables, replaceVariables, variableSchema, type VariableOption, type VariableSchema } from '../st/th/variables';
import { refreshOneMessage } from '../st/th/chat';
import { iframeLogs, type LogLevel } from '../st/th/logs';
import { notify, previewWithoutChat, useApp } from '../store';
import { currentWindowLayer, nextWindowLayer, useLocalStorage, useVersion } from './kit';
import './th-tools.css';
import { t } from '../i18n';

// ---- shared helpers ---------------------------------------------------------------------------------------

/** TH SearchBar: plain text (case-insensitive) or `/regex/flags`. */
export function regexFromString(input: string): RegExp | null {
  if (!input) return null;
  try {
    const match = input.match(/^\/(.+)\/([a-z]*)$/i);
    if (!match) return new RegExp(escapeRegExp(input), 'i');
    let flags = match[2].replace(/g/g, '');
    if (!flags.includes('i')) flags += 'i';
    return new RegExp(match[1], flags);
  } catch {
    return null;
  }
}

export function SearchBar({ onChange, placeholder }: { onChange: (q: RegExp | null) => void; placeholder: string }) {
  const [text, setText] = useState('');
  const commit = useRef(debounce((v: string) => onChange(regexFromString(v)), 300)).current;
  return (
    <div className="th-search">
      <i className="fa-solid fa-search th-search-icon"></i>
      <input
        className="text_pole"
        type="text"
        placeholder={placeholder}
        value={text}
        onChange={e => {
          setText(e.target.value);
          commit(e.target.value);
        }}
      />
      {text ? (
        <i
          className="fa-solid fa-xmark th-search-clear"
          title={t('Clear')}
          onClick={() => {
            setText('');
            commit.cancel();
            onChange(null);
          }}
        ></i>
      ) : null}
    </div>
  );
}

/** Highlighter.vue: marks every match of `query`. */
function Highlight({ text, query }: { text: string; query: RegExp | null }) {
  if (!query || !text) return <>{text}</>;
  const re = new RegExp(query.source, query.flags.includes('g') ? query.flags : query.flags + 'g');
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    out.push(<mark key={i} className="th-highlight">{m[0]}</mark>);
    last = i + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

export function quoteColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeQuoteColor').trim() || '#e18a24';
}

/** TH getSmartThemeQuoteTextColor: black or white text on the quote color. */
export function quoteTextColor(): string {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return '#fff';
  ctx.fillStyle = quoteColor();
  const hex = ctx.fillStyle;
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  const [r, g, b] = m ? m.slice(1).map(x => parseInt(x, 16)) : (hex.match(/\d+(\.\d+)?/g) ?? ['255', '255', '255']).map(Number);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#000' : '#fff';
}

const isMobile = () => /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

// ---- which tool windows are open --------------------------------------------------------------------------

export type ThTool = 'prompt' | 'variables' | 'logger';
const openTools = new Set<ThTool>();
const toolListeners = new Set<() => void>();
let toolVersion = 0;
function toolsChanged(): void {
  toolVersion++;
  for (const fn of toolListeners) fn();
}

export const thTools = {
  open(tool: ThTool): void {
    openTools.add(tool);
    toolsChanged();
  },
  close(tool: ThTool): void {
    openTools.delete(tool);
    toolsChanged();
  },
};

/** Mounted once by the app; renders whichever toolbox windows are open. */
export function ThToolWindows() {
  useSyncExternalStore(
    fn => {
      toolListeners.add(fn);
      return () => toolListeners.delete(fn);
    },
    () => toolVersion,
  );
  return (
    <>
      {openTools.has('prompt') ? (
        <FloatingDialog storageId="prompt-viewer" title={t('Prompt viewer')} onClose={() => thTools.close('prompt')} onGuide={showPromptViewerHelp}>
          <PromptViewer />
        </FloatingDialog>
      ) : null}
      {openTools.has('variables') ? (
        <FloatingDialog storageId="variable-manager" title={t('Variable manager')} onClose={() => thTools.close('variables')}>
          <VariableManager />
        </FloatingDialog>
      ) : null}
      {openTools.has('logger') ? (
        <FloatingDialog storageId="logger" title={t('Log viewer')} onClose={() => thTools.close('logger')}>
          <Logger />
        </FloatingDialog>
      ) : null}
    </>
  );
}

// ---- floating window (Dialog.vue) -----------------------------------------------------------------------------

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
  const posKey = `TH-Dialog-${storageId}:pos`;
  const sizeKey = `TH-Dialog-${storageId}:size`;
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
    <div className={`th-dialog ${className}`} style={style} onPointerDownCapture={e => {
      // React portal events bubble through the parent tool; modal clicks must keep the modal above it.
      if (e.currentTarget.contains(e.target as Node) && z !== currentWindowLayer()) setZ(nextWindowLayer());
    }}>
      <div className={`th-dialog-frame${mobile ? ' mobile' : ''}`} role="dialog" aria-label={title}>
        <div className="th-dialog-header" ref={headerRef} style={{ color: `var(--th-dialog-header-color, ${textColor})` }}>
          <div className="th-dialog-title" style={{ touchAction: 'none' }} onPointerDown={startDrag}>
            {title}
          </div>
          <div className="th-dialog-buttons">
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
        <div className="th-dialog-body" style={{ display: collapsed ? 'none' : undefined }}>
          {children}
        </div>
      </div>
      {!mobile && !collapsed
        ? HANDLES.map(h => <div key={h.name} className="th-dialog-handle" style={{ ...h.style, cursor: h.cursor, touchAction: 'none' }} onPointerDown={startResize(h.name)} />)
        : null}
    </div>,
    document.body,
  );
}

// ---- prompt viewer (PromptViewer.vue) ---------------------------------------------------------------------------

const PROMPT_VIEWER_HELP = `The prompt viewer <u>**always shows the latest prompt**</u>:

### When the prompt viewer opens

When it opens, the viewer builds a fake generation request (a dry run), as if you had clicked the send button <i class="fa-solid fa-paper-plane"></i> right then, but without really sending it to the AI, to get the latest prompt.

### When you click the refresh button <i class="fa-solid fa-rotate-right"></i>

Each click on the refresh button also builds a fake generation request, as when the viewer opens.

### When a generation request actually happens

Whether you:

- click the send button <i class="fa-solid fa-paper-plane"></i>
- use Tavern Helper's \`generate\` or \`generateRaw\` functions
- send a prompt any other way the tavern does

the viewer picks up the generation request and gets its prompt.`;

function showPromptViewerHelp(): void {
  void callGenericPopup(`<div class="th-markdown">${DOMPurify.sanitize(getConverter().makeHtml(t(PROMPT_VIEWER_HELP)))}</div>`, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, okButton: t('Close') });
}

interface PromptItem {
  id: number;
  role: string;
  content: string;
  images: string[];
  token: number;
  tool_calls?: any[];
  tool_call_id?: string;
}

const ROLE_ICONS: Record<string, string> = { system: '⚙️', user: '👤', assistant: '🤖', tool: '🔧' };

function toPromptItems(messages: any[]): PromptItem[] {
  const model = st.session?.config.tokenizerModel;
  // a message the templates left empty is not sent (dropEmptyMessages), so it is not listed either
  return messages.flatMap((m, id) => {
    if (isEmptyMessage(m)) return [];
    const parts: any[] = Array.isArray(m.blocks) ? m.blocks : Array.isArray(m.content) ? m.content : [];
    const images: string[] = [];
    let content: string;
    if (parts.length) {
      const text: string[] = [];
      for (const p of parts) {
        if (p?.type === 'text') text.push(String(p.text ?? ''));
        else if (p?.type === 'image_url' && p.image_url?.url) images.push(p.image_url.url);
        else if (p?.type === 'video_url' && p.video_url?.url) text.push(`[Video] ${p.video_url.url}`);
        else if (p) text.push(JSON.stringify(p));
      }
      content = text.join('\n\n');
    } else content = typeof m.content === 'string' ? m.content : String(m.content ?? '');
    const token = content ? countTokens(content, model) : m.role === 'assistant' && m.tool_calls?.length ? countTokens(JSON.stringify(m.tool_calls), model) : 0;
    return [{ id, role: m.role, content, images, token, tool_calls: m.tool_calls?.length ? m.tool_calls : undefined, tool_call_id: m.tool_call_id }];
  });
}

const CONTENT_BLOCK_LINE_COUNT = 500;
const NEARBY_LINE_COUNT = 2;

/** prompt_viewer/Content.vue: the text, or with "仅显示匹配" only the matched lines (± 2) and fold buttons. */
function PromptContent({ content, query, matchedOnly }: { content: string; query: RegExp | null; matchedOnly: boolean }) {
  const blocks = useMemo(() => {
    if (!content) return [];
    if (query && matchedOnly) {
      const lines = content.split('\n');
      const starts = [0];
      for (let i = 0; i < content.length; i++) if (content[i] === '\n') starts.push(i + 1);
      const lineOf = (offset: number) => {
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >>> 1;
          if (starts[mid] <= offset) lo = mid;
          else hi = mid - 1;
        }
        return lo;
      };
      const re = new RegExp(query.source, query.flags.includes('g') ? query.flags : query.flags + 'g');
      const ranges: Array<{ start: number; end: number }> = [];
      for (const m of content.matchAll(re)) {
        const start = Math.max(0, lineOf(m.index ?? 0) - NEARBY_LINE_COUNT);
        const end = Math.min(lines.length - 1, lineOf((m.index ?? 0) + Math.max(0, m[0].length - 1)) + NEARBY_LINE_COUNT);
        const prev = ranges[ranges.length - 1];
        if (prev && prev.end >= start) prev.end = Math.max(prev.end, end);
        else ranges.push({ start, end });
      }
      if (!ranges.length) return [{ text: content, matched: false, folded: false, foldable: false }];
      const out: Array<{ text: string; matched: boolean; folded: boolean; foldable: boolean }> = [];
      let prevEnd = -1;
      for (const { start, end } of ranges) {
        if (start > prevEnd + 1) out.push({ text: lines.slice(prevEnd + 1, start).join('\n'), matched: false, folded: true, foldable: true });
        out.push({ text: lines.slice(start, end + 1).join('\n'), matched: true, folded: false, foldable: false });
        prevEnd = end;
      }
      if (prevEnd < lines.length - 1) out.push({ text: lines.slice(prevEnd + 1).join('\n'), matched: false, folded: true, foldable: true });
      return out;
    }
    const lines = content.split('\n');
    const out: Array<{ text: string; matched: boolean; folded: boolean; foldable: boolean }> = [];
    for (let i = 0; i < lines.length; i += CONTENT_BLOCK_LINE_COUNT) {
      const text = lines.slice(i, i + CONTENT_BLOCK_LINE_COUNT).join('\n');
      out.push({ text, matched: !!query && query.test(text), folded: false, foldable: false });
    }
    return out;
  }, [content, query, matchedOnly]);
  const [unfolded, setUnfolded] = useState<Record<number, boolean>>({});
  useEffect(() => setUnfolded({}), [blocks]);
  return (
    <>
      {blocks.map((b, i) => {
        const folded = b.folded && !unfolded[i];
        if (folded)
          return (
            <div key={i} className="th-fold-button" onClick={() => setUnfolded({ ...unfolded, [i]: true })}>
              {t`Show ${(b.text.match(/\n/g)?.length ?? 0) + 1} hidden lines`} <i className="fa-solid fa-chevron-down"></i>
            </div>
          );
        return (
          <Fragment key={i}>
            <div className="th-prompt-block">{b.matched || (query && matchedOnly) ? <Highlight text={b.text || ' '} query={query} /> : b.text || ' '}</div>
            {b.foldable ? (
              <div className="th-fold-button" onClick={() => setUnfolded({ ...unfolded, [i]: false })}>
                {t('Collapse')} <i className="fa-solid fa-chevron-up"></i>
              </div>
            ) : null}
          </Fragment>
        );
      })}
    </>
  );
}

function ImageGallery({ images }: { images: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="th-image-gallery">
      <div className="th-fold-button" onClick={() => setOpen(!open)}>
        {open ? (
          <>
            {t('Hide images')} <i className="fa-solid fa-chevron-up"></i>
          </>
        ) : (
          <>
            {t`Show images (${images.length})`} <i className="fa-solid fa-chevron-down"></i>
          </>
        )}
      </div>
      {open ? images.map((url, i) => <img key={i} src={url} alt="image" />) : null}
    </div>
  );
}

type ViewerState = 'idle' | 'past_loading' | 'refreshing' | 'loading';

function PromptViewer() {
  const session = useApp(s => s.session);
  const [prompts, setPrompts] = useState<PromptItem[]>([]);
  const [state, setState] = useState<ViewerState>('idle');
  const stateRef = useRef(state);
  stateRef.current = state;
  const [query, setQuery] = useState<RegExp | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [roles, setRoles] = useState<string[]>(['system', 'user', 'assistant', 'tool']);
  const [matchedOnly, setMatchedOnly] = useLocalStorage('TH-PromptViewer:matched_only', false);
  const [expandByDefault, setExpandByDefault] = useLocalStorage('TH-PromptViewer:should_expand_by_default', false);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [toolsOpen, setToolsOpen] = useState<Record<number, boolean>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = useState(0);
  const expandRef = useRef(expandByDefault);
  expandRef.current = expandByDefault;

  const collect = (messages: any[]) => {
    const items = toPromptItems(messages);
    setPrompts(items);
    setExpanded(Object.fromEntries(items.map(p => [p.id, expandRef.current])));
    setToolsOpen(Object.fromEntries(items.map(p => [p.id, expandRef.current])));
    setState('idle');
  };

  const [model, setModel] = useState<string | undefined>(st.session?.config.model);
  const refresh = async () => {
    if (stateRef.current === 'refreshing') return;
    setState('refreshing');
    try {
      const s = st.session;
      if (s) {
        const snap = await s.preview();
        // the listeners of CHAT_COMPLETION_SETTINGS_READY (提示词模板 etc.) see it as a generation, as in TH
        const ready = await s.prepareRequest(snap.messages, 'normal');
        setModel(s.config.model);
        collect(ready.messages);
      } else {
        // no chat open: ST builds the prompt for its neutral "Assistant" temporary chat
        const ready = await previewWithoutChat();
        setModel(ready.model);
        collect(ready.messages);
      }
    } catch (err) {
      notify('error', (err as Error).message, t('Prompt viewer'));
      setState('idle');
    }
  };

  useEffect(() => {
    const onStarted = (_type: unknown, _opts: unknown, dryRun: boolean) => {
      if (!dryRun && stateRef.current === 'idle') setState('loading');
    };
    const onReady = (data: { messages?: any[] }) => {
      if (stateRef.current === 'refreshing' || !Array.isArray(data?.messages)) return;
      // let the other listeners rewrite the prompt first
      const messages = data.messages;
      setTimeout(() => collect(cloneDeep(messages)));
    };
    const onEnded = () => {
      if (stateRef.current === 'loading' || stateRef.current === 'past_loading') {
        if (stateRef.current === 'past_loading' && !prompts.length) void refresh();
        else setState('idle');
      }
    };
    eventSource.on(event_types.GENERATION_STARTED, onStarted);
    eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, onReady);
    eventSource.on(event_types.GENERATION_ENDED, onEnded);
    eventSource.on(event_types.GENERATION_STOPPED, onEnded);
    return () => {
      eventSource.off(event_types.GENERATION_STARTED, onStarted);
      eventSource.off(event_types.CHAT_COMPLETION_SETTINGS_READY, onReady);
      eventSource.off(event_types.GENERATION_ENDED, onEnded);
      eventSource.off(event_types.GENERATION_STOPPED, onEnded);
    };
  }, [prompts.length]);

  useEffect(() => {
    if (st.session?.generating) setState('past_loading');
    else void refresh();
  }, [session]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => setListHeight(entries[0]?.contentRect.height ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, [state]);

  const filtered = prompts.filter(p => roles.includes(p.role) && (query === null || query.test(p.content)));
  const toggleAll = (open: boolean) => {
    setExpanded(Object.fromEntries(prompts.map(p => [p.id, open])));
    setToolsOpen(Object.fromEntries(prompts.map(p => [p.id, open])));
    setExpandByDefault(open);
  };
  const hint = { past_loading: t('Waiting for the current generation request to finish... (or force it with the refresh button)'), refreshing: t('Sending a fake generation request to get the latest prompt...'), loading: t('Getting the prompt of the generation request...'), idle: '' }[state];
  const copy = (text: string, message: string) => void copyText(text).then(() => notify('success', message));

  return (
    <div className="th-prompt-viewer">
      <div className="th-pv-head">
        <div className="th-pv-summary">
          <div className="flex-container flexFlowColumn flexNoGap">
            <div className="th-pv-total">{t`Total tokens: ${filtered.reduce((n, p) => n + p.token, 0)}`}</div>
            <div className="th-pv-count">
              {t`${filtered.length}/${prompts.length} messages`}
            </div>
          </div>
          <div className="th-pv-actions">
            <div className="fa-solid fa-expand" title={t('Expand all')} onClick={() => toggleAll(true)} />
            <div className="fa-solid fa-compress" title={t('Collapse all')} onClick={() => toggleAll(false)} />
            <div
              className="fa-solid fa-copy"
              title={t('Copy all')}
              onClick={() =>
                copy(
                  prompts
                    .map(p => p.content)
                    .filter(Boolean)
                    .join('\n\n'),
                  t('Copied the whole prompt to the clipboard'),
                )
              }
            />
            <div className={`fa-solid fa-rotate-right${state === 'refreshing' ? ' fa-spin' : ''}`} title={t('Refresh')} onClick={() => void refresh()} />
          </div>
        </div>
        <div className="th-tool-filter">
          <div className="flex-container flexnowrap alignItemsCenter">
            <div className="th-filter-icon" onClick={() => setFilterOpen(!filterOpen)}>
              <i className="fa-solid fa-filter"></i>
            </div>
            <SearchBar placeholder={t('Search message content...')} onChange={setQuery} />
            <label className="th-matched-only">
              <input type="checkbox" checked={matchedOnly} onChange={e => setMatchedOnly(e.target.checked)} />
              {t('Matches only')}
            </label>
          </div>
          {filterOpen ? (
            <div className="th-filter-row">
              {(['system', 'user', 'assistant', 'tool'] as const).map(r => (
                <label key={r}>
                  <input type="checkbox" checked={roles.includes(r)} onChange={e => setRoles(e.target.checked ? [...roles, r] : roles.filter(x => x !== r))} />
                  {ROLE_ICONS[r]} {r}
                </label>
              ))}
            </div>
          ) : null}
        </div>
        <div className="th-pv-meta">
          <span>{t`Model: ${model ?? '—'}`}</span>
          <span>{t`Preset: ${st.presetName}`}</span>
        </div>
      </div>
      {state !== 'idle' ? (
        <div className="th-pv-hint">
          <div className="th-spinner"></div>
          <span>{hint}</span>
        </div>
      ) : (
        <div className="th-pv-list" ref={listRef}>
          {filtered.map(p => (
            <div key={p.id} className="th-pv-item">
              <div className="th-pv-item-head" onClick={() => setExpanded({ ...expanded, [p.id]: !expanded[p.id] })}>
                <span>
                  Role: <span>{ROLE_ICONS[p.role] ?? ''} {p.role}</span>
                  {p.role === 'tool' && p.tool_call_id ? (
                    <>
                      {' '}
                      | Tool Call ID: <code className="th-code">{p.tool_call_id}</code>
                    </>
                  ) : null}{' '}
                  | Tokens: <span>{p.token}</span>
                </span>
                <div className="th-pv-item-actions">
                  <div
                    className="fa-solid fa-copy"
                    title={t('Copy')}
                    onClick={e => {
                      e.stopPropagation();
                      copy(p.content, t('Copied the prompt to the clipboard'));
                    }}
                  />
                  <div className={`fa-solid ${expanded[p.id] ? 'fa-circle-chevron-up' : 'fa-circle-chevron-down'}`}></div>
                </div>
              </div>
              {expanded[p.id] ? (
                <>
                  <div className="th-divider" />
                  <div className="th-pv-content" style={{ maxHeight: listHeight > 0 ? listHeight * 0.7 : '40vh' }} tabIndex={0} role="region" aria-label={t`${p.role} prompt content`}>
                    <PromptContent content={p.content} query={query} matchedOnly={matchedOnly} />
                    {p.images.length ? <ImageGallery images={p.images} /> : null}
                    {p.tool_calls ? (
                      <div className="th-tool-calls">
                        <details open={!!toolsOpen[p.id]} onToggle={e => setToolsOpen({ ...toolsOpen, [p.id]: (e.target as HTMLDetailsElement).open })}>
                          <summary>
                            <span className="fa-solid fa-wrench"></span> {t`Tool calls (${p.tool_calls.length})`}
                          </summary>
                          {p.tool_calls.map((tool: any, i: number) => (
                            <div key={tool.id ?? i} className="th-tool-call">
                              <div>
                                <span className="fa-solid fa-code"></span> <strong>{tool.function?.name ?? tool.name}</strong> | ID: <code className="th-code">{tool.id}</code>
                              </div>
                              <pre>{typeof tool.function?.arguments === 'string' ? tool.function.arguments : JSON.stringify(tool.function?.arguments ?? tool.arguments, null, 2)}</pre>
                            </div>
                          ))}
                        </details>
                      </div>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          ))}
          {!filtered.length ? <div className="th-empty">{t('No prompt')}</div> : null}
        </div>
      )}
    </div>
  );
}

// ---- JSON editor (component/JsonEditor.vue, vanilla-jsoneditor) ------------------------------------------------------

const ANIMATION_TIME = 1000;

/** Paths added / updated / deleted between two plain objects, as JSON-encoded path arrays. */
function diffPaths(a: any, b: any, path: string[] = [], out = { added: new Set<string>(), updated: new Set<string>(), deleted: new Set<string>() }) {
  const ao = isPlainObject(a) || Array.isArray(a);
  const bo = isPlainObject(b) || Array.isArray(b);
  if (!ao || !bo) {
    if (!isEqual(a, b)) out.updated.add(JSON.stringify(path));
    return out;
  }
  for (const k of Object.keys(a)) if (!(k in b)) out.deleted.add(JSON.stringify([...path, k]));
  for (const k of Object.keys(b)) {
    if (!(k in a)) out.added.add(JSON.stringify([...path, k]));
    else diffPaths(a[k], b[k], [...path, k], out);
  }
  return out;
}

/** Zod issues as the editor's validation errors, shown on the paths they are about. */
function validateWith(schema: VariableSchema | undefined, json: unknown): ValidationError[] {
  if (!schema) return [];
  const result = schema.safeParse(json);
  if (result.success) return [];
  return (result.error?.issues ?? []).map(issue => ({ path: issue.path.map(String), message: issue.message, severity: ValidationSeverity.error }));
}

/** vanilla-jsoneditor bound to a plain object; external changes flash like TH's. With `schema` the content is validated against it. */
function JsonEditor({ value, onChange, schema }: { value: Record<string, any>; onChange: (v: Record<string, any>) => void; schema?: VariableSchema }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<JsonEditorInstance | null>(null);
  const shown = useRef(value);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const schemaRef = useRef(schema);
  schemaRef.current = schema;
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    document.documentElement.style.setProperty('--jse-custom-anim-duration', `${ANIMATION_TIME}ms`);
    let mode: Mode = Mode.tree;
    const emit = (json: unknown) => {
      if (isPlainObject(json)) {
        shown.current = json as Record<string, any>;
        changeRef.current(cloneDeep(json as Record<string, any>));
      }
    };
    const emitTextDebounced = debounce((text: string) => {
      try {
        emit(JSON.parse(text));
      } catch {
        /* the editor shows the parse error */
      }
    }, 300);
    const editor = createJSONEditor({
      target: hostRef.current!,
      props: {
        content: { json: cloneDeep(value) },
        mode,
        validator: (json: unknown) => validateWith(schemaRef.current, json),
        onChangeMode: (m: Mode) => (mode = m),
        onChange: (updated: any, _previous: unknown, { contentErrors }: { contentErrors: unknown }) => {
          if (updated.json !== undefined) emit(updated.json);
          else if (typeof updated.text === 'string' && !contentErrors) {
            if (mode === Mode.text) emitTextDebounced(updated.text);
            else emitTextDebounced.flush?.();
          }
        },
      },
    });
    editorRef.current = editor;
    return () => {
      emitTextDebounced.cancel();
      editorRef.current = null;
      void editor.destroy();
    };
  }, []);

  // a schema registered (or dropped) after the editor opened: validate the content again
  useEffect(() => {
    editorRef.current?.updateProps({ validator: json => validateWith(schema, json) });
  }, [schema]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || isEqual(shown.current, value)) return;
    const prev = shown.current;
    const next = cloneDeep(value);
    shown.current = next;
    const diff = diffPaths(prev, next);
    const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
    queue.current = queue.current.then(async () => {
      if (editorRef.current !== editor) return;
      if (diff.deleted.size) {
        editor.updateProps({ onClassName: p => (diff.deleted.has(JSON.stringify(p)) ? 'jse-custom-deleted' : undefined) });
        await wait(ANIMATION_TIME);
      }
      if (editorRef.current !== editor) return;
      editor.updateProps({
        content: { json: next },
        onClassName: p => {
          const k = JSON.stringify(p);
          return diff.updated.has(k) ? 'jse-custom-updated' : diff.added.has(k) ? 'jse-custom-added' : undefined;
        },
      });
      await wait(ANIMATION_TIME);
      if (editorRef.current === editor) editor.updateProps({ onClassName: () => undefined });
    });
  }, [value]);

  return <div className="th-json-editor" ref={hostRef} />;
}

/** One variable scope in the editor, re-read every 2 s (TH does the same for scripts writing directly). */
function VariableScope({ option, refreshKey }: { option: VariableOption; refreshKey?: unknown }) {
  const read = () => {
    try {
      return getVariables(option);
    } catch {
      return {};
    }
  };
  const [vars, setVars] = useState<Record<string, any>>(read);
  // scripts register schemas whenever they start, so it is looked up again with the variables
  const [schema, setSchema] = useState(() => variableSchema(option.type));
  const varsRef = useRef(vars);
  varsRef.current = vars;
  const key = JSON.stringify(option);
  useEffect(() => {
    const sync = () => {
      const next = read();
      if (!isEqual(varsRef.current, next)) setVars(next);
      setSchema(() => variableSchema(option.type));
    };
    sync();
    const timer = setInterval(sync, 2000);
    return () => clearInterval(timer);
  }, [key, refreshKey]);
  return (
    <JsonEditor
      value={vars}
      schema={schema}
      onChange={v => {
        varsRef.current = v;
        setVars(v);
        try {
          replaceVariables(cloneDeep(v), option);
        } catch (err) {
          notify('error', (err as Error).message, t('Could not save variables'));
        }
      }}
    />
  );
}

// ---- variable manager (VariableManager.vue) ----------------------------------------------------------------------

function MessageItem({ messageId, collapsed, onToggle }: { messageId: number; collapsed: boolean; onToggle: () => void }) {
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    const on = (id: unknown) => Number(id) === messageId && setRefreshKey(k => k + 1);
    const events = [event_types.MESSAGE_UPDATED, event_types.MESSAGE_SWIPED, event_types.CHARACTER_MESSAGE_RENDERED, event_types.USER_MESSAGE_RENDERED];
    for (const e of events) eventSource.on(e, on);
    return () => {
      for (const e of events) eventSource.off(e, on);
    };
  }, [messageId]);
  return (
    <div className="th-message-item">
      <button className="th-message-head" onClick={onToggle}>
        <span>{t`Message #${messageId}`}</span>
        <div className="flex-container alignItemsCenter">
          <i
            className="fa-solid fa-rotate th-small"
            title={t`Re-render message #${messageId}`}
            onClick={e => {
              e.stopPropagation();
              void refreshOneMessage(messageId).then(() => notify('success', t`Re-rendered message #${messageId}`));
            }}
          ></i>
          <i className={`fa-solid ${collapsed ? 'fa-chevron-down' : 'fa-chevron-up'}`}></i>
        </div>
      </button>
      {!collapsed ? <VariableScope option={{ type: 'message', message_id: messageId }} refreshKey={refreshKey} /> : null}
    </div>
  );
}

function MessageVariables() {
  useVersion();
  const length = chat().length;
  const [syncBottom, setSyncBottom] = useState(true);
  const [range, setRange] = useState(() => ({ from: Math.max(0, length - 3), to: Math.max(0, length - 1) }));
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const textColor = useMemo(quoteTextColor, []);
  useEffect(() => {
    if (syncBottom) setRange(r => ({ from: Math.max(0, length - 1 - Math.abs(r.to - r.from)), to: Math.max(0, length - 1) }));
  }, [syncBottom, length]);
  const lo = Math.max(0, Math.min(range.from, range.to));
  const hi = Math.min(length - 1, Math.max(range.from, range.to));
  const ids: number[] = [];
  for (let i = lo; i <= hi; i++) ids.push(i);
  if (syncBottom) ids.reverse();
  return (
    <div className="th-message-vars">
      <div className="th-floor-bar">
        <div className="th-floor-left">
          <button className="th-floor-sync" style={{ color: textColor }} onClick={() => setSyncBottom(!syncBottom)}>
            <i className={`fa-solid ${syncBottom ? 'fa-arrow-up-short-wide' : 'fa-arrow-down-short-wide'}`}></i>
            <span>{syncBottom ? t('Follow latest') : t('In order')}</span>
          </button>
          <div className="th-floor-range">
            <input className="th-floor-input" type="number" min={0} max={length - 1} value={range.from} onChange={e => setRange({ ...range, from: Number(e.target.value) })} />
            <span>~</span>
            <input className="th-floor-input" type="number" min={0} max={length - 1} value={range.to} disabled={syncBottom} onChange={e => setRange({ ...range, to: Number(e.target.value) })} />
          </div>
        </div>
        <div>{t`Latest message: #${length - 1}`}</div>
      </div>
      <div className="th-message-list">
        {length
          ? ids.map(id => (
              <MessageItem
                key={id}
                messageId={id}
                collapsed={collapsed.has(id)}
                onToggle={() => {
                  const next = new Set(collapsed);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  setCollapsed(next);
                }}
              />
            ))
          : null}
      </div>
    </div>
  );
}

function VariableManager() {
  useVersion();
  const session = useApp(s => s.session);
  const tabs: Array<{ key: string; name: string }> = [
    { key: 'global', name: t('Global') },
    { key: 'preset', name: t('Preset') },
    ...(session && st.character ? [{ key: 'character', name: t('Character') }] : []),
    { key: 'chat', name: t('Chat') },
    { key: 'message', name: t('Messages') },
  ];
  const [stored, setTab] = useLocalStorage('TH-VariableManager:active_tab', 'global');
  const tab = tabs.some(x => x.key === stored) ? stored : 'global';
  const noChat = (tab === 'chat' || tab === 'message') && !session;
  return (
    <div className="th-variable-manager">
      <div className="th-vm-tabs">
        {tabs.map(x => (
          <div key={x.key} className={`th-vm-tab${tab === x.key ? ' active' : ''}`} onClick={() => setTab(x.key)}>
            <div className="th-vm-tab-text">{x.name}</div>
          </div>
        ))}
      </div>
      <div className="th-vm-content">
        {noChat ? (
          <div className="th-empty">{t('Open a chat first')}</div>
        ) : tab === 'message' ? (
          <MessageVariables />
        ) : (
          <VariableScope key={`${tab}:${tab === 'preset' ? st.presetName : tab === 'character' ? st.character?.avatar : ''}`} option={{ type: tab as 'global' | 'preset' | 'character' | 'chat' }} />
        )}
      </div>
    </div>
  );
}

// ---- logger (Logger.vue) -------------------------------------------------------------------------------------------

/** "TH-script--name--id" → "Script | name", "TH-message--3--0" → "Message | message #3, frame #0" */
function iframeLabel(id: string): string {
  const match = id.match(/TH-(script|message)--(.*)--(.*)/);
  if (!match) return id;
  return match[1] === 'script' ? t`Script | ${match[2]}` : t`Message | message #${match[2]}, frame #${match[3]}`;
}

function Logger() {
  useSyncExternalStore(iframeLogs.subscribe, iframeLogs.version);
  const [selected, setSelected] = useState('all_iframes');
  const [query, setQuery] = useState<RegExp | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [levels, setLevels] = useState<Record<LogLevel, boolean>>({ debug: false, info: true, warn: true, error: true });
  const listRef = useRef<HTMLDivElement>(null);
  const all = selected === 'all_iframes';
  const logs = iframeLogs.get(all ? undefined : selected).filter(l => levels[l.level] && (query === null || query.test(l.message)));
  useEffect(() => {
    const el = listRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  });
  return (
    <div className="th-logger">
      <select className="text_pole" value={selected} onChange={e => setSelected(e.target.value)}>
        <option value="all_iframes">{t('All logs')}</option>
        {iframeLogs
          .ids()
          .sort()
          .map(id => (
            <option key={id} value={id}>
              {iframeLabel(id)}
            </option>
          ))}
      </select>
      <div className="th-tool-filter">
        <div className="flex-container flexnowrap alignItemsCenter">
          <div className="th-filter-icon" title={t('Filter')} onClick={() => setFilterOpen(!filterOpen)}>
            <i className="fa-solid fa-filter"></i>
          </div>
          <SearchBar placeholder={t('Search logs...')} onChange={setQuery} />
          <div className="th-filter-icon th-plain" title={t('Clear logs')} onClick={() => iframeLogs.clear(all ? undefined : selected)}>
            <i className="fa-solid fa-brush"></i>
          </div>
        </div>
        {filterOpen ? (
          <div className="th-filter-row">
            {(
              [
                ['debug', t('Debug')],
                ['info', t('Info')],
                ['warn', t('Warning')],
                ['error', t('Error')],
              ] as Array<[LogLevel, string]>
            ).map(([k, label]) => (
              <label key={k}>
                <input type="checkbox" checked={levels[k]} onChange={e => setLevels({ ...levels, [k]: e.target.checked })} />
                {label}
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <div className="th-log-list" ref={listRef}>
        {logs.map((l, i) => (
          <div key={i} className="th-log-item">
            <div className={l.level === 'warn' ? 'th-log-warn' : l.level === 'error' ? 'th-log-error' : 'th-log-normal'}>
              {all ? `[${iframeLabel(l.iframe)}]:` : ''}
              <Highlight text={l.message} query={query} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
