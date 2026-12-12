/**
 * Model pricing, kept the way CC Switch keeps it: a local pricing file (`data/model-pricing.json`)
 * with per-model token prices per million (USD), per-connection billing defaults — a multiplier for
 * relays and which model to bill (the one the provider answered with, the one requested, or the
 * provider's own cost report) — and prices synced from models.dev.
 */
import type { UsageRecord } from './usage';
import builtinCatalog from './model-pricing.json';
import { modelKey } from '../llm/model-id';
import { longCacheWriteMultiplier } from './cache-rule-table';
import { priceProviders, serviceOfSource } from '../llm/connection-id';

export type BillingMode = 'response' | 'request' | 'reported';

export interface ModelPrice {
  /** model id as requested or reported; `*` / `?` wildcards and `/regex/` are allowed */
  id: string;
  name?: string;
  /** Pricing provider, used to organize the model list. */
  provider?: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** models.dev rows are refreshed by sync; manual rows are left alone */
  source?: 'manual' | 'models.dev';
  updatedAt?: number;
}

export interface BillingDefault {
  multiplier: number;
  mode: BillingMode;
}

export interface PricingFile {
  version: 1;
  /** Last bundled catalog applied; deleted rows stay deleted until the next catalog revision. */
  builtinRevision?: number;
  /** display currency symbol and its rate per US dollar */
  currency: string;
  rate: number;
  /** by connection profile id */
  defaults: Record<string, BillingDefault>;
  sync: {
    /** sync at startup and daily */
    auto: boolean;
    /** also add prices for models used recently that have none */
    common: boolean;
    lastSync?: number;
    lastError?: string;
  };
  models: ModelPrice[];
}

export const DEFAULT_BILLING: BillingDefault = { multiplier: 1, mode: 'response' };

export const BUILTIN_PRICING_REVISION = 1;
export const BUILTIN_CATALOG: CatalogModel[] = builtinCatalog.models;
/** Offline snapshot of the makers' text-model prices, refreshed by models.dev sync. */
export const DEFAULT_MODELS: ModelPrice[] = BUILTIN_CATALOG.map(c => ({ ...c, source: 'models.dev' }));

export function defaultPricing(): PricingFile {
  return { version: 1, builtinRevision: BUILTIN_PRICING_REVISION, currency: '$', rate: 1, defaults: {}, sync: { auto: false, common: true }, models: structuredClone(DEFAULT_MODELS) };
}

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);
const optNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

