/** OpenAI-compatible /chat/completions streaming adapter (OpenAI, OpenRouter, DeepSeek, Gemini-compat, custom proxies). */
import type { ConnectionProfile, LLMMessage, LLMRequest, LLMStreamEvent } from '../../core/llm/types';
import { hashString, messageKey } from '../../core/context/cache';
import { nativeCacheBreakpoints, recognizeCacheRule, routerAutoCache, routerCacheBreakpoints } from '../../core/context/cache-rules';
import { identifyConnection } from '../../core/llm/connection-id';
import { OPENROUTER_WEBSITE_MODEL, openRouterRouting } from '../../core/llm/connections';
import { SKIP_SIGNATURE, isGemini3Plus, signaturesOf } from './gemini';
import { errorText, readSSE } from './sse';
import { opencodeHeaders } from '../client-id';

/** Content with an Anthropic-style cache breakpoint on its last text part (OpenRouter: Claude, Gemini, Qwen). */
function withCacheControl(content: string | Array<Record<string, any>>, cacheControl: Record<string, string>, field = 'cache_control'): Array<Record<string, any>> | string {
  const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content.map(p => ({ ...p }));
  const last = parts.findLastIndex(p => p.type === 'text' && p.text);
  if (last < 0) return content;
  parts[last][field] = { ...cacheControl };
  return parts;
}

/** OpenAI-style usage, with the cache fields of OpenAI, DeepSeek, Moonshot and OpenRouter, and the answering model. */
export function usageEvent(u: any, model?: unknown): LLMStreamEvent {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return {
    type: 'usage',
    input: num(u.prompt_tokens),
    output: num(u.completion_tokens),
    cached: num(u.prompt_tokens_details?.cached_tokens) ?? num(u.prompt_cache_hit_tokens) ?? num(u.cached_tokens),
    cacheWrite: num(u.prompt_tokens_details?.cache_write_tokens) ?? num(u.cache_creation_input_tokens),
    reasoning: num(u.completion_tokens_details?.reasoning_tokens),
    cost: num(u.cost),
    ...(typeof model === 'string' && model ? { model } : {}),
  };
}

/** A key for the stable prefix (up to the first breakpoint), so requests of a chat land on warm caches. */
function promptCacheKey(model: string, messages: LLMRequest['messages']): string {
  const end = messages.findIndex(m => m.cache);
  return hashString(model + '\n' + messages.slice(0, end < 0 ? 1 : end + 1).map(messageKey).join('\n'));
}

/** OpenRouter reasoning effort values for the preset's choices. */
const OPENROUTER_EFFORT: Record<string, string> = { min: 'minimal', max: 'xhigh' };

/**
 * ST chat-completions.js sends the Gemini safety categories with every request, so the same body shape goes
 * out here. OpenRouter's chat/completions is not one of the endpoints that reads it (it builds the upstream
 * call from the standard fields only, whichever of Google AI Studio and Vertex it routes to), so this is
 * wire-compatibility with ST rather than a setting — the categories live in the ConnectionProfile of a
 * native Gemini endpoint instead (see gemini.ts).
 */
const SAFETY_SETTINGS = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_CIVIC_INTEGRITY']
  .map(category => ({ category, threshold: 'OFF' }));

