/**
 * Context occupancy, laid out like Claude Code's context usage: the model, the next prompt against
 * the context window, one bar, and a table of categories down to the free space. Also the status bar
 * above the input (occupancy and the expected prompt cache hit).
 */
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVersion } from './kit';
import { useApp } from '../store';
import { cmSettings, compressionStatus, live, refreshPreview, type CachePrediction, type ContextPreview } from '../st/context-manager';
import { fmtClock, fmtPct, fmtTokens, slotFill, useColorMode, useContextManager, useNow, type SlotColor } from './context-kit';

export type CacheState = 'none' | 'first' | 'expired' | 'warm';

/** What the prediction means right now (it ages: a warm cache expires). */
export function cacheState(c: CachePrediction | null | undefined, now: number): { state: CacheState; hit: number; ratio: number } {
  if (!c || c.available === false) return { state: 'none', hit: 0, ratio: 0 };
  if (!c.lastAt) return { state: 'first', hit: 0, ratio: 0 };
  if (now > c.expiresAt) return { state: 'expired', hit: 0, ratio: 0 };
  return { state: 'warm', hit: c.hitTokens, ratio: c.totalTokens ? c.hitTokens / c.totalTokens : 0 };
}

interface OccRow { id: string; label: string; tokens: number; color: SlotColor | null }

/** Fixed category colors (the persona joins the character card, so eight slots cover the prompt). */
const CATEGORIES: Array<{ id: string; label: string; slot: number; from: string[] }> = [
  { id: 'system', label: '系统与预设', slot: 1, from: ['system'] },
  { id: 'character', label: '角色设定', slot: 2, from: ['character', 'persona'] },
  { id: 'lore', label: '世界书', slot: 3, from: ['lore'] },
  { id: 'examples', label: '示例对话', slot: 4, from: ['examples'] },
  { id: 'injection', label: '注入与注释', slot: 5, from: ['injection'] },
  { id: 'summary', label: '压缩摘要', slot: 6, from: ['summary'] },
  { id: 'history', label: '聊天记录', slot: 7, from: ['history'] },
  { id: 'tools', label: '工具', slot: 8, from: ['tools'] },
];

function rows(p: ContextPreview): OccRow[] {
  const out: OccRow[] = CATEGORIES.map(cat => ({
    id: cat.id, label: cat.label, color: cat.slot,
    tokens: p.categories.filter(x => cat.from.includes(x.id)).reduce((n, x) => n + x.tokens, 0),
  })).filter(r => r.tokens > 0);
  out.push({ id: 'reserved', label: '预留回复', tokens: p.maxTokens, color: 'reserved' });
  const used = out.reduce((n, r) => n + r.tokens, 0);
  out.push({ id: 'free', label: '剩余空间', tokens: Math.max(0, p.maxContext - used), color: null });
  return out;
}

const share = (tokens: number, total: number) => {
  const r = total ? tokens / total : 0;
  return r > 0 && r < 0.001 ? '<0.1%' : fmtPct(r, 1);
};

