/**
 * Cost pricing, as CC Switch lays it out: billing defaults per connection (multiplier and which model
 * is billed), models.dev sync into the local pricing file, and the per-model price table.
 */
import { useEffect, useMemo, useState } from 'react';
import { Modal } from './kit';
import { st } from '../st/state';
import { api } from '../api';
import { notify } from '../store';
import { confirmPopup } from '../st/popup';
import { pricingStore } from '../st/context-manager';
import { DEFAULT_BILLING, findModelPrice, type BillingDefault, type BillingMode, type CatalogModel, type CatalogPage, type ModelPrice, type PricingFile } from '@core/context/pricing';
import { shownModel, type UsageRecord } from '@core/context/usage';
import { NumberInput, Section, Switch, fmtPrice, fmtTime, useContextManager } from './context-kit';

const MODES: Array<{ value: BillingMode; label: string; hint: string }> = [
  { value: 'response', label: '返回模型', hint: '按服务商返回的实际模型计价（路由、别名时更准确）' },
  { value: 'request', label: '请求模型', hint: '按请求中填写的模型计价' },
  { value: 'reported', label: '服务商报告', hint: '使用服务商报告的费用（OpenRouter），没有时按返回模型计价' },
];

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: 'Anthropic · Claude', openai: 'OpenAI · GPT / o 系列', google: 'Google · Gemini',
  deepseek: 'DeepSeek', xai: 'xAI · Grok', mistral: 'Mistral', moonshotai: 'Moonshot · Kimi',
  alibaba: '阿里 · Qwen', zhipuai: '智谱 · GLM', minimax: 'MiniMax', xiaomi: '小米 · MiMo', stepfun: '阶跃 · Step',
};
const providerName = (id: string) => PROVIDER_NAMES[id] || id;
const priceProvider = (m: ModelPrice) => m.provider || (m.id.includes('/') ? m.id.split('/')[0] :
  /^claude-/i.test(m.id) ? 'anthropic' : /^(gpt-|o[134](?:-|$))/i.test(m.id) ? 'openai' :
  /^gemini-/i.test(m.id) ? 'google' : /^deepseek-/i.test(m.id) ? 'deepseek' : '其他');

function PricePagination({ page, total, size, onChange }: { page: number; total: number; size: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <div className="mt-ctx-price-pagination">
    <small className="mt-faint">共 {total} 个 · 第 {page + 1} / {pages} 页</small>
    <button type="button" className="menu_button" disabled={page === 0} onClick={() => onChange(page - 1)}>上一页</button>
    <button type="button" className="menu_button" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>下一页</button>
  </div>;
}

async function persist(change: (p: PricingFile) => PricingFile, done?: string): Promise<boolean> {
  const current = pricingStore.data;
  if (!current) return false;
  try {
    await pricingStore.save(change(structuredClone(current)));
    if (done) notify('success', done, '成本定价');
    return true;
  } catch (err) {
    notify('error', (err as Error).message, '保存定价失败');
    return false;
  }
}

// ---- billing defaults ---------------------------------------------------------------------------------

function BillingDefaults({ pricing }: { pricing: PricingFile }) {
  const profiles = (st.settings?.profiles ?? []).filter(p => !p.draft);
  const initial = () => ({ currency: pricing.currency, rate: pricing.rate, defaults: Object.fromEntries(profiles.map(p => [p.id, pricing.defaults[p.id] ?? DEFAULT_BILLING])) as Record<string, BillingDefault> });
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial()), [pricing]);
  const dirty = draft.currency !== pricing.currency || draft.rate !== pricing.rate
    || profiles.some(p => JSON.stringify(draft.defaults[p.id]) !== JSON.stringify(pricing.defaults[p.id] ?? DEFAULT_BILLING));
  const set = (id: string, patch: Partial<BillingDefault>) => setDraft(d => ({ ...d, defaults: { ...d.defaults, [id]: { ...d.defaults[id], ...patch } } }));
  const save = () => void persist(p => {
    const defaults = { ...p.defaults };
    for (const [id, d] of Object.entries(draft.defaults)) {
      if (d.multiplier === 1 && d.mode === 'response') delete defaults[id];
      else defaults[id] = d;
    }
    return { ...p, currency: draft.currency || '$', rate: draft.rate || 1, defaults };
  }, '已保存计费默认配置');
  return (
    <Section title="计费默认配置" sub="设置各连接的默认倍率与计费模式。倍率用于中转站等按官方价格乘以系数计费的情况。" actions={
      <button type="button" className={`menu_button mt-ctx-primary ${dirty ? '' : 'disabled'}`} disabled={!dirty} onClick={save}>保存</button>
    }>
      <div className="mt-ctx-table-wrap">
        <table className="mt-ctx-table mt-ctx-form-table">
          <thead><tr><th>连接</th><th>默认倍率</th><th>计费模式</th></tr></thead>
          <tbody>
            {profiles.map(p => (
              <tr key={p.id}>
                <td><b>{p.name}</b> <small className="mt-faint">{p.model}</small></td>
                <td><NumberInput value={draft.defaults[p.id]?.multiplier ?? 1} min={0} step={0.1} onCommit={v => set(p.id, { multiplier: v })} /></td>
                <td>
                  <select className="text_pole" value={draft.defaults[p.id]?.mode ?? 'response'} title={MODES.find(m => m.value === (draft.defaults[p.id]?.mode ?? 'response'))?.hint} onChange={e => set(p.id, { mode: e.target.value as BillingMode })}>
                    {MODES.map(m => <option key={m.value} value={m.value} title={m.hint}>{m.label}</option>)}
                  </select>
                </td>
              </tr>
            ))}
            <tr>
              <td><b>显示货币</b> <small className="mt-faint">价目按美元填写，显示时按汇率换算</small></td>
              <td><input className="text_pole mt-num" value={draft.currency} maxLength={4} aria-label="货币符号" onChange={e => setDraft(d => ({ ...d, currency: e.target.value }))} /></td>
              <td><span className="mt-ctx-inline">汇率 <NumberInput value={draft.rate} min={0} step={0.01} onCommit={v => setDraft(d => ({ ...d, rate: v }))} /> / 美元</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </Section>
  );
}

