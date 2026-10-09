import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../src/server/settings';
import { STData } from '../src/server/stdata';
import { sourcePatch } from '../src/core/llm/connections';
import { postProcess, postProcessingAllowsTools } from '../src/core/prompt/postprocess';
import { buildOpenAIBody, buildOpenAIHeaders, listOpenAIModels, usageEvent } from '../src/server/llm/openai';
import { buildAnthropicBody, listAnthropicModels } from '../src/server/llm/anthropic';
import type { ConnectionProfile, LLMMessage, LLMRequest } from '../src/core/llm/types';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('mytavern-api-')) throw new Error('Unsafe fixture cleanup');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

async function fixture(raw: unknown = {}, secrets: unknown = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-api-')); roots.push(root);
  const stDir = path.join(root, 'st'); const appDir = path.join(root, 'app');
  fs.mkdirSync(stDir); fs.mkdirSync(appDir);
  fs.mkdirSync(path.join(stDir, 'characters'));
  fs.writeFileSync(path.join(stDir, 'settings.json'), JSON.stringify(raw));
  fs.writeFileSync(path.join(stDir, 'secrets.json'), JSON.stringify(secrets));
  const st = new STData(stDir); const store = new SettingsStore(appDir); await store.load(st);
  return { store, st, root, appDir };
}

const custom: ConnectionProfile = { id: 'custom', name: 'Custom', provider: 'openai', source: 'custom', baseUrl: 'https://fixture.test/v1', model: 'fixture-model' };