/** OpenRouter's reasoning_details of an earlier turn, kept as the message's reasoningSignature (a JSON array). */
function reasoningDetails(signature?: string): unknown[] | undefined {
  if (!signature?.startsWith('[')) return undefined;
  try {
    const parsed = JSON.parse(signature);
    return Array.isArray(parsed) && parsed.length ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Joins streamed reasoning_details chunks: same index = one block, text-like fields appended, the rest (signature, id, format) taken as they come. */
function mergeReasoningDetails(into: Map<number, Record<string, any>>, chunks: unknown): void {
  if (!Array.isArray(chunks)) return;
  for (const [pos, c] of chunks.entries()) {
    if (!c || typeof c !== 'object') continue;
    // with no index, a chunk continues the last block until that block is signed: a signed block is complete,
    // and merging the next one into it would replay two thoughts under one signature (an invalid one)
    const last = into.size ? Math.max(...into.keys()) : -1;
    const index = typeof c.index === 'number' ? c.index : last < 0 ? pos : into.get(last)!.signature ? last + 1 : last;
    const block = into.get(index);
    if (!block) {
      into.set(index, { ...c });
      continue;
    }
    for (const [k, v] of Object.entries(c)) {
      if (v === null || v === undefined) continue;
      if ((k === 'text' || k === 'summary' || k === 'data') && typeof v === 'string') block[k] = (typeof block[k] === 'string' ? block[k] : '') + v;
      else block[k] = v;
    }
  }
}

/**
 * The services whose Chat Completions read pictures in a tool message: DeepSeek, Moonshot, Z.ai and
 * OpenRouter (tried: DeepSeek's own API, and through OpenRouter Kimi K3 and GLM-5.3 on their own providers,
 * Claude, Gemini 4 and GPT-5.5, 2026-11), Alibaba (documented in Qwen's function calling).
 */
const TOOL_PICTURES = new Set(['deepseek', 'moonshot', 'zai', 'openrouter', 'alibaba']);

/**
 * Elsewhere Chat Completions takes text alone in tool messages (OpenAI's own): the pictures of a step's tool
 * results go in one user message right after them (a user message between two tool messages of a step would be refused).
 */
function withToolPictures(source: LLMRequest['messages'], mapped: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  if (!source.some(m => m.role === 'tool' && m.blocks?.some(b => b.type === 'image_url'))) return mapped;
  const out: Array<Record<string, unknown>> = [];
  let pending: Array<Record<string, any>> = [];
  const flush = () => {
    if (!pending.length) return;
    out.push({ role: 'user', content: [{ type: 'text', text: 'The pictures returned by the tool calls above:' }, ...pending] });
    pending = [];
  };
  source.forEach((m, i) => {
    if (m.role !== 'tool') flush();
    out.push(mapped[i]);
    if (m.role === 'tool') pending.push(...(m.blocks ?? []).filter(b => b.type === 'image_url'));
  });
  flush();
  return out;
}

/** ST embedOpenRouterMedia: inline audio goes as input_audio (base64 and format); video_url stays as it is. */
function audioPart(part: Record<string, any>): Record<string, any> {
  const url = String(part.audio_url?.url ?? '');
  if (part.type !== 'audio_url' || !url.startsWith('data:')) return part;
  const [header, data] = url.split(',');
  const mime = /data:([^;]+)/.exec(header)?.[1] ?? 'audio/mpeg';
  return { type: 'input_audio', input_audio: { format: ({ 'audio/mpeg': 'mp3', 'audio/wav': 'wav' } as Record<string, string>)[mime] ?? 'mp3', data } };
}

/**
 * A reply's thinking text as its service takes it back: most read `reasoning_content`; Groq's field is
 * `reasoning`, Mistral's a thinking chunk in the content. Gemini goes by its signatures alone, and xAI's
 * Chat Completions have no field for it (its reasoning is in the Responses API only).
 */
function putReasoning(out: Record<string, unknown>, service: string, reasoning: string): void {
  if (service === 'google' || service === 'xai') return;
  if (service === 'groq') out.reasoning = reasoning;
  else if (service === 'mistral') {
    const content = out.content as string | Array<Record<string, any>>;
    out.content = [{ type: 'thinking', thinking: [{ type: 'text', text: reasoning }] }, ...(typeof content === 'string' ? (content ? [{ type: 'text', text: content }] : []) : content)];
  } else out.reasoning_content = reasoning;
}

/**
 * Services that read the thinking of every earlier turn in a request with tools, and want the field on
 * each tool call: DeepSeek (400 without it), Kimi K2.7 and K3. K2.6 and the rest forget earlier turns' by themselves.
 * OpenCode Go passes these models' `reasoning_content` through, so the same models get it there.
 */
const keepsAllThinking = (service: string, model: string) => service === 'deepseek' || (service === 'moonshot' && /kimi-k(?:3|2\.7)/i.test(model))
  || (service === 'opencode-go' && /^deepseek-|kimi-k(?:3|2\.7)/i.test(model));

/** Qwen reads the thinking handed back only with `preserve_thinking`, on the models Alibaba documents it for. */
const preservesThinking = (service: string, model: string) => service === 'alibaba' && /qwen(?:3\.[6-9]|[4-9])|kimi/i.test(model);

/** The tool call's thought signature through Gemini's OpenAI endpoint (a proxy of it too); Gemini 3 wants one on each call of the turn. */
function geminiCallFields(m: LLMMessage, index: number, service: string, model: string): Record<string, unknown> {
  const signature = signaturesOf(m.reasoningSignature)?.calls?.[index] ?? (service === 'google' && isGemini3Plus(model) ? SKIP_SIGNATURE : undefined);
  return signature ? { extra_content: { google: { thought_signature: signature } } } : {};
}

/** Mistral's content while it thinks: a list of thinking and text chunks. */
function contentChunks(content: unknown): LLMStreamEvent[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((c: any): LLMStreamEvent[] => {
    if (c?.type === 'text' && c.text) return [{ type: 'text', delta: c.text }];
    if (c?.type !== 'thinking') return [];
    return (Array.isArray(c.thinking) ? c.thinking : []).filter((t: any) => t?.text).map((t: any): LLMStreamEvent => ({ type: 'reasoning', delta: t.text }));
  });
}

/**
 * ST's fallback for a tool-calling turn without reasoning of its own (Since Last User Message): the latest
 * reasoning of an assistant text since the user spoke.
 */
function borrowedReasoning(req: LLMRequest, i: number): string {
  const lastUser = req.messages.findLastIndex(m => m.role === 'user');
  const isText = (m: LLMMessage) => m.role === 'assistant' && !m.tool_calls?.length && !!m.content?.trim();
  for (let k = i - 1; k > lastUser; k--) {
    const m = req.messages[k];
    if (isText(m) && m.reasoning) return m.reasoning;
  }
  return '';
}

/**
 * Which thinking goes back, by what each API reads: signed reasoning_details (OpenRouter: Claude, Gemini, …)
 * for every reply, as the APIs that sign it ask; every turn's text where the service reads all of it with
 * tools (keepsAllThinking); otherwise the text of the current turn's tool calls, the ones that need it.
 * stripThinking: no reasoning_details, the retry after the API refused a signed one.
 */
export function buildOpenAIBody(profile: ConnectionProfile, req: LLMRequest, opts: { stripThinking?: boolean } = {}): Record<string, unknown> {
  const model = typeof profile.extraBody?.model === 'string' ? profile.extraBody.model : req.model || profile.model;
  const { rule } = recognizeCacheRule(profile, model);
  const { service } = identifyConnection(profile, model);
  const openrouter = service === 'openrouter';
  const long = req.cache_retention === 'long' ? rule.long : null;
  const cacheControl: Record<string, string> = long === 'openrouter-anthropic' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
  // OpenAI's own boundaries (first 2 + last 50) use prompt_cache_breakpoint; other explicit caches cache_control
  const modern = rule.breakpoints === 'first-last' && rule.adapterSupported !== false;
  const breakpoints = new Set(modern ? nativeCacheBreakpoints({ ...rule, mode: 'explicit' }, req.messages) : routerCacheBreakpoints(rule, req.messages));
  // Claude's hour: the breakpoints from the first whose prefix the next turn does not send take five
  // minutes (longer lifetimes go before shorter ones), automatic caching at the end too
  const firstShort = long === 'openrouter-anthropic' ? [...breakpoints].sort((a, b) => a - b).find(i => req.messages[i].cacheShort) : undefined;
  const shortTail = long === 'openrouter-anthropic' && (firstShort !== undefined || !!req.messages.at(-1)?.cacheShort);
  const controlAt = (i: number) => (firstShort !== undefined && i >= firstShort ? { type: 'ephemeral' } : cacheControl);
  const keepsAll = keepsAllThinking(service, model);
  const replayAll = keepsAll && !!req.tools?.length;
  const lastUser = req.messages.findLastIndex(m => m.role === 'user');
  const detailsOf = (m: LLMMessage) => (opts.stripThinking ? undefined : reasoningDetails(m.reasoningSignature));
  const toolPictures = TOOL_PICTURES.has(service);
  const mapped = req.messages.map((m, i) => {
    // a tool message is text only where the service does not read its pictures: they follow the step's results as a user message (below)
    const content = m.role === 'tool' && !(toolPictures && m.blocks?.some(b => b.type === 'image_url')) ? m.content ?? '' : m.blocks?.map(b => {
      const { cache_control: _cache, prompt_cache_breakpoint: _breakpoint, ...part } = b;
      return audioPart(part);
    }) ?? m.content ?? '';
    const out: Record<string, unknown> = { role: m.role, content: breakpoints.has(i) ? withCacheControl(content, modern ? { mode: 'explicit' } : controlAt(i), modern ? 'prompt_cache_breakpoint' : 'cache_control') : content };
    if (m.name && m.role !== 'tool') out.name = m.name;
    if (m.tool_calls?.length) {
      out.tool_calls = m.tool_calls.map((c, index) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments }, ...geminiCallFields(m, index, service, model) }));
      // thinking models need the reasoning of tool-calling turns echoed back: OpenRouter as its signed
      // reasoning_details (Claude rejects a tool turn without its thinking), the others as putReasoning says
      const details = detailsOf(m);
      if (details) out.reasoning_details = details;
      else if (i > lastUser || replayAll) {
        const reasoning = m.reasoning || borrowedReasoning(req, i);
        if (reasoning) putReasoning(out, service, reasoning);
      }
      // ST addReasoningContentToToolCalls: a turn whose thinking is gone goes with an empty one
      if (keepsAll && !out.reasoning_content) out.reasoning_content = '';
    } else if (m.role === 'assistant') {
      // a reply's signed reasoning; its text where the service reads every turn's
      const details = detailsOf(m);
      if (details) out.reasoning_details = details;
      else if (replayAll && m.reasoning) putReasoning(out, service, m.reasoning);
    }
    if (m.role === 'tool') out.tool_call_id = m.tool_call_id;
    return out;
  });
  const messages = toolPictures ? mapped : withToolPictures(req.messages, mapped);
  // Google without the system prompt (ST use_sysprompt off): system messages go as user messages
  if (service === 'google' && req.use_sysprompt === false) for (const m of messages) if (m.role === 'system') m.role = 'user';
  const body: Record<string, unknown> = {
    model,
    messages,
    stream: req.stream !== false,
  };
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.top_p !== undefined) body.top_p = req.top_p;
  if (req.top_k !== undefined) body.top_k = req.top_k;
  if (req.response_format) body.response_format = req.response_format;
  else if (req.json_schema) body.response_format = { type: 'json_schema', json_schema: req.json_schema };
  if (req.max_tokens) body.max_tokens = req.max_tokens;
  if (req.frequency_penalty) body.frequency_penalty = req.frequency_penalty;
  if (req.presence_penalty) body.presence_penalty = req.presence_penalty;
  if (req.stop?.length) body.stop = req.stop;
  if (req.reasoning_effort && req.reasoning_effort !== 'auto') {
    // OpenRouter turns thinking on (Claude, Gemini, …) only through its reasoning object
    // no `exclude`: it strips reasoning and reasoning_details from the reply (verified against OpenRouter
    // with a model that returns plain thinking), and both are what the chat shows and replays next turn.
    if (openrouter) body.reasoning = { effort: OPENROUTER_EFFORT[req.reasoning_effort] ?? req.reasoning_effort };
    else body.reasoning_effort = req.reasoning_effort;
  }
  if (req.verbosity && req.verbosity !== 'auto') body.verbosity = req.verbosity;
  if (typeof req.seed === 'number' && req.seed >= 0) body.seed = req.seed;
  if (req.logit_bias && Object.keys(req.logit_bias).length) body.logit_bias = req.logit_bias;
  if (req.tools?.length) {
    body.tools = req.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    if (req.tool_choice) body.tool_choice = req.tool_choice;
  }
  if (!modern && routerAutoCache(rule)) body.cache_control = shortTail ? { type: 'ephemeral' } : { ...cacheControl };
  if (rule.routing === 'prompt_cache_key' && rule.adapterSupported !== false && req.messages.length) body.prompt_cache_key = promptCacheKey(model, req.messages);
  if (modern && profile.cacheMode && profile.cacheMode !== 'auto') body.prompt_cache_options = { mode: rule.mode, ttl: '30m' };
  if (long === 'openai') body.prompt_cache_retention = '24h';
  if (long === 'moonshot') body.prompt_cache_options = { mode: 'implicit', ttl: '1h' };
  if (preservesThinking(service, model) && messages.some(m => m.reasoning_content)) body.preserve_thinking = true;
  if (body.stream && rule.streamUsage && rule.adapterSupported !== false) body.stream_options = { include_usage: true };
  if (openrouter) {
    // ST chat-completions.js: OpenRouter's own samplers and transforms
    if (req.min_p !== undefined) body.min_p = req.min_p;
    if (req.top_a !== undefined) body.top_a = req.top_a;
    if (req.repetition_penalty !== undefined) body.repetition_penalty = req.repetition_penalty;
    if (req.middleout === 'on') body.transforms = ['middle-out'];
    else if (req.middleout === 'off') body.transforms = [];
    if (req.web_search) body.plugins = [{ id: 'web' }];
    body.safety_settings = SAFETY_SETTINGS;
    Object.assign(body, openRouterRouting(profile));
    if (model === OPENROUTER_WEBSITE_MODEL) delete body.model;
  }
  const result = { ...body, ...(profile.extraBody ?? {}) };
  for (const key of profile.excludeBody ?? []) delete result[key];
  return result;
}

