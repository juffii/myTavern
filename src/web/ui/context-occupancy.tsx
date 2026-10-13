/**
 * Context occupancy, laid out like Claude Code's context usage: the model, the next prompt against
 * the context window, one bar, and a table of categories down to the free space. Also the status bar
 * above the input (occupancy and the expected prompt cache hit).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVersion } from './kit';
import { useApp } from '../store';
import { cmSettings, compressionStatus, currentPredictionKey, live, refreshPreview, type CachePrediction, type ContextPreview } from '../st/context-manager';
import { fmtClock, fmtPct, fmtTokens, slotFill, useColorMode, useContextManager, useNow, type SlotColor } from './context-kit';
import { t } from '../i18n';

/** none: the connection does not cache; first: nothing sent yet (no clock for either); api, context, expired: why the cache will not be read. */
export type CacheState = 'none' | 'first' | 'api' | 'context' | 'expired' | 'warm';

/** What the prediction means right now (it ages: a warm cache expires); `reason` is the tooltip of a red clock. */
export function cacheState(c: CachePrediction | null | undefined, now: number): { state: CacheState; hit: number; ratio: number; reason: string } {
  const cold = (state: CacheState, reason: string) => ({ state, hit: 0, ratio: 0, reason });
  if (!c || c.available === false) return cold('none', '');
  if (!c.lastAt) return c.previousApi ? cold('api', t`The API changed (last: ${c.previousApi}); caches aren't shared`) : cold('first', '');
  if (now > c.expiresAt) return cold('expired', t`The cache expired (idle ${fmtLeft((now - c.lastAt) / 1000)})`);
  const ratio = c.totalTokens ? c.hitTokens / c.totalTokens : 0;
  // red only when a good part of what the last request cached is lost: each turn changes a small tail (turn-scoped lore)
  if (c.kind !== 'identical' && c.kind !== 'appended' && c.hitTokens < c.cachedBefore * 0.8) {
    const where = c.kind === 'tools' ? t('the tool list differs') : c.label ? t`differs from "${c.label}" on` : t`differs from message ${c.divergeAt + 1} on`;
    return { ...cold('context', t`The context changed (${where}); expected hit ${fmtPct(ratio)}`), hit: c.hitTokens, ratio };
  }
  return { state: 'warm', hit: c.hitTokens, ratio, reason: '' };
}

interface OccRow { id: string; label: string; tokens: number; color: SlotColor | null }

/** Fixed category colors (the persona joins the character card, so eight slots cover the prompt). */
const CATEGORIES: Array<{ id: string; label: string; slot: number; from: string[] }> = [
  { id: 'system', label: 'System and preset', slot: 1, from: ['system'] },
  { id: 'character', label: 'Character', slot: 2, from: ['character', 'persona'] },
  { id: 'lore', label: 'Lorebook', slot: 3, from: ['lore'] },
  { id: 'examples', label: 'Example dialogue', slot: 4, from: ['examples'] },
  { id: 'injection', label: 'Injections and notes', slot: 5, from: ['injection'] },
  { id: 'summary', label: 'Compression summary', slot: 6, from: ['summary'] },
  { id: 'history', label: 'Chat History', slot: 7, from: ['history'] },
  { id: 'tools', label: 'Tools', slot: 8, from: ['tools'] },
];

