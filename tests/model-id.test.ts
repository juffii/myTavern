import { describe, expect, it } from 'vitest';
import { canonicalModel, modelKey } from '../src/core/llm/model-id';
import { findModelPrice } from '../src/core/context/pricing';
import { recognizeCacheRule } from '../src/core/context/cache-rules';
import { CACHE_TABLES, compileCacheTables, longCacheWriteMultiplier } from '../src/core/context/cache-rule-table';

const ids = [
  'anthropic/claude-sonnet-4.5', 'claude-sonnet-4-5-20250929', 'anthropic/claude-opus-4.7:free', 'models/gemini-2.5-flash',
  'us.anthropic.claude-opus-4-6-v1:0', 'anthropic.claude-sonnet-4-5-20250929-v1:0', 'openai/gpt-oss-120b', 'deepseek-ai/DeepSeek-V3', 'gpt-5.5-pro',
];

describe('shared model identity', () => {
  it('drops route details but keeps version punctuation', () => {
    expect(ids.map(canonicalModel)).toEqual([
      'claude-sonnet-4.5', 'claude-sonnet-4-5-20250929', 'claude-opus-4.7', 'gemini-2.5-flash',
      'claude-opus-4-6', 'claude-sonnet-4-5-20250929', 'gpt-oss-120b', 'deepseek-v3', 'gpt-5.5-pro',
    ]);
    expect(canonicalModel('deepseek-v2')).toBe('deepseek-v2');
    expect(modelKey('us.anthropic.claude-opus-4-6-v1:0')).toBe('claude-opus-4-6');
  });
  it('lets pricing and cache rules see the same model', () => {
    for (const id of ids) {
      const { normalizedModel } = recognizeCacheRule({ baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, id);
      expect(modelKey(normalizedModel), id).toBe(modelKey(id));
    }
    expect(findModelPrice('us.anthropic.claude-opus-4-6-v1:0', [{ id: 'claude-opus-4-6', input: 5, output: 25 }])?.id).toBe('claude-opus-4-6');
  });
  it('prices long cache writes from the cache rule tables', () => {
    expect(longCacheWriteMultiplier('anthropic')).toBe(2);
    expect(longCacheWriteMultiplier('openai')).toBeNull();
    const broken = structuredClone(CACHE_TABLES.file);
    broken.longCaches.anthropic.writeMultiplier = 0;
    expect(() => compileCacheTables(broken)).toThrow(/writeMultiplier/);
  });
});
