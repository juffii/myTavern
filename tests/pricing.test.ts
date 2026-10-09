import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_PRICING_REVISION, costOf, defaultPricing, findModelPrice, flattenCatalog, normalizePricing,
  searchCatalog, syncPricing, upgradeBuiltinPricing, type CatalogModel,
} from '../src/core/context/pricing';
import { PricingStore } from '../src/server/pricing';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) {
    const target = path.resolve(dir);
    if (!target.startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(target).startsWith('mytavern-pricing-')
      || fs.lstatSync(target).isSymbolicLink()) throw new Error('Refusing to remove a non-fixture directory');
    fs.rmSync(target, { recursive: true, force: true });
  }
});
const dir = () => { const value = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-pricing-')); dirs.push(value); return value; };

describe('expanded pricing catalog', () => {
  it('prices major families offline, including free models and distinct dated prices', () => {
    const pricing = defaultPricing();
    expect(pricing.models.length).toBeGreaterThan(100);
    for (const id of ['claude-opus-4-6', 'gpt-5.4', 'gemini-3.8-flash', 'deepseek-v4-pro', 'grok-4.7',
      'qwen-plus', 'kimi-k3', 'glm-5', 'MiniMax-M3', 'mimo-v2-flash', 'step-3.5-flash', 'mistral-large-4']) {
      expect(findModelPrice(id, pricing.models), id).toBeDefined();
    }
    const request = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 };
    expect(costOf({ ...request, model: 'gpt-4o' }, pricing)?.value).toBe(12.5);
    expect(costOf({ ...request, model: 'gpt-4o-2024-05-13' }, pricing)?.value).toBe(20);
    expect(costOf({ ...request, model: 'glm-4.7-flash' }, pricing)?.value).toBe(0);
  });

  it('upgrades once, preserves manual aliases, wildcards and connection settings, and respects later deletions', () => {
    const manual = { id: 'anthropic/claude-opus-4.6', input: 7, output: 9, source: 'manual' as const };
    const wildcard = { id: 'gpt-*', input: 0.1, output: 0.2, source: 'manual' as const };
    const original = normalizePricing({ currency: '¥', rate: 7, sync: { auto: true, common: false },
      defaults: { proxy: { multiplier: 0.8, mode: 'request' } }, models: [manual, wildcard] });
    const upgraded = upgradeBuiltinPricing(original);
    expect(original.models).toHaveLength(2);
    expect(upgraded).toMatchObject({ builtinRevision: BUILTIN_PRICING_REVISION, currency: '¥', rate: 7,
      sync: { auto: true, common: false }, defaults: original.defaults });
    expect(findModelPrice('claude-opus-4-6', upgraded.models)).toEqual(manual);
    expect(findModelPrice('gpt-5.4', upgraded.models)).toEqual(wildcard);
    expect(upgraded.models.length).toBeGreaterThan(50);
    upgraded.models = [];
    expect(upgradeBuiltinPricing(normalizePricing(upgraded)).models).toEqual([]);
  });

  it('persists migration for an existing installation without restoring deleted models on reload', async () => {
    const folder = dir();
    fs.writeFileSync(path.join(folder, 'model-pricing.json'), JSON.stringify({ version: 1, models: [
      { id: 'gpt-4o', input: 99, output: 100, source: 'manual' },
    ] }));
    const store = new PricingStore(folder);
    expect(store.data.models.length).toBeGreaterThan(100);
    expect(JSON.parse(fs.readFileSync(store.file, 'utf8')).builtinRevision).toBe(BUILTIN_PRICING_REVISION);
    expect(findModelPrice('gpt-4o', store.data.models)?.input).toBe(99);
    await store.save({ ...store.data, models: [] });
    expect(store.reload().models).toEqual([]);
  });

  it('can pick models on a first offline launch, but does not report offline data as a fresh sync', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const store = new PricingStore(dir());
    expect((await store.catalogModels()).length).toBeGreaterThan(100);
    await expect(store.sync([])).rejects.toThrow('offline');
    expect(store.data.sync.lastSync).toBeUndefined();
    expect(store.data.sync.lastError).toContain('offline');
  });

  it('searches and paginates beyond the first page while keeping provider filters available', () => {
    const catalog: CatalogModel[] = Array.from({ length: 160 }, (_, i) => ({
      provider: i < 150 ? 'openai' : 'alibaba', id: `model-${i}`, name: `Model ${i}`, input: 1, output: 2,
    }));
    expect(searchCatalog(catalog, '', '', 150, 50)).toMatchObject({ total: 160, models: catalog.slice(150) });
    expect(searchCatalog(catalog, 'model 159', 'alibaba').models.map(m => m.id)).toEqual(['model-159']);
    expect(searchCatalog(catalog, 'no match', 'alibaba')).toEqual({ models: [], total: 0, providers: ['openai', 'alibaba'] });
    expect(searchCatalog(catalog, '', '', -10, -1).models).toEqual([catalog[0]]);
  });

  it('rejects invalid upstream rates while retaining genuine zero prices', () => {
    const catalog = flattenCatalog({ test: { models: {
      negative: { cost: { input: -1, output: 2 } }, infinite: { cost: { input: 1, output: Infinity } },
      free: { cost: { input: 0, output: 0, cache_read: -1, cache_write: 0 } },
    } } });
    expect(catalog).toEqual([{ provider: 'test', id: 'free', name: 'free', input: 0, output: 0, cacheWrite: 0 }]);
  });

  it('syncs the selected provider price without switching to another provider of the same model', () => {
    const catalog: CatalogModel[] = [
      { provider: 'moonshotai', id: 'kimi-k3', name: 'Kimi', input: 3, output: 15 },
      { provider: 'alibaba', id: 'kimi-k3', name: 'Kimi', input: 2, output: 10 },
    ];
    const file = { ...defaultPricing(), models: [{ id: 'kimi-k3', provider: 'alibaba', input: 9, output: 9, source: 'models.dev' as const }] };
    expect(syncPricing(file, catalog, []).file.models[0]).toMatchObject({ provider: 'alibaba', input: 2, output: 10 });
    expect(syncPricing(file, catalog.slice(0, 1), []).file.models[0]).toMatchObject({ provider: 'alibaba', input: 9, output: 9 });
  });
});
