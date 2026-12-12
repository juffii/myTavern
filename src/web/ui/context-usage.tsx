/**
 * Usage statistics, in the manner of OpenRouter's Activity and Logs pages: KPIs against the previous
 * period, top characters / sources / connections, charts by model, token kind and cache, a request
 * log, and settings: record retention and cost pricing (context-pricing.tsx). Data: the server's ledger and pricing file.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { notify } from '../store';
import { confirmPopup } from '../st/popup';
import { download } from '../st/util';
import { cmSettings, live, pricingStore, saveCmSettings } from '../st/context-manager';
import { costOf, type PricingFile } from '@core/context/pricing';
import { bucketUnit, bucketize, dayKey, groupUsage, shownModel, sourceLabel, speedOf, toCSV, totals, type Bucket, type UsageRecord } from '@core/context/usage';
import {
  ColumnChart, Group, LineChart, NumberInput, PageHead, Row, Section, SettingsLayout, Spark, TabBar, fmtInt, fmtMoney, fmtMs, fmtPct, fmtTime, fmtTokens, useContextManager, type ChartSeries, type SlotColor,
} from './context-kit';
import { PricingTab } from './context-pricing';
import { t } from '../i18n';

const DAY = 86400000;
const RANGES = [
  { id: '1d', short: '1d', label: 'Last 24 hours', span: DAY },
  { id: '1w', short: '1w', label: 'Last 7 days', span: 7 * DAY },
  { id: '1mo', short: '1mo', label: 'Last 30 days', span: 30 * DAY },
  { id: '3mo', short: '3mo', label: 'Last 90 days', span: 90 * DAY },
  { id: 'all', short: 'all', label: 'All', span: 0 },
] as const;
type RangeId = (typeof RANGES)[number]['id'];

interface Filters { profile: string; model: string; source: string; character: string }
const NO_FILTERS: Filters = { profile: '', model: '', source: '', character: '' };

/** Start of the period: rolling 24 hours, or whole local days. */
function periodStart(range: RangeId, now: number): number {
  const r = RANGES.find(x => x.id === range)!;
  if (!r.span) return 0;
  if (r.id === '1d') return now - DAY;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - Math.round(r.span / DAY) + 1);
  return d.getTime();
}

/**
 * The server's last answer: the window opened again, or a range within it, shows from it at once, and the
 * server's new answer replaces it (0 = from the beginning).
 */
let ledgerSeen: { from: number; records: UsageRecord[] } | null = null;
const seenSince = (from: number): UsageRecord[] | null => {
  if (!ledgerSeen || (ledgerSeen.from && (!from || ledgerSeen.from > from))) return null;
  return ledgerSeen.from === from ? ledgerSeen.records : ledgerSeen.records.filter(r => r.t >= from);
};

function useLedger(from: number, reloadKey: number) {
  useContextManager();
  const finished = live.finished;
  const [state, setState] = useState<{ records: UsageRecord[]; loading: boolean; error: string }>(() => ({ records: seenSince(from) ?? [], loading: true, error: '' }));
  const asked = useRef(false);
  useEffect(() => {
    let cancelled = false;
    // a range inside what is in hand shows before the server answers
    const seen = asked.current ? seenSince(from) : null;
    if (seen) setState(s => ({ ...s, records: seen }));
    // later requests wait a moment: generations that finish together, a range picked in passing
    const timer = setTimeout(() => {
      setState(s => ({ ...s, loading: true }));
      api.usage(from || undefined).then(
        records => {
          ledgerSeen = { from, records };
          if (!cancelled) setState({ records, loading: false, error: '' });
        },
        err => { if (!cancelled) setState(s => ({ ...s, loading: false, error: (err as Error).message })); },
      );
    }, asked.current ? 250 : 0);
    asked.current = true;
    return () => { cancelled = true; clearTimeout(timer); };
  }, [from, finished, reloadKey]);
  return state;
}

export function usePricing(): PricingFile | null {
  useContextManager();
  useEffect(() => { void pricingStore.load(); }, []);
  return pricingStore.data;
}

// ---- view -----------------------------------------------------------------------------------------

