import { afterEach, describe, expect, it } from 'vitest';
import { CONNECTION_SERVICES } from '../src/core/llm/connection-id';
import { CACHE_TABLES, compileCacheTables, type CacheTablesFile } from '../src/core/context/cache-rule-table';
import { CACHE_RULES, cacheablePrefixTokens, endpointService, recognizeCacheRule, resolveCachePolicy, routerCacheBreakpoints, setUserCacheRules, userCacheRuleErrors, type CacheConnection } from '../src/core/context/cache-rules';
import { blankUserRule, normalizeUserCacheRules } from '../src/core/context/cache-user-rules';
import { buildOpenAIBody, buildOpenAIHeaders } from '../src/server/llm/openai';
import { buildAnthropicBody } from '../src/server/llm/anthropic';
import type { ConnectionProfile, LLMMessage } from '../src/core/llm/types';

const profile = (over: CacheConnection): ConnectionProfile => ({ id: 'p', name: 'Test', provider: 'openai', source: 'custom', baseUrl: '', model: '', ...over });
const turn: LLMMessage[] = [{ role: 'system', content: 'Rules', cache: true }, { role: 'user', content: 'Hi', cache: true }];

describe('API cache rule recognition', () => {
  it('matches real hostnames, tolerating ports and casing without matching paths or suffix lookalikes', () => {
    expect(endpointService('https://API.OPENAI.COM:443/v1/')).toBe('openai');
    for (const url of ['https://api.openai.com.evil.test/v1', 'https://evil.test/api.openai.com', 'https://api.openai.com@evil.test', 'not-a-url', 'file://api.openai.com/v1']) expect(endpointService(url)).toBeNull();
    expect(recognizeCacheRule(profile({ baseUrl: 'https://proxy.test/deepseek', model: 'deepseek-chat' })).rule.mode).toBe('unknown');
  });
  it('uses endpoint before source, infers named proxies, and keeps protocol distinct from vendor', () => {
    const mismatched = recognizeCacheRule(profile({ source: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }));
    expect(mismatched).toMatchObject({ service: 'deepseek', confidence: 'high', matchedBy: 'endpoint' });
    expect(recognizeCacheRule(profile({ source: 'openai', baseUrl: 'https://proxy.test/v1', model: 'gpt-5.1' }))).toMatchObject({ service: 'openai', confidence: 'inferred', matchedBy: 'source' });
    expect(recognizeCacheRule(profile({ source: 'custom', baseUrl: 'https://proxy.test/v1', model: 'anthropic/claude-sonnet-4.5' })).rule.mode).toBe('unknown');
    expect(recognizeCacheRule(profile({ provider: 'anthropic', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.1' })).rule.mode).toBe('unknown');
  });
  it.each([
    ['claude-opus-4-6', 4096], ['anthropic/claude-opus-4.7:free', 4096],
    ['claude-opus-4-8', 1024], ['claude-haiku-4-5-20251001', 4096],
    ['claude-3-5-haiku-20241022', 2048], ['claude-sonnet-4.5', 1024], ['claude-opus-5.5', 512],
  ])('applies the model-specific minimum for %s', (model, minTokens) => {
    const { rule } = recognizeCacheRule(profile({ baseUrl: 'https://openrouter.ai/api/v1', model }));
    expect(rule.minTokens).toBe(minTokens);
    expect(cacheablePrefixTokens(minTokens - 1, rule)).toBe(0);
    expect(cacheablePrefixTokens(minTokens, rule)).toBe(minTokens);
  });
  it('does not silently apply official rules to SiliconFlow-hosted models', () => {
    expect(recognizeCacheRule(profile({ baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' })).rule).toMatchObject({ id: 'siliconflow', mode: 'unknown', ttl: null });
  });
  it('covers all configured services and keeps unpublished lifetimes unknown', () => {
    for (const [source, model] of [['makersuite', 'models/gemini-2.5-flash'], ['zai', 'glm-5.3'], ['xai', 'grok-4'], ['moonshot', 'kimi-k2.6']]) {
      const result = resolveCachePolicy(profile({ source, model }));
      expect(result.rule.mode).toBe('implicit');
      expect(result.seconds).toBe(0);
    }
    expect(new Set(CACHE_RULES.map(r => r.id)).size).toBe(CACHE_RULES.length);
    expect(resolveCachePolicy(profile({ provider: 'mock', model: 'gpt-5.1' }), {}, 600).rule.mode).toBe('none');
  });
});

describe('effective cache policy and adapter agreement', () => {
  it('requires an exclusive Alibaba route before enabling its explicit cache', () => {
    const base = profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v3.2' });
    for (const provider of [undefined, { order: ['Alibaba'] }, { only: ['Alibaba'] }, { only: ['Alibaba', 'DeepSeek'], allow_fallbacks: false }]) {
      const policy = resolveCachePolicy({ ...base, extraBody: { provider } });
      expect(policy.rule.id).not.toBe('router-deepseek-alibaba');
      expect(policy.seconds).toBe(0);
    }
    const fixed = { ...base, extraBody: { provider: { only: ['Alibaba'], allow_fallbacks: false } } };
    expect(resolveCachePolicy(fixed)).toMatchObject({ upstream: 'Alibaba', upstreamFixed: true, renewable: true, seconds: 300, rule: { mode: 'explicit', minTokens: 1024 } });
    expect((buildOpenAIBody(fixed, { messages: turn }).messages as any[])[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(resolveCachePolicy({ ...fixed, excludeBody: ['provider'] }).upstreamFixed).toBe(false);
    expect(resolveCachePolicy({ ...fixed, extraBody: { ...fixed.extraBody, models: ['deepseek/deepseek-v3.2', 'other'] } }).upstreamFixed).toBe(false);
  });
  it('separates Gemini implicit caching from a fixed-lifetime explicit cache', () => {
    const p = profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash' });
    expect(resolveCachePolicy(p)).toMatchObject({ seconds: 180, estimated: true, rule: { mode: 'implicit' } });
    expect((buildOpenAIBody(p, { messages: turn }).messages as any[]).some(m => Array.isArray(m.content))).toBe(false);
    expect(resolveCachePolicy({ ...p, cacheMode: 'explicit' })).toMatchObject({ seconds: 300, estimated: false, refreshOnRead: false, rule: { mode: 'explicit' } });
  });
  it('emits modern OpenAI explicit boundaries without mutating replayed blocks', () => {
    const p = profile({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.6', cacheMode: 'explicit' });
    const messages: LLMMessage[] = [{ role: 'user', content: 'Hello', cache: true, blocks: [{ type: 'text', text: 'Hello', cache_control: { type: 'ephemeral', ttl: '1h' } }] }];
    const before = structuredClone(messages);
    const body: any = buildOpenAIBody(p, { messages });
    expect(body.prompt_cache_options).toEqual({ mode: 'explicit', ttl: '30m' });
    expect(body.messages[0].content[0]).toEqual({ type: 'text', text: 'Hello', prompt_cache_breakpoint: { mode: 'explicit' } });
    expect(messages).toEqual(before);
    expect(resolveCachePolicy({ ...p, excludeBody: ['prompt_cache_options'] }).rule.mode).toBe('implicit');
    const old = { ...p, model: 'gpt-4o' };
    expect(buildOpenAIBody(old, { messages })).not.toHaveProperty('prompt_cache_options');
    expect(resolveCachePolicy(old).rule.mode).toBe('unknown');
    const many = Array.from({ length: 60 }, (_, i): LLMMessage => ({ role: 'user', content: `Turn ${i}`, cache: true }));
    const emitted = (buildOpenAIBody(p, { messages: many }).messages as any[]).flatMap((m, i) => m.content?.[0]?.prompt_cache_breakpoint ? [i] : []);
    expect(emitted).toEqual([0, 1, ...Array.from({ length: 50 }, (_, i) => i + 10)]);
  });
  it('distinguishes MiniMax protocols and avoids unsupported 1h cache requests', () => {
    const p = profile({ baseUrl: 'https://api.minimax.io/anthropic', provider: 'anthropic', model: 'MiniMax-M2.7' });
    expect(resolveCachePolicy(p)).toMatchObject({ seconds: 0, rule: { mode: 'implicit', minTokens: 512 } });
    const explicit = { ...p, cacheMode: 'explicit' as const };
    expect(resolveCachePolicy(explicit)).toMatchObject({ seconds: 300, rule: { mode: 'explicit', maxBreakpoints: 4 }, settable: false });
    const body: any = buildAnthropicBody(explicit, { messages: turn, cache_retention: 'long' });
    expect(body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(buildOpenAIBody({ ...explicit, provider: 'openai', baseUrl: 'https://api.minimax.io/v1' }, { messages: turn })).not.toHaveProperty('prompt_cache_options');
    expect(resolveCachePolicy({ ...explicit, model: 'MiniMax-M3' }).rule.mode).toBe('unknown');
    expect(resolveCachePolicy({ ...p, model: 'MiniMax-M2' })).toMatchObject({ seconds: 300, rule: { mode: 'explicit' } });
  });
  it('supports explicit DashScope caching only for registered model aliases', () => {
    const p = profile({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', cacheMode: 'explicit' });
    expect(resolveCachePolicy(p)).toMatchObject({ seconds: 300, refreshOnRead: true, rule: { minTokens: 1024, maxBreakpoints: 4 } });
    const body: any = buildOpenAIBody(p, { messages: turn });
    expect(body.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(resolveCachePolicy({ ...p, cacheMode: 'auto' })).toMatchObject({ seconds: 0, rule: { mode: 'implicit' } });
    expect(resolveCachePolicy({ ...p, model: 'qwen-unknown-snapshot' }).rule.mode).toBe('unknown');
  });
  it('recognizes Groq and Mistral without borrowing OpenAI model defaults', () => {
    const groq = profile({ baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' });
    expect(resolveCachePolicy(groq)).toMatchObject({ seconds: 7200, rule: { minTokens: null, mode: 'implicit' } });
    expect(resolveCachePolicy({ ...groq, model: 'llama-3.3-70b' }).rule.mode).toBe('unknown');
    const mistral = profile({ baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-large-latest' });
    const rule = resolveCachePolicy(mistral).rule;
    expect(cacheablePrefixTokens(127, rule)).toBe(64);
    expect(cacheablePrefixTokens(63, rule)).toBe(0);
    expect(buildOpenAIBody(mistral, { messages: turn }).prompt_cache_key).toBeTruthy();
  });
  it('uses cloud-specific minimums and disables unsupported native cloud transports', () => {
    const azure = profile({ baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'gpt-5.6' });
    expect(resolveCachePolicy(azure)).toMatchObject({ seconds: 1800, rule: { service: 'Azure OpenAI', minTokens: 1024, adapterSupported: true } });
    expect(resolveCachePolicy({ ...azure, model: 'my-deployment' }).rule.mode).toBe('unknown');
    expect(resolveCachePolicy({ ...azure, baseUrl: 'https://example.openai.azure.com/openai/deployments/gpt' })).toMatchObject({ seconds: 0, renewable: false, predictable: false });
    const bedrock = profile({ baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'claude-opus-4.7' });
    expect(resolveCachePolicy(bedrock, {}, 3600)).toMatchObject({ seconds: 0, rule: { minTokens: 4096 }, renewable: false });
    expect(resolveCachePolicy({ ...bedrock, model: 'us.anthropic.claude-opus-4-6-v1:0' })).toMatchObject({ seconds: 0, rule: { minTokens: 4096 }, renewable: false });
    const vertex = profile({ baseUrl: 'https://us-central1-aiplatform.googleapis.com', model: 'gemini-3.1-pro-preview' });
    expect(resolveCachePolicy(vertex)).toMatchObject({ seconds: 0, rule: { minTokens: 6144 }, renewable: false });
    expect(endpointService('https://example.openai.azure.com.evil.test/openai/v1')).toBeNull();
    const router = profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-opus-4.7', extraBody: { provider: { only: ['Anthropic'], allow_fallbacks: false } } });
    expect(resolveCachePolicy(router).rule.minTokens).toBe(2048);
    expect(resolveCachePolicy({ ...router, extraBody: { provider: { only: ['Amazon Bedrock'], allow_fallbacks: false } } })).toMatchObject({ renewable: true, rule: { minTokens: 4096, adapterSupported: true } });
  });
  it.each(['gpt-5.6', 'gpt-6.1-sol', 'gpt-5.6-2026-09-01'])('uses the 30 minute default for %s without sending legacy 24h parameters', model => {
    const p = profile({ baseUrl: 'https://api.openai.com/v1', model });
    expect(resolveCachePolicy(p, { cache_retention: 'long' })).toMatchObject({ seconds: 1800, settable: false, estimated: false });
    expect(buildOpenAIBody(p, { messages: turn, cache_retention: 'long' })).not.toHaveProperty('prompt_cache_retention');
  });
  it('recognizes Pro and dated aliases and avoids mini false positives', () => {
    const p = profile({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.5-pro' });
    expect(resolveCachePolicy(p)).toMatchObject({ seconds: 1800, settable: true });
    expect(resolveCachePolicy(p, { cache_retention: 'long' })).toMatchObject({ seconds: 1800, maxRetentionSeconds: 86400, estimated: true });
    expect(resolveCachePolicy({ ...p, extraBody: { prompt_cache_retention: 'in_memory' } }).seconds).toBe(0);
    expect(resolveCachePolicy({ ...p, model: 'gpt-5-mini' }).settable).toBe(false);
  });
  it('uses the request model and extra body model before the profile model', () => {
    const p = profile({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', extraBody: { model: 'gpt-5.6' } });
    expect(resolveCachePolicy(p, { model: 'gpt-5.1', cache_retention: 'long' }).seconds).toBe(1800);
    expect(buildOpenAIBody(p, { model: 'gpt-5.1', cache_retention: 'long', messages: turn })).not.toHaveProperty('prompt_cache_retention');
  });
  it('pauses diagnostics for content overrides and applies native exclusions after overrides', () => {
    const p = profile({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5', extraBody: { system: 'Custom system' }, excludeBody: ['system'] });
    expect(resolveCachePolicy(p).predictable).toBe(false);
    expect(buildAnthropicBody(p, { messages: turn })).not.toHaveProperty('system');
    const rule = recognizeCacheRule({ ...p, model: 'claude-opus-4-50' }).rule;
    expect(rule.id).toBe('claude-other');
    expect(rule.minTokens).toBeNull();
  });
  it('honors cache field overrides and exclusions before manual estimates', () => {
    const p = profile({ baseUrl: 'https://api.moonshot.ai/v1', model: 'kimi-k3' });
    expect(resolveCachePolicy(p, { cache_retention: 'long' })).toMatchObject({ seconds: 3600, from: 'request' });
    expect(resolveCachePolicy({ ...p, extraBody: { prompt_cache_options: { mode: 'implicit', ttl: '5m' } } }, { cache_retention: 'long' }).seconds).toBe(300);
    expect(resolveCachePolicy({ ...p, excludeBody: ['prompt_cache_options'] }, { cache_retention: 'long' }).seconds).toBe(300);
    const modern = profile({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.1-sol', extraBody: { prompt_cache_options: { mode: 'explicit' } } });
    expect(resolveCachePolicy(modern)).toMatchObject({ seconds: 1800, rule: { mode: 'explicit' } });
    expect(resolveCachePolicy(profile({ model: 'custom' }), {}, 600)).toMatchObject({ seconds: 600, from: 'manual', estimated: true });
  });
  it('does not send provider extensions to lookalike hosts', () => {
    const p = profile({ baseUrl: 'https://api.openai.com.evil.test/v1', model: 'gpt-5.1' });
    const body = buildOpenAIBody(p, { messages: turn, cache_retention: 'long' });
    expect(body).not.toHaveProperty('prompt_cache_key');
    expect(body).not.toHaveProperty('prompt_cache_retention');
    expect(body).not.toHaveProperty('stream_options');
    expect(buildOpenAIHeaders({ ...p, baseUrl: 'https://evil.test/api.x.ai' }, null, { messages: turn })).not.toHaveProperty('x-grok-conv-id');
  });
  it('keeps Gemini routing breakpoints safe and marks fixed expiration', () => {
    const p = profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-pro', cacheMode: 'explicit' });
    const messages: LLMMessage[] = [...turn, { role: 'assistant', content: 'Reply', cache: true }, { role: 'user', content: 'Next', cache: true }, { role: 'system', content: 'Tail', cache: true }];
    const policy = resolveCachePolicy(p);
    expect(policy.refreshOnRead).toBe(false);
    expect(routerCacheBreakpoints(policy.rule, messages)).toEqual([2]);
    const emitted = (buildOpenAIBody(p, { messages }).messages as any[]).flatMap((m, i) => Array.isArray(m.content) && m.content.some((b: any) => b.cache_control) ? [i] : []);
    expect(emitted).toEqual([2]);
    expect(routerCacheBreakpoints(policy.rule, turn)).toEqual([0]);
  });
  it('caches the tool results of an agent step for Claude through OpenRouter', () => {
    const p = profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.5' });
    const step: LLMMessage[] = [...turn, { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read_file', arguments: '{}' }] }, { role: 'tool', content: 'file', tool_call_id: 'c1', cache: true }];
    const body: any = buildOpenAIBody(p, { messages: step });
    expect(body.cache_control).toEqual({ type: 'ephemeral' });
    expect(routerCacheBreakpoints(resolveCachePolicy(p).rule, [...step, { role: 'user', content: 'More', cache: true }])).toEqual([0, 1]);
    expect(buildOpenAIBody(p, { messages: step, cache_retention: 'long' })).toMatchObject({ cache_control: { type: 'ephemeral', ttl: '1h' } });
    expect(buildOpenAIBody(profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-pro', cacheMode: 'explicit' }), { messages: step })).not.toHaveProperty('cache_control');
  });
  it('limits native Anthropic system plus message breakpoints to four', () => {
    const p = profile({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' });
    const body: any = buildAnthropicBody(p, { cache_retention: 'long', messages: [...Array.from({ length: 6 }, (_, i): LLMMessage => ({ role: 'system', content: `Rule ${i}`, cache: true })), ...turn.slice(1)] });
    const marked = [...body.system, ...body.messages.flatMap((m: any) => m.content)].filter((b: any) => b.cache_control);
    expect(marked).toHaveLength(4);
    expect(marked.every((b: any) => b.cache_control.ttl === '1h')).toBe(true);
  });
});

describe('cache rule data tables', () => {
  const file = () => structuredClone(CACHE_TABLES.file);
  it('rejects broken references, patterns and duplicates instead of failing silently', () => {
    const cases: Array<[string, (f: CacheTablesFile) => void]> = [
      ['unknown service', f => { f.rules[1].routes = ['nowhere']; }],
      ['invalid route', f => { f.rules[1].routes = ['Open Router!']; }],
      ['unknown source', f => { f.rules[1].sources = ['missing']; }],
      ['unknown template', f => { f.rules[1].use = 'missing'; }],
      ['unknown long cache', f => { f.rules[1].long = { anthropic: 'forever' as never }; }],
      ['duplicate id', f => { f.rules[2].id = f.rules[1].id; }],
      ['invalid regex', f => { f.rules[1].match = '('; }],
      ['explicit without breakpoints', f => { f.rules[1].maxBreakpoints = 0; }],
      ['cache facts for a service the connection table lacks', f => { f.services.nowhere = { routing: 'prompt_cache_key' }; }],
    ];
    expect(() => compileCacheTables(file())).not.toThrow();
    for (const [name, mutate] of cases) {
      const broken = file(); mutate(broken);
      expect(() => compileCacheTables(broken), name).toThrow(/cache-rules\.json/);
    }
  });
  it('uses every service and source it declares', () => {
    const routed = new Set(CACHE_TABLES.rules.flatMap(r => r.routePatterns.map(p => p.service)));
    expect(Object.keys(CONNECTION_SERVICES).filter(id => !routed.has(id))).toEqual([]);
    const cited = new Set([...CACHE_RULES.flatMap(r => r.sourceIds ?? [])]);
    expect(Object.keys(CACHE_TABLES.file.sources).filter(id => !cited.has(id))).toEqual([]);
  });
  it('reports each recognition step and scopes cloud documents to their routes', () => {
    const bedrock = recognizeCacheRule(profile({ baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'us.anthropic.claude-sonnet-4-5-v1:0' }));
    expect(bedrock).toMatchObject({ service: 'bedrock', route: 'bedrock', normalizedModel: 'claude-sonnet-4-5', rule: { id: 'claude-1024', service: 'Amazon Bedrock / Claude', adapterSupported: false } });
    expect(bedrock.rule.sourceIds).toEqual(['bedrock', 'claude']);
    const router = recognizeCacheRule(profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.5', extraBody: { provider: { only: ['Google Vertex'], allow_fallbacks: false } } }));
    expect(router).toMatchObject({ route: 'openrouter>google vertex', confidence: 'high', rule: { long: 'openrouter-anthropic', service: 'OpenRouter / Claude' } });
    expect(router.rule.sourceIds).toEqual(['router', 'claude', 'vertexClaude']);
    expect(recognizeCacheRule(profile({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' })).rule.sourceIds).toEqual(['claude']);
  });
  it('keeps the anthropic fallback and route-specific long caches as inferred data rows', () => {
    const custom = recognizeCacheRule(profile({ provider: 'anthropic', baseUrl: 'https://proxy.test', model: 'my-model' }));
    expect(custom).toMatchObject({ matchedBy: 'protocol', confidence: 'inferred', rule: { id: 'anthropic-compatible', mode: 'explicit' } });
    const haiku = (only: string) => recognizeCacheRule(profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'claude-3-5-haiku', extraBody: { provider: { only: [only], allow_fallbacks: false } } })).rule.long;
    expect(haiku('Amazon Bedrock')).toBeUndefined();
    expect(haiku('Anthropic')).toBe('openrouter-anthropic');
  });
  it('refuses cache rules for a protocol the service does not speak', () => {
    expect(recognizeCacheRule(profile({ baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' }))).toMatchObject({ service: 'anthropic', confidence: 'unknown', rule: { mode: 'unknown' } });
    expect(recognizeCacheRule(profile({ provider: 'mock', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.6' }))).toMatchObject({ service: 'mock', confidence: 'high', rule: { mode: 'none' } });
  });
});

describe('user cache rules', () => {
  afterEach(() => setUserCacheRules([]));
  const proxy = profile({ baseUrl: 'https://proxy.test/v1', model: 'anthropic/claude-sonnet-4.5' });

  it('adds a rule for an unrecognized proxy by its endpoint, which the request adapter follows', () => {
    expect(recognizeCacheRule(proxy).rule.mode).toBe('unknown');
    setUserCacheRules([{ ...blankUserRule(), id: 'u1', endpoint: 'proxy.test', match: 'claude', mode: 'explicit', maxBreakpoints: 4, ttl: 300 }]);
    expect(recognizeCacheRule(proxy).rule).toMatchObject({ id: 'u1', custom: 'added', mode: 'explicit', ttl: 300, maxBreakpoints: 4 });
    expect(resolveCachePolicy(proxy)).toMatchObject({ seconds: 300, from: 'rule' });
    expect(JSON.stringify((buildOpenAIBody(proxy, { model: proxy.model, messages: turn }) as any).messages)).toContain('cache_control');
  });
  it('applies only to the models its pattern accepts, and not while disabled', () => {
    setUserCacheRules([{ ...blankUserRule(), id: 'u1', endpoint: 'proxy.test', match: '^gpt-', ttl: 600 }]);
    expect(recognizeCacheRule(proxy).rule.id).toBe('unknown');
    expect(recognizeCacheRule(profile({ baseUrl: 'https://proxy.test/v1', model: 'gpt-5.1' })).rule.id).toBe('u1');
    setUserCacheRules([{ ...blankUserRule(), id: 'u1', enabled: false, endpoint: 'proxy.test' }]);
    expect(recognizeCacheRule(proxy).rule.id).toBe('unknown');
  });
  it('overrides the capabilities of a bundled rule where it stands', () => {
    const router = profile({ baseUrl: 'https://openrouter.ai/api/v1', model: 'claude-sonnet-4.5' });
    const bundled = recognizeCacheRule(router).rule;
    setUserCacheRules([{ ...blankUserRule(), id: 'o1', overrides: bundled.id, mode: 'explicit', maxBreakpoints: 2, minTokens: 2048, ttl: 600 }]);
    expect(recognizeCacheRule(router).rule).toMatchObject({ id: bundled.id, custom: 'override', minTokens: 2048, ttl: 600, maxBreakpoints: 2, long: bundled.long });
  });
  it('reports the rules it cannot use and leaves them out', () => {
    setUserCacheRules([
      { ...blankUserRule(), id: 'route', routes: ['nowhere'] },
      { ...blankUserRule(), id: 'regex', endpoint: 'x', match: '(' },
      { ...blankUserRule(), id: 'scope' },
      { ...blankUserRule(), id: 'gone', overrides: 'no-such-rule' },
      { ...blankUserRule(), id: 'marks', endpoint: 'x', mode: 'explicit', maxBreakpoints: 0 },
    ]);
    expect(Object.keys(userCacheRuleErrors())).toEqual(['route', 'regex', 'scope', 'gone', 'marks']);
  });
  it('keeps stored rules to fields of the right type', () => {
    const [rule, ...rest] = normalizeUserCacheRules([{ id: 'a', mode: 'odd', ttl: -5, routes: ['  Anthropic ', 3] }, { id: 'a' }, null, { mode: 'implicit' }]);
    expect(rest).toEqual([]);
    expect(rule).toMatchObject({ id: 'a', enabled: true, mode: 'unknown', ttl: null, routes: ['anthropic'], endpoint: '', match: '' });
  });
});
