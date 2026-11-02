/** Provider-neutral chat/tool-calling types shared by the browser runtime and the server proxy. */

export type LLMRole = 'system' | 'user' | 'assistant' | 'tool';

export interface LLMToolCall {
  id: string;
  name: string;
  /** JSON-encoded arguments */
  arguments: string;
}

export interface LLMMessage {
  role: LLMRole;
  content: string;
  name?: string;
  tool_calls?: LLMToolCall[];
  tool_call_id?: string;
  /** reasoning text to replay for providers that require it (DeepSeek / Claude thinking) */
  reasoning?: string;
  /** cache breakpoint hint: content up to and including this message is stable */
  cache?: boolean;
  /** Structured content retained alongside the text view used by ST templates. */
  blocks?: Array<Record<string, any>>;
  /** media of a chat message (ST inline media: pictures, video, audio), turned into parts when the prompt is handed out (content.ts) */
  images?: Array<{ url: string; detail?: string; type?: 'image' | 'video' | 'audio' }>;
  reasoningSignature?: string;
  /** thinking tokens behind the signature: a signed replay costs the full thinking, not the (summary) text */
  reasoningTokens?: number;
  /** Frozen historical context must not be evaluated as a template again. */
  frozen?: boolean;
  sourceId?: string;
}

export interface LLMTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMRequest {
  profileId?: string;
  model?: string;
  messages: LLMMessage[];
  tools?: LLMTool[];
  tool_choice?: 'auto' | 'none' | 'required';
  temperature?: number;
  top_p?: number;
  top_k?: number;
  max_tokens?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  /** OpenRouter samplers (ST min_p_openai, top_a_openai, repetition_penalty_openai); other services don't get them */
  min_p?: number;
  top_a?: number;
  repetition_penalty?: number;
  /** OpenRouter middle-out transform (ST openrouter_middleout): on, off, or auto = OpenRouter's default */
  middleout?: 'on' | 'off' | 'auto';
  /** token id → bias, sent as is (OpenAI-compatible APIs) */
  logit_bias?: Record<string, number>;
  /** logit bias as text (ST bias presets); the server turns it into `logit_bias` with the model's tokenizer */
  bias_entries?: Array<{ text: string; value: number }>;
  /** the API's own web search (ST enable_web_search): Claude's search tool, OpenRouter's web plugin, Google Search */
  web_search?: boolean;
  /** false = system messages go as user messages (ST use_sysprompt; Claude and Google) */
  use_sysprompt?: boolean;
  /** Gemini image output (ST request_images), with ST's request_image_resolution and request_image_aspect_ratio */
  request_images?: boolean;
  image_size?: string;
  image_aspect_ratio?: string;
  /**
   * Interleaved Thinking (ST tool_reasoning_mode): which tool-calling turns get their reasoning sent back.
   * since_last_user (the default) / active_chain = those after the last user message; disabled = none;
   * all (myTavern) = every reply's, tool-calling or not.
   */
  tool_reasoning?: 'since_last_user' | 'active_chain' | 'disabled' | 'all';
  stop?: string[];
  reasoning_effort?: string;
  /** -1 / undefined = random */
  seed?: number;
  /** false = ask for one complete response instead of a stream */
  stream?: boolean;
  /** OpenAI-style output verbosity (low / medium / high); auto = not sent */
  verbosity?: string;
  json_schema?: unknown;
  response_format?: unknown;
  /** long = ask for a longer prompt cache where the provider offers one (Claude 1h, OpenAI 24h, Kimi K3 1h); costlier cache writes. From the preset's `cache_retention`. */
  cache_retention?: 'default' | 'long';
}

export type LLMStreamEvent =
  | { type: 'signature'; delta: string }
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  /** a picture the model made (Gemini image output), as a data URL */
  | { type: 'image'; url: string }
  | { type: 'tool_call'; index: number; id?: string; name?: string; argsDelta?: string }
  /**
   * `input` is the whole prompt, cached parts included; `cached` = cache read, `cacheWrite` = cache
   * creation, `cacheWriteLong` = the part of it written at Anthropic's 1h lifetime, `reasoning` = reasoning part of `output`, `cost` = USD the provider reported, `model` =
   * the model that answered
   */
  | { type: 'usage'; input?: number; output?: number; cached?: number; cacheWrite?: number; cacheWriteLong?: number; reasoning?: number; cost?: number; model?: string }
  | { type: 'done'; finishReason?: string }
  | { type: 'error'; message: string; status?: number };

export interface ConnectionProfile {
  id: string;
  name: string;
  /** openai = any OpenAI-compatible /chat/completions endpoint; gemini = Google's own generateContent API */
  provider: 'openai' | 'anthropic' | 'gemini' | 'mock';
  /** ST chat_completion_source shown in the UI (custom, openai, claude, openrouter, deepseek, …) */
  source?: string;
  baseUrl: string;
  model: string;
  /** secret reference; the key itself never leaves the server */
  hasKey?: boolean;
  /** Opaque selected credential ID; its value is stored only on the server. */
  keyId?: string;
  proxyPresetId?: string;
  hasProxyPassword?: boolean;
  /** The chosen endpoint of a source that has several (ST siliconflow_endpoint, zai_endpoint) */
  endpoint?: string;
  /** auto selects the documented default; explicit only on supported transports/models. */
  cacheMode?: 'auto' | 'implicit' | 'explicit';
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  excludeBody?: string[];
  postProcessing?: string;
  bypassStatusCheck?: boolean;
  showExternalModels?: boolean;
  /** OpenRouter routing (ST openrouter_*): route: 'fallback' and provider { order, allow_fallbacks, quantizations } */
  openrouterUseFallback?: boolean;
  openrouterProviders?: string[];
  openrouterAllowFallbacks?: boolean;
  openrouterQuantizations?: string[];
  /** An unassigned live connection, shown as <None> in the profile selector. */
  draft?: boolean;
  /** Recorded settings are separate from the live fields until Update is pressed. */
  saved?: ConnectionSettings;
  excludedSettings?: Array<keyof ConnectionSettings>;
  sourceSettings?: Record<string, ConnectionSettings>;
}

export type ConnectionSettings = Pick<ConnectionProfile, 'provider' | 'source' | 'baseUrl' | 'endpoint' | 'model' | 'cacheMode' | 'postProcessing' | 'extraHeaders' | 'extraBody' | 'excludeBody' | 'bypassStatusCheck' | 'showExternalModels' | 'openrouterUseFallback' | 'openrouterProviders' | 'openrouterAllowFallbacks' | 'openrouterQuantizations' | 'keyId' | 'proxyPresetId'> & { presetName?: string };
