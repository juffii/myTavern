/** Anthropic Messages API streaming adapter with prompt-cache breakpoints. */
import type { ConnectionProfile, LLMMessage, LLMRequest, LLMStreamEvent } from '../../core/llm/types';
import { errorText, readSSE } from './sse';
import { nativeCacheBreakpoints, recognizeCacheRule } from '../../core/context/cache-rules';

type Block = Record<string, unknown>;

export async function listAnthropicModels(profile: ConnectionProfile, key: string | null, signal?: AbortSignal): Promise<string[]> {
  const base = profile.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
  const timeout = AbortSignal.timeout(30000);
  const headers = { 'anthropic-version': '2023-06-01', ...(profile.extraHeaders ?? {}), ...(key ? { 'x-api-key': key } : {}) };
  const models: string[] = [];
  let after = '';
  do {
    const response = await fetch(`${base}/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, {
      headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error(`${response.status} ${await errorText(response)}`);
    const data: any = await response.json();
    if (!Array.isArray(data.data)) throw new Error('Invalid model list response');
    models.push(...data.data.map((m: any) => m.id).filter((id: unknown) => typeof id === 'string' && !!id));
    const next = data.has_more && typeof data.last_id === 'string' ? data.last_id : '';
    if (next === after) break;
    after = next;
  } while (after);
  return [...new Set(models)].sort();
}
interface AMsg {
  role: 'user' | 'assistant';
  content: Block[];
}

function contentBlocks(m: LLMMessage): Block[] {
  // Anthropic rejects whitespace-only text, e.g. a greeting whose placeholder a prompt regex removed
  if (!m.blocks) return m.content?.trim() ? [{ type: 'text', text: m.content }] : [];
  // Claude takes no video or audio (ST sends it neither)
  return m.blocks.filter(b => b.type !== 'video_url' && b.type !== 'audio_url').map(b => {
    if (b.type !== 'image_url') {
      const { cache_control: _cache, prompt_cache_breakpoint: _breakpoint, ...part } = b;
      return part;
    }
    const url = String(b.image_url?.url ?? '');
    const data = /^data:([^;]+);base64,(.+)$/s.exec(url);
    return { type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url } };
  });
}

export function buildAnthropicBody(profile: ConnectionProfile, req: LLMRequest): Record<string, unknown> {
  // one lifetime for every breakpoint (Anthropic wants longer ones before shorter ones)
  const model = typeof profile.extraBody?.model === 'string' ? profile.extraBody.model : req.model || profile.model;
  const { rule } = recognizeCacheRule(profile, model);
  const cacheControl = req.cache_retention === 'long' && rule.long === 'anthropic' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
  const system: Block[] = [];
  let i = 0;
  const selected = new Set(nativeCacheBreakpoints(rule, req.messages));
  const msgs = req.messages.map((m, index) => ({ ...m, cache: selected.has(index) }));
  // without the system prompt (ST use_sysprompt off) every system message goes as a user message
  for (; req.use_sysprompt !== false && i < msgs.length && msgs[i].role === 'system'; i++) {
    system.push({ type: 'text', text: msgs[i].content, ...(msgs[i].cache && rule.mode === 'explicit' ? { cache_control: { ...cacheControl } } : {}) });
  }
  const out: AMsg[] = [];
  // consecutive messages of a role merge into one; a breakpoint stays on its own message's last
  // block, not the merged end (the input would otherwise take everything after it along)
  const flagged = new Set<Block>();
  const push = (role: 'user' | 'assistant', blocks: Block[], cache?: boolean) => {
    if (!blocks.length) return;
    if (cache) flagged.add(blocks[blocks.length - 1]);
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (; i < msgs.length; i++) {
    const m: LLMMessage = msgs[i];
    if (m.role === 'tool') {
      // a result with pictures is a list of text and image blocks (Anthropic rejects empty text blocks)
      const parts = m.blocks?.some(b => b.type === 'image_url') ? contentBlocks(m).filter(b => b.type !== 'text' || String(b.text ?? '').trim()) : null;
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: parts?.length ? parts : m.content || '(empty)' }], m.cache);
    } else if (m.role === 'assistant') {
      const blocks: Block[] = [];
      // JSON is another API's: OpenRouter's reasoning_details (openai.ts), Gemini's thought signatures (gemini.ts)
      if (m.reasoning && m.reasoningSignature && !/^[[{]/.test(m.reasoningSignature)) blocks.push({ type: 'thinking', thinking: m.reasoning, signature: m.reasoningSignature });
      blocks.push(...contentBlocks(m));
      for (const c of m.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = JSON.parse(c.arguments || '{}');
        } catch { /* keep {} */ }
        blocks.push({ type: 'tool_use', id: c.id, name: c.name, input });
      }
      push('assistant', blocks, m.cache);
    } else {
      push('user', contentBlocks(m), m.cache);
    }
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '[Start]' }] });
  // a trailing assistant message is a prefill; Anthropic rejects trailing whitespace there
  const lastMsg = out[out.length - 1];
  if (lastMsg.role === 'assistant') {
    const lb = lastMsg.content[lastMsg.content.length - 1];
    if (lb.type === 'text') lb.text = String(lb.text).trimEnd();
  }
  // up to 4 cache breakpoints: system + the last flagged messages
  const systemMarked = system.filter(b => b.cache_control);
  for (const b of systemMarked.slice(0, Math.max(0, systemMarked.length - rule.maxBreakpoints))) delete b.cache_control;
  const budget = rule.maxBreakpoints - system.filter(b => b.cache_control).length;
  const marked = out.flatMap(m => m.content.filter(b => flagged.has(b)));
  for (const b of budget > 0 ? marked.slice(-budget) : []) b.cache_control = { ...cacheControl };
  const body: Record<string, unknown> = {
    model,
    max_tokens: req.max_tokens || 4096,
    messages: out.map(m => ({ role: m.role, content: m.content })),
    stream: true,
  };
  if (system.length) body.system = system;
  if (req.temperature !== undefined) body.temperature = Math.min(req.temperature, 1);
  if (req.top_p !== undefined && req.temperature === undefined) body.top_p = req.top_p;
  if (req.top_k) body.top_k = req.top_k;
  if (req.stop?.length) body.stop_sequences = req.stop;
  // https://platform.claude.com/docs/en/build-with-claude/structured-outputs
  const format = req.response_format as { type?: string; json_schema?: any } | undefined;
  const schema: any = format?.json_schema ?? req.json_schema;
  if (schema) body.output_config = { format: { type: 'json_schema', schema: schema.schema ?? schema } };
  else if (format && format.type !== 'text') throw new Error(`Unsupported Anthropic response format: ${format.type}`);
  const budgets: Record<string, number> = { low: 2048, medium: 8192, high: 24000 };
  if (req.reasoning_effort && budgets[req.reasoning_effort]) {
    body.thinking = { type: 'enabled', budget_tokens: budgets[req.reasoning_effort] };
    body.temperature = 1;
    delete body.top_p;
    delete body.top_k;
    body.max_tokens = Math.max(Number(body.max_tokens), budgets[req.reasoning_effort] + 1024);
  }
  if (req.tools?.length) {
    body.tools = req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (req.tool_choice === 'none') body.tool_choice = { type: 'none' };
    else if (req.tool_choice === 'required') body.tool_choice = { type: 'any' };
  }
  // ST enable_web_search: Anthropic's own search tool, on the models that have it (Claude 3.5 and later)
  if (req.web_search && !/^claude-(?:instant|[12](?:[.-]|$)|3-(?:opus|sonnet|haiku))/.test(model)) {
    body.tools = [{ type: 'web_search_20250305', name: 'web_search' }, ...((body.tools as unknown[]) ?? [])];
  }
  const result = { ...body, ...(profile.extraBody ?? {}) };
  for (const key of profile.excludeBody ?? []) delete result[key];
  return result;
}

export async function* streamAnthropic(profile: ConnectionProfile, key: string | null, req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const base = profile.baseUrl.replace(/\/+$/, '') || 'https://api.anthropic.com';
  const url = /\/v1$/.test(base) ? `${base}/messages` : `${base}/v1/messages`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    ...(profile.extraHeaders ?? {}),
  };
  if (key) headers['x-api-key'] = key;
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(buildAnthropicBody(profile, req)), signal });
  } catch (err) {
    if (signal.aborted) return;
    yield { type: 'error', message: `request failed: ${(err as Error).message}` };
    return;
  }
  if (!res.ok || !res.body) {
    yield { type: 'error', message: `${res.status} ${await errorText(res)}`, status: res.status };
    return;
  }
  let finish: string | undefined;
  // blocks that are this app's tool calls; the API's own tools (web search: server_tool_use) stream input too
  const toolBlocks = new Set<number>();
  for await (const ev of readSSE(res.body, signal)) {
    let j: any;
    try {
      j = JSON.parse(ev.data);
    } catch {
      continue;
    }
    switch (j.type) {
      case 'message_start': {
        const u = j.message?.usage ?? {};
        const long = u.cache_creation?.ephemeral_1h_input_tokens;
        yield { type: 'usage', input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cached: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens, ...(long ? { cacheWriteLong: long } : {}), model: j.message?.model };
        break;
      }
      case 'content_block_start':
        if (j.content_block?.type === 'tool_use') {
          toolBlocks.add(j.index);
          yield { type: 'tool_call', index: j.index, id: j.content_block.id, name: j.content_block.name };
        }
        break;
      case 'content_block_delta': {
        const d = j.delta ?? {};
        if (d.type === 'text_delta') yield { type: 'text', delta: d.text };
        else if (d.type === 'thinking_delta') yield { type: 'reasoning', delta: d.thinking };
        else if (d.type === 'signature_delta') yield { type: 'signature', delta: d.signature };
        else if (d.type === 'input_json_delta' && toolBlocks.has(j.index)) yield { type: 'tool_call', index: j.index, argsDelta: d.partial_json };
        break;
      }
      case 'message_delta':
        if (j.delta?.stop_reason) finish = j.delta.stop_reason;
        if (j.usage?.output_tokens) yield { type: 'usage', output: j.usage.output_tokens };
        break;
      case 'error':
        yield { type: 'error', message: j.error?.message ?? 'stream error' };
        return;
    }
  }
  yield { type: 'done', finishReason: finish };
}
