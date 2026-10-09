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
  /** pictures of a chat message (ST inline images), turned into parts when the prompt is handed out (content.ts) */
  images?: Array<{ url: string; detail?: string }>;
  reasoningSignature?: string;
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
  /** openai = any OpenAI-compatible /chat/completions endpoint */
  provider: 'openai' | 'anthropic' | 'mock';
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
  /** native = provider tool calling, text = XML tool protocol in plain text, off = no tools */
  toolMode?: 'native' | 'text' | 'off';
  /** auto selects the documented default; explicit only on supported transports/models. */
  cacheMode?: 'auto' | 'implicit' | 'explicit';
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  excludeBody?: string[];
  postProcessing?: string;
  bypassStatusCheck?: boolean;
  showExternalModels?: boolean;
  /** An unassigned live connection, shown as <None> in the profile selector. */
  draft?: boolean;
  /** Recorded settings are separate from the live fields until Update is pressed. */
  saved?: ConnectionSettings;
  excludedSettings?: Array<keyof ConnectionSettings>;
  sourceSettings?: Record<string, ConnectionSettings>;
}

export type ConnectionSettings = Pick<ConnectionProfile, 'provider' | 'source' | 'baseUrl' | 'model' | 'toolMode' | 'cacheMode' | 'postProcessing' | 'extraHeaders' | 'extraBody' | 'excludeBody' | 'bypassStatusCheck' | 'showExternalModels' | 'keyId' | 'proxyPresetId'> & { presetName?: string };
