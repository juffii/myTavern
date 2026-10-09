/** OpenAI-compatible /chat/completions streaming adapter (OpenAI, OpenRouter, DeepSeek, Gemini-compat, custom proxies). */
import type { ConnectionProfile, LLMRequest, LLMStreamEvent } from '../../core/llm/types';
import { hashString, messageKey } from '../../core/context/cache';
import { nativeCacheBreakpoints, recognizeCacheRule, routerCacheBreakpoints } from '../../core/context/cache-rules';
import { identifyConnection } from '../../core/llm/connection-id';
import { errorText, readSSE } from './sse';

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

export function buildOpenAIBody(profile: ConnectionProfile, req: LLMRequest): Record<string, unknown> {
  const model = typeof profile.extraBody?.model === 'string' ? profile.extraBody.model : req.model || profile.model;
  const { rule } = recognizeCacheRule(profile, model);
  const long = req.cache_retention === 'long' ? rule.long : null;
  const cacheControl: Record<string, string> = long === 'openrouter-anthropic' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
  // OpenAI's own boundaries (first 2 + last 50) use prompt_cache_breakpoint; other explicit caches cache_control
  const modern = rule.breakpoints === 'first-last' && rule.adapterSupported !== false;
  const breakpoints = new Set(modern ? nativeCacheBreakpoints({ ...rule, mode: 'explicit' }, req.messages) : routerCacheBreakpoints(rule, req.messages));
  const messages = req.messages.map((m, i) => {
    const content = m.blocks?.map(b => {
      const { cache_control: _cache, prompt_cache_breakpoint: _breakpoint, ...part } = b;
      return part;
    }) ?? m.content ?? '';
    const out: Record<string, unknown> = { role: m.role, content: breakpoints.has(i) ? withCacheControl(content, modern ? { mode: 'explicit' } : cacheControl, modern ? 'prompt_cache_breakpoint' : 'cache_control') : content };
    if (m.name && m.role !== 'tool') out.name = m.name;
    if (m.tool_calls?.length) {
      out.tool_calls = m.tool_calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }));
      // DeepSeek thinking models require the reasoning of tool-calling turns to be echoed back
      if (m.reasoning) out.reasoning_content = m.reasoning;
    }
    if (m.role === 'tool') out.tool_call_id = m.tool_call_id;
    return out;
  });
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
  if (req.reasoning_effort && req.reasoning_effort !== 'auto') body.reasoning_effort = req.reasoning_effort;
  if (req.verbosity && req.verbosity !== 'auto') body.verbosity = req.verbosity;
  if (typeof req.seed === 'number' && req.seed >= 0) body.seed = req.seed;
  if (req.tools?.length) {
    body.tools = req.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    if (req.tool_choice) body.tool_choice = req.tool_choice;
  }
  if (rule.routing === 'prompt_cache_key' && rule.adapterSupported !== false && req.messages.length) body.prompt_cache_key = promptCacheKey(model, req.messages);
  if (modern && profile.cacheMode && profile.cacheMode !== 'auto') body.prompt_cache_options = { mode: rule.mode, ttl: '30m' };
  if (long === 'openai') body.prompt_cache_retention = '24h';
  if (long === 'moonshot') body.prompt_cache_options = { mode: 'implicit', ttl: '1h' };
  if (body.stream && rule.streamUsage && rule.adapterSupported !== false) body.stream_options = { include_usage: true };
  const result = { ...body, ...(profile.extraBody ?? {}) };
  for (const key of profile.excludeBody ?? []) delete result[key];
  return result;
}

export function buildOpenAIHeaders(profile: ConnectionProfile, key: string | null, req: LLMRequest): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  const { service } = identifyConnection(profile, req.model || profile.model);
  if (service === 'xai' && req.messages.length) headers['x-grok-conv-id'] = promptCacheKey(req.model || profile.model, req.messages);
  if (service === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/mytavern';
    headers['X-Title'] = 'myTavern';
  }
  Object.assign(headers, profile.extraHeaders ?? {});
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

export async function* streamOpenAI(profile: ConnectionProfile, key: string | null, req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const url = profile.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const headers = buildOpenAIHeaders(profile, key, req);
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(buildOpenAIBody(profile, req)), signal });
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
    if (msg.content) yield { type: 'text', delta: msg.content };
    for (const [i, c] of (msg.tool_calls ?? []).entries()) yield { type: 'tool_call', index: i, id: c.id, name: c.function?.name, argsDelta: c.function?.arguments };
    if (j.usage) yield usageEvent(j.usage, j.model);
    yield { type: 'done', finishReason: j.choices?.[0]?.finish_reason };
    return;
  }

  let finish: string | undefined;
  let inThink = false;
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
      yield { type: 'tool_call', index: tc.index ?? 0, id: tc.id, name: tc.function?.name, argsDelta: tc.function?.arguments };
    }
    if (choice?.finish_reason) finish = choice.finish_reason;
    if (j.usage) yield usageEvent(j.usage, j.model);
  }
  yield { type: 'done', finishReason: finish };
}

export async function listOpenAIModels(profile: ConnectionProfile, key: string | null, signal?: AbortSignal): Promise<string[]> {
  const url = profile.baseUrl.replace(/\/+$/, '') + '/models';
  const timeout = AbortSignal.timeout(30000);
  const res = await fetch(url, { headers: { ...(profile.extraHeaders ?? {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error(`${res.status} ${await errorText(res)}`);
  const j: any = await res.json();
  const models = j.data ?? j.models;
  if (!Array.isArray(models)) throw new Error('Invalid model list response');
  return [...new Set<string>(models.map((m: any) => typeof m === 'string' ? m : m.id ?? m.name).filter((m: unknown) => typeof m === 'string' && !!m))].sort();
}