// ---- models.dev sync -------------------------------------------------------------------------------------

function SyncCard({ pricing, onPick }: { pricing: PricingFile; onPick: () => void }) {
  const [busy, setBusy] = useState('');
  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(label);
    try { await action(); } catch (err) { notify('error', (err as Error).message, label); }
    setBusy('');
  };
  const sync = () => run('同步', async () => {
    const r = await api.syncPricing();
    pricingStore.adopt(r);
    notify('success', `已同步：更新 ${r.updated} 个，新增 ${r.added} 个模型价格`, 'models.dev');
  });
  const reload = () => run('重新加载', async () => {
    pricingStore.adopt(await api.reloadPricing());
    notify('success', '已重新读取本地定价文件', '成本定价');
  });
  return (
    <Section title="自动同步 models.dev 定价" sub="开启后，myTavern 会在启动时和每天拉取所选模型的最新价格，并保存到本地定价文件。" className="mt-ctx-sync" actions={
      <Switch label={pricing.sync.auto ? '已开启' : '已关闭'} checked={pricing.sync.auto} onChange={v => void persist(p => ({ ...p, sync: { ...p.sync, auto: v } }))} />
    }>
      <div className="mt-ctx-sync-info">
        <small className="mt-faint">上次同步：{pricing.sync.lastSync ? fmtTime(pricing.sync.lastSync, true) : '从未同步'}</small>
        <span className="mt-ctx-inline"><small className="mt-faint">常用模型：</small><Switch label={pricing.sync.common ? '已开启' : '已关闭'} checked={pricing.sync.common} title="同步时为最近 30 天用过、还没有定价的模型添加 models.dev 价格" onChange={v => void persist(p => ({ ...p, sync: { ...p.sync, common: v } }))} /></span>
      </div>
      {pricing.sync.lastError ? <small className="mt-err">上次同步失败：{pricing.sync.lastError}</small> : null}
      <div className="mt-ctx-filepath">
        <small className="mt-faint">本地定价文件</small>
        <code>{pricingStore.path}</code>
      </div>
      <div className="mt-ctx-sync-actions">
        <button type="button" className="menu_button menu_button_icon" onClick={() => void api.openPricingFolder().catch(err => notify('error', (err as Error).message))}><i className="fa-regular fa-folder-open"></i><span>打开目录</span></button>
        <button type="button" className={`menu_button menu_button_icon ${busy ? 'disabled' : ''}`} onClick={() => !busy && void reload()}><i className={`fa-solid fa-rotate ${busy === '重新加载' ? 'fa-spin' : ''}`}></i><span>重新加载文件</span></button>
        <button type="button" className="menu_button menu_button_icon" onClick={onPick}><i className="fa-solid fa-sliders"></i><span>选择模型</span></button>
        <button type="button" className={`menu_button menu_button_icon mt-ctx-primary ${busy ? 'disabled' : ''}`} onClick={() => !busy && void sync()}><i className={`fa-solid fa-arrows-rotate ${busy === '同步' ? 'fa-spin' : ''}`}></i><span>立即同步</span></button>
      </div>
    </Section>
  );
}

