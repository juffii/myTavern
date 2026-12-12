import { describe, expect, it } from 'vitest';
import { applySTImport, customSourceParameters, planSTImport } from '../src/server/st-import';

/** A SillyTavern settings.json and secrets.json, made up for the test. */
const settings = {
  user_avatar: 'me.png',
  power_user: {
    personas: { 'me.png': 'Me', 'other.png': 'Other' },
    persona_descriptions: { 'me.png': { description: 'Myself', position: 0, connections: [{ type: 'character', id: 'A.png' }] }, 'other.png': { description: 'Someone' } },
  },
  oai_settings: { chat_completion_source: 'claude', claude_model: 'claude-x', preset_settings_openai: 'Story', reverse_proxy: '', bypass_status_check: true, custom_url: 'http://localhost:5000/v1', custom_include_body: 'top_k: 5' },
  world_info_settings: { world_info_depth: 7, world_info_budget: 40, world_info_recursive: true, world_info: { globalSelect: ['Lore'], charLore: [] } },
  proxies: [{ name: 'Relay', url: 'https://relay.example/v1', password: 'proxypass' }],
  extension_settings: {
    connectionManager: {
      selectedProfile: '',
      profiles: [
        { id: 'p1', mode: 'cc', name: 'Fast', api: 'openai', model: 'gpt-x', proxy: 'Relay', 'secret-id': 'k2', preset: 'Story', exclude: ['model'] },
        { id: 'p2', mode: 'cc', name: 'Local', api: 'custom', model: 'llama' },
        { id: 'p3', mode: 'cc', name: 'Kobold', api: 'kobold' },
        { id: 'p4', mode: 'tc', name: 'Text' },
      ],
    },
  },
};
const secrets = {
  api_key_claude: [{ id: 'c1', value: 'claude-key', label: 'Main', active: true }],
  api_key_openai: [{ id: 'k1', value: 'oa-1', label: 'One', active: true }, { id: 'k2', value: 'oa-2', label: 'Two', active: false }],
  api_key_custom: 'custom-key',
};

describe('re-import from SillyTavern', () => {
  it('lists the profiles it adds under ST\'s names, with a suffix for taken ones, and what it overwrites', () => {
    const plan = planSTImport(settings, ['claude-x', 'Mock (offline test)'], ['Default', 'Story']);
    expect(plan.preview.profiles).toEqual([
      { name: 'claude-x (2)', source: 'claude', model: 'claude-x' },
      { name: 'Fast', source: 'openai', model: 'gpt-x' },
      { name: 'Local', source: 'custom', model: 'llama' },
    ]);
    expect(plan.preview.skipped).toEqual([{ name: 'Kobold', reason: 'unsupported source kobold' }]);
    expect(plan.preview.overwrite).toMatchObject({ globalLorebooks: ['Lore'], personas: ['Me', 'Other'], persona: 'Me', presetName: 'Story', worldInfo: { depth: 7, budgetPercent: 40, recursive: true } });
    expect(planSTImport(settings, [], ['Default']).preview.overwrite.presetName).toBe('');
  });

  it('leaves out the current connection when a selected Connection Manager profile stands for it', () => {
    const selected = { ...settings, extension_settings: { connectionManager: { ...settings.extension_settings.connectionManager, selectedProfile: 'p1' } } };
    expect(planSTImport(selected, [], []).preview.profiles.map(p => p.name)).toEqual(['Fast', 'Local']);
  });

  it('copies each key once as a new key, selects the one the profile names, and overwrites only the listed settings', () => {
    const { profiles, secrets: values, patch } = applySTImport(planSTImport(settings, [], ['Story']), secrets);
    expect(Object.values(values).sort()).toEqual(['claude-key', 'custom-key', 'oa-1', 'oa-2', 'proxypass']);
    const resolve = (ref?: string) => (ref ? values[ref.slice('local:'.length)] : undefined);
    const [claude, fast, local] = profiles;
    expect(claude).toMatchObject({ name: 'claude-x', provider: 'anthropic', source: 'claude', baseUrl: 'https://api.anthropic.com', model: 'claude-x', bypassStatusCheck: true });
    expect(resolve(claude.keyRef)).toBe('claude-key');
    expect(fast).toMatchObject({ provider: 'openai', baseUrl: 'https://relay.example/v1', excludedSettings: ['model'] });
    expect(resolve(fast.keyRef)).toBe('oa-2');
    expect(fast.keyChoices!.openai.map(k => k.name)).toEqual(['One', 'Two']);
    expect(fast.keyId).toBe(fast.keyChoices!.openai[1].id);
    expect(resolve(fast.proxyKeyRefs!.openai)).toBe('proxypass');
    expect(fast.saved).toMatchObject({ presetName: 'Story', baseUrl: 'https://relay.example/v1' });
    expect(fast.saved).not.toHaveProperty('model');
    expect(local).toMatchObject({ baseUrl: 'http://localhost:5000/v1', extraBody: { top_k: 5 } });
    expect(resolve(local.keyRef)).toBe('custom-key');
    expect(new Set(profiles.map(p => p.id)).size).toBe(3);
    expect(Object.keys(patch).sort()).toEqual(['globalLorebooks', 'personaAvatar', 'personas', 'presetName', 'worldInfo']);
    expect(patch.personas![0]).toMatchObject({ avatar: 'me.png', name: 'Me', description: 'Myself', connections: [{ type: 'character', id: 'A.png' }] });
    expect(patch.personaAvatar).toBe('me.png');
  });

  it('imports profiles without keys when secrets.json has none', () => {
    const { profiles, secrets: values } = applySTImport(planSTImport(settings, [], []), {});
    expect(values).toEqual({ [Object.keys(values)[0]]: 'proxypass' });
    expect(profiles[0].keyRef).toBeUndefined();
  });
});

describe("a request to ST's Custom source", () => {
  it('takes additional headers and body parameters as JSON or YAML text, as ST merges them', () => {
    expect(customSourceParameters({
      custom_include_headers: JSON.stringify({ Authorization: 'Bearer k', 'X-Count': 2, nested: { no: 1 }, empty: null }),
      custom_include_body: JSON.stringify({ enable_thinking: false, extra: { a: 1 } }),
      custom_exclude_body: JSON.stringify(['temperature', 'top_p']),
    })).toEqual({ extraHeaders: { Authorization: 'Bearer k', 'X-Count': '2' }, extraBody: { enable_thinking: false, extra: { a: 1 } }, excludeBody: ['temperature', 'top_p'] });
    expect(customSourceParameters({
      custom_include_headers: 'Authorization: Bearer k\nX-Probe: yes',
      custom_include_body: '- top_k: 5\n- seed: 7\n- skipped',
      custom_exclude_body: '- temperature',
    })).toEqual({ extraHeaders: { Authorization: 'Bearer k', 'X-Probe': 'yes' }, extraBody: { top_k: 5, seed: 7 }, excludeBody: ['temperature'] });
  });
  it('leaves out the keys of an object or one name, and nothing for text that does not parse', () => {
    expect(customSourceParameters({ custom_exclude_body: 'temperature: 1\ntop_p: 1' }).excludeBody).toEqual(['temperature', 'top_p']);
    expect(customSourceParameters({ custom_exclude_body: 'temperature' }).excludeBody).toEqual(['temperature']);
    expect(customSourceParameters({ custom_include_headers: '{ not: [closed', custom_include_body: 5, custom_exclude_body: '' })).toEqual({ extraHeaders: {}, extraBody: {}, excludeBody: [] });
    expect(customSourceParameters({})).toEqual({ extraHeaders: {}, extraBody: {}, excludeBody: [] });
  });
});
