import type { ConnectionProfile, ConnectionSettings, LLMRequest } from './types';

export interface CompletionSource {
  id: string;
  label: string;
  provider: ConnectionProfile['provider'];
  url: string;
  keyLabel: string;
  modelLabel: string;
  keyUrl?: string;
  proxy?: boolean;
  /** Endpoints to choose from (ST siliconflow_endpoint, zai_endpoint); the first is `url`. Labels are data-i18n keys. */
  endpoints?: Array<{ id: string; label: string; host?: string; url: string }>;
}

export const COMPLETION_SOURCES: CompletionSource[] = [
  { id: 'openai', label: 'OpenAI', provider: 'openai', url: 'https://api.openai.com/v1', keyLabel: 'OpenAI API key', modelLabel: 'OpenAI Model', keyUrl: 'https://platform.openai.com/api-keys', proxy: true },
  { id: 'custom', label: 'Custom (OpenAI-compatible)', provider: 'openai', url: '', keyLabel: 'Custom API Key', modelLabel: 'Enter a Model ID' },
  { id: 'claude', label: 'Claude', provider: 'anthropic', url: 'https://api.anthropic.com', keyLabel: 'Claude API Key', modelLabel: 'Claude Model', keyUrl: 'https://console.anthropic.com/', proxy: true },
  { id: 'deepseek', label: 'DeepSeek', provider: 'openai', url: 'https://api.deepseek.com/v1', keyLabel: 'DeepSeek API Key', modelLabel: 'DeepSeek Model', keyUrl: 'https://platform.deepseek.com/', proxy: true },
  { id: 'makersuite', label: 'Google AI Studio', provider: 'gemini', url: 'https://generativelanguage.googleapis.com', keyLabel: 'Google AI Studio API Key', modelLabel: 'Google Model', keyUrl: 'https://aistudio.google.com/apikey', proxy: true },
  { id: 'moonshot', label: 'Moonshot AI', provider: 'openai', url: 'https://api.moonshot.cn/v1', keyLabel: 'Moonshot AI API Key', modelLabel: 'Moonshot AI Model', keyUrl: 'https://platform.moonshot.cn/', proxy: true },
  // OpenCode Go subscription: one OpenAI-compatible address for every model (Console translates models whose native API differs)
  { id: 'opencode-go', label: 'OpenCode Go', provider: 'openai', url: 'https://opencode.ai/inference/go/openai/v1', keyLabel: 'OpenCode Go API Key', modelLabel: 'OpenCode Go Model', keyUrl: 'https://opencode.ai/console/go' },
  { id: 'openrouter', label: 'OpenRouter', provider: 'openai', url: 'https://openrouter.ai/api/v1', keyLabel: 'OpenRouter API Key', modelLabel: 'OpenRouter Model', keyUrl: 'https://openrouter.ai/settings/keys' },
  { id: 'siliconflow', label: 'SiliconFlow', provider: 'openai', url: 'https://api.siliconflow.cn/v1', keyLabel: 'SiliconFlow API Key', modelLabel: 'SiliconFlow Model', keyUrl: 'https://cloud.siliconflow.cn/', endpoints: [
    { id: 'cn', label: 'China (siliconflow.cn)', url: 'https://api.siliconflow.cn/v1' },
    { id: 'global', label: 'Global (siliconflow.com)', url: 'https://api.siliconflow.com/v1' },
  ] },
  { id: 'xai', label: 'xAI (Grok)', provider: 'openai', url: 'https://api.x.ai/v1', keyLabel: 'xAI API Key', modelLabel: 'xAI Model', keyUrl: 'https://console.x.ai/', proxy: true },
  { id: 'zai', label: 'Z.AI (GLM)', provider: 'openai', url: 'https://open.bigmodel.cn/api/paas/v4', keyLabel: 'Z.AI API Key', modelLabel: 'Z.AI Model', keyUrl: 'https://open.bigmodel.cn/', proxy: true, endpoints: [
    // ST's Common / Coding API on z.ai, and the same two on Zhipu's mainland platform (its own keys)
    { id: 'common-cn', label: 'Common API', host: 'open.bigmodel.cn', url: 'https://open.bigmodel.cn/api/paas/v4' },
    { id: 'coding-cn', label: 'Coding API', host: 'open.bigmodel.cn', url: 'https://open.bigmodel.cn/api/coding/paas/v4' },
    { id: 'common', label: 'Common API', host: 'api.z.ai', url: 'https://api.z.ai/api/paas/v4' },
    { id: 'coding', label: 'Coding API', host: 'api.z.ai', url: 'https://api.z.ai/api/coding/paas/v4' },
  ] },
  { id: 'mock', label: 'Mock (offline test)', provider: 'mock', url: '', keyLabel: '', modelLabel: '' },
];

/** ST openrouter_website_model: no model is sent, so OpenRouter uses the account's default model. */
export const OPENROUTER_WEBSITE_MODEL = 'OR_Website';

