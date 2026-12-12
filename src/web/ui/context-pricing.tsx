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
import { t } from '../i18n';
import { isAdminUser } from '../account';

const MODES: Array<{ value: BillingMode; label: string; hint: string }> = [
  { value: 'response', label: 'Returned model', hint: 'Priced by the model the provider says it used (more accurate with routing and aliases)' },
  { value: 'request', label: 'Requested model', hint: 'Priced by the model named in the request' },
  { value: 'reported', label: 'Reported by the provider', hint: 'Uses the cost the provider reports (OpenRouter), otherwise priced by the returned model' },
];

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: 'Anthropic · Claude', openai: 'OpenAI · GPT / o series', google: 'Google · Gemini',
  deepseek: 'DeepSeek', xai: 'xAI · Grok', mistral: 'Mistral', moonshotai: 'Moonshot · Kimi',
  alibaba: 'Alibaba · Qwen', zhipuai: 'Zhipu · GLM', minimax: 'MiniMax', xiaomi: 'Xiaomi · MiMo', stepfun: 'StepFun · Step', other: 'Other',
};
const providerName = (id: string) => (PROVIDER_NAMES[id] ? t(PROVIDER_NAMES[id]) : id);
const priceProvider = (m: ModelPrice) => m.provider || (m.id.includes('/') ? m.id.split('/')[0] :
  /^claude-/i.test(m.id) ? 'anthropic' : /^(gpt-|o[134](?:-|$))/i.test(m.id) ? 'openai' :
  /^gemini-/i.test(m.id) ? 'google' : /^deepseek-/i.test(m.id) ? 'deepseek' : 'other');

function PricePagination({ page, total, size, onChange }: { page: number; total: number; size: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <div className="mt-ctx-price-pagination">
    <small className="mt-faint">{t`${total} in all · page ${page + 1} / ${pages}`}</small>
    <button type="button" className="menu_button" disabled={page === 0} onClick={() => onChange(page - 1)}>{t('Previous page')}</button>
    <button type="button" className="menu_button" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>{t('Next page')}</button>
  </div>;
}

async function persist(change: (p: PricingFile) => PricingFile, done?: string): Promise<boolean> {
  const current = pricingStore.data;
  if (!current) return false;
  try {
    await pricingStore.save(change(structuredClone(current)));
    if (done) notify('success', done, t('Pricing'));
    return true;
  } catch (err) {
    notify('error', (err as Error).message, t('Could not save pricing'));
    return false;
  }
}

// ---- billing defaults ---------------------------------------------------------------------------------

/** `readOnly`: the price file is the server's, which only an admin may write (the others see it as it is). */
function BillingDefaults({ pricing, readOnly }: { pricing: PricingFile; readOnly: boolean }) {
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
  }, t('Billing defaults saved'));
  return (
    <Section title={t('Billing defaults')} sub={t('The default multiplier and billing mode for each connection. The multiplier is for relays and the like that bill the official price times a factor.')} actions={readOnly ? undefined :
      <button type="button" className={`menu_button mt-ctx-primary ${dirty ? '' : 'disabled'}`} disabled={!dirty} onClick={save}>{t('Save')}</button>
    }>
      <fieldset className="mt-ctx-table-wrap mt-ctx-fieldset" disabled={readOnly}>
        <table className="mt-ctx-table mt-ctx-form-table">
          <thead><tr><th>{t('Connection')}</th><th>{t('Default multiplier')}</th><th>{t('Billing mode')}</th></tr></thead>
          <tbody>
            {profiles.map(p => (
              <tr key={p.id}>
                <td><b>{p.name}</b> <small className="mt-faint">{p.model}</small></td>
                <td><NumberInput value={draft.defaults[p.id]?.multiplier ?? 1} min={0} step={0.1} onCommit={v => set(p.id, { multiplier: v })} /></td>
                <td>
                  <select className="text_pole" value={draft.defaults[p.id]?.mode ?? 'response'} title={t(MODES.find(m => m.value === (draft.defaults[p.id]?.mode ?? 'response'))?.hint ?? '')} onChange={e => set(p.id, { mode: e.target.value as BillingMode })}>
                    {MODES.map(m => <option key={m.value} value={m.value} title={t(m.hint)}>{t(m.label)}</option>)}
                  </select>
                </td>
              </tr>
            ))}
            <tr>
              <td><b>{t('Display currency')}</b> <small className="mt-faint">{t('Prices are entered in US dollars and converted at the rate for display')}</small></td>
              <td><input className="text_pole mt-num" value={draft.currency} maxLength={4} aria-label={t('Currency symbol')} onChange={e => setDraft(d => ({ ...d, currency: e.target.value }))} /></td>
              <td><span className="mt-ctx-inline">{t('Rate')} <NumberInput value={draft.rate} min={0} step={0.01} onCommit={v => setDraft(d => ({ ...d, rate: v }))} /> {t('/ USD')}</span></td>
            </tr>
          </tbody>
        </table>
      </fieldset>
    </Section>
  );
}