describe('connection credentials and recording', () => {
  it('keeps independent source credentials, restores a recorded selection and copies it without exposing values', async () => {
    const { store, st, appDir } = await fixture();
    store.update({ profiles: store.mergeProfiles([custom]), activeProfile: custom.id });
    store.setKey(custom.id, 'custom-one', 'First');
    const firstKey = (await store.publicView()).profiles.find(p => p.id === custom.id)!.keyId;
    store.setKey(custom.id, 'custom-two', 'Second');
    expect(await store.listKeys(custom.id)).toHaveLength(2);
    let p = (await store.publicView()).profiles.find(p => p.id === custom.id)!;
    store.update({ profiles: store.mergeProfiles([{ ...p, ...sourcePatch(p, 'openai') }]) });
    expect(await store.resolveKey(store.data.profiles.find(p => p.id === custom.id)!)).toBeNull();
    store.setKey(custom.id, 'openai-only');
    p = (await store.publicView()).profiles.find(p => p.id === custom.id)!;
    store.update({ profiles: store.mergeProfiles([{ ...p, ...sourcePatch(p, 'custom'), keyId: firstKey }]) });
    expect(await store.resolveKey(store.data.profiles.find(p => p.id === custom.id)!)).toBe('custom-one');
    store.update({ profiles: store.mergeProfiles([...store.data.profiles, { ...custom, id: 'copy' }]) });
    store.copyKeys(custom.id, 'copy');
    expect(await store.resolveKey(store.data.profiles.find(p => p.id === 'copy')!)).toBe('custom-one');
    const view = JSON.stringify(await store.publicView());
    expect(view).not.toContain('custom-one'); expect(view).not.toContain('sourceKeyRefs'); expect(view).not.toContain('keyRef');
    const reloaded = new SettingsStore(appDir); await reloaded.load(st);
    expect(await reloaded.resolveKey(reloaded.data.profiles.find(p => p.id === 'copy')!)).toBe('custom-one');
  });

  it('rejects browser-supplied secret references', async () => {
    const { store } = await fixture();
    store.update({ profiles: store.mergeProfiles([custom]) });
    const p = store.data.profiles.find(p => p.id === custom.id)!;
    store.update({ profiles: store.mergeProfiles([{ ...p, keyRef: 'local:forged', sourceKeyRefs: { custom: 'local:forged' }, keyChoices: { custom: [{ id: 'fake', ref: 'local:forged', name: 'Forged' }] }, keyId: 'fake' }]) });
    expect(store.data.profiles.find(p => p.id === custom.id)!.keyRef).toBeUndefined();
    expect(await store.listKeys(custom.id)).toEqual([]);
  });

  it('uses proxy passwords only for the proxy and records named proxy presets', async () => {
    const { store, st } = await fixture();
    store.update({ profiles: store.mergeProfiles([{ ...custom, source: 'openai', baseUrl: 'https://proxy.test/v1' }]) });
    store.setKey(custom.id, 'provider-key'); store.setProxyPassword(custom.id, 'proxy-password');
    store.saveProxy(custom.id, 'Fixture Proxy');
    const preset = store.data.proxyPresets!.find(p => p.name === 'Fixture Proxy')!;
    expect(await store.resolveKey(store.data.profiles[0])).toBe('proxy-password');
    expect(JSON.stringify(await store.publicView())).not.toContain('proxy-password');
    store.update({ profiles: store.mergeProfiles([{ ...store.data.profiles[0], baseUrl: 'https://api.openai.com/v1' }]) });
    expect(await store.resolveKey(store.data.profiles[0])).toBe('provider-key');
    store.deleteProxy(preset.id);
    expect(store.data.proxyPresets!.some(p => p.id === preset.id)).toBe(false);
  });

  it('imports no connections or keys from SillyTavern', async () => {
    const raw = { oai_settings: { chat_completion_source: 'custom', custom_url: custom.baseUrl, custom_model: 'current' }, extension_settings: { connectionManager: { selectedProfile: 'imported', profiles: [{ id: 'imported', name: 'Recorded', mode: 'cc', api: 'custom', model: 'recorded-model', 'api-url': custom.baseUrl }] } }, proxies: [{ name: 'P', url: 'https://p.test', password: 'pw' }] };
    const { store } = await fixture(raw, { api_key_custom: [{ id: 'key-1', value: 'active-key', active: true }] });
    expect(store.data.profiles.map(p => p.id)).toEqual(['mock']);
    expect(store.data.proxyPresets!.map(p => p.name)).toEqual(['None']);
  });

  it('copies keys that still refer to SillyTavern once, then never reads them again', async () => {
    const raw = { oai_settings: { proxy_password: 'proxy-pw' } };
    const secrets = { api_key_custom: [{ id: 'key-1', value: 'active-key', active: true }, { id: 'key-2', value: 'recorded-key', active: false }] };
    const { store, st, root, appDir } = await fixture(raw, secrets);
    const legacy = { ...custom, keyRef: 'st:api_key_custom:key-2', sourceKeyRefs: { custom: 'st:api_key_custom:key-2', openai: 'st:api_key_openai' },
      keyChoices: { custom: [{ id: 'c1', name: 'SillyTavern', ref: 'st:api_key_custom:key-2' }, { id: 'c2', name: 'Active', ref: 'st:api_key_custom' }] } };
    const proxied = { ...custom, id: 'proxied', source: 'openai', baseUrl: 'https://proxy.test/v1', proxyKeyRefs: { openai: 'stproxy:__current' } };
    store.update({ profiles: [...store.data.profiles, legacy, proxied] as any });
    const reloaded = new SettingsStore(appDir); await reloaded.load(st);
    const p = reloaded.data.profiles.find(p => p.id === custom.id)!;
    expect(p.keyRef).toMatch(/^local:/);
    expect(await reloaded.resolveKey(p)).toBe('recorded-key');
    expect(p.sourceKeyRefs?.openai).toBeUndefined();
    expect((await reloaded.listKeys(custom.id)).map(k => k.name)).toEqual(['SillyTavern', 'Active']);
    expect(await reloaded.resolveKey(reloaded.data.profiles.find(p => p.id === 'proxied')!)).toBe('proxy-pw');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'st/secrets.json'), 'utf8'))).toEqual(secrets);
    fs.writeFileSync(path.join(root, 'st/secrets.json'), '{}');
    fs.writeFileSync(path.join(root, 'st/settings.json'), '{}');
    const again = new SettingsStore(appDir); await again.load(st);
    expect(await again.resolveKey(again.data.profiles.find(p => p.id === custom.id)!)).toBe('recorded-key');
    expect(await again.resolveKey(again.data.profiles.find(p => p.id === 'proxied')!)).toBe('proxy-pw');
  });
});

