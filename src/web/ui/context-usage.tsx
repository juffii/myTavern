/**
 * Usage statistics, in the manner of OpenRouter's Activity and Logs pages: KPIs against the previous
 * period, top characters / sources / connections, charts by model, token kind and cache, a request
 * log, and settings: record retention and cost pricing (context-pricing.tsx). Data: the server's ledger and pricing file.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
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

const DAY = 86400000;
const RANGES = [
  { id: '1d', short: '1d', label: '近 24 小时', span: DAY },
  { id: '1w', short: '1w', label: '近 7 天', span: 7 * DAY },
  { id: '1mo', short: '1mo', label: '近 30 天', span: 30 * DAY },
  { id: '3mo', short: '3mo', label: '近 90 天', span: 90 * DAY },
  { id: 'all', short: 'all', label: '全部', span: 0 },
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

function useLedger(from: number, reloadKey: number) {
  useContextManager();
  const finished = live.finished;
  const [state, setState] = useState<{ records: UsageRecord[]; loading: boolean; error: string }>({ records: [], loading: true, error: '' });
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      setState(s => ({ ...s, loading: true }));
      api.usage(from || undefined).then(
        records => { if (!cancelled) setState({ records, loading: false, error: '' }); },
        err => { if (!cancelled) setState(s => ({ ...s, loading: false, error: (err as Error).message })); },
      );
    }, 250);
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
    profile: [...new Map(records.map(r => [r.profileId ?? '', r.profile || r.profileId || '（未知）'])).entries()],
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
      <TabBar tabs={[{ id: 'overview', label: '概览' }, { id: 'logs', label: '日志' }, { id: 'settings', label: '设置' }]} value={tab} onChange={setTab}>
        {tab !== 'settings' ? (
          <>
            <button type="button" className={`mt-ctx-pill ${active ? 'active' : ''}`} title="筛选" aria-label="筛选" aria-expanded={showFilters} onClick={() => setShowFilters(x => !x)}>
              <i className="fa-solid fa-filter"></i>{active ? <b>{active}</b> : null}
            </button>
            <label className="mt-ctx-pill mt-ctx-range">
              <span className="mt-ctx-range-short">{rangeInfo.short}</span>
              <select value={range} onChange={e => setRange(e.target.value as RangeId)} aria-label="时间范围">
                {RANGES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </label>
            <button type="button" className="mt-ctx-pill" title="刷新" aria-label="刷新" onClick={() => { setReloadKey(x => x + 1); void pricingStore.load(true); }}>
              <i className={`fa-solid fa-arrows-rotate ${loading ? 'fa-spin' : ''}`}></i>
            </button>
            <div className="mt-ctx-menu-wrap">
              <button type="button" className="mt-ctx-pill" title="更多" aria-label="更多" aria-expanded={menu} onClick={() => setMenu(x => !x)}><i className="fa-solid fa-ellipsis-vertical"></i></button>
              {menu ? <UsageMenu records={current} pricing={pricing} onClose={() => setMenu(false)} /> : null}
            </div>
          </>
        ) : null}
      </TabBar>
      {showFilters && tab !== 'settings' ? (
        <div className="mt-ctx-filters">
          <select className="text_pole" value={filters.profile} onChange={e => setFilters(f => ({ ...f, profile: e.target.value }))} aria-label="连接">
            <option value="">全部连接</option>
            {options.profile.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select className="text_pole" value={filters.model} onChange={e => setFilters(f => ({ ...f, model: e.target.value }))} aria-label="模型">
            <option value="">全部模型</option>
            {options.model.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className="text_pole" value={filters.source} onChange={e => setFilters(f => ({ ...f, source: e.target.value }))} aria-label="来源">
            <option value="">全部来源</option>
            {options.source.map(x => <option key={x} value={x}>{sourceLabel(x)}</option>)}
          </select>
          <select className="text_pole" value={filters.character} onChange={e => setFilters(f => ({ ...f, character: e.target.value }))} aria-label="角色">
            <option value="">全部角色</option>
            {options.character.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
          {active ? <button type="button" className="menu_button" onClick={() => setFilters(NO_FILTERS)}>清除筛选</button> : null}
        </div>
      ) : null}
      {error && tab !== 'settings' ? <div className="info-block error">读取用量失败：{error}</div> : null}
      {tab === 'settings' ? <UsageSettings records={records} onCleared={() => setReloadKey(x => x + 1)} />
        : !pricing ? <div className="mt-empty"><i className="fa-solid fa-spinner fa-spin"></i>正在读取定价…</div>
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
      <button type="button" role="menuitem" disabled={!pricing} onClick={() => { download(toCSV(records, pricing!), `mytavern-usage-${stamp}.csv`, 'text/csv'); onClose(); }}><i className="fa-solid fa-file-csv"></i>导出当前范围（CSV）</button>
      <button type="button" role="menuitem" onClick={() => { download(JSON.stringify(records, null, 2), `mytavern-usage-${stamp}.json`, 'application/json'); onClose(); }}><i className="fa-solid fa-file-code"></i>导出当前范围（JSON）</button>
    </div>
  );
}

// ---- settings ----------------------------------------------------------------------------------------

const SETTINGS_PAGES = [
  { id: 'data', label: '数据记录', icon: 'fa-database' },
  { id: 'pricing', label: '成本定价', icon: 'fa-tag' },
] as const;
type SettingsPage = (typeof SETTINGS_PAGES)[number]['id'];
let lastSettingsPage: SettingsPage = 'data';

function UsageSettings({ records, onCleared }: { records: UsageRecord[]; onCleared: () => void }) {
  useContextManager();
  const [page, setPage] = useState<SettingsPage>(lastSettingsPage);
  const go = (p: SettingsPage) => { lastSettingsPage = p; setPage(p); };
  const s = cmSettings();
  const clear = async () => {
    if (!(await confirmPopup('将删除服务器上记录的全部用量数据，无法撤销。', '清空使用记录？'))) return;
    try {
      const { removed } = await api.clearUsage();
      notify('success', `已删除 ${removed} 条记录`, '使用统计');
      onCleared();
    } catch (err) { notify('error', (err as Error).message, '清空失败'); }
  };
  return (
    <SettingsLayout label="使用统计设置" pages={SETTINGS_PAGES} value={page} onChange={go}>
      {page === 'data' ? (
        <>
          <PageHead title="数据记录">每次请求的 Token、缓存、耗时与花费。</PageHead>
          <Group>
            <Row label="记录保留（天）" hint="0 = 永久保留">
              <NumberInput value={s.usage.retentionDays} min={0} onCommit={v => void saveCmSettings(x => { x.usage.retentionDays = v; })} title="天；0 = 永久" />
            </Row>
            <Row label="清空全部记录" hint="无法撤销；导出请用概览的菜单">
              <button type="button" className="menu_button menu_button_icon mt-ctx-danger" onClick={() => void clear()}><i className="fa-solid fa-trash-can"></i><span>清空</span></button>
            </Row>
          </Group>
        </>
      ) : (
        <>
          <PageHead title="成本定价">按模型价格估算花费，可从 models.dev 同步。</PageHead>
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
  if (rest.some(v => v > 0)) series.push({ id: '__other', label: '其他', color: 'other', values: rest });
  return series;
}

type Better = 'up' | 'down' | null;

function Delta({ now, before, better }: { now: number | null; before: number | null; better: Better }) {
  if (now === null || before === null || !before) return <small className="mt-faint">{before === null ? ' ' : '上一周期无数据'}</small>;
  const change = (now - before) / Math.abs(before);
  if (!Number.isFinite(change)) return null;
  const up = change > 0;
  const tone = better === null || Math.abs(change) < 0.005 ? '' : (up ? better === 'up' : better === 'down') ? 'mt-ctx-good' : 'mt-ctx-bad';
  return (
    <small className={`mt-ctx-delta ${tone}`}>
      <i className={`fa-solid ${Math.abs(change) < 0.005 ? 'fa-minus' : up ? 'fa-arrow-up' : 'fa-arrow-down'}`}></i>{fmtPct(Math.abs(change), 1)}
      <span className="mt-faint">较上一周期</span>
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
                <small className="mt-faint">{r.totals.requests} 次{r.totals.cost ? ` · ${fmtMoney(r.totals.cost, pricing.currency)}` : ''}{r.sub ? ` · ${r.sub}` : ''}</small>
              </div>
              <span className="mt-ctx-num">{fmtTokens(r.totals.input + r.totals.output)} <small className="mt-faint">tok</small></span>
            </li>
          ))}
        </ol>
      ) : <small className="mt-hint">暂无数据</small>}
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
  if (!current.length) return <div className="mt-empty">{loading ? <><i className="fa-solid fa-spinner fa-spin"></i>加载中…</> : '这段时间没有请求记录'}</div>;
  // the offline mock connection is never priced
  const unpriced = current.filter(r => (r.input || r.output) && r.provider !== 'mock' && !costOf(r, pricing)).length;
  const tops = (key: (r: UsageRecord) => string, sub?: (rs: UsageRecord[]) => string) =>
    groupUsage(current, key, pricing).map(g => ({ key: g.key, totals: g.totals, sub: sub?.(g.records) })).sort((a, b) => tokens(b.totals) - tokens(a.totals));
  return (
    <>
      <div className="mt-ctx-kpis">
        <Kpi label="总花费" value={money(cur.cost)} now={cur.cost} before={prev?.cost ?? null} better="down" spark={perBucket.map(t => t.cost)} />
        <Kpi label="请求" value={fmtInt(cur.requests)} now={cur.requests} before={prev?.requests ?? null} better={null} spark={perBucket.map(t => t.requests)} />
        <Kpi label="Token 用量" value={fmtTokens(tokens(cur))} now={tokens(cur)} before={prev ? tokens(prev) : null} better={null} spark={perBucket.map(tokens)} />
        <Kpi label="缓存命中率" value={fmtPct(cur.hitRate, 1)} now={cur.hitRate} before={prev?.hitRate ?? null} better="up" spark={perBucket.map(t => t.hitRate ?? 0)} />
        <Kpi label={`均价 ${pricing.currency}/1M`} value={blended(cur) === null ? '—' : money(blended(cur)!)} now={blended(cur)} before={blended(prev)} better="down" spark={perBucket.map(t => blended(t) ?? 0)} />
      </div>
      {unpriced ? <div className="info-block warning">{unpriced} 次请求的模型没有定价，未计入花费。可在“成本定价”中添加或从 models.dev 同步。</div> : null}

      <div className="mt-ctx-grid3">
        <TopList title="角色" rows={tops(r => r.character || '（无角色）', rs => `${new Set(rs.map(r => r.chat)).size} 个聊天`)} pricing={pricing} />
        <TopList title="来源" rows={tops(r => sourceLabel(r.source))} pricing={pricing} />
        <TopList title="连接" rows={tops(r => r.profile || r.profileId || '（未知）')} pricing={pricing} />
      </div>

      <Section title="按模型" sub={metric === 'cost' ? `花费 · 合计 ${money(cur.cost)}` : `Token · 合计 ${fmtTokens(tokens(cur))}`} actions={
        <div className="mt-ctx-seg">
          <button type="button" className={metric === 'cost' ? 'active' : ''} onClick={() => setMetric('cost')}>花费</button>
          <button type="button" className={metric === 'tokens' ? 'active' : ''} onClick={() => setMetric('tokens')}>Token</button>
        </div>
      }>
        <ColumnChart labels={labels} height={200} format={metric === 'cost' ? money : fmtTokens}
          series={bySeries(buckets, colors.order, shownModel, metric === 'cost' ? cost : r => r.input + r.output, colors.color)} />
      </Section>

      <div className="mt-ctx-grid2">
        <Section title="请求量（按模型）" sub={`${fmtInt(cur.requests)} 次${cur.errors ? ` · ${cur.errors} 次失败` : ''}`}>
          <ColumnChart labels={labels} format={v => fmtInt(v)} series={bySeries(buckets, colors.order, shownModel, () => 1, colors.color)} />
        </Section>
        <Section title="Token 构成" sub={`输入 ${fmtTokens(cur.input)} · 输出 ${fmtTokens(cur.output)}${cur.reasoning ? `（推理 ${fmtTokens(cur.reasoning)}）` : ''}`}>
          <ColumnChart labels={labels} format={fmtTokens} series={[
            { id: 'prompt', label: '输入', color: 1, values: perBucket.map(t => t.input) },
            { id: 'completion', label: '输出', color: 2, values: perBucket.map(t => t.output - t.reasoning) },
            { id: 'reasoning', label: '推理', color: 3, values: perBucket.map(t => t.reasoning) },
          ]} />
        </Section>
        <Section title="提示词缓存" sub={`读取 ${fmtTokens(cur.cacheRead)} · 写入 ${fmtTokens(cur.cacheWrite)}`}>
          <ColumnChart labels={labels} format={fmtTokens} series={[
            { id: 'uncached', label: '未缓存', color: 'other', values: perBucket.map(t => Math.max(0, t.input - t.cacheRead - t.cacheWrite)) },
            { id: 'read', label: '缓存读取', color: 4, values: perBucket.map(t => t.cacheRead) },
            { id: 'write', label: '缓存写入', color: 1, values: perBucket.map(t => t.cacheWrite) },
          ]} />
        </Section>
        <Section title="缓存命中率" sub={cur.savings > 0 ? `缓存节省约 ${money(cur.savings)}` : cur.savings < 0 ? `缓存写入多花约 ${money(-cur.savings)}` : '命中部分按缓存价格计费'}>
          <LineChart labels={labels} values={perBucket.map(t => t.hitRate)} format={v => fmtPct(v)} />
        </Section>
      </div>
    </>
  );
}

// ---- logs --------------------------------------------------------------------------------------------

const FINISH: Record<string, string> = { stop: '完成', end_turn: '完成', length: '长度上限', max_tokens: '长度上限', tool_calls: '工具调用', tool_use: '工具调用', content_filter: '内容过滤', stop_sequence: '停止词' };

function LogDetail({ r, pricing }: { r: UsageRecord; pricing: PricingFile }) {
  const c = costOf(r, pricing);
  const rows: Array<[string, string]> = [
    ['请求模型', r.model || '—'],
    ['返回模型', r.responseModel || r.model || '—'],
    ['连接', `${r.profile || r.profileId || '—'}${r.provider ? `（${r.provider}）` : ''}`],
    ['角色 / 聊天', `${r.character || '—'} / ${r.chat || '—'}`],
    ['输入', `${fmtInt(r.input)}（缓存读取 ${fmtInt(r.cacheRead)}，缓存写入 ${fmtInt(r.cacheWrite)}）`],
    ['输出', `${fmtInt(r.output)}${r.reasoning ? `（推理 ${fmtInt(r.reasoning)}）` : ''}`],
    ['费用', c ? `${fmtMoney(c.value, pricing.currency)} · ${c.reported ? '服务商报告' : `按 ${c.model} 计价${c.multiplier !== 1 ? ` × ${c.multiplier}` : ''}`}` : '没有定价'],
    ['耗时', `${fmtMs(r.duration)}（首字 ${fmtMs(r.ttft)}）`],
    ['时间', new Date(r.t).toLocaleString()],
  ];
  return (
    <div className="mt-ctx-logdetail">
      {rows.map(([k, v]) => <div key={k}><small className="mt-faint">{k}</small><span>{v}</span></div>)}
      {r.error ? <div className="mt-ctx-logdetail-error"><small className="mt-faint">错误</small><span className="mt-err">{r.error}</span></div> : null}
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
    && (!q || [r.model, r.responseModel, r.profile, r.character, r.chat, sourceLabel(r.source)].some(v => v?.toLowerCase().includes(q)))), [current, status, q]);
  return (
    <>
      <Section title="请求" sub={`${fmtInt(current.length)} 次`}>
        <ColumnChart labels={buckets.map(b => b.label)} height={70} format={v => fmtInt(v)} total={false}
          series={[{ id: 'requests', label: '请求', color: 3, values: buckets.map(b => b.records.length) }]} />
      </Section>
      <div className="mt-ctx-filters">
        <input className="text_pole flex1" placeholder="搜索模型、连接、角色、聊天、来源" value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索日志" />
        <select className="text_pole" value={status} onChange={e => setStatus(e.target.value)} aria-label="状态">
          <option value="">全部状态</option><option value="ok">成功</option><option value="error">失败</option><option value="aborted">中止</option>
        </select>
        <small className="mt-faint">{fmtInt(rows.length)} 条</small>
      </div>
      <div className="mt-ctx-table-wrap mt-ctx-logs">
        <table className="mt-ctx-table">
          <thead>
            <tr><th>时间</th><th>模型</th><th>连接</th><th>来源</th><th>角色</th><th className="mt-ctx-num">输入</th><th className="mt-ctx-num">输出</th><th className="mt-ctx-num">缓存</th><th className="mt-ctx-num">费用</th><th className="mt-ctx-num">速度</th><th className="mt-ctx-num">首字</th><th>结束</th></tr>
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
                    <td className="mt-ctx-nowrap">{sourceLabel(r.source)}</td>
                    <td className="mt-ctx-ellipsis" title={r.character}>{r.character || '—'}</td>
                    <td className="mt-ctx-num">{fmtInt(r.input)} <small className="mt-faint">tok</small></td>
                    <td className="mt-ctx-num">{fmtInt(r.output)} <small className="mt-faint">tok</small></td>
                    <td className="mt-ctx-num">{r.input ? fmtPct(r.cacheRead / r.input) : '—'}</td>
                    <td className="mt-ctx-num">{c ? fmtMoney(c.value, pricing.currency) : <span className="mt-faint">—</span>}</td>
                    <td className="mt-ctx-num">{speed === null ? '—' : `${speed.toFixed(1)} tok/s`}</td>
                    <td className="mt-ctx-num">{fmtMs(r.ttft)}</td>
                    <td className="mt-ctx-nowrap">{r.status === 'error' ? <span className="mt-err"><i className="fa-solid fa-circle-exclamation"></i> 失败</span> : r.status === 'aborted' ? <span className="mt-faint">中止</span> : FINISH[r.finish ?? ''] ?? r.finish ?? '—'}</td>
                  </tr>
                  {expanded ? <tr className="mt-ctx-logdetail-row"><td colSpan={12}><LogDetail r={r} pricing={pricing} /></td></tr> : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {!rows.length ? <div className="mt-empty">没有匹配的请求</div> : null}
      </div>
      {rows.length > limit ? <button type="button" className="menu_button" onClick={() => setLimit(x => x + 100)}>显示更多（还有 {fmtInt(rows.length - limit)} 条）</button> : null}
    </>
  );
}