// ---- models.dev sync -------------------------------------------------------------------------------------

function SyncCard({ pricing, onPick, readOnly }: { pricing: PricingFile; onPick: () => void; readOnly: boolean }) {
  const [busy, setBusy] = useState('');
  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(label);
    try { await action(); } catch (err) { notify('error', (err as Error).message, label); }
    setBusy('');
  };
  const sync = () => run('sync', async () => {
    const r = await api.syncPricing();
    pricingStore.adopt(r);
    notify('success', t`Synced: ${r.updated} model prices updated, ${r.added} added`, 'models.dev');
  });
  const reload = () => run('reload', async () => {
    pricingStore.adopt(await api.reloadPricing());
    notify('success', t('Reloaded the local pricing file'), t('Pricing'));
  });
  return (
    <Section title={t('Sync models.dev pricing automatically')} sub={t('When on, myTavern fetches the latest prices of the selected models at startup and every day, and saves them to the local pricing file.')} className="mt-ctx-sync" actions={
      <Switch label={pricing.sync.auto ? t('On') : t('Off')} checked={pricing.sync.auto} disabled={readOnly} onChange={v => void persist(p => ({ ...p, sync: { ...p.sync, auto: v } }))} />
    }>
      <div className="mt-ctx-sync-info">
        <small className="mt-faint">{t`Last sync: ${pricing.sync.lastSync ? fmtTime(pricing.sync.lastSync, true) : t('never synced')}`}</small>
        <span className="mt-ctx-inline"><small className="mt-faint">{t('Common models:')}</small><Switch label={pricing.sync.common ? t('On') : t('Off')} checked={pricing.sync.common} disabled={readOnly} title={t('When syncing, add models.dev prices for models used in the last 30 days that have no pricing yet')} onChange={v => void persist(p => ({ ...p, sync: { ...p.sync, common: v } }))} /></span>
      </div>
      {pricing.sync.lastError ? <small className="mt-err">{t`Last sync failed: ${pricing.sync.lastError}`}</small> : null}
      {pricingStore.path ? (
        <div className="mt-ctx-filepath">
          <small className="mt-faint">{t('Local pricing file')}</small>
          <code>{pricingStore.path}</code>
        </div>
      ) : null}
      {readOnly ? null : <div className="mt-ctx-sync-actions">
        <button type="button" className="menu_button menu_button_icon" onClick={() => void api.openPricingFolder().catch(err => notify('error', (err as Error).message))}><i className="fa-regular fa-folder-open"></i><span>{t('Open folder')}</span></button>
        <button type="button" className={`menu_button menu_button_icon ${busy ? 'disabled' : ''}`} onClick={() => !busy && void reload()}><i className={`fa-solid fa-rotate ${busy === 'reload' ? 'fa-spin' : ''}`}></i><span>{t('Reload file')}</span></button>
        <button type="button" className="menu_button menu_button_icon" onClick={onPick}><i className="fa-solid fa-sliders"></i><span>{t('Select models')}</span></button>
        <button type="button" className={`menu_button menu_button_icon mt-ctx-primary ${busy ? 'disabled' : ''}`} onClick={() => !busy && void sync()}><i className={`fa-solid fa-arrows-rotate ${busy === 'sync' ? 'fa-spin' : ''}`}></i><span>{t('Sync now')}</span></button>
      </div>}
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
    if (await persist(p => ({ ...p, models: [...p.models, ...rows.filter(r => !p.models.some(m => m.id.toLowerCase() === r.id.toLowerCase()))] }), t`Added ${rows.length} models`)) onClose();
    else setSaving(false);
  };
  return (
    <Modal title={t('Choose models from models.dev')} onClose={onClose} className="mt-ctx-picker-modal" footer={
      <>
        <button type="button" className="menu_button mt-ctx-primary" disabled={!picked.size || saving} onClick={() => void add()}>{saving ? t('Adding…') : picked.size ? t`Add ${picked.size} models` : t('Add selected models')}</button>
        <button type="button" className="menu_button" disabled={saving} onClick={onClose}>{t('Cancel')}</button>
      </>
    }>
      <div className="mt-ctx-root mt-ctx-picker">
        <div className="mt-ctx-filters">
          <input className="text_pole" placeholder={t('Search models or providers, e.g. claude sonnet, openrouter gemini')} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} autoFocus aria-label={t('Search models.dev')} />
          <select className="text_pole" value={provider} aria-label={t('Filter catalog providers')} onChange={e => { setProvider(e.target.value); setPage(0); }}>
            <option value="">{t('All providers')}</option>
            {catalog.providers.map(p => <option key={p} value={p}>{providerName(p)}</option>)}
          </select>
        </div>
        <small className="mt-hint">{t('Prices are US dollars per million tokens, preferring the model maker\'s prices. Offline, the last cached or built-in catalog is used. Added models can be edited in the pricing table.')}</small>
        <div className="mt-ctx-sync-actions">
          <button type="button" className="menu_button" disabled={loading || saving || !results.some(c => !has(c) && !picked.has(key(c)))} onClick={selectPage}>{t('Select models on this page not added yet')}</button>
          <button type="button" className="menu_button" disabled={!picked.size || saving} onClick={() => setPicked(new Map())}>{t`Clear selection (${picked.size})`}</button>
        </div>
        {error ? <div className="info-block error">{error}</div> : null}
        <div className="mt-ctx-table-wrap">
          <table className="mt-ctx-table">
            <thead><tr><th></th><th>{t('Model')}</th><th>{t('Provider')}</th><th className="mt-ctx-num">{t('Input')}</th><th className="mt-ctx-num">{t('Output')}</th><th className="mt-ctx-num">{t('Cache hit')}</th><th className="mt-ctx-num">{t('Cache write')}</th></tr></thead>
            <tbody>
              {results.map(c => (
                <tr key={`${c.provider}/${c.id}`} className={picked.has(key(c)) ? 'active' : ''} onClick={() => toggle(c)}>
                  <td><input type="checkbox" checked={has(c) || picked.has(key(c))} disabled={has(c) || saving} readOnly aria-label={t`Select ${c.id}`} /></td>
                  <td><code>{c.id}</code> <small className="mt-faint">{c.name}</small>{has(c) ? <span className="mt-ctx-badge">{t('Added')}</span> : null}</td>
                  <td className="mt-faint">{providerName(c.provider)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.input)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.output)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.cacheRead)}</td>
                  <td className="mt-ctx-num">{fmtPrice(c.cacheWrite)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!results.length ? <div className="mt-empty">{loading ? <><i className="fa-solid fa-spinner fa-spin"></i>{t('Reading models.dev…')}</> : t('No matching models')}</div> : null}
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
      <input className="text_pole" type="number" min={0} step={0.001} placeholder={optional ? t('Empty = input price') : '0'} value={d[key] ?? ''}
        onChange={e => setD(x => ({ ...x, [key]: e.target.value === '' ? (optional ? undefined : 0) : Number(e.target.value) }))} />
    </label>
  );
  const save = async () => {
    const id = d.id.trim();
    if (!id) { notify('warning', t('Enter a model ID')); return; }
    const next: ModelPrice = { ...d, id, name: d.name?.trim() || undefined, updatedAt: Date.now() };
    const ok = await persist(p => {
      const others = p.models.filter(m => m !== p.models.find(x => x.id === row?.id) && m.id.toLowerCase() !== id.toLowerCase());
      const at = row ? p.models.findIndex(x => x.id === row.id) : -1;
      const models = [...others];
      models.splice(at < 0 ? models.length : Math.min(at, models.length), 0, next);
      return { ...p, models };
    }, row ? t('Price updated') : t('Model added'));
    if (ok) onClose();
  };
  return (
    <Modal title={row ? t('Edit model price') : t('Add model price')} onClose={onClose} footer={<><button type="button" className="menu_button mt-ctx-primary" onClick={() => void save()}>{t('Save')}</button><button type="button" className="menu_button" onClick={onClose}>{t('Cancel')}</button></>}>
      <div className="mt-ctx-root mt-ctx-editor">
        <label className="mt-ctx-field"><small>{t('Model ID (the model name in the request or response; * wildcards or /regex/ work)')}</small><input className="text_pole" value={d.id} onChange={e => setD(x => ({ ...x, id: e.target.value }))} autoFocus placeholder="claude-sonnet-4-5" /></label>
        <label className="mt-ctx-field"><small>{t('Display name')}</small><input className="text_pole" value={d.name ?? ''} onChange={e => setD(x => ({ ...x, name: e.target.value }))} placeholder="Claude Sonnet 4.5" /></label>
        <div className="mt-ctx-editor-grid">
          {field('input', t('Input cost ($/1M tokens)'))}
          {field('output', t('Output cost ($/1M tokens)'))}
          {field('cacheRead', t('Cache hit ($/1M tokens)'), true)}
          {field('cacheWrite', t('Cache write ($/1M tokens)'), true)}
        </div>
        <Switch label={t('Update with models.dev syncs')} checked={d.source === 'models.dev'} onChange={v => setD(x => ({ ...x, source: v ? 'models.dev' : 'manual' }))} />
        <small className="mt-hint">{t('Matching ignores case, provider prefixes (anthropic/…), date suffixes and dots versus dashes, so claude-sonnet-4-5 also matches anthropic/claude-sonnet-4.5 and claude-sonnet-4-5-20250929.')}</small>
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
  if (!pricing) return <div className="mt-empty">{pricingStore.error ? <span className="mt-err">{pricingStore.error}</span> : <><i className="fa-solid fa-spinner fa-spin"></i>{t('Reading pricing…')}</>}</div>;
  const size = 30;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / size) - 1));
  const visible = filtered.slice(currentPage * size, (currentPage + 1) * size);
  const providers = [...new Set(pricing.models.map(priceProvider))];
  const readOnly = !isAdminUser();
  const remove = async (row: ModelPrice) => {
    if (await confirmPopup(t`Delete the price of "${row.name || row.id}"?`)) void persist(p => ({ ...p, models: p.models.filter(m => m.id !== row.id) }));
  };
  return (
    <>
      {readOnly ? <div className="info-block info" id="mt-pricing-admins-only">{t('The model prices are the server\'s, the same for every user: only an admin may change them.')}</div> : null}
      <BillingDefaults pricing={pricing} readOnly={readOnly} />
      <SyncCard pricing={pricing} onPick={() => setPicking('')} readOnly={readOnly} />
      <Section title={t('Token cost per model (per million)')} sub={t`${pricing.models.length} models · USD`} actions={readOnly ? undefined :
        <>
          <button type="button" className="menu_button menu_button_icon" onClick={() => setPicking('')}><i className="fa-solid fa-list-check"></i><span>{t('Add from catalog')}</span></button>
          <button type="button" className="menu_button menu_button_icon mt-ctx-primary" onClick={() => setEditing(null)}><i className="fa-solid fa-plus"></i><span>{t('Add manually')}</span></button>
        </>
      }>
        {unpriced.length ? (
          <div className="info-block warning mt-ctx-unpriced">
            <span>{t('Models used without pricing:')}</span>
            {unpriced.slice(0, 8).map(m => <button key={m} type="button" className="mt-ctx-chip" title={readOnly ? undefined : t('Look up on models.dev')} disabled={readOnly} onClick={() => setPicking(m.replace(/^.*\//, ''))}>{m}</button>)}
          </div>
        ) : null}
        <div className="mt-ctx-filters">
          <input className="text_pole" value={query} placeholder={t('Search model IDs, names or providers')} aria-label={t('Search configured models')} onChange={e => { setQuery(e.target.value); setPage(0); }} />
          <select className="text_pole" value={provider} aria-label={t('Filter pricing providers')} onChange={e => { setProvider(e.target.value); setPage(0); }}>
            <option value="">{t('All providers')}</option>
            {providers.map(p => <option key={p} value={p}>{providerName(p)}</option>)}
          </select>
        </div>
        <div className="mt-ctx-table-wrap">
          <table className="mt-ctx-table mt-ctx-prices">
            <thead><tr><th>{t('Model')}</th><th>{t('Display name')}</th><th className="mt-ctx-num">{t('Input cost')}</th><th className="mt-ctx-num">{t('Output cost')}</th><th className="mt-ctx-num">{t('Cache hit')}</th><th className="mt-ctx-num">{t('Cache write')}</th><th className="mt-ctx-num">{t('Actions')}</th></tr></thead>
            <tbody>
              {visible.map(m => (
                <tr key={m.id}>
                  <td><code>{m.id}</code>{m.source === 'manual' ? <span className="mt-ctx-badge" title={t('A manual price, not overwritten by syncs')}>{t('Manual')}</span> : null}</td>
                  <td>{m.name || <span className="mt-faint">—</span>}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.input)}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.output)}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.cacheRead)}</td>
                  <td className="mt-ctx-num">{fmtPrice(m.cacheWrite)}</td>
                  <td className="mt-ctx-num mt-ctx-nowrap">
                    {readOnly ? null : <>
                      <button type="button" className="mt-ctx-icon" title={t('Edit')} aria-label={t`Edit ${m.id}`} onClick={() => setEditing(m)}><i className="fa-solid fa-pen"></i></button>
                      <button type="button" className="mt-ctx-icon mt-err" title={t('Delete')} aria-label={t`Delete ${m.id}`} onClick={() => void remove(m)}><i className="fa-regular fa-trash-can"></i></button>
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length ? <div className="mt-empty">{pricing.models.length ? t('No matching models; adjust the search or provider filter.') : t('No model prices yet. Click "Add manually", or import with "Add from catalog".')}</div> : null}
        </div>
        <PricePagination page={currentPage} total={filtered.length} size={size} onChange={setPage} />
      </Section>
      {editing !== undefined ? <PriceEditor row={editing} onClose={() => setEditing(undefined)} /> : null}
      {picking !== null ? <CatalogPicker pricing={pricing} initialQuery={picking} onClose={() => setPicking(null)} /> : null}
    </>
  );
}