function rows(p: ContextPreview): OccRow[] {
  const out: OccRow[] = CATEGORIES.map(cat => ({
    id: cat.id, label: t(cat.label), color: cat.slot,
    tokens: p.categories.filter(x => cat.from.includes(x.id)).reduce((n, x) => n + x.tokens, 0),
  })).filter(r => r.tokens > 0);
  out.push({ id: 'reserved', label: t('Reserved for the reply'), tokens: p.maxTokens, color: 'reserved' });
  const used = out.reduce((n, r) => n + r.tokens, 0);
  out.push({ id: 'free', label: t('Free space'), tokens: Math.max(0, p.maxContext - used), color: null });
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
  if (!session) return <div className="mt-empty">{t('Open a chat to see its context usage')}</div>;
  const p = live.preview?.chat === session.file ? live.preview : null;
  const list = p ? rows(p) : [];
  return (
    <div className="mt-ctx-view mt-ctx-occ">
      {p ? (
        <>
          <div className="mt-ctx-occ-head">
            <div className="mt-ctx-occ-model">{session.config.request.model || session.config.model || '—'}</div>
            <div>{fmtTokens(p.tokens)} / {fmtTokens(p.maxContext)} tokens ({fmtPct(p.tokens / Math.max(1, p.maxContext))})</div>
          </div>
          <div className="mt-ctx-occ-bar" role="img" aria-label={list.map(r => `${r.label} ${fmtTokens(r.tokens)}`).join(t(', '))}>
            {/* free space is part of the bar (empty track), so every segment is its share of the window */}
            {list.filter(r => r.tokens > 0).map(r => (
              <div key={r.id} className={`${r.color === 'reserved' ? 'mt-ctx-hatch' : ''} ${hover && hover !== r.id ? 'mt-ctx-dim' : ''}`} style={{ flexGrow: r.tokens, background: r.color === null ? 'transparent' : slotFill(r.color) }} title={t`${r.label}: ${fmtTokens(r.tokens)}`} />
            ))}
          </div>
          <table className="mt-ctx-occ-table">
            <thead><tr><th>{t('Category')}</th><th className="mt-ctx-num">Tokens</th><th className="mt-ctx-num">{t('Share')}</th></tr></thead>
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
      ) : <div className="mt-empty"><i className="fa-solid fa-spinner fa-spin"></i>{t('Calculating…')}</div>}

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
  // another connection, model or preset has its own cache: predict again (messages changing already do)
  const cacheKey = session ? currentPredictionKey() : '';
  const seenKey = useRef(cacheKey);
  useEffect(() => {
    if (cacheKey === seenKey.current) return;
    seenKey.current = cacheKey;
    if (cacheKey) void refreshPreview();
  }, [cacheKey]);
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
  // nothing to watch before the chat's first request, or on a connection without a prompt cache
  const showCache = p?.cache && !generating && cache.state !== 'none' && cache.state !== 'first';
  if (!showOccupancy && !showCache && !job) return null;
  return createPortal(
    <span className="mt-ctx-root mt-ctx-hud" data-mode={mode} role="button" tabIndex={0} title={t('Context usage')} onClick={onOpen} onKeyDown={e => e.key === 'Enter' && onOpen()}>
      {showOccupancy ? (
        <span className={`mt-ctx-hud-item ${truncated > 0 ? 'mt-warn' : ''}`} title={`${t`Context ${fmtTokens(p.tokens)} / ${fmtTokens(budget)} (${fmtPct(ratio)})`}${truncated > 0 ? t`, ${t`${truncated} history messages were over budget and not sent`}` : ''}${status?.active && status.cov.summary ? t`, ${t`${status.cov.summary.messages} messages are replaced by the summary`}` : ''}`}>
          <Ring ratio={ratio} level={ratio >= prepareAt ? 'critical' : ratio >= prepareAt * 0.85 ? 'warning' : 'accent'} />
          {fmtPct(ratio)}
        </span>
      ) : null}
      {showCache ? (
        <span className={`mt-ctx-hud-item ${cache.state === 'warm' ? '' : 'mt-ctx-hud-cold'}`} title={cache.state !== 'warm' ? cache.reason
          : p.cache!.kind === 'first' ? t`Cache left: ${fmtClock(left)} (estimated from the last reply's time; this browser doesn't have the last request, so the hit can't be predicted)`
          : `${t`Expected cache hit ${fmtPct(cache.ratio)} (about ${fmtTokens(cache.hit)} tokens), cache left: ${fmtClock(left)}`}${p.cache!.renewals ? t`, ${t`renewed ${p.cache!.renewals} times`}` : ''}`}>
          <Clock />
          {cache.state === 'warm' ? fmtLeft(left) : null}
        </span>
      ) : null}
      {job ? <span className="mt-ctx-hud-item" title={t`The chat model is summarizing ${fmtClock((now - live.job!.startedAt) / 1000)}`}><i className="fa-solid fa-spinner fa-spin"></i></span> : null}
    </span>,
    host,
  );
}