// ---- model picker (models.dev) -------------------------------------------------------------------------

function CatalogPicker({ pricing, onClose, initialQuery = '' }: { pricing: PricingFile; onClose: () => void; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [provider, setProvider] = useState('');
  const [page, setPage] = useState(0);
  const [catalog, setCatalog] = useState<CatalogPage>({ models: [], total: 0, providers: [] });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Map<string, CatalogModel>>(new Map());
  const size = 50;
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      api.searchPricingCatalog(query, provider, page * size, size).then(r => {
        if (!cancelled) { setCatalog(r); setError(''); }
      }, err => {
        if (!cancelled) { setError((err as Error).message); setCatalog(c => ({ ...c, models: [], total: 0 })); }
      }).finally(() => { if (!cancelled) setLoading(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, provider, page]);
  const results = loading ? [] : catalog.models;
  const key = (c: CatalogModel) => c.id.toLowerCase();
  const has = (c: CatalogModel) => pricing.models.some(m => m.id.toLowerCase() === c.id.toLowerCase());
  const toggle = (c: CatalogModel) => {
    if (has(c) || saving) return;
    setPicked(prev => { const next = new Map(prev); if (next.has(key(c))) next.delete(key(c)); else next.set(key(c), c); return next; });
  };
  const selectPage = () => setPicked(prev => {
    const next = new Map(prev);
    for (const c of results) if (!has(c) && !next.has(key(c))) next.set(key(c), c);
    return next;
  });
  const add = async () => {
    if (saving || !picked.size) return;
    setSaving(true);
    const now = Date.now();
    const rows: ModelPrice[] = [...picked.values()].map(c => ({ id: c.id, name: c.name, provider: c.provider, input: c.input, output: c.output, ...(c.cacheRead !== undefined ? { cacheRead: c.cacheRead } : {}), ...(c.cacheWrite !== undefined ? { cacheWrite: c.cacheWrite } : {}), source: 'models.dev', updatedAt: now }));
    if (await persist(p => ({ ...p, models: [...p.models, ...rows.filter(r => !p.models.some(m => m.id.toLowerCase() === r.id.toLowerCase()))] }), `已添加 ${rows.length} 个模型`)) onClose();
    else setSaving(false);
  };
  return (
    <Modal title="从 models.dev 选择模型" onClose={onClose} className="mt-ctx-picker-modal" footer={
      <>
        <button type="button" className="menu_button mt-ctx-primary" disabled={!picked.size || saving} onClick={() => void add()}>{saving ? '正在添加…' : picked.size ? `添加 ${picked.size} 个模型` : '添加所选模型'}</button>
        <button type="button" className="menu_button" disabled={saving} onClick={onClose}>取消</button>
      </>
    }>
      <div className="mt-ctx-root mt-ctx-picker">
        <div className="mt-ctx-filters">
          <input className="text_pole" placeholder="搜索模型或服务商，如 claude sonnet、openrouter gemini" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} autoFocus aria-label="搜索 models.dev" />
          <select className="text_pole" value={provider} aria-label="筛选目录服务商" onChange={e => { setProvider(e.target.value); setPage(0); }}>
            <option value="">全部服务商</option>
            {catalog.providers.map(p => <option key={p} value={p}>{providerName(p)}</option>)}
          </select>
        </div>
        <small className="mt-hint">价格为每百万 tokens 的美元价格；优先显示模型制造商的报价。离线时使用上次缓存或内置目录。已添加模型可在定价表中编辑。</small>
        <div className="mt-ctx-sync-actions">
          <button type="button" className="menu_button" disabled={loading || saving || !results.some(c => !has(c) && !picked.has(key(c)))} onClick={selectPage}>选择本页未添加模型</button>
          <button type="button" className="menu_button" disabled={!picked.size || saving} onClick={() => setPicked(new Map())}>清空选择（{picked.size}）</button>
        </div>
        {error ? <div className="info-block error">{error}</div> : null}
        <div className="mt-ctx-table-wrap">
          <table className="mt-ctx-table">
            <thead><tr><th></th><th>模型</th><th>服务商</th><th className="mt-ctx-num">输入</th><th className="mt-ctx-num">输出</th><th className="mt-ctx-num">缓存命中</th><th className="mt-ctx-num">缓存创建</th></tr></thead>
            <tbody>
              {results.map(c => (
                <tr key={`${c.provider}/${c.id}`} className={picked.has(key(c)) ? 'active' : ''} onClick={() => toggle(c)}>
                  <td><input type="checkbox" checked={has(c) || picked.has(key(c))} disabled={has(c) || saving} readOnly aria-label={`选择 ${c.id}`} /></td>
                  <td><code>{c.id}</code> <small className="mt-faint">{c.name}</small>{has(c) ? <span className="mt-ctx-badge">已添加</span> : null}</td>
                  <td className="mt-faint">{providerName(c.provider)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.input)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.output)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.cacheRead)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.cacheWrite)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!results.length ? <div className="mt-empty">{loading ? <><i className="fa-solid fa-spinner fa-spin"></i>正在读取 models.dev…</> : '没有匹配的模型'}</div> : null}
        </div>
        {!loading && !error ? <PricePagination page={page} total={catalog.total} size={size} onChange={setPage} /> : null}
      </div>
    </Modal>
  );
}