describe('provider status requests', () => {
  it('uses additional headers, rejects malformed responses and deduplicates models', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] })).mockResolvedValueOnce(Response.json({ error: 'not a model list' }));
    vi.stubGlobal('fetch', fetch);
    expect(await listOpenAIModels({ ...custom, extraHeaders: { 'X-Test': 'fixture' } }, 'key')).toEqual(['a', 'b']);
    expect(fetch.mock.calls[0][1].headers).toEqual({ 'X-Test': 'fixture', Authorization: 'Bearer key' });
    await expect(listOpenAIModels(custom, null)).rejects.toThrow('Invalid model list response');
  });

  it('checks Claude credentials against the endpoint and follows model pagination', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: 'claude-a' }], has_more: true, last_id: 'claude-a' })).mockResolvedValueOnce(Response.json({ data: [{ id: 'claude-b' }], has_more: false }));
    vi.stubGlobal('fetch', fetch);
    expect(await listAnthropicModels({ ...custom, provider: 'anthropic', baseUrl: 'https://anthropic.test/v1/' }, 'claude-key')).toEqual(['claude-a', 'claude-b']);
    expect(fetch.mock.calls[0][0]).toBe('https://anthropic.test/v1/models?limit=100');
    expect(fetch.mock.calls[0][1].headers['x-api-key']).toBe('claude-key');
    expect(fetch.mock.calls[1][0]).toContain('&after_id=claude-a');
  });
});

