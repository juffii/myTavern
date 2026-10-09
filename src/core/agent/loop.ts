/**
 * Agent loop: stream a completion, execute tool calls, feed results back, repeat.
 *
 * Works with native tool calling or a plain-text protocol (`<tool_call>{…}</tool_call>`)
 * for endpoints/proxies that don't support tools. The narrative the user sees is the
 * concatenation of the text parts of every step; tool traffic is kept in the trace.
 */
import type { LLMMessage, LLMRequest, LLMStreamEvent, LLMToolCall } from '../llm/types';
import type { AgentStep, AgentToolCall } from '../st/types';
import { toolGuide, toLLMTools, type AgentTool, type ToolHost } from './tools';
import { countMessagesTokens, countTokens } from '../tokens';

/** `meta.source` tags the request in the usage ledger (chat, quiet, impersonate, script …). */
export type StreamFn = (req: LLMRequest, signal?: AbortSignal, meta?: { source?: string }) => AsyncIterable<LLMStreamEvent>;

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'step'; index: number }
  | { type: 'tool_start'; call: AgentToolCall }
  | { type: 'tool_end'; call: AgentToolCall }
  | { type: 'usage'; input?: number; output?: number; cached?: number; cacheWrite?: number };

export interface AgentRunOptions {
  tokenizerModel?: string;
  messages: LLMMessage[];
  tools: AgentTool[];
  toolMode: 'native' | 'text' | 'off';
  /** text protocol instructions, added to the prompt if native tools are rejected */
  textGuide?: string;
  host: ToolHost;
  stream: StreamFn;
  request: Omit<LLMRequest, 'messages' | 'tools'>;
  maxSteps?: number;
  contextLimit?: number;
  signal?: AbortSignal;
  onEvent?: (e: AgentEvent) => void;
  prepareStep?: (index: number) => Promise<{ messages: LLMMessage[]; tools: AgentTool[]; request: Omit<LLMRequest, 'messages' | 'tools'> }>;
  onStep?: (step: AgentStep, index: number) => Promise<void>;
  onTool?: (call: AgentToolCall) => Promise<void>;
}

export interface AgentRunResult {
  text: string;
  reasoning: string;
  steps: AgentStep[];
  usage: { input?: number; output?: number; cached?: number; cacheWrite?: number };
  finishReason?: string;
  /** toolMode actually used (may fall back from native to text) */
  toolMode: 'native' | 'text' | 'off';
}

export class LLMError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

const TOOL_CALL_RE = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;

function parseTextToolCalls(text: string): { calls: LLMToolCall[]; clean: string } {
  const calls: LLMToolCall[] = [];
  const clean = text.replace(TOOL_CALL_RE, (_m, body: string) => {
    try {
      const parsed = JSON.parse(body.replace(/^```(?:json)?\s*|\s*```$/g, ''));
      if (parsed && typeof parsed.name === 'string') {
        calls.push({ id: `call_${Math.random().toString(36).slice(2, 10)}`, name: parsed.name, arguments: JSON.stringify(parsed.arguments ?? parsed.args ?? {}) });
      }
    } catch { /* malformed block: drop it */ }
    return '';
  });
  return { calls, clean: clean.trim() };
}

/** Holds back streamed text that might be the start of a `<tool_call>` block (text protocol). */
class TextGate {
  private buffer = '';
  private hidden = false;
  constructor(private emit: (s: string) => void) {}
  push(delta: string) {
    if (this.hidden) {
      this.buffer += delta;
      return;
    }
    this.buffer += delta;
    const idx = this.buffer.indexOf('<tool_call>');
    if (idx !== -1) {
      if (idx > 0) this.emit(this.buffer.slice(0, idx));
      this.buffer = this.buffer.slice(idx);
      this.hidden = true;
      return;
    }
    // keep a tail that could be a partial "<tool_call>"
    const keep = Math.min(this.buffer.length, 10);
    let safe = this.buffer.length;
    for (let k = keep; k > 0; k--) {
      if ('<tool_call>'.startsWith(this.buffer.slice(-k))) {
        safe = this.buffer.length - k;
        break;
      }
    }
    if (safe > 0) {
      this.emit(this.buffer.slice(0, safe));
      this.buffer = this.buffer.slice(safe);
    }
  }
  flush() {
    if (!this.hidden && this.buffer) this.emit(this.buffer);
    this.buffer = '';
  }
  get sawToolCall() {
    return this.hidden;
  }
  get closed() {
    return this.hidden && this.buffer.includes('</tool_call>');
  }
}

function safeParseArgs(raw: string): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    try {
      return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'));
    } catch {
      return { _raw: raw };
    }
  }
}

