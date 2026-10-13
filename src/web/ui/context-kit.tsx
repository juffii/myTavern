/** Shared pieces of the context manager views: formatting, live subscriptions, inputs and charts. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useExternal } from './kit';
import { t } from '../i18n';
import { contextRevision, onContextManager } from '../st/context-manager';

/** Re-render on every context manager change. */
export function useContextManager(): number {
  return useExternal(onContextManager, contextRevision);
}

/** Current time, ticking every `ms` (countdowns). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** Light or dark chart steps, from the theme's body text (light text = dark theme). */
export function useColorMode(): 'light' | 'dark' {
  const [mode, setMode] = useState<'light' | 'dark'>(() => detectMode());
  useEffect(() => {
    const id = setInterval(() => setMode(detectMode()), 3000);
    return () => clearInterval(id);
  }, []);
  return mode;
}

function detectMode(): 'light' | 'dark' {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).color);
  if (!m) return 'dark';
  const [r, g, b] = m.slice(1).map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128 ? 'dark' : 'light';
}

// ---- formatting ------------------------------------------------------------------------------------

export function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
  return String(Math.round(n));
}

export const fmtInt = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : Math.round(n).toLocaleString());
export const fmtPct = (r: number | null | undefined, digits = 0) => (r === null || r === undefined || !Number.isFinite(r) ? '—' : `${(r * 100).toFixed(digits)}%`);

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
  return `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
}

export function fmtClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s >= 3600) return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtMoney(value: number | null | undefined, currency = '$'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const a = Math.abs(value);
  return `${currency}${value.toFixed(a === 0 ? 2 : a < 0.001 ? 6 : a < 0.01 ? 4 : a < 1 ? 3 : 2)}`;
}

/** Price per million tokens, trimmed like CC Switch shows it ($3, $0.30, $12.5). */
export function fmtPrice(value: number | undefined, currency = '$'): string {
  if (value === undefined) return '—';
  return `${currency}${value >= 1 ? +value.toFixed(3) : value.toFixed(value === 0 ? 0 : value < 0.01 ? 4 : 2)}`;
}

export function fmtTime(ms: number, seconds = false): string {
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
  return today ? time : `${t`${d.getMonth() + 1}/${d.getDate()}`} ${time}`;
}

// ---- inputs ----------------------------------------------------------------------------------------------

/** Number input that commits on blur / Enter. */
export function NumberInput({ value, onCommit, min, max, step = 1, className = '', title, disabled, placeholder }: { value: number; onCommit: (v: number) => void; min?: number; max?: number; step?: number; className?: string; title?: string; disabled?: boolean; placeholder?: string }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const commit = () => {
    let n = Number(v);
    if (!Number.isFinite(n) || v.trim() === '') { setV(String(value)); return; }
    if (min !== undefined) n = Math.max(min, n);
    if (max !== undefined) n = Math.min(max, n);
    if (n !== value) onCommit(n); else setV(String(value));
  };
  return <input className={`text_pole mt-num ${className}`} type="number" title={title} min={min} max={max} step={step} value={v} disabled={disabled} placeholder={placeholder}
    onChange={e => setV(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

const DURATION_UNITS = [
  { id: 's', label: 'seconds', seconds: 1 },
  { id: 'm', label: 'minutes', seconds: 60 },
  { id: 'h', label: 'hours', seconds: 3600 },
] as const;
type DurationUnit = (typeof DURATION_UNITS)[number];
/** The largest unit the value is a whole number of. */
const fitUnit = (seconds: number): DurationUnit => [...DURATION_UNITS].reverse().find(u => seconds % u.seconds === 0) ?? DURATION_UNITS[0];

/** A duration in seconds, entered as a number and a unit (picking another unit keeps the number). */
export function DurationInput({ value, onCommit, min, max, label }: { value: number; onCommit: (seconds: number) => void; min?: number; max?: number; label?: string }) {
  const [unit, setUnit] = useState<DurationUnit>(() => fitUnit(value));
  useEffect(() => { if (value % unit.seconds !== 0) setUnit(fitUnit(value)); }, [value, unit]);
  const commit = (n: number, u: DurationUnit) => {
    let v = Math.round(n * u.seconds);
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    if (v !== value) onCommit(v);
  };
  return (
    <span className="mt-ctx-duration">
      <NumberInput value={Math.round((value / unit.seconds) * 100) / 100} min={0} onCommit={n => commit(n, unit)} title={label} />
      <select className="text_pole" value={unit.id} aria-label={label ? t`${label} unit` : t('Unit')} onChange={e => {
        const next = DURATION_UNITS.find(u => u.id === e.target.value)!;
        setUnit(next);
        commit(value / unit.seconds, next);
      }}>
        {DURATION_UNITS.map(u => <option key={u.id} value={u.id}>{t(u.label)}</option>)}
      </select>
    </span>
  );
}

/** A labelled settings row: label + hint on the left, control on the right. */
export function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-ctx-row">
      <div className="mt-ctx-row-text">
        <span>{label}</span>
        {hint ? <small className="mt-hint">{hint}</small> : null}
      </div>
      <div className="mt-ctx-row-control">{children}</div>
    </div>
  );
}

/** Switch (checkbox styled as a track); `label` shows its state like CC Switch's “已开启 / 已关闭”. */
export function Switch({ checked, onChange, label, title, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; title?: string; disabled?: boolean }) {
  return (
    <label className={`mt-ctx-switch ${disabled ? 'disabled' : ''}`} title={title}>
      {label !== undefined ? <small className="mt-faint">{label}</small> : null}
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span className="mt-ctx-switch-track"><span /></span>
    </label>
  );
}

/** Settings laid out like Claude's: pages in a side navigation, the open page beside it. */
export function SettingsLayout<T extends string>({ label, pages, value, onChange, footer, children }: { label: string; pages: ReadonlyArray<{ id: T; label: string; icon: string }>; value: T; onChange: (p: T) => void; footer?: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-ctx-settings">
      <nav className="mt-ctx-settings-nav" aria-label={label}>
        {pages.map(p => (
          <button key={p.id} type="button" className={value === p.id ? 'active' : ''} aria-current={value === p.id ? 'page' : undefined} onClick={() => onChange(p.id)}>
            <i className={`fa-solid fa-fw ${p.icon}`} aria-hidden="true"></i><span>{t(p.label)}</span>
          </button>
        ))}
        {footer}
      </nav>
      <div className="mt-ctx-settings-page">{children}</div>
    </div>
  );
}

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mt-ctx-page-head">
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function Group({ title, hint, children }: { title?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-ctx-group">
      {title ? <div className="mt-ctx-group-head"><h4>{title}</h4>{hint ? <small>{hint}</small> : null}</div> : null}
      <div className="mt-ctx-group-body">{children}</div>
    </section>
  );
}

export function Section({ title, sub, children, actions, className = '' }: { title: ReactNode; sub?: ReactNode; children?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`mt-ctx-card ${className}`}>
      <div className="mt-ctx-card-head">
        <div className="mt-ctx-card-title">
          <h4>{title}</h4>
          {sub ? <small className="mt-faint">{sub}</small> : null}
        </div>
        {actions ? <div className="mt-ctx-card-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** Underlined tab bar (OpenRouter style). */
export function TabBar<T extends string>({ tabs, value, onChange, children }: { tabs: Array<{ id: T; label: string }>; value: T; onChange: (t: T) => void; children?: ReactNode }) {
  return (
    <div className="mt-ctx-tabbar" role="tablist">
      {tabs.map(tab => (
        <button key={tab.id} type="button" role="tab" aria-selected={value === tab.id} className={value === tab.id ? 'active' : ''} onClick={() => onChange(tab.id)}>{t(tab.label)}</button>
      ))}
      <div className="mt-ctx-tabbar-extra">{children}</div>
    </div>
  );
}

// ---- charts ----------------------------------------------------------------------------------------------

export type SlotColor = number | 'other' | 'reserved' | 'free';
export const slotFill = (c: SlotColor) => (typeof c === 'number' ? `var(--ctx-${c})` : c === 'reserved' ? 'var(--ctx-reserved)' : c === 'other' ? 'var(--ctx-other)' : 'var(--ctx-track)');

/** Meter: share of a budget, coloured by severity against a threshold. */
export function Meter({ value, max, threshold = 0.8, label, tone }: { value: number; max: number; threshold?: number; label?: string; tone?: 'accent' | 'good' }) {
  const r = max > 0 ? value / max : 0;
  const level = tone ?? (r >= threshold ? 'critical' : r >= threshold * 0.85 ? 'warning' : 'accent');
  return (
    <div className={`mt-ctx-meter mt-ctx-meter-${level}`} role="meter" aria-valuenow={Math.round(r * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div style={{ width: `${Math.min(100, r * 100)}%` }} />
    </div>
  );
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(m => m * p).find(m => m >= v) ?? 10 * p;
}

export interface ChartSeries { id: string; label: string; color: SlotColor; values: number[] }

/**
 * Stacked columns over time buckets: one baseline, gridlines, a few x labels, a legend below, and a
 * tooltip listing every series of the hovered bucket.
 */
export function ColumnChart({ labels, series, format, height = 180, total = true }: { labels: string[]; series: ChartSeries[]; format: (v: number) => string; height?: number; total?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const sums = labels.map((_, i) => series.reduce((n, s) => n + (s.values[i] || 0), 0));
  const max = niceMax(Math.max(0, ...sums));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => f * max);
  const step = Math.max(1, Math.ceil(labels.length / 8));
  const shown = series.filter(s => s.values.some(v => v > 0));
  const left = hover === null ? 0 : ((hover + 0.5) / labels.length) * 100;
  return (
    <div className="mt-ctx-chart">
      <div className="mt-ctx-chart-body" style={{ height }} onMouseLeave={() => setHover(null)}>
        <div className="mt-ctx-yaxis">{[...ticks].reverse().map(t => <span key={t}>{format(t)}</span>)}</div>
        <div className="mt-ctx-plot" ref={plot}>
          {ticks.map(t => <div key={t} className={`mt-ctx-gridline ${t === 0 ? 'base' : ''}`} style={{ bottom: `${(t / max) * 100}%` }} />)}
          <div className="mt-ctx-bars">
            {labels.map((label, i) => (
              <div key={`${label}-${i}`} className={`mt-ctx-col ${hover !== null && hover !== i ? 'mt-ctx-dim' : ''}`} onMouseEnter={() => setHover(i)}>
                <div className="mt-ctx-col-stack">
                  {series.map(s => {
                    const v = s.values[i] || 0;
                    return v > 0 ? <div key={s.id} style={{ height: `${(v / max) * 100}%`, background: slotFill(s.color) }} /> : null;
                  })}
                </div>
              </div>
            ))}
          </div>
          {hover !== null && sums[hover] > 0 ? (
            <div className={`mt-ctx-tooltip ${left > 60 ? 'flip' : ''}`} style={{ left: `${left}%` }}>
              <b>{labels[hover]}</b>
              {series.filter(s => (s.values[hover] || 0) > 0).map(s => (
                <div key={s.id}><i className="mt-ctx-swatch" style={{ background: slotFill(s.color) }} /><span>{s.label}</span><span className="mt-ctx-num">{format(s.values[hover])}</span></div>
              ))}
              {total && series.length > 1 ? <div className="mt-ctx-tooltip-total"><span>{t('Total')}</span><span className="mt-ctx-num">{format(sums[hover])}</span></div> : null}
            </div>
          ) : null}
        </div>
      </div>
      <div className="mt-ctx-xaxis">
        {labels.map((label, i) => <span key={`${label}-${i}`}>{i % step === 0 ? label : ''}</span>)}
      </div>
      {shown.length > 1 || (shown.length === 1 && series.length > 1) ? (
        <div className="mt-ctx-legend-row">
          {shown.map(s => <span key={s.id}><i className="mt-ctx-swatch" style={{ background: slotFill(s.color) }} />{s.label}</span>)}
        </div>
      ) : null}
    </div>
  );
}

/** Line of values over time buckets (0–1 shares), with dots and a hover readout. */
export function LineChart({ labels, values, format, height = 160 }: { labels: string[]; values: Array<number | null>; format: (v: number) => string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = labels.length;
  const x = (i: number) => (n <= 1 ? 50 : ((i + 0.5) / n) * 100);
  const y = (v: number) => (1 - v) * 100;
  const known = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null);
  const path = known.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(2)},${y(p.v).toFixed(2)}`).join(' ');
  const step = Math.max(1, Math.ceil(n / 8));
  return (
    <div className="mt-ctx-chart">
      <div className="mt-ctx-chart-body" style={{ height }} onMouseLeave={() => setHover(null)}>
        <div className="mt-ctx-yaxis">{[1, 0.75, 0.5, 0.25, 0].map(t => <span key={t}>{format(t)}</span>)}</div>
        <div className="mt-ctx-plot">
          {[0, 0.25, 0.5, 0.75, 1].map(t => <div key={t} className={`mt-ctx-gridline ${t === 0 ? 'base' : ''}`} style={{ bottom: `${t * 100}%` }} />)}
          <svg className="mt-ctx-line-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
            {path ? <path d={path} className="mt-ctx-line" vectorEffect="non-scaling-stroke" /> : null}
          </svg>
          {known.map(p => <i key={p.i} className={`mt-ctx-dot ${hover === p.i ? 'active' : ''}`} style={{ left: `${x(p.i)}%`, top: `${y(p.v)}%` }} />)}
          <div className="mt-ctx-bars">
            {labels.map((label, i) => <div key={`${label}-${i}`} className="mt-ctx-col" onMouseEnter={() => setHover(i)} />)}
          </div>
          {hover !== null && values[hover] !== null ? (
            <div className={`mt-ctx-tooltip ${x(hover) > 60 ? 'flip' : ''}`} style={{ left: `${x(hover)}%` }}>
              <b>{labels[hover]}</b>
              <div><span>{format(values[hover]!)}</span></div>
            </div>
          ) : null}
        </div>
      </div>
      <div className="mt-ctx-xaxis">
        {labels.map((label, i) => <span key={`${label}-${i}`}>{i % step === 0 ? label : ''}</span>)}
      </div>
    </div>
  );
}

/** Tiny line for a KPI tile (de-emphasised trend, no axes). */
export function Spark({ values }: { values: number[] }) {
  const max = Math.max(0, ...values);
  if (values.length < 2 || max <= 0) return <svg className="mt-ctx-spark" viewBox="0 0 100 30" />;
  const path = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * 100).toFixed(2)},${(28 - (v / max) * 26).toFixed(2)}`).join(' ');
  return (
    <svg className="mt-ctx-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <path d={path} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
