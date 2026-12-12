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

/**
 * A reply's thinking blocks, to go back unchanged. The signature is `{ anthropic: blocks }`, for all a reply
 * has (redacted ones, and those with no text under the omitted display); or one block's signature, as older
 * messages keep it. Other JSON is another API's: OpenRouter's reasoning_details, Gemini's thought signatures.
 */
function thinkingBlocks(m: LLMMessage): Block[] {
  const signature = m.reasoningSignature;
  if (!signature) return [];
  if (!/^[[{]/.test(signature)) return [{ type: 'thinking', thinking: m.reasoning ?? '', signature }];
  try {
    const blocks = JSON.parse(signature).anthropic;
    return Array.isArray(blocks) ? blocks : [];
  } catch {
    return [];
  }
}

/**
 * What a Claude model takes, after ST's sendClaudeRequest (chat-completions.js), plus Haiku 5.5 and Mythos.
 * Unanchored, so ids a proxy prefixes (`anthropic/claude-…`) match too.
 */
function claudeTraits(model: string) {
  const claude5 = /claude-(?:fable|mythos|opus-5|sonnet-5|haiku-5)/.test(model);
  // thinking: { type: 'adaptive' } with output_config.effort; budget_tokens is a 400 on 4.7 and after
  const adaptive = claude5 || /claude-(?:opus-4-[678]|sonnet-4-6)/.test(model);
  return {
    adaptive,
    // thinks with no thinking field sent (Claude 5, Fable)
    thinksByDefault: claude5,
    thinking: adaptive || /claude-(?:3-7|opus-4|sonnet-4|haiku-4-5)/.test(model),
    // temperature / top_p / top_k are a 400
    noSampling: claude5 || /claude-opus-4-[78]/.test(model),
    // temperature and top_p not both
    limitedSampling: /claude-(?:opus-4-[156]|sonnet-4-[56]|haiku-4-5)/.test(model),
    // a trailing assistant message (prefill) is a 400
    noPrefill: adaptive,
    // output_config.effort without thinking (ST verbosity)
    effort: adaptive || /claude-opus-4-5/.test(model),
    // tool_choice any / tool is a 400
    noForcedTool: /claude-(?:fable-5-[12]|mythos-5-[12]|opus-5-5|sonnet-5-5)/.test(model),
  };
}

/** ST calculateClaudeBudgetTokens: an effort level (adaptive models), a token budget, or null = no thinking asked for. */
function claudeThinking(effort: string | undefined, maxTokens: number, stream: boolean, adaptive: boolean): string | number | null {
  if (!effort || effort === 'auto') return null;
  if (adaptive) return ({ min: 'low', low: 'low', medium: 'medium', high: 'high', max: 'max' } as Record<string, string>)[effort] ?? null;
  const share: Record<string, number> = { low: 0.1, medium: 0.25, high: 0.5, max: 0.95 };
  if (effort !== 'min' && !share[effort]) return null;
  const budget = Math.max(effort === 'min' ? 1024 : Math.floor(maxTokens * share[effort]), 1024);
  return stream ? budget : Math.min(budget, 21333);
}

/** Lets a request set thinking.block_binding (what a stale thinking block does). */
const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01';

/** Whether a request body hands back thinking blocks (or asks how stale ones are handled). */
function replaysThinking(body: Record<string, unknown>): boolean {
  return !!(body.thinking as Block | undefined)?.block_binding
    || (body.messages as AMsg[]).some(m => m.content.some(b => b.type === 'thinking' || b.type === 'redacted_thinking'));
}

/** A 400 about a replayed thinking block: an invalid signature, or block_binding a proxy did not let through. */
const refusedThinking = (text: string) => (/signature/i.test(text) && /thinking/i.test(text)) || /block_binding/i.test(text);

/** The Anthropic API itself, not a proxy that may drop beta headers. */
const isAnthropicAPI = (profile: ConnectionProfile) => !profile.baseUrl.trim() || /^https:\/\/api\.anthropic\.com(?:\/|$)/i.test(profile.baseUrl.trim());

/**
 * stripThinking: send no thinking blocks, the retry after the API refused one. A thinking block is bound to
 * everything before it; world info and notes inserted at a depth change that, so a block can go stale.
 */
export function buildAnthropicBody(profile: ConnectionProfile, req: LLMRequest, opts: { stripThinking?: boolean } = {}): Record<string, unknown> {
  const model = typeof profile.extraBody?.model === 'string' ? profile.extraBody.model : req.model || profile.model;
  const traits = claudeTraits(model);
  const maxTokens = req.max_tokens || 4096;
  const thinking = traits.thinking ? claudeThinking(req.reasoning_effort, maxTokens, req.stream !== false, traits.adaptive) : null;
  // Claude 5 and Fable think by default; ask for readable summaries instead of the empty default display
  const autoThinking = traits.thinksByDefault && thinking === null;
  const { rule } = recognizeCacheRule(profile, model);
  const long = req.cache_retention === 'long' && rule.long === 'anthropic';
  const system: Block[] = [];
  let i = 0;
  const selected = new Set(nativeCacheBreakpoints(rule, req.messages));
  const msgs = req.messages.map((m, index) => ({ ...m, cache: selected.has(index) }));
  // breakpoints whose prefix the next turn does not send (LLMMessage.cacheShort) take the short lifetime
  const short = new Set<Block>();
  // without the system prompt (ST use_sysprompt off) every system message goes as a user message
  for (; req.use_sysprompt !== false && i < msgs.length && msgs[i].role === 'system'; i++) {
    const block: Block = { type: 'text', text: msgs[i].content, ...(msgs[i].cache && rule.mode === 'explicit' ? { cache_control: { type: 'ephemeral' } } : {}) };
    if (msgs[i].cacheShort) short.add(block);
    system.push(block);
  }
  const out: AMsg[] = [];
  // consecutive messages of a role merge into one; a breakpoint stays on its own message's last
  // block, not the merged end (the input would otherwise take everything after it along)
  const flagged = new Set<Block>();
  const push = (role: 'user' | 'assistant', blocks: Block[], cache?: boolean, cacheShort?: boolean) => {
    if (!blocks.length) return;
    // thinking blocks take no cache_control
    const mark = blocks.findLast(b => b.type !== 'thinking' && b.type !== 'redacted_thinking');
    if (cache && mark) flagged.add(mark);
    if (cacheShort && mark) short.add(mark);
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (; i < msgs.length; i++) {
    const m: LLMMessage = msgs[i];
    if (m.role === 'tool') {
      // a result with pictures is a list of text and image blocks (Anthropic rejects empty text blocks)
      const parts = m.blocks?.some(b => b.type === 'image_url') ? contentBlocks(m).filter(b => b.type !== 'text' || String(b.text ?? '').trim()) : null;
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: parts?.length ? parts : m.content || '(empty)' }], m.cache, m.cacheShort);
    } else if (m.role === 'assistant') {
      const blocks: Block[] = [];
      // every reply's thinking goes back unchanged, as Anthropic asks; the API drops what the model cannot read
      if (!opts.stripThinking) blocks.push(...thinkingBlocks(m));
      blocks.push(...contentBlocks(m));
      for (const c of m.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = JSON.parse(c.arguments || '{}');
        } catch { /* keep {} */ }
        blocks.push({ type: 'tool_use', id: c.id, name: c.name, input });
      }
      push('assistant', blocks, m.cache, m.cacheShort);
    } else {
      push('user', contentBlocks(m), m.cache, m.cacheShort);
    }
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '[Start]' }] });
  // a trailing assistant message is a prefill; Anthropic rejects trailing whitespace there. Models that take
  // no prefill, and any request with thinking, get it as a user message instead (ST fixThinkingPrefill)
  const lastMsg = out[out.length - 1];
  if (lastMsg.role === 'assistant' && !lastMsg.content.some(b => b.type === 'tool_use')) {
    const lb = lastMsg.content[lastMsg.content.length - 1];
    if (lb.type === 'text') lb.text = String(lb.text).trimEnd();
    if (traits.noPrefill || thinking !== null || autoThinking) {
      lastMsg.role = 'user';
      lastMsg.content = lastMsg.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking');
      if (!lastMsg.content.length) out.pop();
    }
  }
  // up to 4 cache breakpoints: system + the last flagged messages
  const systemMarked = system.filter(b => b.cache_control);
  for (const b of systemMarked.slice(0, Math.max(0, systemMarked.length - rule.maxBreakpoints))) delete b.cache_control;
  const budget = rule.maxBreakpoints - system.filter(b => b.cache_control).length;
  const marked = out.flatMap(m => m.content.filter(b => flagged.has(b)));
  for (const b of budget > 0 ? marked.slice(-budget) : []) b.cache_control = { type: 'ephemeral' };
  // the long lifetime: one hour, except the breakpoints after the first short one (Anthropic wants
  // longer lifetimes before shorter ones)
  if (long) {
    let expiring = false;
    for (const b of [...system, ...out.flatMap(m => m.content)]) {
      if (!b.cache_control) continue;
      expiring ||= short.has(b);
      if (!expiring) b.cache_control = { type: 'ephemeral', ttl: '1h' };
    }
  }
  const body: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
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
  const outputConfig: Record<string, unknown> = {};
  if (schema) outputConfig.format = { type: 'json_schema', schema: schema.schema ?? schema };
  else if (format && format.type !== 'text') throw new Error(`Unsupported Anthropic response format: ${format.type}`);
  if (traits.noSampling) {
    delete body.temperature;
    delete body.top_p;
    delete body.top_k;
  }
  if (typeof thinking === 'string') {
    // adaptive thinking: the model decides how much, the effort level steers it
    body.thinking = { type: 'adaptive', display: 'summarized' };
    outputConfig.effort = thinking;
    delete body.top_k;
  } else if (autoThinking) {
    body.thinking = { type: 'adaptive', display: 'summarized' };
  }
  // a stale thinking block is dropped (with every one after it) instead of failing the request; only the API
  // itself, since a proxy that drops the beta header turns the field into a 400 of its own
  if (body.thinking && replaysThinking(body) && isAnthropicAPI(profile)) {
    (body.thinking as Block).block_binding = { prefix_mismatch_behavior: 'drop_block' };
  }
  if (typeof thinking === 'number') {
    if (maxTokens <= 1024) body.max_tokens = maxTokens + 1024;
    body.thinking = { type: 'enabled', budget_tokens: thinking };
    delete body.temperature;
    delete body.top_p;
    delete body.top_k;
  }
  // ST verbosity: the effort level alone, when thinking did not set one
  if (traits.effort && req.verbosity && req.verbosity !== 'auto' && !outputConfig.effort) outputConfig.effort = req.verbosity;
  if (Object.keys(outputConfig).length) body.output_config = outputConfig;
  if (req.tools?.length) {
    body.tools = req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (req.tool_choice === 'none') body.tool_choice = { type: 'none' };
    else if (req.tool_choice === 'required' && !traits.noForcedTool) body.tool_choice = { type: 'any' };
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
  const send = (body: Record<string, unknown>) => {
    const binding = !!(body.thinking as Block | undefined)?.block_binding;
    const betaKey = Object.keys(headers).find(k => k.toLowerCase() === 'anthropic-beta') ?? 'anthropic-beta';
    const betas = [...(headers[betaKey] ?? '').split(',').map(s => s.trim()).filter(Boolean), ...(binding ? [THINKING_BINDING_BETA] : [])];
    const sent = { ...headers };
    if (betas.length) sent[betaKey] = [...new Set(betas)].join(',');
    return fetch(url, { method: 'POST', headers: sent, body: JSON.stringify(body), signal });
  };
  let res: Response;
  try {
    const body = buildAnthropicBody(profile, req);
    res = await send(body);
    // a thinking block the API refused (its conversation changed, or it came through another account): the
    // documented recovery is the request again without any thinking blocks, once
    if (res.status === 400 && replaysThinking(body)) {
      const text = await errorText(res);
      if (!refusedThinking(text)) {
        yield { type: 'error', message: `400 ${text}`, status: 400 };
        return;
      }
      console.warn(`[anthropic] thinking blocks refused, sending again without them: ${text}`);
      res = await send(buildAnthropicBody(profile, req, { stripThinking: true }));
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
  let finish: string | undefined;
  // blocks that are this app's tool calls; the API's own tools (web search: server_tool_use) stream input too
  const toolBlocks = new Set<number>();
  const thinking = new Map<number, Block>();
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
        } else if (j.content_block?.type === 'thinking' || j.content_block?.type === 'redacted_thinking') thinking.set(j.index, { ...j.content_block });
        break;
      case 'content_block_delta': {
        const d = j.delta ?? {};
        const block = thinking.get(j.index);
        if (d.type === 'text_delta') yield { type: 'text', delta: d.text };
        else if (d.type === 'thinking_delta') {
          if (block) block.thinking = `${block.thinking ?? ''}${d.thinking}`;
          yield { type: 'reasoning', delta: d.thinking };
        } else if (d.type === 'signature_delta') {
          if (block) block.signature = `${block.signature ?? ''}${d.signature}`;
        } else if (d.type === 'input_json_delta' && toolBlocks.has(j.index)) yield { type: 'tool_call', index: j.index, argsDelta: d.partial_json };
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
  // the whole blocks travel as the signature, so the next tool step can hand them back; one without a signature would be refused
  const replayable = [...thinking.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b).filter(b => b.type === 'redacted_thinking' || b.signature);
  if (replayable.length) yield { type: 'signature', delta: JSON.stringify({ anthropic: replayable }) };
  yield { type: 'done', finishReason: finish };
}
