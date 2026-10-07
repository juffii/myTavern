import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../src/server/settings';
import { STData } from '../src/server/stdata';
import { sourcePatch } from '../src/core/llm/connections';
import { postProcess, postProcessingAllowsTools } from '../src/core/prompt/postprocess';
import { buildOpenAIBody, listOpenAIModels } from '../src/server/llm/openai';
import { listAnthropicModels } from '../src/server/llm/anthropic';
import type { ConnectionProfile, LLMMessage } from '../src/core/llm/types';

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
    const firstKey = (await store.publicView(st)).profiles.find(p => p.id === custom.id)!.keyId;
    store.setKey(custom.id, 'custom-two', 'Second');
    expect(await store.listKeys(custom.id, st)).toHaveLength(2);
    let p = (await store.publicView(st)).profiles.find(p => p.id === custom.id)!;
    store.update({ profiles: store.mergeProfiles([{ ...p, ...sourcePatch(p, 'openai') }]) });
    expect(await store.resolveKey(store.data.profiles.find(p => p.id === custom.id)!, st)).toBeNull();
    store.setKey(custom.id, 'openai-only');
    p = (await store.publicView(st)).profiles.find(p => p.id === custom.id)!;
    store.update({ profiles: store.mergeProfiles([{ ...p, ...sourcePatch(p, 'custom'), keyId: firstKey }]) });
    expect(await store.resolveKey(store.data.profiles.find(p => p.id === custom.id)!, st)).toBe('custom-one');
    store.update({ profiles: store.mergeProfiles([...store.data.profiles, { ...custom, id: 'copy' }]) });
    store.copyKeys(custom.id, 'copy');
    expect(await store.resolveKey(store.data.profiles.find(p => p.id === 'copy')!, st)).toBe('custom-one');
    const view = JSON.stringify(await store.publicView(st));
    expect(view).not.toContain('custom-one'); expect(view).not.toContain('sourceKeyRefs'); expect(view).not.toContain('keyRef');
    const reloaded = new SettingsStore(appDir); await reloaded.load(st);
    expect(await reloaded.resolveKey(reloaded.data.profiles.find(p => p.id === 'copy')!, st)).toBe('custom-one');
  });

  it('rejects browser-supplied secret references and ignores missing imported keys', async () => {
    const { store, st } = await fixture({ oai_settings: { chat_completion_source: 'custom', custom_url: custom.baseUrl } });
    expect(await store.listKeys('st-custom', st)).toEqual([]);
    const p = store.data.profiles[0];
    store.update({ profiles: store.mergeProfiles([{ ...p, keyRef: 'local:forged', sourceKeyRefs: { custom: 'local:forged' }, keyChoices: { custom: [{ id: 'fake', ref: 'local:forged', name: 'Forged' }] }, keyId: 'fake' }]) });
    expect(store.data.profiles[0].keyRef).toBe('st:api_key_custom');
    expect(await store.listKeys('st-custom', st)).toEqual([]);
  });

  it('uses proxy passwords only for the proxy and records named proxy presets', async () => {
    const { store, st } = await fixture();
    store.update({ profiles: store.mergeProfiles([{ ...custom, source: 'openai', baseUrl: 'https://proxy.test/v1' }]) });
    store.setKey(custom.id, 'provider-key'); store.setProxyPassword(custom.id, 'proxy-password');
    store.saveProxy(custom.id, 'Fixture Proxy');
    const preset = store.data.proxyPresets!.find(p => p.name === 'Fixture Proxy')!;
    expect(await store.resolveKey(store.data.profiles[0], st)).toBe('proxy-password');
    expect(JSON.stringify(await store.publicView(st))).not.toContain('proxy-password');
    store.update({ profiles: store.mergeProfiles([{ ...store.data.profiles[0], baseUrl: 'https://api.openai.com/v1' }]) });
    expect(await store.resolveKey(store.data.profiles[0], st)).toBe('provider-key');
    store.deleteProxy(preset.id);
    expect(store.data.proxyPresets!.some(p => p.id === preset.id)).toBe(false);
  });

  it('imports ST named profiles and their exact selected secret without modifying ST files', async () => {
    const raw = { oai_settings: { chat_completion_source: 'custom', custom_url: custom.baseUrl, custom_model: 'current' }, extension_settings: { connectionManager: { selectedProfile: 'imported', profiles: [{ id: 'imported', name: 'Recorded', mode: 'cc', api: 'custom', model: 'recorded-model', 'api-url': custom.baseUrl, 'secret-id': 'key-2', preset: 'Default', 'prompt-post-processing': 'merge_tools', exclude: ['preset'] }] } } };
    const secrets = { api_key_custom: [{ id: 'key-1', value: 'active-key', active: true }, { id: 'key-2', value: 'recorded-key', active: false }] };
    const { store, st, root } = await fixture(raw, secrets);
    expect(store.data.activeProfile).toBe('imported');
    const p = store.data.profiles.find(p => p.id === 'imported')!;
    expect(await store.resolveKey(p, st)).toBe('recorded-key');
    expect(p.saved?.presetName).toBeUndefined(); expect(p.saved?.model).toBe('recorded-model'); expect(p.saved?.keyId).toBeTruthy();
    store.setKey(p.id, 'local-key');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'st/secrets.json'), 'utf8'))).toEqual(secrets);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'st/settings.json'), 'utf8'))).toEqual(raw);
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