export function buildOpenAIHeaders(profile: ConnectionProfile, key: string | null, req: LLMRequest): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  const { service } = identifyConnection(profile, req.model || profile.model);
  if (service === 'xai' && req.messages.length) headers['x-grok-conv-id'] = promptCacheKey(req.model || profile.model, req.messages);
  // the stable prefix names the conversation, like xAI's conv id: same prefix, same upstream and warm cache
  if (service === 'opencode-go') Object.assign(headers, opencodeHeaders(promptCacheKey(req.model || profile.model, req.messages)));
  if (service === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/mytavern';
    headers['X-Title'] = 'myTavern';
  }
  if (key) headers.Authorization = `Bearer ${key}`;
  return withExtraHeaders(headers, profile.extraHeaders);
}

/**
 * `headers` with the connection's additional ones over them, whatever the case of their names: as ST sends
 * them after its own, an additional Authorization header replaces the key's.
 */
export function withExtraHeaders(headers: Record<string, string>, extra: Record<string, string> = {}): Record<string, string> {
  const names = new Set(Object.keys(extra).map(name => name.toLowerCase()));
  return { ...Object.fromEntries(Object.entries(headers).filter(([name]) => !names.has(name.toLowerCase()))), ...extra };
}

export async function* streamOpenAI(profile: ConnectionProfile, key: string | null, req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const url = profile.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const headers = buildOpenAIHeaders(profile, key, req);
  let res: Response;
  try {
    const body = buildOpenAIBody(profile, req);
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    // a signed thinking the API refused (Claude: its conversation changed): once more without reasoning_details
    if (res.status === 400 && (body.messages as any[]).some(m => m.reasoning_details)) {
      const text = await errorText(res);
      if (!/signature/i.test(text) || !/thinking|reasoning/i.test(text)) {
        yield { type: 'error', message: `400 ${text}`, status: 400 };
        return;
      }
      console.warn(`[openai] signed reasoning refused, sending again without it: ${text}`);
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(buildOpenAIBody(profile, req, { stripThinking: true })), signal });
    }
  } catch (err) {
    if (signal.aborted) return;
    yield { type: 'error', message: `request failed: ${(err as Error).message}` };
    return;
  }
  if (!res.ok || !res.body) {
    yield { type: 'error', message: `${res.status} ${await errorText(res)}`, status: res.status };
    return;
  }
  const ctype = res.headers.get('content-type') ?? '';
  if (ctype.includes('application/json')) {
    // some proxies ignore stream: true
    const j: any = await res.json();
    const msg = j.choices?.[0]?.message ?? {};
    if (msg.reasoning_content || msg.reasoning) yield { type: 'reasoning', delta: msg.reasoning_content ?? msg.reasoning };
    const calls = (msg.tool_calls ?? []).map((c: any) => c.extra_content?.google?.thought_signature ?? null);
    if (Array.isArray(msg.reasoning_details) && msg.reasoning_details.length) yield { type: 'signature', delta: JSON.stringify(msg.reasoning_details) };
    else if (calls.some(Boolean)) yield { type: 'signature', delta: JSON.stringify({ gemini: { calls } }) };
    if (typeof msg.content === 'string' && msg.content) yield { type: 'text', delta: msg.content };
    yield* contentChunks(msg.content);
    for (const [i, c] of (msg.tool_calls ?? []).entries()) yield { type: 'tool_call', index: i, id: c.id, name: c.function?.name, argsDelta: c.function?.arguments };
    if (j.usage) yield usageEvent(j.usage, j.model);
    yield { type: 'done', finishReason: j.choices?.[0]?.finish_reason };
    return;
  }

  let finish: string | undefined;
  let inThink = false;
  const details = new Map<number, Record<string, any>>();
  const callSignatures: Array<string | null> = [];
  for await (const ev of readSSE(res.body, signal)) {
    if (ev.data === '[DONE]') break;
    let j: any;
    try {
      j = JSON.parse(ev.data);
    } catch {
      continue;
    }
    if (j.error) {
      yield { type: 'error', message: j.error.message ?? JSON.stringify(j.error) };
      return;
    }
    const choice = j.choices?.[0];
    const delta = choice?.delta ?? {};
    const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
    if (typeof reasoning === 'string' && reasoning) yield { type: 'reasoning', delta: reasoning };
    mergeReasoningDetails(details, delta.reasoning_details);
    yield* contentChunks(delta.content);
    if (typeof delta.content === 'string' && delta.content) {
      // providers that inline <think> blocks in content
      let text: string = delta.content;
      if (!inThink && text.startsWith('<think>') && !finish) {
        inThink = true;
        text = text.slice(7);
      }
      if (inThink) {
        const end = text.indexOf('</think>');
        if (end === -1) {
          yield { type: 'reasoning', delta: text };
          continue;
        }
        if (end > 0) yield { type: 'reasoning', delta: text.slice(0, end) };
        inThink = false;
        text = text.slice(end + 8);
      }
      if (text) yield { type: 'text', delta: text };
    }
    for (const tc of delta.tool_calls ?? []) {
      if (tc.extra_content?.google?.thought_signature) callSignatures[tc.index ?? 0] = tc.extra_content.google.thought_signature;
      yield { type: 'tool_call', index: tc.index ?? 0, id: tc.id, name: tc.function?.name, argsDelta: tc.function?.arguments };
    }
    if (choice?.finish_reason) finish = choice.finish_reason;
    if (j.usage) yield usageEvent(j.usage, j.model);
  }
  // the whole reasoning_details travel as the signature, so the next tool step can hand them back
  if (details.size) yield { type: 'signature', delta: JSON.stringify([...details.entries()].sort((a, b) => a[0] - b[0]).map(([, d]) => d)) };
  else if (callSignatures.length) yield { type: 'signature', delta: JSON.stringify({ gemini: { calls: Array.from(callSignatures, s => s ?? null) } }) };
  yield { type: 'done', finishReason: finish };
}

export async function listOpenAIModels(profile: ConnectionProfile, key: string | null, signal?: AbortSignal): Promise<string[]> {
  const url = profile.baseUrl.replace(/\/+$/, '') + '/models';
  const timeout = AbortSignal.timeout(30000);
  const own = identifyConnection(profile).service === 'opencode-go' ? opencodeHeaders() : {};
  const res = await fetch(url, { headers: withExtraHeaders({ ...own, ...(key ? { Authorization: `Bearer ${key}` } : {}) }, profile.extraHeaders), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error(`${res.status} ${await errorText(res)}`);
  const j: any = await res.json();
  const models = j.data ?? j.models;
  if (!Array.isArray(models)) throw new Error('Invalid model list response');
  return [...new Set<string>(models.map((m: any) => typeof m === 'string' ? m : m.id ?? m.name).filter((m: unknown) => typeof m === 'string' && !!m))].sort();
}