/** ST OPENROUTER_PROVIDERS (textgen-models.js), the sidebar of openrouter.ai/models. */
export const OPENROUTER_PROVIDERS = ['AI21', 'AionLabs', 'Alibaba', 'AkashML', 'Amazon Bedrock', 'Amazon Nova', 'Ambient', 'Anthropic', 'Arcee AI', 'AtlasCloud', 'Avian', 'Azure', 'Baidu', 'BaseTen', 'Black Forest Labs', 'Cerebras', 'Chutes', 'Cirrascale', 'Clarifai', 'Cloudflare', 'Cohere', 'Crucible', 'Crusoe', 'DeepInfra', 'DeepSeek', 'DekaLLM', 'FakeProvider', 'Featherless', 'Fireworks', 'Friendli', 'GMICloud', 'Google', 'Google AI Studio', 'Groq', 'Hyperbolic', 'Inception', 'Inceptron', 'InferenceNet', 'Infermatic', 'Inflection', 'Io Net', 'Ionstream', 'Liquid', 'Mancer 2', 'Mara', 'Minimax', 'Mistral', 'ModelRun', 'Modular', 'Moonshot AI', 'Morph', 'NCompass', 'Nebius', 'Nex AGI', 'NextBit', 'Novita', 'Nvidia', 'OpenAI', 'OpenInference', 'Parasail', 'Perceptron', 'Perplexity', 'Phala', 'Poolside', 'Recraft', 'Reka', 'Relace', 'SambaNova', 'Seed', 'SiliconFlow', 'Sourceful', 'Stealth', 'StepFun', 'StreamLake', 'Switchpoint', 'Together', 'Upstage', 'Venice', 'WandB', 'xAI', 'Xiaomi', 'Z.AI'];

/** ST #openrouter_quantizations_chat: value and label (data-i18n key). */
export const OPENROUTER_QUANTIZATIONS: Array<[string, string]> = [
  ['int4', 'Integer (4 bit)'], ['int8', 'Integer (8 bit)'], ['fp4', 'Floating point (4 bit)'], ['fp6', 'Floating point (6 bit)'], ['fp8', 'Floating point (8 bit)'],
  ['fp16', 'Floating point (16 bit)'], ['bf16', 'Brain floating point (16 bit)'], ['fp32', 'Floating point (32 bit)'], ['unknown', 'Unknown'],
];

/** OpenRouter's routing fields of a request (ST chat-completions.js), from the profile's settings. */
export function openRouterRouting(profile: Pick<ConnectionProfile, 'openrouterUseFallback' | 'openrouterProviders' | 'openrouterAllowFallbacks' | 'openrouterQuantizations'>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const provider: Record<string, unknown> = {};
  if (profile.openrouterProviders?.length) Object.assign(provider, { allow_fallbacks: profile.openrouterAllowFallbacks ?? true, order: profile.openrouterProviders });
  if (profile.openrouterQuantizations?.length) provider.quantizations = profile.openrouterQuantizations;
  if (Object.keys(provider).length) out.provider = provider;
  if (profile.openrouterUseFallback) out.route = 'fallback';
  return out;
}

/** A logit bias entry (ST bias_presets): text, or token ids written as a JSON array, and a bias of -100…100. */
export interface BiasEntry { id?: string; text: string; value: number }

/** ST default_bias / default_bias_presets */
export const DEFAULT_BIAS_PRESET = 'Default (none)';
export const DEFAULT_BIAS_PRESETS: Record<string, BiasEntry[]> = {
  [DEFAULT_BIAS_PRESET]: [],
  'Anti-bond': [
    { id: '22154f79-dd98-41bc-8e34-87015d6a0eaf', text: ' bond', value: -50 },
    { id: '8ad2d5c4-d8ef-49e4-bc5e-13e7f4690e0f', text: ' future', value: -50 },
    { id: '52a4b280-0956-4940-ac52-4111f83e4046', text: ' bonding', value: -50 },
    { id: 'e63037c7-c9d1-4724-ab2d-7756008b433b', text: ' connection', value: -25 },
  ],
};

/** Interleaved Thinking modes (ST tool_reasoning_mode) */
export const TOOL_REASONING_MODES = ['since_last_user', 'active_chain', 'disabled', 'all'] as const;

/**
 * The preset's source-specific settings, sent where ST sends them (openai.js createGenerationParameters):
 * Top K to Claude, OpenRouter and Google; Min P, Top A, Repetition Penalty and the middle-out transform to OpenRouter;
 * Use system prompt to Claude and Google; image output to Google.
 */
