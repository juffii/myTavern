import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../src/server/settings';
import { STData } from '../src/server/stdata';
import { presetSourceParams, sourceEndpoint, sourcePatch, sourceUrl, usesProxy } from '../src/core/llm/connections';
import { postProcess, postProcessingAllowsTools } from '../src/core/prompt/postprocess';
import { buildOpenAIBody, buildOpenAIHeaders, listOpenAIModels, streamOpenAI, usageEvent } from '../src/server/llm/openai';
import { buildAnthropicBody, listAnthropicModels, streamAnthropic } from '../src/server/llm/anthropic';
import type { ConnectionProfile, LLMMessage, LLMRequest, LLMStreamEvent } from '../src/core/llm/types';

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
  it('sends the OpenRouter routing like ST, with Additional Parameters winning', () => {
    const router = { ...custom, baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v3.2' };
    expect(buildOpenAIBody(router, { messages: [] })).not.toHaveProperty('provider');
    const routed = { ...router, openrouterUseFallback: true, openrouterProviders: ['Alibaba', 'DeepInfra'], openrouterAllowFallbacks: false, openrouterQuantizations: ['fp8'] };
    expect(buildOpenAIBody(routed, { messages: [] })).toMatchObject({ route: 'fallback', provider: { order: ['Alibaba', 'DeepInfra'], allow_fallbacks: false, quantizations: ['fp8'] } });
    expect(buildOpenAIBody({ ...router, openrouterQuantizations: ['int8'] }, { messages: [] }).provider).toEqual({ quantizations: ['int8'] });
    expect(buildOpenAIBody({ ...routed, extraBody: { provider: { only: ['Novita'] } } }, { messages: [] }).provider).toEqual({ only: ['Novita'] });
    // the routing belongs to OpenRouter only
    expect(buildOpenAIBody({ ...routed, baseUrl: 'https://api.openai.com/v1' }, { messages: [] })).not.toHaveProperty('provider');
    // ST's "Use OpenRouter website setting" sends no model
    expect(buildOpenAIBody({ ...router, model: 'OR_Website' }, { messages: [] })).not.toHaveProperty('model');
  });
  it('sends the preset samplers only where ST does', () => {
    const preset = { top_k: 40, min_p: 0.05, top_a: 0.2, repetition_penalty: 1.1 };
    expect(presetSourceParams(preset, 'openai')).toEqual({});
    expect(presetSourceParams(preset, 'claude')).toEqual({ top_k: 40, use_sysprompt: true, web_search: false, tool_reasoning: 'since_last_user' });
    expect(presetSourceParams({ use_sysprompt: false, enable_web_search: true }, 'makersuite')).toEqual({ top_k: 0, use_sysprompt: false, web_search: true });
    expect(presetSourceParams(preset, 'openrouter')).toEqual({ top_k: 40, min_p: 0.05, top_a: 0.2, repetition_penalty: 1.1, middleout: 'on', web_search: false, tool_reasoning: 'since_last_user' });
    expect(presetSourceParams({ openrouter_middleout: 'auto', tool_reasoning_mode: 'active_chain' }, 'openrouter')).toEqual({ top_k: 0, min_p: 0, top_a: 0, repetition_penalty: 1, middleout: 'auto', web_search: false, tool_reasoning: 'active_chain' });
    // ST bias presets: the selected one's entries, for OpenAI, OpenRouter and Custom
    const bias = { mine: [{ text: ' bond', value: -50 }, { text: '', value: 10 }] };
    expect(presetSourceParams({ bias_preset_selected: 'mine' }, 'custom', bias)).toEqual({ tool_reasoning: 'since_last_user', bias_entries: [{ text: ' bond', value: -50 }] });
    expect(presetSourceParams({ bias_preset_selected: 'mine' }, 'claude', bias)).not.toHaveProperty('bias_entries');
    const router = { ...custom, baseUrl: 'https://openrouter.ai/api/v1' };
    const request = { messages: [], ...presetSourceParams(preset, 'openrouter') };
    expect(buildOpenAIBody(router, request)).toMatchObject({ top_k: 40, min_p: 0.05, top_a: 0.2, repetition_penalty: 1.1, transforms: ['middle-out'] });
    expect(buildOpenAIBody(router, { ...request, middleout: 'off' }).transforms).toEqual([]);
    expect(buildOpenAIBody(router, { ...request, middleout: 'auto' })).not.toHaveProperty('transforms');
    // other services never get OpenRouter's samplers
    expect(buildOpenAIBody(custom, request)).not.toHaveProperty('min_p');
  });
  it('sends system messages as user messages without the system prompt, like ST', () => {
    const messages: LLMMessage[] = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Hi' }, { role: 'system', content: 'Note' }];
    const claude: ConnectionProfile = { id: 'c', name: 'C', provider: 'anthropic', source: 'claude', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' };
    expect((buildAnthropicBody(claude, { messages }) as any).system).toHaveLength(1);
    const plain: any = buildAnthropicBody(claude, { messages, use_sysprompt: false });
    expect(plain.system).toBeUndefined();
    expect(plain.messages).toHaveLength(1);
    expect(plain.messages[0].content.map((b: any) => b.text)).toEqual(['Rules', 'Hi', 'Note']);
    const google = { ...custom, source: 'makersuite', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' };
    expect((buildOpenAIBody(google, { messages, use_sysprompt: false }).messages as any[]).map(m => m.role)).toEqual(['user', 'user', 'user']);
    expect((buildOpenAIBody(google, { messages }).messages as any[])[0].role).toBe('system');
  });
  it('sends web search, logit bias and inline audio like ST', () => {
    const router = { ...custom, baseUrl: 'https://openrouter.ai/api/v1' };
    expect(buildOpenAIBody(router, { messages: [], web_search: true }).plugins).toEqual([{ id: 'web' }]);
    expect(buildOpenAIBody(custom, { messages: [], web_search: true })).not.toHaveProperty('plugins');
    expect(buildOpenAIBody(custom, { messages: [], logit_bias: { 123: -50 } }).logit_bias).toEqual({ 123: -50 });
    const claude: ConnectionProfile = { id: 'c', name: 'C', provider: 'anthropic', source: 'claude', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' };
    expect((buildAnthropicBody(claude, { messages: [{ role: 'user', content: 'Hi' }], web_search: true }) as any).tools[0]).toEqual({ type: 'web_search_20250305', name: 'web_search' });
    expect(buildAnthropicBody({ ...claude, model: 'claude-3-haiku-20240307' }, { messages: [{ role: 'user', content: 'Hi' }], web_search: true })).not.toHaveProperty('tools');
    const audio = { role: 'user' as const, content: 'Listen', blocks: [{ type: 'text', text: 'Listen' }, { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,AAAA' } }] };
    expect((buildOpenAIBody(router, { messages: [audio] }).messages as any[])[0].content[1]).toEqual({ type: 'input_audio', input_audio: { format: 'wav', data: 'AAAA' } });
  });
  it('sends tool-call reasoning back by the Interleaved Thinking mode', () => {
    const turn = (reasoning?: string): LLMMessage => ({ role: 'assistant', content: '', reasoning, tool_calls: [{ id: 't', name: 'x', arguments: '{}' }] });
    const messages: LLMMessage[] = [
      { role: 'user', content: 'Old' }, turn('old thought'), { role: 'tool', content: 'r', tool_call_id: 't' },
      { role: 'assistant', content: 'Answer', reasoning: 'answer thought' }, { role: 'user', content: 'New' },
      { role: 'assistant', content: 'Looking', reasoning: 'text thought' }, turn(), { role: 'tool', content: 'r', tool_call_id: 't' },
    ];
    const echoed = (tool_reasoning?: LLMRequest['tool_reasoning']) => (buildOpenAIBody(custom, { messages, tool_reasoning }).messages as any[]).filter(m => m.tool_calls).map(m => m.reasoning_content);
    expect(echoed()).toEqual([undefined, 'text thought']);
    expect(echoed('since_last_user')).toEqual([undefined, 'text thought']);
    expect(echoed('active_chain')).toEqual([undefined, 'text thought']);
    expect(echoed('disabled')).toEqual([undefined, undefined]);
    // All Messages: every reply's own reasoning, tool-calling or not
    expect(echoed('all')).toEqual(['old thought', 'text thought']);
    const replies = (tool_reasoning?: LLMRequest['tool_reasoning']) => (buildOpenAIBody(custom, { messages, tool_reasoning }).messages as any[]).filter(m => m.role === 'assistant' && !m.tool_calls).map(m => m.reasoning_content);
    expect(replies('since_last_user')).toEqual([undefined, undefined]);
    expect(replies('all')).toEqual(['answer thought', 'text thought']);
  });
  it('sends Claude thinking of earlier turns only for All Messages', () => {
    const claude: ConnectionProfile = { id: 'c', name: 'C', provider: 'anthropic', source: 'claude', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' };
    const call = { id: 't', name: 'x', arguments: '{}' };
    const messages: LLMMessage[] = [
      { role: 'user', content: 'Old' }, { role: 'assistant', content: '', reasoning: 'old', reasoningSignature: 'sig-old', tool_calls: [call] },
      { role: 'tool', content: 'r', tool_call_id: 't' }, { role: 'assistant', content: 'Answer', reasoning: 'answer', reasoningSignature: 'sig-answer' },
      { role: 'user', content: 'New' }, { role: 'assistant', content: '', reasoning: 'new', reasoningSignature: 'sig-new', tool_calls: [{ ...call, id: 'u' }] },
      { role: 'tool', content: 'r', tool_call_id: 'u' },
    ];
    const thoughts = (tool_reasoning?: LLMRequest['tool_reasoning']) => (buildAnthropicBody(claude, { messages, tool_reasoning }).messages as any[])
      .flatMap(m => m.content.filter((b: any) => b.type === 'thinking').map((b: any) => b.signature));
    expect(thoughts()).toEqual(['sig-new']);
    expect(thoughts('disabled')).toEqual(['sig-new']);
    expect(thoughts('all')).toEqual(['sig-old', 'sig-answer', 'sig-new']);
  });
  describe('thinking handed back, by service', () => {
    const tools = [{ name: 'x', description: '', parameters: {} }];
    const call = { id: 't', name: 'x', arguments: '{}' };
    const at = (baseUrl: string, model = 'm'): ConnectionProfile => ({ ...custom, source: undefined, baseUrl, model });
    const messages: LLMMessage[] = [
      { role: 'user', content: 'Old' }, { role: 'assistant', content: '', reasoning: 'old', tool_calls: [call] }, { role: 'tool', content: 'r', tool_call_id: 't' },
      { role: 'assistant', content: 'Answer', reasoning: 'answer' }, { role: 'user', content: 'New' },
      { role: 'assistant', content: 'Looking', reasoning: 'new', tool_calls: [{ ...call, id: 'u' }] }, { role: 'tool', content: 'r', tool_call_id: 'u' },
    ];
    const body = (profile: ConnectionProfile, extra: Partial<LLMRequest> = {}, list = messages): any => buildOpenAIBody(profile, { messages: list, tools, ...extra });
    const assistant = (b: any) => b.messages.filter((m: any) => m.role === 'assistant');

    it('goes as reasoning_content, the current turn’s only, on most services (SiliconFlow’s GLM among them)', () => {
      for (const url of ['https://api.siliconflow.cn/v1', 'https://open.bigmodel.cn/api/paas/v4', 'https://api.minimax.io/v1', 'https://fixture.test/v1']) {
        expect(assistant(body(at(url))).map((m: any) => m.reasoning_content)).toEqual([undefined, undefined, 'new']);
      }
    });
    it('goes as `reasoning` on Groq, as a thinking chunk on Mistral, not at all on xAI', () => {
      expect(assistant(body(at('https://api.groq.com/openai/v1'))).at(-1)).toMatchObject({ reasoning: 'new' });
      expect(assistant(body(at('https://api.groq.com/openai/v1'))).at(-1)).not.toHaveProperty('reasoning_content');
      const mistral = assistant(body(at('https://api.mistral.ai/v1'))).at(-1);
      expect(mistral.content).toEqual([{ type: 'thinking', thinking: [{ type: 'text', text: 'new' }] }, { type: 'text', text: 'Looking' }]);
      expect(mistral).not.toHaveProperty('reasoning_content');
      expect(assistant(body(at('https://api.x.ai/v1'))).at(-1)).not.toHaveProperty('reasoning_content');
    });
    it('goes back from every turn on DeepSeek and Kimi K3, and a tool call without thinking gets an empty field (ST)', () => {
      const lost: LLMMessage[] = [{ role: 'user', content: 'Old' }, { role: 'assistant', content: '', tool_calls: [call] }, { role: 'tool', content: 'r', tool_call_id: 't' }, { role: 'user', content: 'New' }];
      for (const profile of [at('https://api.deepseek.com/v1', 'deepseek-v4'), at('https://api.moonshot.ai/v1', 'kimi-k3.1-pro')]) {
        expect(assistant(body(profile)).map((m: any) => m.reasoning_content)).toEqual(['old', 'answer', 'new']);
        expect(assistant(body(profile, {}, lost))[0].reasoning_content).toBe('');
        expect(assistant(body(profile, { tool_reasoning: 'disabled' })).map((m: any) => m.reasoning_content)).toEqual(['', undefined, '']);
      }
      expect(assistant(body(at('https://api.moonshot.ai/v1', 'kimi-k2.6'))).map((m: any) => m.reasoning_content)).toEqual([undefined, undefined, 'new']);
    });
    it('asks Qwen to read it, on the models that can', () => {
      const dashscope = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
      expect(body(at(dashscope, 'qwen3.7-plus')).preserve_thinking).toBe(true);
      expect(body(at(dashscope, 'qwen3-max'))).not.toHaveProperty('preserve_thinking');
      expect(body(at(dashscope, 'qwen3.7-plus'), {}, messages.slice(0, 1))).not.toHaveProperty('preserve_thinking');
    });
    it('goes through Gemini’s OpenAI endpoint as thought signatures alone', () => {
      const signed: LLMMessage[] = [{ role: 'user', content: 'New' }, { role: 'assistant', content: '', reasoning: 'r', reasoningSignature: JSON.stringify({ gemini: { calls: ['S0'] } }), tool_calls: [call] }, { role: 'tool', content: 'r', tool_call_id: 't' }];
      const google = 'https://generativelanguage.googleapis.com/v1beta/openai';
      const m = assistant(body(at(google, 'gemini-3.8-flash'), {}, signed))[0];
      expect(m.tool_calls[0].extra_content).toEqual({ google: { thought_signature: 'S0' } });
      expect(m).not.toHaveProperty('reasoning_content');
      const unsigned = assistant(body(at(google, 'gemini-3.8-flash'), {}, [signed[0], { ...signed[1], reasoningSignature: undefined }, signed[2]]))[0];
      expect(unsigned.tool_calls[0].extra_content.google.thought_signature).toBe('skip_thought_signature_validator');
    });
    it('reads Gemini’s call signatures and Mistral’s chunks from the stream', async () => {
      const read = async (chunks: unknown[]) => {
        vi.stubGlobal('fetch', async () => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }));
        const events: LLMStreamEvent[] = [];
        for await (const ev of streamOpenAI(custom, 'k', { messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal)) events.push(ev);
        vi.unstubAllGlobals();
        return events;
      };
      const gemini = await read([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'x', arguments: '{}' }, extra_content: { google: { thought_signature: 'S0' } } }] }, finish_reason: 'tool_calls' }] }]);
      expect(gemini.find(e => e.type === 'signature')).toEqual({ type: 'signature', delta: JSON.stringify({ gemini: { calls: ['S0'] } }) });
      const chunked = await read([
        { choices: [{ delta: { content: [{ type: 'thinking', thinking: [{ type: 'text', text: 'Hmm' }] }] } }] },
        { choices: [{ delta: { content: [{ type: 'thinking', thinking: [] }, { type: 'text', text: 'A' }] } }] },
        { choices: [{ delta: { content: 'B' }, finish_reason: 'stop' }] },
      ]);
      expect(chunked.filter(e => e.type === 'reasoning' || e.type === 'text').map(e => (e as any).delta)).toEqual(['Hmm', 'A', 'B']);
    });
    it('keeps a Claude reply’s blocks whole: several, redacted, or with their text omitted', async () => {
      const claude: ConnectionProfile = { id: 'c', name: 'C', provider: 'anthropic', source: 'claude', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' };
      const events = [
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'One' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } },
        { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'opaque' } },
        { type: 'content_block_start', index: 2, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 2, delta: { type: 'signature_delta', signature: 'sig-2' } },
        { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 't', name: 'x' } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      ];
      vi.stubGlobal('fetch', async () => new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } }));
      const out: LLMStreamEvent[] = [];
      for await (const ev of streamAnthropic(claude, 'k', { messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal)) out.push(ev);
      vi.unstubAllGlobals();
      const signature = out.filter(e => e.type === 'signature');
      expect(signature).toHaveLength(1);
      const blocks = [{ type: 'thinking', thinking: 'One', signature: 'sig-1' }, { type: 'redacted_thinking', data: 'opaque' }, { type: 'thinking', thinking: '', signature: 'sig-2' }];
      const back: any = buildAnthropicBody(claude, { messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', reasoning: 'One', reasoningSignature: (signature[0] as any).delta, tool_calls: [call] }, { role: 'tool', content: 'r', tool_call_id: 't' }] });
      expect(back.messages[1].content.slice(0, 3)).toEqual(blocks);
      expect(back.messages[1].content[3].type).toBe('tool_use');
      // omitted display under the older one-signature form
      const omitted: any = buildAnthropicBody(claude, { messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', reasoningSignature: 'sig', tool_calls: [call] }] });
      expect(omitted.messages[1].content[0]).toEqual({ type: 'thinking', thinking: '', signature: 'sig' });
    });
  });
  it('knows a source endpoint from a reverse proxy', () => {
    const zai = { ...custom, source: 'zai', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4' };
    expect(sourceEndpoint(zai)?.id).toBe('coding-cn');
    expect(usesProxy(zai)).toBe(false);
    expect(sourceUrl({ ...zai, baseUrl: 'https://proxy.test/v1', endpoint: 'coding' })).toBe('https://api.z.ai/api/coding/paas/v4');
    expect(usesProxy({ ...zai, baseUrl: 'https://proxy.test/v1' })).toBe(true);
    expect(sourceEndpoint({ ...custom, source: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1' })?.id).toBe('cn');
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
    // the last one is the automatic breakpoint (top-level cache_control)
    expect(marked('anthropic/claude-sonnet-4.5')).toEqual([0, 2, 3]);
    expect(buildOpenAIBody({ ...router, cacheMode: 'explicit' }, { model: 'anthropic/claude-sonnet-4.5', messages })).toHaveProperty('cache_control');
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
  it('names itself and the conversation to OpenCode Go', () => {
    const go = { ...custom, source: 'opencode-go', baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'kimi-k3' };
    const turn = (input: string): LLMMessage[] => [{ role: 'system', content: 'Rules', cache: true }, { role: 'user', content: input }];
    const a = buildOpenAIHeaders(go, 'k', { messages: turn('one') });
    expect(a['User-Agent']).toMatch(/^myTavern\/\d/);
    expect(a['x-opencode-session']).toBeTruthy();
    expect(buildOpenAIHeaders(go, 'k', { messages: turn('two') })['x-opencode-session']).toBe(a['x-opencode-session']);
    expect(buildOpenAIHeaders(go, 'k', { messages: [{ role: 'system', content: 'Other rules', cache: true }, { role: 'user', content: 'one' }] })['x-opencode-session']).not.toBe(a['x-opencode-session']);
    // a Custom connection to the same host is OpenCode too; the user's own headers win
    expect(buildOpenAIHeaders({ ...custom, baseUrl: 'https://opencode.ai/inference/go/openai/v1' }, 'k', { messages: turn('one') })).toHaveProperty('x-opencode-session');
    expect(buildOpenAIHeaders({ ...go, extraHeaders: { 'User-Agent': 'mine/1' } }, 'k', { messages: turn('one') })['User-Agent']).toBe('mine/1');
    expect(buildOpenAIHeaders(custom, 'k', { messages: turn('one') })).not.toHaveProperty('x-opencode-session');
    // DeepSeek through the gateway gets every tool turn's thinking back, as on DeepSeek's own API
    const tools: LLMMessage[] = [{ role: 'user', content: 'a' }, { role: 'assistant', content: '', reasoning: 'r1', tool_calls: [{ id: '1', name: 'f', arguments: '{}' }] }, { role: 'tool', tool_call_id: '1', content: 'x' }, { role: 'user', content: 'b' }];
    const sent = buildOpenAIBody({ ...go, model: 'deepseek-v4-pro' }, { messages: tools, tools: [{ name: 'f', description: '', parameters: {} }] }).messages as any[];
    expect(sent[1].reasoning_content).toBe('r1');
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
    // the tail breakpoint is the automatic one, with the same ttl
    expect(ttls(buildOpenAIBody(router, req('anthropic/claude-sonnet-4.5')))).toEqual(['1h']);
    expect(buildOpenAIBody(router, req('anthropic/claude-sonnet-4.5')).cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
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
  it('leaves out whitespace-only messages, which Anthropic rejects', () => {
    const claude = { ...custom, provider: 'anthropic' as const, baseUrl: 'https://api.anthropic.com' };
    // a greeting that a prompt regex emptied, between the lore and the player's input
    const body: any = buildAnthropicBody(claude, { messages: [
      { role: 'system', content: 'Rules' }, { role: 'user', content: 'Lore' }, { role: 'assistant', content: '\n\n\n' }, { role: 'user', content: 'Start' },
    ] });
    expect(body.messages.map((m: any) => [m.role, m.content.map((b: any) => b.text)])).toEqual([['user', ['Lore', 'Start']]]);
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