describe('custom request processing', () => {
  it('distinguishes ST with-tools and no-tools modes for historical calls', () => {
    const messages: LLMMessage[] = [{ role: 'assistant', content: '', tool_calls: [{ id: 'one', name: 'echo', arguments: '{}' }] }, { role: 'tool', content: 'result', tool_call_id: 'one' }];
    expect(postProcessingAllowsTools('merge')).toBe(false); expect(postProcessingAllowsTools('merge_tools')).toBe(true);
    const withTools = postProcess(messages, 'merge_tools', { charName: 'A', userName: 'U' }, true);
    expect(withTools[0].tool_calls).toHaveLength(1); expect(withTools[1].role).toBe('tool');
    const withoutTools = postProcess(messages, 'merge', { charName: 'A', userName: 'U' }, true);
    expect(withoutTools.every(m => !m.tool_calls && !m.tool_call_id && m.role !== 'tool')).toBe(true);
    expect(messages[0].tool_calls).toHaveLength(1);
  });

  it('applies parameter exclusions after additional body overrides', () => {
    const body = buildOpenAIBody({ ...custom, extraBody: { temperature: 0.25, max_tokens: 99 }, excludeBody: ['max_tokens'] }, { messages: [], max_tokens: 64 });
    expect(body.temperature).toBe(0.25); expect(body).not.toHaveProperty('max_tokens');
  });
  it('moves late OpenRouter breakpoints back only for Gemini', () => {
    const router = { ...custom, baseUrl: 'https://openrouter.ai/api/v1' };
    const messages: LLMMessage[] = [
      { role: 'system', content: 'Rules', cache: true }, { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello', cache: true }, { role: 'user', content: 'Next', cache: true },
      { role: 'system', content: 'Tail', cache: true },
    ];
    const marked = (model: string) => (buildOpenAIBody({ ...router, cacheMode: 'explicit' }, { model, messages }).messages as any[])
      .flatMap((m, i) => (Array.isArray(m.content) && m.content.some((p: any) => p.cache_control) ? [i] : []));
    expect(marked('google/gemini-2.5-pro')).toEqual([2]);
    expect(marked('anthropic/claude-sonnet-4.5')).toEqual([0, 2, 3, 4]);
  });
  it('sends a prompt cache key keyed on the stable prefix to OpenAI only', () => {
    const openai = { ...custom, baseUrl: 'https://api.openai.com/v1', model: 'gpt-5' };
    const turn = (input: string): LLMMessage[] => [{ role: 'system', content: 'Rules', cache: true }, { role: 'user', content: input }];
    const a = buildOpenAIBody(openai, { messages: turn('one') }), b = buildOpenAIBody(openai, { messages: turn('two') });
    expect(a.prompt_cache_key).toBeTruthy(); expect(a.prompt_cache_key).toBe(b.prompt_cache_key);
    expect(buildOpenAIBody(custom, { messages: turn('one') })).not.toHaveProperty('prompt_cache_key');
    const xai = { ...custom, baseUrl: 'https://api.x.ai/v1' };
    const conv = buildOpenAIHeaders(xai, 'k', { messages: turn('one') })['x-grok-conv-id'];
    expect(conv).toBeTruthy(); expect(buildOpenAIHeaders(xai, 'k', { messages: turn('two') })['x-grok-conv-id']).toBe(conv);
    expect(buildOpenAIHeaders(custom, 'k', { messages: turn('one') })).not.toHaveProperty('x-grok-conv-id');
  });
  it('asks for stream usage where it is opt-in and reads every cache-hit field', () => {
    expect(buildOpenAIBody({ ...custom, baseUrl: 'https://api.moonshot.cn/v1' }, { messages: [] }).stream_options).toEqual({ include_usage: true });
    expect(buildOpenAIBody(custom, { messages: [] })).not.toHaveProperty('stream_options');
    expect(usageEvent({ prompt_tokens: 10, cached_tokens: 4 })).toMatchObject({ cached: 4 });
    expect(usageEvent({ prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 6 } })).toMatchObject({ cached: 6 });
  });
  it('asks for a long cache only where the provider and model offer one', () => {
    const turn: LLMMessage[] = [{ role: 'system', content: 'Rules', cache: true }, { role: 'user', content: 'Hi', cache: true }];
    const req = (model: string): LLMRequest => ({ model, messages: turn, cache_retention: 'long' });
    const ttls = (body: any) => body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content.map((p: any) => p.cache_control?.ttl).filter(Boolean) : []));
    const router = { ...custom, baseUrl: 'https://openrouter.ai/api/v1' };
    expect(ttls(buildOpenAIBody(router, req('anthropic/claude-sonnet-4.5')))).toEqual(['1h', '1h']);
    expect(ttls(buildOpenAIBody(router, req('google/gemini-2.5-pro')))).toEqual([]);
    const openai = { ...custom, baseUrl: 'https://api.openai.com/v1' };
    expect(buildOpenAIBody(openai, req('gpt-5.1')).prompt_cache_retention).toBe('24h');
    expect(buildOpenAIBody(openai, req('gpt-4o'))).not.toHaveProperty('prompt_cache_retention');
    expect(buildOpenAIBody(openai, { ...req('gpt-5.1'), cache_retention: 'default' })).not.toHaveProperty('prompt_cache_retention');
    const kimi = { ...custom, baseUrl: 'https://api.moonshot.cn/v1' };
    expect(buildOpenAIBody(kimi, req('kimi-k3')).prompt_cache_options).toEqual({ mode: 'implicit', ttl: '1h' });
    expect(buildOpenAIBody(kimi, req('kimi-k2.6'))).not.toHaveProperty('prompt_cache_options');
    const claude = { ...custom, provider: 'anthropic' as const, baseUrl: 'https://api.anthropic.com' };
    const body: any = buildAnthropicBody(claude, req('claude-sonnet-4-5'));
    expect(body.system[0].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect(body.messages[0].content.at(-1).cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect((buildAnthropicBody(claude, { ...req('claude-sonnet-4-5'), cache_retention: undefined }) as any).system[0].cache_control).toEqual({ type: 'ephemeral' });
  });
  it('keeps Anthropic breakpoints on their own blocks when messages merge', () => {
    const claude = { ...custom, provider: 'anthropic' as const, baseUrl: 'https://api.anthropic.com' };
    const body: any = buildAnthropicBody(claude, { messages: [
      { role: 'system', content: 'Rules' }, { role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' },
      { role: 'user', content: 'Next', cache: true }, { role: 'system', content: 'Lore', cache: true },
      { role: 'user', content: 'Style rules' }, { role: 'system', content: 'Tail', cache: true },
    ] });
    const last = body.messages.at(-1).content;
    expect(last.map((b: any) => b.text)).toEqual(['Next', 'Lore', 'Style rules', 'Tail']);
    expect(last.map((b: any) => !!b.cache_control)).toEqual([true, true, false, true]);
  });
  it('produces one user message in single mode even with frozen attachments and old tool calls', () => {
    const messages: LLMMessage[] = [
      { role: 'system', content: 'Rules' }, { role: 'user', content: 'Hello', cache: true },
      { role: 'user', content: 'Frozen lore', frozen: true, sourceId: 'lore-1' },
      { role: 'assistant', content: 'Calling', tool_calls: [{ id: 'one', name: 'echo', arguments: '{}' }] },
      { role: 'tool', content: 'Result', tool_call_id: 'one' },
    ];
    const result = postProcess(messages, 'single', { charName: 'A', userName: 'U' }, true);
    expect(result).toHaveLength(1); expect(result[0].role).toBe('user'); expect(result[0].content).toContain('Frozen lore');
    expect(messages[2].content).toBe('Frozen lore'); expect(messages[3].tool_calls).toHaveLength(1);
  });
});
