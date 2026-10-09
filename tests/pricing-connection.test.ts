import { describe, expect, it } from 'vitest';
import { costOf, defaultPricing, findModelPrice, normalizePricing, syncPricing, type CatalogModel, type ModelPrice, type PricingFile } from '../src/core/context/pricing';
import { identifyConnection } from '../src/core/llm/connection-id';

const groq: ModelPrice = { id: 'openai/gpt-oss-120b', provider: 'groq', input: 0.15, output: 0.6, source: 'models.dev' };
const router: ModelPrice = { id: 'openai/gpt-oss-120b', provider: 'openrouter', input: 0.037, output: 0.17, source: 'models.dev' };
const pricing = (models: ModelPrice[]): PricingFile => ({ ...defaultPricing(), models });
const usage = { model: 'openai/gpt-oss-120b', input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

describe('connection-aware pricing', () => {
  it('keeps one row per provider and prices each connection at its own provider', () => {
    expect(normalizePricing({ models: [groq, router, { ...groq, input: 9 }] }).models).toHaveLength(2);
    const file = pricing([router, groq]);
    expect(costOf({ ...usage, service: 'groq', host: 'api.groq.com' }, file)!.value).toBeCloseTo(0.15, 6);
    expect(costOf({ ...usage, service: 'openrouter', host: 'openrouter.ai' }, file)!.value).toBeCloseTo(0.037, 6);
    // no connection known: the first matching row, as before
    expect(costOf(usage, file)!.value).toBeCloseTo(0.037, 6);
  });
  it('prefers manual rows, then regional price lists by host, then other providers', () => {
    const manual: ModelPrice = { id: 'gpt-oss-120b', input: 1, output: 1, source: 'manual' };
    expect(findModelPrice('openai/gpt-oss-120b', [groq, manual], ['groq'])).toBe(manual);
    const intl: ModelPrice = { id: 'qwen-plus', provider: 'alibaba', input: 0.4, output: 1.2, source: 'models.dev' };
    const cn: ModelPrice = { id: 'qwen-plus', provider: 'alibaba-cn', input: 0.115, output: 0.287, source: 'models.dev' };
    expect(identifyConnection({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }).priceProviders).toEqual(['alibaba-cn', 'alibaba']);
    expect(costOf({ ...usage, model: 'qwen-plus', service: 'alibaba', host: 'dashscope.aliyuncs.com' }, pricing([intl, cn]))!.value).toBeCloseTo(0.115, 6);
    expect(costOf({ ...usage, model: 'qwen-plus', service: 'alibaba', host: 'dashscope-intl.aliyuncs.com' }, pricing([cn, intl]))!.value).toBeCloseTo(0.4, 6);
    expect(findModelPrice('openai/gpt-oss-120b', [router], ['groq'])).toBe(router);
  });
  it('infers the service of older records from their API source', () => {
    const deepseek: ModelPrice = { id: 'deepseek-chat', provider: 'deepseek', input: 0.28, output: 0.42, source: 'models.dev' };
    const resold: ModelPrice = { id: 'deepseek-chat', provider: 'siliconflow', input: 1, output: 1, source: 'models.dev' };
    expect(costOf({ ...usage, model: 'deepseek-chat', provider: 'deepseek' }, pricing([resold, deepseek]))!.value).toBeCloseTo(0.28, 6);
  });
  it('adds the price of the provider a model was used through when syncing', () => {
    const catalog: CatalogModel[] = [{ ...router, name: 'gpt-oss-120b' }, { ...groq, name: 'GPT OSS 120B' }] as CatalogModel[];
    const start = pricing([router]);
    const { file, added } = syncPricing(start, catalog, [{ model: 'openai/gpt-oss-120b', providers: ['groq'] }, { model: 'openai/gpt-oss-120b', providers: ['openrouter'] }]);
    expect(added).toBe(1);
    expect(file.models.map(m => m.provider).sort()).toEqual(['groq', 'openrouter']);
    expect(syncPricing(file, catalog, [{ model: 'openai/gpt-oss-120b', providers: ['groq'] }]).added).toBe(0);
  });
});