// ---- price table --------------------------------------------------------------------------------------

function PriceEditor({ row, onClose }: { row: ModelPrice | null; onClose: () => void }) {
  const [d, setD] = useState<ModelPrice>(row ?? { id: '', name: '', input: 0, output: 0, source: 'manual' });
  const field = (key: 'input' | 'output' | 'cacheRead' | 'cacheWrite', label: string, optional = false) => (
    <label className="mt-ctx-field">
      <small>{label}</small>
      <input className="text_pole" type="number" min={0} step={0.001} placeholder={optional ? '留空按输入价格' : '0'} value={d[key] ?? ''}
        onChange={e => setD(x => ({ ...x, [key]: e.target.value === '' ? (optional ? undefined : 0) : Number(e.target.value) }))} />
    </label>
  );
  const save = async () => {
    const id = d.id.trim();
    if (!id) { notify('warning', '请填写模型 ID'); return; }
    const next: ModelPrice = { ...d, id, name: d.name?.trim() || undefined, updatedAt: Date.now() };
    const ok = await persist(p => {
      const others = p.models.filter(m => m !== p.models.find(x => x.id === row?.id) && m.id.toLowerCase() !== id.toLowerCase());
      const at = row ? p.models.findIndex(x => x.id === row.id) : -1;
      const models = [...others];
      models.splice(at < 0 ? models.length : Math.min(at, models.length), 0, next);
      return { ...p, models };
    }, row ? '已更新价格' : '已添加模型');
    if (ok) onClose();
  };
  return (
    <Modal title={row ? '编辑模型价格' : '添加模型价格'} onClose={onClose} footer={<><button type="button" className="menu_button mt-ctx-primary" onClick={() => void save()}>保存</button><button type="button" className="menu_button" onClick={onClose}>取消</button></>}>
      <div className="mt-ctx-root mt-ctx-editor">
        <label className="mt-ctx-field"><small>模型 ID（请求或返回中的模型名；可用 * 通配，或 /正则/）</small><input className="text_pole" value={d.id} onChange={e => setD(x => ({ ...x, id: e.target.value }))} autoFocus placeholder="claude-sonnet-4-5" /></label>
        <label className="mt-ctx-field"><small>显示名称</small><input className="text_pole" value={d.name ?? ''} onChange={e => setD(x => ({ ...x, name: e.target.value }))} placeholder="Claude Sonnet 4.5" /></label>
        <div className="mt-ctx-editor-grid">
          {field('input', '输入成本（$/百万 tokens）')}
          {field('output', '输出成本（$/百万 tokens）')}
          {field('cacheRead', '缓存命中（$/百万 tokens）', true)}
          {field('cacheWrite', '缓存创建（$/百万 tokens）', true)}
        </div>
        <Switch label="随 models.dev 同步更新" checked={d.source === 'models.dev'} onChange={v => setD(x => ({ ...x, source: v ? 'models.dev' : 'manual' }))} />
        <small className="mt-hint">匹配时忽略大小写、服务商前缀（anthropic/…）、日期后缀和点与短横线的差别，所以 claude-sonnet-4-5 也匹配 anthropic/claude-sonnet-4.5 与 claude-sonnet-4-5-20250929。</small>
      </div>
    </Modal>
  );
}