export function presetSourceParams(settings: object, source: string, biasPresets: Record<string, BiasEntry[]> = DEFAULT_BIAS_PRESETS): Partial<LLMRequest> {
  const preset = settings as Record<string, unknown>;
  const num = (value: unknown, fallback: number) => (value === undefined || value === null || value === '' || Number.isNaN(Number(value)) ? fallback : Number(value));
  const out: Partial<LLMRequest> = {};
  if (source === 'claude' || source === 'openrouter' || source === 'makersuite') out.top_k = num(preset.top_k, 0);
  if (source === 'makersuite' && preset.request_images) {
    out.request_images = true;
    if (preset.request_image_resolution) out.image_size = String(preset.request_image_resolution);
    if (preset.request_image_aspect_ratio) out.image_aspect_ratio = String(preset.request_image_aspect_ratio);
  }
  // ST's default is off; myTavern always sent the system prompt, so a preset without the setting keeps it
  if (source === 'claude' || source === 'makersuite') out.use_sysprompt = preset.use_sysprompt !== false;
  if (source === 'claude' || source === 'makersuite' || source === 'openrouter') out.web_search = !!preset.enable_web_search;
  // ST logitBiasSources: the selected bias preset's entries, turned into token ids by the server
  if (source === 'openai' || source === 'openrouter' || source === 'custom') {
    const entries = biasPresets[String(preset.bias_preset_selected ?? '')]?.filter(e => e?.text);
    if (entries?.length) out.bias_entries = entries.map(e => ({ text: String(e.text), value: Number(e.value) || 0 }));
  }
  // Interleaved Thinking; unlike ST (default off), the current turn's reasoning goes back unless the preset says otherwise:
  // Claude through OpenRouter rejects a tool turn without its thinking. Claude itself takes it for All Messages.
  if (source === 'openrouter' || source === 'custom' || source === 'claude') out.tool_reasoning = TOOL_REASONING_MODES.includes(preset.tool_reasoning_mode as any) ? preset.tool_reasoning_mode as LLMRequest['tool_reasoning'] : 'since_last_user';
  if (source === 'openrouter') {
    out.min_p = num(preset.min_p, 0);
    out.top_a = num(preset.top_a, 0);
    out.repetition_penalty = num(preset.repetition_penalty, 1);
    // ST's default is on
    out.middleout = preset.openrouter_middleout === 'off' || preset.openrouter_middleout === 'auto' ? preset.openrouter_middleout : 'on';
  }
  return out;
}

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
  /** with no `key`: the key of this connection profile (by id), read on the server, so it never reaches the page */
  keyProfile?: string;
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
    ?? COMPLETION_SOURCES.find(s => s.id === (profile.provider === 'mock' ? 'mock' : profile.provider === 'anthropic' ? 'claude' : profile.provider === 'gemini' ? 'makersuite' : ''))
    ?? COMPLETION_SOURCES.find(s => s.url && normalizeEndpoint(s.url).toLowerCase() === normalizeEndpoint(profile.baseUrl).toLowerCase())
    ?? COMPLETION_SOURCES[1];
}

/** The source endpoint the profile uses: its chosen one, else the one its address is, else the source's default. */
export function sourceEndpoint(profile: Pick<ConnectionProfile, 'source' | 'provider' | 'baseUrl' | 'endpoint'>): { id: string; label: string; host?: string; url: string } | undefined {
  const endpoints = sourceOf(profile).endpoints;
  return endpoints?.find(e => e.id === profile.endpoint)
    ?? endpoints?.find(e => normalizeEndpoint(e.url).toLowerCase() === normalizeEndpoint(profile.baseUrl).toLowerCase())
    ?? endpoints?.[0];
}

/** The address of the profile's source without a reverse proxy (ST's API URL for the source and endpoint). */
export function sourceUrl(profile: Pick<ConnectionProfile, 'source' | 'provider' | 'baseUrl' | 'endpoint'>): string {
  return sourceEndpoint(profile)?.url ?? sourceOf(profile).url;
}

/** Whether the profile goes through a reverse proxy rather than one of its source's own endpoints. */
export function usesProxy(profile: Pick<ConnectionProfile, 'source' | 'provider' | 'baseUrl'>): boolean {
  const source = sourceOf(profile);
  const own = [source.url, ...(source.endpoints ?? []).map(e => e.url)].map(url => normalizeEndpoint(url).toLowerCase());
  return !!source.url && !own.includes(normalizeEndpoint(profile.baseUrl).toLowerCase());
}

export function connectionSettings(profile: ConnectionProfile, presetName?: string): ConnectionSettings {
  return structuredClone({
    provider: profile.provider, source: sourceOf(profile).id, baseUrl: profile.baseUrl, model: profile.model,
    ...(sourceOf(profile).endpoints ? { endpoint: sourceEndpoint(profile)!.id } : {}),
    postProcessing: profile.postProcessing ?? 'none',
    cacheMode: profile.cacheMode ?? 'auto',
    extraHeaders: profile.extraHeaders ?? {}, extraBody: profile.extraBody ?? {}, excludeBody: profile.excludeBody ?? [],
    bypassStatusCheck: profile.bypassStatusCheck ?? false, showExternalModels: profile.showExternalModels ?? false,
    openrouterUseFallback: profile.openrouterUseFallback ?? false, openrouterProviders: profile.openrouterProviders ?? [],
    openrouterAllowFallbacks: profile.openrouterAllowFallbacks ?? true, openrouterQuantizations: profile.openrouterQuantizations ?? [],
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
    ...connectionSettings({ id: '', name: '', provider: source.provider, source: source.id, baseUrl: source.url, model: '' }),
    ...sourceSettings[sourceId], sourceSettings, hasKey: false,
  };
}