export function OccupancyView() {
  useContextManager();
  useVersion();
  const session = useApp(x => x.session);
  const [hover, setHover] = useState<string | null>(null);
  useEffect(() => { void refreshPreview(); }, [session]);
  if (!session) return <div className="mt-empty">打开一个聊天后显示上下文占用</div>;
  const p = live.preview?.chat === session.file ? live.preview : null;
  const list = p ? rows(p) : [];
  return (
    <div className="mt-ctx-view mt-ctx-occ">
      {p ? (
        <>
          <div className="mt-ctx-occ-head">
            <div className="mt-ctx-occ-model">{session.config.request.model || session.config.model || '—'}</div>
            <div>{fmtTokens(p.tokens)} / {fmtTokens(p.maxContext)} tokens（{fmtPct(p.tokens / Math.max(1, p.maxContext))}）</div>
          </div>
          <div className="mt-ctx-occ-bar" role="img" aria-label={list.map(r => `${r.label} ${fmtTokens(r.tokens)}`).join('，')}>
            {/* free space is part of the bar (empty track), so every segment is its share of the window */}
            {list.filter(r => r.tokens > 0).map(r => (
              <div key={r.id} className={`${r.color === 'reserved' ? 'mt-ctx-hatch' : ''} ${hover && hover !== r.id ? 'mt-ctx-dim' : ''}`} style={{ flexGrow: r.tokens, background: r.color === null ? 'transparent' : slotFill(r.color) }} title={`${r.label}：${fmtTokens(r.tokens)}`} />
            ))}
          </div>
          <table className="mt-ctx-occ-table">
            <thead><tr><th>类别</th><th className="mt-ctx-num">Tokens</th><th className="mt-ctx-num">占比</th></tr></thead>
            <tbody>
              {list.map(r => (
                <tr key={r.id} onMouseEnter={() => setHover(r.id)} onMouseLeave={() => setHover(null)}>
                  <td>{r.color !== null ? <i className={`mt-ctx-swatch ${r.color === 'reserved' ? 'mt-ctx-hatch' : ''}`} style={{ background: slotFill(r.color) }} /> : <i className="mt-ctx-swatch mt-ctx-swatch-none" />}{r.label}</td>
                  <td className="mt-ctx-num">{fmtTokens(r.tokens)}</td>
                  <td className="mt-ctx-num">{share(r.tokens, p.maxContext)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : <div className="mt-empty"><i className="fa-solid fa-spinner fa-spin"></i>正在计算…</div>}

    </div>
  );
}

// ---- status beside the input ---------------------------------------------------------------------------

/** Context use is shown once the next prompt fills this much of the budget. */
const SHOW_OCCUPANCY_AT = 0.5;

/** A small ring filled to `ratio`, like Claude Code's context indicator. */
function Ring({ ratio, level }: { ratio: number; level: 'accent' | 'warning' | 'critical' }) {
  const r = 6, c = 2 * Math.PI * r;
  return (
    <svg className={`mt-ctx-ring mt-ctx-ring-${level}`} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} className="mt-ctx-ring-track" />
      <circle cx="8" cy="8" r={r} className="mt-ctx-ring-fill" strokeDasharray={`${Math.min(1, ratio) * c} ${c}`} transform="rotate(-90 8 8)" />
    </svg>
  );
}

/** Outline clock, like Claude Code's cache indicator. */
function Clock() {
  return (
    <svg className="mt-ctx-hud-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 7v5l3.5 2" />
    </svg>
  );
}

const fmtLeft = (seconds: number) => (seconds >= 3600 ? `${Math.floor(seconds / 3600)}h${Math.floor((seconds % 3600) / 60)}m` : seconds >= 60 ? `${Math.floor(seconds / 60)}m` : `${Math.max(0, Math.floor(seconds))}s`);

export function Hud({ onOpen }: { onOpen: () => void }) {
  const revision = useContextManager();
  const version = useVersion();
  const now = useNow(1000);
  const mode = useColorMode();
  const session = useApp(x => x.session);
  const generating = useApp(x => x.generating);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const s = cmSettings();
  useEffect(() => {
    const left = document.getElementById('leftSendForm');
    if (!left) return;
    let el = document.getElementById('mt-context-hud');
    if (!el) {
      el = document.createElement('span');
      el.id = 'mt-context-hud';
      left.append(el);
    }
    setHost(el);
  }, []);
  // not on every tick of the countdown
  const status = useMemo(() => compressionStatus(session), [revision, version, session]);
  if (!host || !s.occupancy.hud || !session) return null;
  const p = live.preview?.chat === session.file ? live.preview : null;
  const budget = p ? Math.max(1, p.maxContext - p.maxTokens) : 0;
  const ratio = p ? p.tokens / budget : 0;
  const cache = cacheState(p?.cache, now);
  const prepareAt = Math.min(1, status?.active && status.auto && status.prepare && status.prepare.unit !== 'rounds' && status.prepare.target > 0 ? status.prepare.target / budget : 0.8);
  const truncated = p ? p.totalHistory - p.includedHistory : 0;
  const left = p?.cache ? (p.cache.expiresAt - now) / 1000 : 0;
  const job = live.job?.chat === session.file;
  const showOccupancy = p && (ratio >= SHOW_OCCUPANCY_AT || truncated > 0);
  const showCache = p?.cache && !generating;
  if (!showOccupancy && !showCache && !job) return null;
  return createPortal(
    <span className="mt-ctx-root mt-ctx-hud" data-mode={mode} role="button" tabIndex={0} title="上下文占用" onClick={onOpen} onKeyDown={e => e.key === 'Enter' && onOpen()}>
      {showOccupancy ? (
        <span className={`mt-ctx-hud-item ${truncated > 0 ? 'mt-warn' : ''}`} title={`上下文 ${fmtTokens(p.tokens)} / ${fmtTokens(budget)}（${fmtPct(ratio)}）${truncated > 0 ? `，${truncated} 条历史消息因超出预算没有发送` : ''}${status?.active && status.cov.summary ? `，${status.cov.summary.messages} 条消息已由摘要代替` : ''}`}>
          <Ring ratio={ratio} level={ratio >= prepareAt ? 'critical' : ratio >= prepareAt * 0.85 ? 'warning' : 'accent'} />
          {fmtPct(ratio)}
        </span>
      ) : null}
      {showCache ? (
        <span className={`mt-ctx-hud-item ${cache.state === 'warm' ? '' : 'mt-ctx-hud-cold'}`} title={cache.state === 'warm' ? `预计缓存命中 ${fmtPct(cache.ratio)}（约 ${fmtTokens(cache.hit)} tokens），缓存剩余 ${fmtClock(left)}${p.cache!.renewals ? `，已续期 ${p.cache!.renewals} 次` : ''}` : cache.state === 'expired' ? '缓存已过期' : '首次请求，将写入缓存'}>
          <Clock />
          {cache.state === 'warm' ? fmtLeft(left) : null}
        </span>
      ) : null}
      {job ? <span className="mt-ctx-hud-item" title={`正在用聊天模型生成摘要 ${fmtClock((now - live.job!.startedAt) / 1000)}`}><i className="fa-solid fa-spinner fa-spin"></i></span> : null}
    </span>,
    host,
  );
}
