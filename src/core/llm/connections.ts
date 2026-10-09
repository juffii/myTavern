import type { ConnectionProfile, ConnectionSettings } from './types';

export interface CompletionSource {
  id: string;
  label: string;
  provider: ConnectionProfile['provider'];
  url: string;
  keyLabel: string;
  modelLabel: string;
  keyUrl?: string;
  proxy?: boolean;
}

export const COMPLETION_SOURCES: CompletionSource[] = [
  { id: 'openai', label: 'OpenAI', provider: 'openai', url: 'https://api.openai.com/v1', keyLabel: 'OpenAI API key', modelLabel: 'OpenAI Model', keyUrl: 'https://platform.openai.com/api-keys', proxy: true },
  { id: 'custom', label: 'Custom (OpenAI-compatible)', provider: 'openai', url: '', keyLabel: 'Custom API Key', modelLabel: 'Enter a Model ID' },
  { id: 'claude', label: 'Claude', provider: 'anthropic', url: 'https://api.anthropic.com', keyLabel: 'Claude API Key', modelLabel: 'Claude Model', keyUrl: 'https://console.anthropic.com/', proxy: true },
  { id: 'deepseek', label: 'DeepSeek', provider: 'openai', url: 'https://api.deepseek.com/v1', keyLabel: 'DeepSeek API Key', modelLabel: 'DeepSeek Model', keyUrl: 'https://platform.deepseek.com/', proxy: true },
  { id: 'makersuite', label: 'Google AI Studio', provider: 'openai', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keyLabel: 'Google AI Studio API Key', modelLabel: 'Google Model', keyUrl: 'https://aistudio.google.com/apikey', proxy: true },
  { id: 'moonshot', label: 'Moonshot AI', provider: 'openai', url: 'https://api.moonshot.cn/v1', keyLabel: 'Moonshot AI API Key', modelLabel: 'Moonshot AI Model', keyUrl: 'https://platform.moonshot.cn/', proxy: true },
  { id: 'openrouter', label: 'OpenRouter', provider: 'openai', url: 'https://openrouter.ai/api/v1', keyLabel: 'OpenRouter API Key', modelLabel: 'OpenRouter Model', keyUrl: 'https://openrouter.ai/settings/keys' },
  { id: 'siliconflow', label: 'SiliconFlow', provider: 'openai', url: 'https://api.siliconflow.cn/v1', keyLabel: 'SiliconFlow API Key', modelLabel: 'SiliconFlow Model', keyUrl: 'https://cloud.siliconflow.cn/' },
  { id: 'xai', label: 'xAI (Grok)', provider: 'openai', url: 'https://api.x.ai/v1', keyLabel: 'xAI API Key', modelLabel: 'xAI Model', keyUrl: 'https://console.x.ai/', proxy: true },
  { id: 'zai', label: 'Z.AI (GLM)', provider: 'openai', url: 'https://open.bigmodel.cn/api/paas/v4', keyLabel: 'Z.AI API Key', modelLabel: 'Z.AI Model', keyUrl: 'https://open.bigmodel.cn/', proxy: true },
  { id: 'mock', label: 'Mock (offline test)', provider: 'mock', url: '', keyLabel: '', modelLabel: '' },
];

export const normalizeEndpoint = (url: string) => url.trim().replace(/\/+$/, '');

/**
 * A connection sent along with a request, like Tavern Helper's `custom_api` (MVU's extra model): the
 * endpoint, model and key come from the caller's own settings instead of a connection profile.
 */
export interface InlineConnection {
  name?: string;
  /** COMPLETION_SOURCES id */
  source: string;
  /** '' = the source's endpoint */
  baseUrl: string;
  model: string;
  key: string;
  postProcessing?: string;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
}

/** Profile id of inline connections (usage ledger, stream observers). */
export const INLINE_PROFILE = 'inline';

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** An inline connection as a profile the LLM adapters take (its key is passed separately). */
export function inlineProfile(c: InlineConnection): ConnectionProfile {
  const source = COMPLETION_SOURCES.find(s => s.id === c.source) ?? COMPLETION_SOURCES[1];
  return {
    id: INLINE_PROFILE, name: String(c.name ?? '').trim() || source.label, provider: source.provider, source: source.id,
    baseUrl: normalizeEndpoint(String(c.baseUrl ?? '') || source.url), model: String(c.model ?? '').trim(),
    postProcessing: typeof c.postProcessing === 'string' ? c.postProcessing : 'none',
    extraHeaders: plainObject(c.extraHeaders) ? Object.fromEntries(Object.entries(c.extraHeaders).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {},
    extraBody: plainObject(c.extraBody) ? c.extraBody : {},
  };
}

export function sourceOf(profile: Pick<ConnectionProfile, 'source' | 'provider' | 'baseUrl'>): CompletionSource {
  return COMPLETION_SOURCES.find(s => s.id === profile.source)
    ?? COMPLETION_SOURCES.find(s => s.id === (profile.provider === 'mock' ? 'mock' : profile.provider === 'anthropic' ? 'claude' : ''))
    ?? COMPLETION_SOURCES.find(s => s.url && normalizeEndpoint(s.url).toLowerCase() === normalizeEndpoint(profile.baseUrl).toLowerCase())
    ?? COMPLETION_SOURCES[1];
}

export function connectionSettings(profile: ConnectionProfile, presetName?: string): ConnectionSettings {
  return structuredClone({
    provider: profile.provider, source: sourceOf(profile).id, baseUrl: profile.baseUrl, model: profile.model,
    toolMode: profile.toolMode ?? 'native', postProcessing: profile.postProcessing ?? 'none',
    cacheMode: profile.cacheMode ?? 'auto',
    extraHeaders: profile.extraHeaders ?? {}, extraBody: profile.extraBody ?? {}, excludeBody: profile.excludeBody ?? [],
    bypassStatusCheck: profile.bypassStatusCheck ?? false, showExternalModels: profile.showExternalModels ?? false,
    keyId: profile.keyId,
    proxyPresetId: profile.proxyPresetId,
    ...(presetName !== undefined ? { presetName } : {}),
  });
}

export function recordConnection(profile: ConnectionProfile, presetName: string): ConnectionSettings {
  const settings = connectionSettings(profile, presetName);
  for (const key of profile.excludedSettings ?? []) delete settings[key];
  return settings;
}

export function sourcePatch(profile: ConnectionProfile, sourceId: string): Partial<ConnectionProfile> {
  const source = COMPLETION_SOURCES.find(s => s.id === sourceId)!;
  const sourceSettings = { ...profile.sourceSettings, [sourceOf(profile).id]: connectionSettings(profile) };
  return {
    ...connectionSettings({ id: '', name: '', provider: source.provider, source: source.id, baseUrl: source.url, model: '', toolMode: profile.toolMode }),
    ...sourceSettings[sourceId], sourceSettings, hasKey: false,
  };
}