export function PricingTab({ records }: { records: UsageRecord[] }) {
  useContextManager();
  const pricing = pricingStore.data;
  const [editing, setEditing] = useState<ModelPrice | null | undefined>(undefined);
  const [picking, setPicking] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => { void pricingStore.load(); }, []);
  const unpriced = useMemo(() => (pricing ? [...new Set(records.filter(r => r.input || r.output).map(shownModel))].filter(m => m !== 'mock' && !findModelPrice(m, pricing.models)) : []), [records, pricing]);
  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (pricing?.models ?? []).filter(m => (!provider || priceProvider(m) === provider)
      && terms.every(t => `${m.id} ${m.name ?? ''} ${priceProvider(m)} ${providerName(priceProvider(m))}`.toLowerCase().includes(t)));
  }, [pricing, query, provider]);
  if (!pricing) return <div className="mt-empty">{pricingStore.error ? <span className="mt-err">{pricingStore.error}</span> : <><i className="fa-solid fa-spinner fa-spin"></i>正在读取定价…</>}</div>;
  const size = 30;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / size) - 1));
  const visible = filtered.slice(currentPage * size, (currentPage + 1) * size);
  const providers = [...new Set(pricing.models.map(priceProvider))];
  const remove = async (row: ModelPrice) => {
    if (await confirmPopup(`删除「${row.name || row.id}」的价格？`)) void persist(p => ({ ...p, models: p.models.filter(m => m.id !== row.id) }));
  };
  return (
    <>
      <BillingDefaults pricing={pricing} />
      <SyncCard pricing={pricing} onPick={() => setPicking('')} />
      <Section title="配置各模型的 Token 成本（每百万）" sub={`${pricing.models.length} 个模型 · 美元`} actions={
        <>
          <button type="button" className="menu_button menu_button_icon" onClick={() => setPicking('')}><i className="fa-solid fa-list-check"></i><span>从目录添加</span></button>
          <button type="button" className="menu_button menu_button_icon mt-ctx-primary" onClick={() => setEditing(null)}><i className="fa-solid fa-plus"></i><span>手动添加</span></button>
        </>
      }>
        {unpriced.length ? (
          <div className="info-block warning mt-ctx-unpriced">
            <span>用过但没有定价的模型：</span>
            {unpriced.slice(0, 8).map(m => <button key={m} type="button" className="mt-ctx-chip" title="在 models.dev 中查找" onClick={() => setPicking(m.replace(/^.*\//, ''))}>{m}</button>)}
          </div>
        ) : null}
        <div className="mt-ctx-filters">
          <input className="text_pole" value={query} placeholder="搜索模型 ID、名称或服务商" aria-label="搜索已配置模型" onChange={e => { setQuery(e.target.value); setPage(0); }} />
          <select className="text_pole" value={provider} aria-label="筛选定价服务商" onChange={e => { setProvider(e.target.value); setPage(0); }}>
            <option value="">全部服务商</option>
            {providers.map(p => <option key={p} value={p}>{providerName(p)}</option>)}
          </select>
        </div>
        <div className="mt-ctx-table-wrap">
          <table className="mt-ctx-table mt-ctx-prices">
            <thead><tr><th>模型</th><th>显示名称</th><th className="mt-ctx-num">输入成本</th><th className="mt-ctx-num">输出成本</th><th className="mt-ctx-num">缓存命中</th><th className="mt-ctx-num">缓存创建</th><th className="mt-ctx-num">操作</th></tr></thead>
            <tbody>
              {visible.map(m => (
                <tr key={m.id}>
                  <td><code>{m.id}</code>{m.source === 'manual' ? <span className="mt-ctx-badge" title="手动价格，同步时不会被覆盖">手动</span> : null}</td>
                  <td>{m.name || <span className="mt-faint">—</span>}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.input)}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.output)}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.cacheRead)}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.cacheWrite)}</td>
                  <td className="mt-ctx-num mt-ctx-nowrap">
                    <button type="button" className="mt-ctx-icon" title="编辑" aria-label={`编辑 ${m.id}`} onClick={() => setEditing(m)}><i className="fa-solid fa-pen"></i></button>
                    <button type="button" className="mt-ctx-icon mt-err" title="删除" aria-label={`删除 ${m.id}`} onClick={() => void remove(m)}><i className="fa-regular fa-trash-can"></i></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length ? <div className="mt-empty">{pricing.models.length ? '没有匹配的模型，请调整搜索或服务商筛选。' : '还没有模型价格。点击“手动添加”，或“从目录添加”导入。'}</div> : null}
        </div>
        <PricePagination page={currentPage} total={filtered.length} size={size} onChange={setPage} />
      </Section>
      {editing !== undefined ? <PriceEditor row={editing} onClose={() => setEditing(undefined)} /> : null}
      {picking !== null ? <CatalogPicker pricing={pricing} initialQuery={picking} onClose={() => setPicking(null)} /> : null}
    </>
  );
}