export function UsageView() {
  const [tab, setTab] = useState<'overview' | 'logs' | 'settings'>('overview');
  const [range, setRange] = useState<RangeId>('1mo');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [menu, setMenu] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const pricing = usePricing();
  // the period is fixed when the range is picked or the data reloaded
  const now = useMemo(() => Date.now(), [range, reloadKey, live.finished]);
  const from = periodStart(range, now);
  const span = from ? now - from : 0;
  const prevFrom = from ? from - span : 0;
  const { records, loading, error } = useLedger(prevFrom, reloadKey);
  const options = useMemo(() => ({
    profile: [...new Map(records.map(r => [r.profileId ?? '', r.profile || r.profileId || t('(unknown)')])).entries()],
    model: [...new Set(records.map(shownModel))].sort(),
    source: [...new Set(records.map(r => r.source))],
    character: [...new Set(records.map(r => r.character || ''))].filter(Boolean).sort(),
  }), [records]);
  const filtered = useMemo(() => records.filter(r =>
    (!filters.profile || (r.profileId ?? '') === filters.profile) && (!filters.model || shownModel(r) === filters.model)
    && (!filters.source || r.source === filters.source) && (!filters.character || r.character === filters.character)), [records, filters]);
  const current = useMemo(() => filtered.filter(r => r.t >= from), [filtered, from]);
  const previous = useMemo(() => (from ? filtered.filter(r => r.t >= prevFrom && r.t < from) : null), [filtered, from, prevFrom]);
  const start = from || (current[0]?.t ?? now - 7 * DAY);
  const buckets = useMemo(() => bucketize(current, start, now, bucketUnit(now - start)), [current, start, now]);
  const active = Object.values(filters).filter(Boolean).length;
  const rangeInfo = RANGES.find(r => r.id === range)!;
  return (
    <div className="mt-ctx-view mt-ctx-usage">
      <TabBar tabs={[{ id: 'overview', label: 'Overview' }, { id: 'logs', label: 'Logs' }, { id: 'settings', label: 'Settings' }]} value={tab} onChange={setTab}>
        {tab !== 'settings' ? (
          <>
            <button type="button" className={`mt-ctx-pill ${active ? 'active' : ''}`} title={t('Filter')} aria-label={t('Filter')} aria-expanded={showFilters} onClick={() => setShowFilters(x => !x)}>
              <i className="fa-solid fa-filter"></i>{active ? <b>{active}</b> : null}
            </button>
            <label className="mt-ctx-pill mt-ctx-range">
              <span className="mt-ctx-range-short">{rangeInfo.short}</span>
              <select value={range} onChange={e => setRange(e.target.value as RangeId)} aria-label={t('Time range')}>
                {RANGES.map(r => <option key={r.id} value={r.id}>{t(r.label)}</option>)}
              </select>
            </label>
            <button type="button" className="mt-ctx-pill" title={t('Refresh')} aria-label={t('Refresh')} onClick={() => { setReloadKey(x => x + 1); void pricingStore.load(true); }}>
              <i className={`fa-solid fa-arrows-rotate ${loading ? 'fa-spin' : ''}`}></i>
            </button>
            <div className="mt-ctx-menu-wrap">
              <button type="button" className="mt-ctx-pill" title={t('More')} aria-label={t('More')} aria-expanded={menu} onClick={() => setMenu(x => !x)}><i className="fa-solid fa-ellipsis-vertical"></i></button>
              {menu ? <UsageMenu records={current} pricing={pricing} onClose={() => setMenu(false)} /> : null}
            </div>
          </>
        ) : null}
      </TabBar>
      {showFilters && tab !== 'settings' ? (
        <div className="mt-ctx-filters">
          <select className="text_pole" value={filters.profile} onChange={e => setFilters(f => ({ ...f, profile: e.target.value }))} aria-label={t('Connection')}>
            <option value="">{t('All connections')}</option>
            {options.profile.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select className="text_pole" value={filters.model} onChange={e => setFilters(f => ({ ...f, model: e.target.value }))} aria-label={t('Model')}>
            <option value="">{t('All models')}</option>
            {options.model.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className="text_pole" value={filters.source} onChange={e => setFilters(f => ({ ...f, source: e.target.value }))} aria-label={t('Source')}>
            <option value="">{t('All sources')}</option>
            {options.source.map(x => <option key={x} value={x}>{t(sourceLabel(x))}</option>)}
          </select>
          <select className="text_pole" value={filters.character} onChange={e => setFilters(f => ({ ...f, character: e.target.value }))} aria-label={t('Character')}>
            <option value="">{t('All characters')}</option>
            {options.character.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
          {active ? <button type="button" className="menu_button" onClick={() => setFilters(NO_FILTERS)}>{t('Clear filters')}</button> : null}
        </div>
      ) : null}
      {error && tab !== 'settings' ? <div className="info-block error">{t`Could not read usage: ${error}`}</div> : null}
      {tab === 'settings' ? <UsageSettings records={records} onCleared={() => setReloadKey(x => x + 1)} />
        : !pricing ? <div className="mt-empty"><i className="fa-solid fa-spinner fa-spin"></i>{t('Reading pricing…')}</div>
        : tab === 'overview' ? <Overview current={current} previous={previous} buckets={buckets} pricing={pricing} loading={loading} />
        : <Logs current={current} buckets={buckets} pricing={pricing} />}
    </div>
  );
}

function UsageMenu({ records, pricing, onClose }: { records: UsageRecord[]; pricing: PricingFile | null; onClose: () => void }) {
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.mt-ctx-menu-wrap')) onClose(); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [onClose]);
  const stamp = dayKey(Date.now());
  return (
    <div className="mt-ctx-menu" role="menu">
      <button type="button" role="menuitem" disabled={!pricing} onClick={() => { download(toCSV(records, pricing!), `mytavern-usage-${stamp}.csv`, 'text/csv'); onClose(); }}><i className="fa-solid fa-file-csv"></i>{t('Export current range (CSV)')}</button>
      <button type="button" role="menuitem" onClick={() => { download(JSON.stringify(records, null, 2), `mytavern-usage-${stamp}.json`, 'application/json'); onClose(); }}><i className="fa-solid fa-file-code"></i>{t('Export current range (JSON)')}</button>
    </div>
  );
}

// ---- settings ----------------------------------------------------------------------------------------

const SETTINGS_PAGES = [
  { id: 'data', label: 'Data', icon: 'fa-database' },
  { id: 'pricing', label: 'Pricing', icon: 'fa-tag' },
] as const;
type SettingsPage = (typeof SETTINGS_PAGES)[number]['id'];
let lastSettingsPage: SettingsPage = 'data';

function UsageSettings({ records, onCleared }: { records: UsageRecord[]; onCleared: () => void }) {
  useContextManager();
  const [page, setPage] = useState<SettingsPage>(lastSettingsPage);
  const go = (p: SettingsPage) => { lastSettingsPage = p; setPage(p); };
  const s = cmSettings();
  const clear = async () => {
    if (!(await confirmPopup(t('This deletes all usage data recorded on the server and cannot be undone.'), t('Clear usage records?')))) return;
    try {
      const { removed } = await api.clearUsage();
      notify('success', t`Deleted ${removed} records`, t('Usage Stats'));
      onCleared();
    } catch (err) { notify('error', (err as Error).message, t('Could not clear')); }
  };
  return (
    <SettingsLayout label={t('Usage stats settings')} pages={SETTINGS_PAGES} value={page} onChange={go}>
      {page === 'data' ? (
        <>
          <PageHead title={t('Data')}>{t('Tokens, caching, duration and cost of every request.')}</PageHead>
          <Group>
            <Row label={t('Keep records (days)')} hint={t('0 = forever')}>
              <NumberInput value={s.usage.retentionDays} min={0} onCommit={v => void saveCmSettings(x => { x.usage.retentionDays = v; })} title={t('days; 0 = forever')} />
            </Row>
            <Row label={t('Clear all records')} hint={t('Cannot be undone; to export, use the Overview menu')}>
              <button type="button" className="menu_button menu_button_icon mt-ctx-danger" onClick={() => void clear()}><i className="fa-solid fa-trash-can"></i><span>{t('Clear')}</span></button>
            </Row>
          </Group>
        </>
      ) : (
        <>
          <PageHead title={t('Pricing')}>{t('Estimates cost from model prices, which can be synced from models.dev.')}</PageHead>
          <div className="mt-ctx-pricing-page"><PricingTab records={records} /></div>
        </>
      )}
    </SettingsLayout>
  );
}

// ---- overview ----------------------------------------------------------------------------------------

/** Models by cost (tokens when nothing is priced): the top seven get fixed colors, the rest fold into “其他”. */
function modelColors(records: UsageRecord[], pricing: PricingFile): { color: (model: string) => SlotColor; order: string[] } {
  const groups = groupUsage(records, shownModel, pricing);
  const priced = groups.some(g => g.totals.cost > 0);
  groups.sort((a, b) => (priced ? b.totals.cost - a.totals.cost : 0) || b.totals.input + b.totals.output - (a.totals.input + a.totals.output));
  const top = groups.slice(0, 7).map(g => g.key);
  return { color: m => { const i = top.indexOf(m); return i < 0 ? 'other' : i + 1; }, order: top };
}

function bySeries(buckets: Bucket[], order: string[], key: (r: UsageRecord) => string, value: (r: UsageRecord) => number, color: (k: string) => SlotColor): ChartSeries[] {
  const series = order.map(k => ({ id: k, label: k, color: color(k), values: buckets.map(b => b.records.filter(r => key(r) === k).reduce((n, r) => n + value(r), 0)) }));
  const rest = buckets.map(b => b.records.filter(r => !order.includes(key(r))).reduce((n, r) => n + value(r), 0));
  if (rest.some(v => v > 0)) series.push({ id: '__other', label: t('Other'), color: 'other', values: rest });
  return series;
}

type Better = 'up' | 'down' | null;

function Delta({ now, before, better }: { now: number | null; before: number | null; better: Better }) {
  if (now === null || before === null || !before) return <small className="mt-faint">{before === null ? ' ' : t('No data in the previous period')}</small>;
  const change = (now - before) / Math.abs(before);
  if (!Number.isFinite(change)) return null;
  const up = change > 0;
  const tone = better === null || Math.abs(change) < 0.005 ? '' : (up ? better === 'up' : better === 'down') ? 'mt-ctx-good' : 'mt-ctx-bad';
  return (
    <small className={`mt-ctx-delta ${tone}`}>
      <i className={`fa-solid ${Math.abs(change) < 0.005 ? 'fa-minus' : up ? 'fa-arrow-up' : 'fa-arrow-down'}`}></i>{fmtPct(Math.abs(change), 1)}
      <span className="mt-faint">{t('vs. previous period')}</span>
    </small>
  );
}

function Kpi({ label, value, now, before, better, spark }: { label: string; value: string; now: number | null; before: number | null; better: Better; spark: number[] }) {
  return (
    <div className="mt-ctx-kpi">
      <div className="mt-ctx-kpi-head"><span>{label}</span><Spark values={spark} /></div>
      <b className="mt-ctx-kpi-value">{value}</b>
      <Delta now={now} before={before} better={better} />
    </div>
  );
}

function TopList({ title, rows, pricing }: { title: string; rows: Array<{ key: string; sub?: string; totals: ReturnType<typeof totals> }>; pricing: PricingFile }) {
  return (
    <Section title={title} className="mt-ctx-top">
      {rows.length ? (
        <ol className="mt-ctx-toplist">
          {rows.slice(0, 5).map((r, i) => (
            <li key={r.key}>
              <span className="mt-ctx-rank">{i + 1}</span>
              <div className="mt-ctx-top-name">
                <span className="mt-ctx-ellipsis" title={r.key}>{r.key}</span>
                <small className="mt-faint">{t`${r.totals.requests} requests`}{r.totals.cost ? ` · ${fmtMoney(r.totals.cost, pricing.currency)}` : ''}{r.sub ? ` · ${r.sub}` : ''}</small>
              </div>
              <span className="mt-ctx-num">{fmtTokens(r.totals.input + r.totals.output)} <small className="mt-faint">tok</small></span>
            </li>
          ))}
        </ol>
      ) : <small className="mt-hint">{t('No data')}</small>}
    </Section>
  );
}

function Overview({ current, previous, buckets, pricing, loading }: { current: UsageRecord[]; previous: UsageRecord[] | null; buckets: Bucket[]; pricing: PricingFile; loading: boolean }) {
  const [metric, setMetric] = useState<'cost' | 'tokens'>('cost');
  const cur = useMemo(() => totals(current, pricing), [current, pricing]);
  const prev = useMemo(() => (previous ? totals(previous, pricing) : null), [previous, pricing]);
  const perBucket = useMemo(() => buckets.map(b => totals(b.records, pricing)), [buckets, pricing]);
  const colors = useMemo(() => modelColors(current, pricing), [current, pricing]);
  const cost = (r: UsageRecord) => costOf(r, pricing)?.value ?? 0;
  const labels = buckets.map(b => b.label);
  const money = (v: number) => fmtMoney(v, pricing.currency);
  const tokens = (t: ReturnType<typeof totals>) => t.input + t.output;
  const blended = (t: ReturnType<typeof totals> | null) => (t && tokens(t) ? (t.cost / tokens(t)) * 1e6 : null);
  if (!current.length) return <div className="mt-empty">{loading ? <><i className="fa-solid fa-spinner fa-spin"></i>{t('Loading…')}</> : t('No requests in this period')}</div>;
  // the offline mock connection is never priced
  const unpriced = current.filter(r => (r.input || r.output) && r.provider !== 'mock' && !costOf(r, pricing)).length;
  const tops = (key: (r: UsageRecord) => string, sub?: (rs: UsageRecord[]) => string) =>
    groupUsage(current, key, pricing).map(g => ({ key: g.key, totals: g.totals, sub: sub?.(g.records) })).sort((a, b) => tokens(b.totals) - tokens(a.totals));
  return (
    <>
      <div className="mt-ctx-kpis">
        <Kpi label={t('Total cost')} value={money(cur.cost)} now={cur.cost} before={prev?.cost ?? null} better="down" spark={perBucket.map(t => t.cost)} />
        <Kpi label={t('Requests')} value={fmtInt(cur.requests)} now={cur.requests} before={prev?.requests ?? null} better={null} spark={perBucket.map(t => t.requests)} />
        <Kpi label={t('Token usage')} value={fmtTokens(tokens(cur))} now={tokens(cur)} before={prev ? tokens(prev) : null} better={null} spark={perBucket.map(tokens)} />
        <Kpi label={t('Cache hit rate')} value={fmtPct(cur.hitRate, 1)} now={cur.hitRate} before={prev?.hitRate ?? null} better="up" spark={perBucket.map(t => t.hitRate ?? 0)} />
        <Kpi label={t`Avg. price ${pricing.currency}/1M`} value={blended(cur) === null ? '—' : money(blended(cur)!)} now={blended(cur)} before={blended(prev)} better="down" spark={perBucket.map(t => blended(t) ?? 0)} />
      </div>
      {unpriced ? <div className="info-block warning">{t`${unpriced} requests used models without pricing and are not counted in the cost. Add prices under "Pricing" or sync from models.dev.`}</div> : null}

      <div className="mt-ctx-grid3">
        <TopList title={t('Character')} rows={tops(r => r.character || t('(no character)'), rs => t`${new Set(rs.map(r => r.chat)).size} chats`)} pricing={pricing} />
        <TopList title={t('Source')} rows={tops(r => t(sourceLabel(r.source)))} pricing={pricing} />
        <TopList title={t('Connection')} rows={tops(r => r.profile || r.profileId || t('(unknown)'))} pricing={pricing} />
      </div>

      <Section title={t('By model')} sub={metric === 'cost' ? t`Cost · total ${money(cur.cost)}` : t`Tokens · total ${fmtTokens(tokens(cur))}`} actions={
        <div className="mt-ctx-seg">
          <button type="button" className={metric === 'cost' ? 'active' : ''} onClick={() => setMetric('cost')}>{t('Cost')}</button>
          <button type="button" className={metric === 'tokens' ? 'active' : ''} onClick={() => setMetric('tokens')}>Token</button>
        </div>
      }>
        <ColumnChart labels={labels} height={200} format={metric === 'cost' ? money : fmtTokens}
          series={bySeries(buckets, colors.order, shownModel, metric === 'cost' ? cost : r => r.input + r.output, colors.color)} />
      </Section>

      <div className="mt-ctx-grid2">
        <Section title={t('Requests (by model)')} sub={`${t`${fmtInt(cur.requests)} requests`}${cur.errors ? ` · ${t`${cur.errors} failed`}` : ''}`}>
          <ColumnChart labels={labels} format={v => fmtInt(v)} series={bySeries(buckets, colors.order, shownModel, () => 1, colors.color)} />
        </Section>
        <Section title={t('Token breakdown')} sub={`${t`Input ${fmtTokens(cur.input)} · output ${fmtTokens(cur.output)}`}${cur.reasoning ? ` ${t`(reasoning ${fmtTokens(cur.reasoning)})`}` : ''}`}>
          <ColumnChart labels={labels} format={fmtTokens} series={[
            { id: 'prompt', label: t('Input'), color: 1, values: perBucket.map(t => t.input) },
            { id: 'completion', label: t('Output'), color: 2, values: perBucket.map(t => t.output - t.reasoning) },
            { id: 'reasoning', label: t('Reasoning'), color: 3, values: perBucket.map(t => t.reasoning) },
          ]} />
        </Section>
        <Section title={t('Prompt cache')} sub={t`Read ${fmtTokens(cur.cacheRead)} · write ${fmtTokens(cur.cacheWrite)}`}>
          <ColumnChart labels={labels} format={fmtTokens} series={[
            { id: 'uncached', label: t('Uncached'), color: 'other', values: perBucket.map(t => Math.max(0, t.input - t.cacheRead - t.cacheWrite)) },
            { id: 'read', label: t('Cache read'), color: 4, values: perBucket.map(t => t.cacheRead) },
            { id: 'write', label: t('Cache write'), color: 1, values: perBucket.map(t => t.cacheWrite) },
          ]} />
        </Section>
        <Section title={t('Cache hit rate')} sub={cur.savings > 0 ? t`Caching saved about ${money(cur.savings)}` : cur.savings < 0 ? t`Cache writes cost about ${money(-cur.savings)} extra` : t('Hits are billed at the cache price')}>
          <LineChart labels={labels} values={perBucket.map(t => t.hitRate)} format={v => fmtPct(v)} />
        </Section>
      </div>
    </>
  );
}

// ---- logs --------------------------------------------------------------------------------------------

const FINISH: Record<string, string> = { stop: 'Done', end_turn: 'Done', length: 'Length limit', max_tokens: 'Length limit', tool_calls: 'Tool calls', tool_use: 'Tool calls', content_filter: 'Content filter', stop_sequence: 'Stop sequence' };

function LogDetail({ r, pricing }: { r: UsageRecord; pricing: PricingFile }) {
  const c = costOf(r, pricing);
  const rows: Array<[string, string]> = [
    [t('Requested model'), r.model || '—'],
    [t('Returned model'), r.responseModel || r.model || '—'],
    [t('Connection'), r.provider ? t`${r.profile || r.profileId || '—'} (${r.provider})` : r.profile || r.profileId || '—'],
    [t('Character / chat'), `${r.character || '—'} / ${r.chat || '—'}`],
    [t('Input'), `${fmtInt(r.input)} ${t`(cache read ${fmtInt(r.cacheRead)}, cache write ${fmtInt(r.cacheWrite)})`}`],
    [t('Output'), `${fmtInt(r.output)}${r.reasoning ? ` ${t`(reasoning ${fmtInt(r.reasoning)})`}` : ''}`],
    [t('Cost'), c ? `${fmtMoney(c.value, pricing.currency)} · ${c.reported ? t('Reported by the provider') : `${t`Priced as ${c.model}`}${c.multiplier !== 1 ? ` × ${c.multiplier}` : ''}`}` : t('No pricing')],
    [t('Duration'), `${fmtMs(r.duration)} ${t`(first token ${fmtMs(r.ttft)})`}`],
    [t('Time'), new Date(r.t).toLocaleString()],
  ];
  return (
    <div className="mt-ctx-logdetail">
      {rows.map(([k, v]) => <div key={k}><small className="mt-faint">{k}</small><span>{v}</span></div>)}
      {r.error ? <div className="mt-ctx-logdetail-error"><small className="mt-faint">{t('Error')}</small><span className="mt-err">{r.error}</span></div> : null}
    </div>
  );
}

function Logs({ current, buckets, pricing }: { current: UsageRecord[]; buckets: Bucket[]; pricing: PricingFile }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [limit, setLimit] = useState(100);
  const [open, setOpen] = useState<string | null>(null);
  const q = query.trim().toLowerCase();
  const rows = useMemo(() => [...current].reverse().filter(r => (!status || r.status === status)
    && (!q || [r.model, r.responseModel, r.profile, r.character, r.chat, t(sourceLabel(r.source))].some(v => v?.toLowerCase().includes(q)))), [current, status, q]);
  return (
    <>
      <Section title={t('Requests')} sub={t`${fmtInt(current.length)} requests`}>
        <ColumnChart labels={buckets.map(b => b.label)} height={70} format={v => fmtInt(v)} total={false}
          series={[{ id: 'requests', label: t('Requests'), color: 3, values: buckets.map(b => b.records.length) }]} />
      </Section>
      <div className="mt-ctx-filters">
        <input className="text_pole flex1" placeholder={t('Search models, connections, characters, chats, sources')} value={query} onChange={e => setQuery(e.target.value)} aria-label={t('Search logs')} />
        <select className="text_pole" value={status} onChange={e => setStatus(e.target.value)} aria-label={t('Status')}>
          <option value="">{t('All statuses')}</option><option value="ok">{t('Succeeded')}</option><option value="error">{t('Failed')}</option><option value="aborted">{t('Aborted')}</option>
        </select>
        <small className="mt-faint">{t`${fmtInt(rows.length)} rows`}</small>
      </div>
      <div className="mt-ctx-table-wrap mt-ctx-logs">
        <table className="mt-ctx-table">
          <thead>
            <tr><th>{t('Time')}</th><th>{t('Model')}</th><th>{t('Connection')}</th><th>{t('Source')}</th><th>{t('Character')}</th><th className="mt-ctx-num">{t('Input')}</th><th className="mt-ctx-num">{t('Output')}</th><th className="mt-ctx-num">{t('Cache')}</th><th className="mt-ctx-num">{t('Cost')}</th><th className="mt-ctx-num">{t('Speed')}</th><th className="mt-ctx-num">{t('First token')}</th><th>{t('Finish')}</th></tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map(r => {
              const c = costOf(r, pricing);
              const speed = speedOf(r);
              const expanded = open === r.id;
              return (
                <Fragment key={r.id}>
                  <tr className={`${expanded ? 'active' : ''} ${r.status === 'error' ? 'mt-ctx-row-error' : ''}`} onClick={() => setOpen(expanded ? null : r.id)}>
                    <td className="mt-ctx-nowrap">{fmtTime(r.t)}</td>
                    <td className="mt-ctx-ellipsis" title={shownModel(r)}>{shownModel(r)}</td>
                    <td className="mt-ctx-ellipsis" title={r.profile}>{r.profile || '—'}</td>
                    <td className="mt-ctx-nowrap">{t(sourceLabel(r.source))}</td>
                    <td className="mt-ctx-ellipsis" title={r.character}>{r.character || '—'}</td>
                    <td className="mt-ctx-num">{fmtInt(r.input)} <small className="mt-faint">tok</small></td>
                    <td className="mt-ctx-num">{fmtInt(r.output)} <small className="mt-faint">tok</small></td>
                    <td className="mt-ctx-num">{r.input ? fmtPct(r.cacheRead / r.input) : '—'}</td>
                    <td className="mt-ctx-num">{c ? fmtMoney(c.value, pricing.currency) : <span className="mt-faint">—</span>}</td>
                    <td className="mt-ctx-num">{speed === null ? '—' : `${speed.toFixed(1)} tok/s`}</td>
                    <td className="mt-ctx-num">{fmtMs(r.ttft)}</td>
                    <td className="mt-ctx-nowrap">{r.status === 'error' ? <span className="mt-err"><i className="fa-solid fa-circle-exclamation"></i> {t('Failed')}</span> : r.status === 'aborted' ? <span className="mt-faint">{t('Aborted')}</span> : FINISH[r.finish ?? ''] ? t(FINISH[r.finish ?? '']) : r.finish ?? '—'}</td>
                  </tr>
                  {expanded ? <tr className="mt-ctx-logdetail-row"><td colSpan={12}><LogDetail r={r} pricing={pricing} /></td></tr> : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {!rows.length ? <div className="mt-empty">{t('No matching requests')}</div> : null}
      </div>
      {rows.length > limit ? <button type="button" className="menu_button" onClick={() => setLimit(x => x + 100)}>{t`Show more (${fmtInt(rows.length - limit)} left)`}</button> : null}
    </>
  );
}