export function normalizeModelPrice(raw: unknown): ModelPrice | null {
  if (!isObject(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const out: ModelPrice = { id: raw.id.trim(), input: num(raw.input), output: num(raw.output) };
  if (typeof raw.name === 'string' && raw.name.trim()) out.name = raw.name.trim();
  if (typeof raw.provider === 'string' && raw.provider.trim()) out.provider = raw.provider.trim();
  const read = optNum(raw.cacheRead), write = optNum(raw.cacheWrite);
  if (read !== undefined) out.cacheRead = read;
  if (write !== undefined) out.cacheWrite = write;
  out.source = raw.source === 'models.dev' ? 'models.dev' : 'manual';
  if (typeof raw.updatedAt === 'number') out.updatedAt = raw.updatedAt;
  return out;
}

/** A price row is one model at one provider: the same id may be listed by several providers. */
export const rowKey = (m: Pick<ModelPrice, 'id' | 'provider'>) => `${m.provider ?? ''}/${m.id.toLowerCase()}`;

export function normalizePricing(raw: unknown): PricingFile {
  const base = defaultPricing();
  if (!isObject(raw)) return base;
  const defaults: Record<string, BillingDefault> = {};
  if (isObject(raw.defaults)) for (const [id, d] of Object.entries(raw.defaults)) {
    if (!isObject(d)) continue;
    defaults[id] = { multiplier: num(d.multiplier, 1), mode: ['response', 'request', 'reported'].includes(d.mode) ? d.mode : 'response' };
  }
  const sync = isObject(raw.sync) ? raw.sync : {};
  const seen = new Set<string>();
  const models = (Array.isArray(raw.models) ? raw.models : base.models).map(normalizeModelPrice).filter((m): m is ModelPrice => {
    if (!m || seen.has(rowKey(m))) return false;
    seen.add(rowKey(m));
    return true;
  });
  return {
    version: 1,
    ...(Number.isSafeInteger(raw.builtinRevision) && raw.builtinRevision >= 0 ? { builtinRevision: raw.builtinRevision } : {}),
    currency: typeof raw.currency === 'string' && raw.currency.trim() ? raw.currency.trim().slice(0, 4) : '$',
    rate: num(raw.rate, 1) || 1,
    defaults,
    sync: {
      auto: sync.auto === true,
      common: sync.common !== false,
      ...(typeof sync.lastSync === 'number' ? { lastSync: sync.lastSync } : {}),
      ...(typeof sync.lastError === 'string' && sync.lastError ? { lastError: sync.lastError } : {}),
    },
    models,
  };
}

/** Add missing bundled rows once on upgrade, preserving custom prices and billing settings. */
export function upgradeBuiltinPricing(file: PricingFile): PricingFile {
  if ((file.builtinRevision ?? 0) >= BUILTIN_PRICING_REVISION) return file;
  const next = structuredClone(file);
  const ids = new Set(next.models.map(rowKey));
  for (const row of DEFAULT_MODELS) {
    if (!ids.has(rowKey(row)) && findModelPrice(row.id, file.models)?.source !== 'manual') next.models.push(structuredClone(row));
  }
  next.builtinRevision = BUILTIN_PRICING_REVISION;
  return next;
}

// ---- matching ---------------------------------------------------------------------------------

export { modelKey } from '../llm/model-id';

const wildcard = (id: string) => /[*?]/.test(id) || /^\/.+\/[a-z]*$/s.test(id);
const patterns = new Map<string, RegExp | null>();
function pattern(id: string): RegExp | null {
  if (patterns.has(id)) return patterns.get(id)!;
  let re: RegExp | null = null;
  try {
    const m = /^\/(.*)\/([a-z]*)$/s.exec(id.trim());
    re = m ? new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i')
      : new RegExp(`^${id.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  } catch { re = null; }
  patterns.set(id, re);
  return re;
}

export function matchModel(pattern_: string, model: string): boolean {
  return !!pattern_.trim() && !!pattern(pattern_)?.test(model);
}

/**
 * The price row of a model: the same id, then the same model key, then a wildcard row. With the
 * connection's price providers (connection-id.ts), a manual row comes first, then the providers'
 * own rows in their order, then any other provider's.
 */
export function findModelPrice(model: string, models: ModelPrice[], providers: readonly string[] = []): ModelPrice | undefined {
  if (!model) return undefined;
  const lower = model.toLowerCase();
  const key = modelKey(model);
  const rank = (m: ModelPrice) => !providers.length || m.source === 'manual' ? 0 : providers.includes(m.provider ?? '') ? 1 + providers.indexOf(m.provider!) : 1 + providers.length;
  let best: ModelPrice | undefined, bestScore = Infinity;
  for (const m of models) {
    if (wildcard(m.id)) continue;
    const exact = m.id.toLowerCase() === lower;
    if (!exact && modelKey(m.id) !== key) continue;
    const score = rank(m) * 2 + (exact ? 0 : 1);
    if (score < bestScore) { best = m; bestScore = score; }
  }
  return best ?? models.find(m => wildcard(m.id) && (matchModel(m.id, model) || matchModel(m.id, key)));
}

export const billingFor = (profileId: string | undefined, pricing: PricingFile): BillingDefault => (profileId && pricing.defaults[profileId]) || DEFAULT_BILLING;

/** The model a record is billed as, by its connection's billing mode. */
export function billedModel(r: Pick<UsageRecord, 'model' | 'responseModel' | 'profileId'>, pricing: PricingFile): string {
  return billingFor(r.profileId, pricing).mode === 'request' ? r.model : r.responseModel || r.model;
}

export interface Cost {
  /** display currency */
  value: number;
  /** from the provider's cost report */
  reported: boolean;
  /** model whose price was used */
  model: string;
  multiplier: number;
}

type Billable = Pick<UsageRecord, 'model' | 'responseModel' | 'profileId' | 'provider' | 'service' | 'host' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheWriteLong' | 'cost'>;

/** USD per million tokens for a request's cache writes; `cacheWriteLong` is Anthropic's 1h tier, priced by the cache rule tables. */
function writeCost(r: Billable, p: ModelPrice, write: number): number {
  const multiplier = longCacheWriteMultiplier('anthropic');
  const long = multiplier === null ? 0 : Math.min(r.cacheWriteLong ?? 0, write);
  return (write - long) * (p.cacheWrite ?? p.input) + long * (multiplier ?? 0) * p.input;
}

type Priced = { price: ModelPrice; model: string } | null;
/**
 * The price rows already found in a price list, by model and price providers: the usage views price every
 * record several times over, and thousands of records name a handful of models. A list that grew starts over.
 */
const pricedIn = new WeakMap<ModelPrice[], { size: number; found: Map<string, Priced> }>();

function priceOf(r: Billable, pricing: PricingFile): Priced {
  const first = billedModel(r, pricing);
  const second = first === r.model ? r.responseModel : r.model;
  // records from before connections were recorded: the API source still names the service
  const providers = priceProviders(r.service ?? serviceOfSource(r.provider), r.host);
  let known = pricedIn.get(pricing.models);
  if (!known || known.size !== pricing.models.length) pricedIn.set(pricing.models, known = { size: pricing.models.length, found: new Map() });
  const key = `${first}\n${second ?? ''}\n${providers.join('\n')}`;
  let priced = known.found.get(key);
  if (priced === undefined) {
    priced = null;
    for (const model of [first, second]) {
      const price = model ? findModelPrice(model, pricing.models, providers) : undefined;
      if (price) { priced = { price, model: model! }; break; }
    }
    known.found.set(key, priced);
  }
  return priced;
}

/** Cost in the display currency; null when nothing prices the request. */
export function costOf(r: Billable, pricing: PricingFile): Cost | null {
  const b = billingFor(r.profileId, pricing);
  if (b.mode === 'reported' && typeof r.cost === 'number' && r.cost > 0) return { value: r.cost * pricing.rate, reported: true, model: r.responseModel || r.model, multiplier: 1 };
  const found = priceOf(r, pricing);
  if (!found) return null;
  const p = found.price;
  const read = Math.min(r.cacheRead, r.input);
  const write = Math.min(r.cacheWrite, r.input - read);
  const plain = Math.max(0, r.input - read - write);
  const usd = (plain * p.input + read * (p.cacheRead ?? p.input) + writeCost(r, p, write) + r.output * p.output) / 1e6;
  return { value: usd * b.multiplier * pricing.rate, reported: false, model: found.model, multiplier: b.multiplier };
}

/** What reading from cache saved, less what writing to it cost extra (display currency). */
export function cacheSavings(r: Billable, pricing: PricingFile): number {
  const found = priceOf(r, pricing);
  if (!found) return 0;
  const p = found.price;
  const usd = (r.cacheRead * (p.input - (p.cacheRead ?? p.input)) - (writeCost(r, p, r.cacheWrite) - r.cacheWrite * p.input)) / 1e6;
  return usd * billingFor(r.profileId, pricing).multiplier * pricing.rate;
}

// ---- models.dev ------------------------------------------------------------------------------------

export interface CatalogModel {
  provider: string;
  id: string;
  name: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** what the model reads (models.dev `modalities.input`: text, image, audio, pdf …) */
  inputModalities?: string[];
}

export interface CatalogPage {
  models: CatalogModel[];
  total: number;
  providers: string[];
}

/** Search the full catalog, keeping providers available even when a query has no matches. */
export function searchCatalog(catalog: CatalogModel[], query = '', provider = '', offset = 0, limit = 50): CatalogPage {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const models = catalog.filter(m => (!provider || m.provider === provider)
    && terms.every(t => `${m.provider}/${m.id} ${m.name}`.toLowerCase().includes(t)));
  const start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const size = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.floor(limit))) : 50;
  return { models: models.slice(start, start + size), total: models.length, providers: [...new Set(catalog.map(m => m.provider))] };
}

/** Providers whose prices are the model makers' own, preferred over resellers listing the same model. */
export const PREFERRED_PROVIDERS = ['anthropic', 'openai', 'google', 'deepseek', 'xai', 'mistral', 'moonshotai', 'alibaba', 'zhipuai', 'minimax', 'xiaomi', 'stepfun', 'openrouter'];

/** models.dev `api.json` (providers → models → cost per million) as a flat list of priced models. */
export function flattenCatalog(api: unknown): CatalogModel[] {
  const out: CatalogModel[] = [];
  if (!isObject(api)) return out;
  for (const [providerId, provider] of Object.entries(api)) {
    if (!isObject(provider) || !isObject(provider.models)) continue;
    for (const [id, model] of Object.entries(provider.models)) {
      const cost = isObject(model) && isObject(model.cost) ? model.cost : null;
      if (!cost || optNum(cost.input) === undefined || optNum(cost.output) === undefined) continue;
      out.push({
        provider: String(provider.id ?? providerId), id: String(model.id ?? id), name: String(model.name ?? id), input: cost.input, output: cost.output,
        ...(optNum(cost.cache_read) !== undefined ? { cacheRead: cost.cache_read } : {}),
        ...(optNum(cost.cache_write) !== undefined ? { cacheWrite: cost.cache_write } : {}),
        ...(isObject(model.modalities) && Array.isArray(model.modalities.input) ? { inputModalities: model.modalities.input.map(String) } : {}),
      });
    }
  }
  const rank = (p: string) => { const i = PREFERRED_PROVIDERS.indexOf(p); return i < 0 ? PREFERRED_PROVIDERS.length : i; };
  return out.sort((a, b) => rank(a.provider) - rank(b.provider));
}

/** A model's models.dev entry: OpenRouter ids as listed there, else the maker's own listing. */
export function lookupCatalog(model: string, catalog: CatalogModel[], provider?: string): CatalogModel | undefined {
  const lower = model.trim().toLowerCase();
  if (provider) {
    const own = catalog.filter(c => c.provider === provider);
    return own.find(c => c.id.toLowerCase() === lower) ?? own.find(c => modelKey(c.id) === modelKey(model));
  }
  if (lower.includes('/')) {
    const [prefix] = lower.split('/');
    const routed = catalog.find(c => c.provider === 'openrouter' && c.id.toLowerCase() === lower) ?? catalog.find(c => c.provider === prefix && c.id.toLowerCase() === lower.slice(prefix.length + 1));
    if (routed) return routed;
  }
  const exact = catalog.find(c => c.id.toLowerCase() === lower);
  if (exact) return exact;
  const key = modelKey(model);
  return catalog.find(c => !c.id.includes('/') && modelKey(c.id) === key) ?? catalog.find(c => modelKey(c.id) === key);
}

export const priceFromCatalog = (c: CatalogModel, id = c.id): ModelPrice => ({
  id, name: c.name, provider: c.provider, input: c.input, output: c.output,
  ...(c.cacheRead !== undefined ? { cacheRead: c.cacheRead } : {}), ...(c.cacheWrite !== undefined ? { cacheWrite: c.cacheWrite } : {}),
  source: 'models.dev',
});

/** A recently used model and the price providers of the connection it was used on. */
export interface UsedModel { model: string; providers?: string[] }

/**
 * Refresh models.dev rows with current prices; with `common`, also add rows for recently used
 * models that have no price yet — at the provider of the connection they were used on, when
 * models.dev lists it there. Manual rows are never changed.
 */
export function syncPricing(file: PricingFile, catalog: CatalogModel[], used: Array<string | UsedModel>, now = Date.now()): { file: PricingFile; updated: number; added: number } {
  const next = structuredClone(file);
  let updated = 0, added = 0;
  next.models = next.models.map(row => {
    if (row.source !== 'models.dev' || wildcard(row.id)) return row;
    const found = lookupCatalog(row.id, catalog, row.provider);
    if (!found) return row;
    const fresh = { ...priceFromCatalog(found, row.id), name: row.name || found.name, updatedAt: now };
    const changed = (['input', 'output', 'cacheRead', 'cacheWrite'] as const).some(k => fresh[k] !== row[k]);
    if (changed) updated++;
    return changed ? fresh : { ...row, updatedAt: now };
  });
  if (next.sync.common) {
    const seen = new Set<string>();
    for (const entry of used) {
      const { model, providers = [] } = typeof entry === 'string' ? { model: entry } : entry;
      if (!model || seen.has(`${providers.join(',')}|${model}`)) continue;
      seen.add(`${providers.join(',')}|${model}`);
      const existing = findModelPrice(model, next.models, providers);
      // priced already: by hand, at the connection's own provider, or with no provider to prefer
      if (existing && (existing.source === 'manual' || !providers.length || providers.includes(existing.provider ?? ''))) continue;
      const found = providers.map(p => lookupCatalog(model, catalog, p)).find(Boolean) ?? (existing ? undefined : lookupCatalog(model, catalog));
      if (!found || next.models.some(m => rowKey(m) === rowKey({ id: model, provider: found.provider }))) continue;
      next.models.push({ ...priceFromCatalog(found, model), updatedAt: now });
      added++;
    }
  }
  next.sync = { ...next.sync, lastSync: now };
  delete next.sync.lastError;
  return { file: next, updated, added };
}