/** One step's request: the text protocol writes tool traffic into the messages, native tools ride along. */
export function stepRequest(base: Omit<LLMRequest, 'messages' | 'tools'>, messages: LLMMessage[], available: AgentTool[], toolMode: AgentRunOptions['toolMode'], isLast = false): LLMRequest {
  const req: LLMRequest = { ...base, messages };
  if (toolMode === 'text') {
    req.messages = messages.map(m => {
      if (m.role === 'tool') return { role: 'user' as const, content: `<tool_result id=${JSON.stringify(m.tool_call_id)}>\n${m.content}\n</tool_result>`, cache: m.cache };
      if (m.tool_calls?.length) return { role: 'assistant' as const, content: [m.content, ...m.tool_calls.map(c => `<tool_call>{"name":${JSON.stringify(c.name)},"arguments":${c.arguments}}</tool_call>`)].filter(Boolean).join('\n'), cache: m.cache };
      return m;
    });
    if (available.length) req.messages = [{ role: 'system', content: toolGuide(available) }, ...req.messages];
  }
  if (toolMode === 'native' && available.length) {
    req.tools = toLLMTools(available);
    req.tool_choice = isLast ? 'none' : req.tool_choice ?? 'auto';
  }
  return req;
}

export async function runAgent(opts: AgentRunOptions): Promise<AgentRunResult> {
  const maxSteps = opts.maxSteps ?? 6;
  let toolMode = opts.toolMode;
  let messages = [...opts.messages];
  const steps: AgentStep[] = [];
  const usage: AgentRunResult['usage'] = {};
  let finishReason: string | undefined;
  const emit = opts.onEvent ?? (() => {});
  let available = opts.tools;
  let retryPrepared: Awaited<ReturnType<NonNullable<AgentRunOptions['prepareStep']>>> | undefined;

  for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
    if (opts.signal?.aborted) break;
    const prepared = retryPrepared ?? await opts.prepareStep?.(stepIndex);
    retryPrepared = undefined;
    if (prepared) { messages = prepared.messages; available = prepared.tools; }
    if (opts.signal?.aborted) break;
    const toolsByName = new Map(available.map(t => [t.name, t]));
    emit({ type: 'step', index: stepIndex });
    const isLast = stepIndex === maxSteps - 1;
    const req = stepRequest(prepared?.request ?? opts.request, messages, available, toolMode, isLast);
    const tokenizerModel = req.model === opts.request.model ? opts.tokenizerModel ?? req.model : req.model;
    if (opts.contextLimit && countMessagesTokens(req.messages, tokenizerModel) + (req.tools?.length ? countTokens(JSON.stringify(req.tools), tokenizerModel) : 0) + (req.max_tokens ?? 0) > opts.contextLimit) {
      throw new Error('Encoded prompt and tools exceed the context budget');
    }

    let text = '';
    let reasoning = '';
    let signature = '';
    const pending = new Map<number, { id?: string; name?: string; args: string }>();
    const gate = new TextGate(s => emit({ type: 'text', delta: s }));
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onAbort);
    if (opts.signal?.aborted) controller.abort();

    try {
      for await (const ev of opts.stream(req, controller.signal)) {
        if (opts.signal?.aborted) break;
        if (ev.type === 'text') {
          text += ev.delta;
          if (toolMode === 'text') {
            gate.push(ev.delta);
            if (gate.closed) {
              controller.abort();
              break;
            }
          } else emit({ type: 'text', delta: ev.delta });
        } else if (ev.type === 'reasoning') {
          reasoning += ev.delta;
          emit({ type: 'reasoning', delta: ev.delta });
        } else if (ev.type === 'signature') {
          signature += ev.delta;
        } else if (ev.type === 'tool_call') {
          const p = pending.get(ev.index) ?? { args: '' };
          if (ev.id) p.id = ev.id;
          if (ev.name) p.name = (p.name ?? '') + ev.name;
          if (ev.argsDelta) p.args += ev.argsDelta;
          pending.set(ev.index, p);
        } else if (ev.type === 'usage') {
          usage.input = (usage.input ?? 0) + (ev.input ?? 0);
          usage.output = (usage.output ?? 0) + (ev.output ?? 0);
          usage.cached = (usage.cached ?? 0) + (ev.cached ?? 0);
          if (ev.cacheWrite) usage.cacheWrite = (usage.cacheWrite ?? 0) + ev.cacheWrite;
          emit({ type: 'usage', input: ev.input, output: ev.output, cached: ev.cached, cacheWrite: ev.cacheWrite });
        } else if (ev.type === 'done') {
          finishReason = ev.finishReason;
        } else if (ev.type === 'error') {
          throw new LLMError(ev.message, ev.status);
        }
      }
    } catch (err) {
      if (controller.signal.aborted && !opts.signal?.aborted && toolMode === 'text') {
        // we aborted on purpose after a complete <tool_call>
      } else if (
        toolMode === 'native' &&
        stepIndex === 0 &&
        !text &&
        err instanceof LLMError &&
        (err.status === 400 || err.status === 422) && /tool|function/i.test(err.message) && /unsupported|not supported|not allowed|unknown|unrecognized/i.test(err.message)
      ) {
        // endpoint rejected native tools: retry this step with the text protocol
        toolMode = 'text';
        retryPrepared = prepared;
        opts.signal?.removeEventListener('abort', onAbort);
        stepIndex--;
        continue;
      } else throw err;
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
    }
    if (opts.signal?.aborted) {
      const partial = { text, reasoning: reasoning || undefined, signature: signature || undefined };
      steps.push(partial);
      await opts.onStep?.(partial, stepIndex);
      break;
    }

    let calls: LLMToolCall[] = [];
    if (toolMode === 'native') {
      calls = [...pending.entries()]
        .sort((a, b) => a[0] - b[0])
        .filter(([, p]) => p.name)
        .map(([i, p]) => ({ id: p.id || `call_${stepIndex}_${i}`, name: p.name!, arguments: p.args || '{}' }));
    } else if (toolMode === 'text') {
      gate.flush();
      const parsed = parseTextToolCalls(text);
      calls = parsed.calls;
      text = parsed.clean;
    }

    const step: AgentStep = { text: text || undefined, reasoning: reasoning || undefined, signature: signature || undefined };
    if (!calls.length) {
      steps.push(step);
      await opts.onStep?.(step, stepIndex);
      break;
    }

    // execute tools
    const records: AgentToolCall[] = [];
    for (const call of calls) {
      const tool = toolsByName.get(call.name);
      const rec: AgentToolCall = { id: call.id, name: call.name, args: safeParseArgs(call.arguments), stealth: tool?.stealth, status: 'running' };
      if (opts.signal?.aborted || isLast) {
        rec.status = 'cancelled'; rec.error = isLast ? 'Tool step limit reached' : 'Cancelled before execution'; rec.result = `Error: ${rec.error}`;
        records.push(rec); continue;
      }
      emit({ type: 'tool_start', call: rec });
      await opts.onTool?.(rec);
      try {
        if (!tool) throw new Error(`unknown tool "${call.name}"`);
        if (tool.formatMessage) await tool.formatMessage(rec.args);
        if (opts.signal?.aborted) { rec.status = 'cancelled'; throw new Error('Cancelled before execution'); }
        const value = await tool.run(rec.args, { ...opts.host, signal: opts.signal });
        rec.result = typeof value === 'string' ? value : JSON.stringify(value ?? null);
        rec.status = 'completed';
      } catch (err) {
        if (rec.status !== 'cancelled') rec.status = 'failed';
        rec.error = err instanceof Error ? err.message : String(err);
        rec.result = `Error: ${rec.error}`;
      }
      emit({ type: 'tool_end', call: rec });
      await opts.onTool?.(rec);
      records.push(rec);
    }
    step.toolCalls = records;
    steps.push(step);
    await opts.onStep?.(step, stepIndex);
    if (opts.signal?.aborted || records.some(r => r.stealth)) break;

    if (toolMode === 'native') {
      messages.push({ role: 'assistant', content: text, tool_calls: calls, ...(reasoning ? { reasoning } : {}), ...(signature ? { reasoningSignature: signature } : {}) });
      for (const r of records) messages.push({ role: 'tool', content: r.result ?? '', tool_call_id: r.id, name: r.name });
    } else {
      const callText = calls.map(c => `<tool_call>{"name": ${JSON.stringify(c.name)}, "arguments": ${c.arguments}}</tool_call>`).join('\n');
      messages.push({ role: 'assistant', content: [text, callText].filter(Boolean).join('\n') });
      messages.push({
        role: 'user',
        content: records.map(r => `<tool_result name="${r.name}">\n${r.result}\n</tool_result>`).join('\n') + '\nContinue your reply.',
      });
    }
  }

  const textParts = steps.map(s => s.text?.trim()).filter(Boolean) as string[];
  return {
    text: textParts.join('\n\n'),
    reasoning: steps.map(s => s.reasoning).filter(Boolean).join('\n\n'),
    steps,
    usage,
    finishReason,
    toolMode,
  };
}
