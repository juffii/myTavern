/** OpenAI-compatible /chat/completions streaming adapter (OpenAI, OpenRouter, DeepSeek, Gemini-compat, custom proxies). */
import type { ConnectionProfile, LLMRequest, LLMStreamEvent } from '../../core/llm/types';
import { errorText, readSSE } from './sse';

/** Content with an Anthropic-style cache breakpoint on its last text part (OpenRouter: Claude, Gemini). */
function withCacheControl(content: string | Array<Record<string, any>>): Array<Record<string, any>> | string {
  const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content.map(p => ({ ...p }));
  const last = parts.findLastIndex(p => p.type === 'text' && p.text);
  if (last < 0) return content;
  parts[last].cache_control = { type: 'ephemeral' };
  return parts;
}

export function buildOpenAIBody(profile: ConnectionProfile, req: LLMRequest): Record<string, unknown> {
  // OpenRouter accepts at most 4 breakpoints (Anthropic's limit); Gemini uses only the last.
  // OpenRouter hoists every system message into Gemini's systemInstruction. With no user/assistant
  // turn after the last breakpoint it sends the whole prompt twice (cached copy + full contents),
  // and a breakpoint on a system message caches nothing, so later breakpoints move back to the
  // last user/assistant message that still has one after it.
  const lastTurn = req.messages.findLastIndex(m => m.role !== 'system');
  const lastSafe = req.messages.findLastIndex((m, i) => i < lastTurn && (m.role === 'user' || m.role === 'assistant'));
  const breakpoints = new Set(/openrouter\.ai/.test(profile.baseUrl)
    ? [...new Set(req.messages.flatMap((m, i) => m.cache ? [i > lastSafe ? lastSafe : i] : []))]
      .filter(i => i >= 0 && req.messages[i].role !== 'tool').slice(-4) : []);
  const messages = req.messages.map((m, i) => {
    const content = m.blocks ?? m.content ?? '';
    const out: Record<string, unknown> = { role: m.role, content: breakpoints.has(i) ? withCacheControl(content) : content };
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
    model: req.model || profile.model,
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
  if (body.stream && /api\.openai\.com|openrouter\.ai|api\.deepseek\.com/.test(profile.baseUrl)) body.stream_options = { include_usage: true };
  const result = { ...body, ...(profile.extraBody ?? {}) };
  for (const key of profile.excludeBody ?? []) delete result[key];
  return result;
}

export async function* streamOpenAI(profile: ConnectionProfile, key: string | null, req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const url = profile.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(profile.extraHeaders ?? {}) };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (/openrouter\.ai/.test(url)) {
    headers['HTTP-Referer'] = 'https://github.com/mytavern';
    headers['X-Title'] = 'myTavern';
  }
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
    if (j.usage) yield { type: 'usage', input: j.usage.prompt_tokens, output: j.usage.completion_tokens, cached: j.usage.prompt_tokens_details?.cached_tokens };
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
    if (j.usage) yield { type: 'usage', input: j.usage.prompt_tokens, output: j.usage.completion_tokens, cached: j.usage.prompt_tokens_details?.cached_tokens ?? j.usage.prompt_cache_hit_tokens };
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
