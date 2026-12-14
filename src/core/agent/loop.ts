/**
 * Agent loop: stream a completion, execute tool calls, feed results back, repeat.
 *
 * Works with native tool calling or a plain-text protocol (`<tool_call>{…}</tool_call>`)
 * for endpoints/proxies that don't support tools. The narrative the user sees is the
 * concatenation of the text parts of every step; tool traffic is kept in the trace.
 */
import type { LLMMessage, LLMRequest, LLMStreamEvent, LLMToolCall } from '../llm/types';
import type { AgentStep, AgentToolCall } from '../st/types';
import { toolGuide, toLLMTools, toolResultBlocks, toolResultOf, type AgentTool, type ToolHost } from './tools';
import { countMessagesTokens, countTokens } from '../tokens';
import type { ReplyStep } from '../generation-job';

/**
 * `meta.source` tags the request in the usage ledger (chat, quiet, impersonate, script …). `meta.step` is
 * what runAgent tells of the step it asks for; `meta.reply` is a chat reply's step, as the session tells it
 * (a job of the server: core/generation-job.ts).
 */
export type StreamFn = (req: LLMRequest, signal?: AbortSignal, meta?: { source?: string; step?: StepInfo; reply?: ReplyStep; connection?: string }) => AsyncIterable<LLMStreamEvent>;

/** The step a request of runAgent is for. */
export interface StepInfo {
  index: number;
  toolMode: 'native' | 'text' | 'off';
  /** the tools offered */
  tools: string[];
  /** usage of the run's steps before this one */
  usage: AgentRunResult['usage'];
}

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'step'; index: number }
  /** a tool call still being generated: its name and the arguments so far (parsed leniently), sent as they stream */
  | { type: 'tool_delta'; index: number; id?: string; name: string; args: unknown }
  | { type: 'tool_start'; call: AgentToolCall }
  | { type: 'tool_end'; call: AgentToolCall }
  /** a running call said what it is doing (ToolHost.status): its `activity` */
  | { type: 'tool_status'; call: AgentToolCall }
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
  /** model requests per run, the final answer included; 0 = no limit */
  maxSteps?: number;
  contextLimit?: number;
  signal?: AbortSignal;
  onEvent?: (e: AgentEvent) => void;
  prepareStep?: (index: number) => Promise<{ messages: LLMMessage[]; tools: AgentTool[]; request: Omit<LLMRequest, 'messages' | 'tools'> }>;
  onStep?: (step: AgentStep, index: number) => Promise<void>;
  /** a step that calls tools, once its text is complete and before the tools run (ST finalizeIntermediaryMessage) */
  beforeTools?: (step: AgentStep, index: number) => Promise<void>;
  onTool?: (call: AgentToolCall) => Promise<void>;
  /**
   * Re-enter the run at a step whose request was sent before (by a page that has gone): its answer comes
   * from `events` (as the server received it) and no request is sent for it; the steps after it run as
   * usual. The step offered `tools`; `usage` is that of the steps before it.
   */
  resume?: { step: number; events: (signal: AbortSignal) => AsyncIterable<LLMStreamEvent>; tools: AgentTool[]; usage?: AgentRunResult['usage'] };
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

const MAX_EMPTY_RETRIES = 2;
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
  /** the `<tool_call>` block held back so far, without its tag */
  get heldCall(): string | undefined {
    return this.hidden ? this.buffer.slice('<tool_call>'.length).split('</tool_call>')[0].replace(/^\s*```(?:json)?|```\s*$/g, '') : undefined;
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

/**
 * JSON cut off mid-stream, read as far as it goes: an open string is closed where it stops, open
 * objects and arrays are closed, and a dangling key or literal is dropped back to the last comma.
 */
export function parsePartialJSON(raw: string): unknown {
  const s = raw.trim();
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch { /* complete it below */ }
  // places a prefix may be cut: before a comma, or just after an opening bracket
  const cuts: number[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === ',') cuts.push(i);
    else if (ch === '{' || ch === '[') cuts.push(i + 1);
  }
  const close = (prefix: string): unknown => {
    const stack: string[] = [];
    let str = false;
    let esc = false;
    for (const ch of prefix) {
      if (str) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') str = false;
      } else if (ch === '"') str = true;
      else if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if (ch === '}' || ch === ']') stack.pop();
    }
    let p = prefix;
    // a string cut inside an escape: drop the unfinished escape
    if (str) p = p.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, '') + '"';
    p = p.replace(/[\s,]+$/, '');
    try {
      return JSON.parse(p + stack.reverse().join(''));
    } catch {
      return undefined;
    }
  };
  for (const prefix of [s, ...cuts.reverse().slice(0, 8).map(i => s.slice(0, i))]) {
    const v = close(prefix);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** `sourceId` of the text protocol's instructions, the first message of a text-mode request. */
export const TOOL_GUIDE_ID = 'tool-guide';

/** One step's request: the text protocol writes tool traffic into the messages, native tools ride along. */
export function stepRequest(base: Omit<LLMRequest, 'messages' | 'tools'>, messages: LLMMessage[], available: AgentTool[], toolMode: AgentRunOptions['toolMode'], isLast = false): LLMRequest {
  const req: LLMRequest = { ...base, messages };
  if (toolMode === 'text') {
    req.messages = messages.map(m => {
      if (m.role === 'tool') {
        const content = `<tool_result id=${JSON.stringify(m.tool_call_id)}>\n${m.content}\n</tool_result>`;
        const images = m.blocks?.filter(b => b.type === 'image_url');
        return { role: 'user' as const, content, cache: m.cache, cacheShort: m.cacheShort, ...(images?.length ? { blocks: [{ type: 'text', text: content }, ...images] } : {}) };
      }
      if (m.tool_calls?.length) return { role: 'assistant' as const, content: [m.content, ...m.tool_calls.map(c => `<tool_call>{"name":${JSON.stringify(c.name)},"arguments":${c.arguments}}</tool_call>`)].filter(Boolean).join('\n'), cache: m.cache, cacheShort: m.cacheShort };
      return m;
    });
    if (available.length) req.messages = [{ role: 'system', content: toolGuide(available), sourceId: TOOL_GUIDE_ID }, ...req.messages];
  }
  if (toolMode === 'native' && available.length) {
    req.tools = toLLMTools(available);
    req.tool_choice = isLast ? 'none' : req.tool_choice ?? 'auto';
  }
  return req;
}

function isReadOnly(tool: AgentTool, args: unknown): boolean {
  try {
    return typeof tool.readOnly === 'function' ? !!tool.readOnly(args) : tool.readOnly === true;
  } catch {
    return false;
  }
}

/** Run one call, filling in its record (result, status, error); never throws. */
async function executeTool(tool: AgentTool | undefined, rec: AgentToolCall, opts: AgentRunOptions): Promise<void> {
  try {
    if (!tool) throw new Error(`unknown tool "${rec.name}"`);
    if (tool.formatMessage) await tool.formatMessage(rec.args);
    if (opts.signal?.aborted) { rec.status = 'cancelled'; throw new Error('Cancelled before execution'); }
    const status = (text: string) => { rec.activity = String(text ?? '') || undefined; opts.onEvent?.({ type: 'tool_status', call: rec }); };
    const value = await tool.run(rec.args, { ...opts.host, signal: opts.signal, status });
    const { text: resultText, images } = toolResultOf(value);
    rec.result = resultText;
    if (images.length) rec.images = images;
    rec.status = 'completed';
  } catch (err) {
    if (rec.status !== 'cancelled') rec.status = 'failed';
    rec.error = err instanceof Error ? err.message : String(err);
    rec.result = `Error: ${rec.error}`;
  }
  delete rec.activity;
  // what the app noted while it ran (a write the user applied only in part)
  if (rec.notes?.length) rec.result = `${rec.result ?? ''}\n\n${rec.notes.join('\n')}`;
}

export async function runAgent(opts: AgentRunOptions): Promise<AgentRunResult> {
  // 0 (or less): no limit, the run ends when the model stops calling tools or is stopped
  const maxSteps = (opts.maxSteps ?? 6) > 0 ? opts.maxSteps ?? 6 : Infinity;
  let toolMode = opts.toolMode;
  let messages = [...opts.messages];
  const steps: AgentStep[] = [];
  const usage: AgentRunResult['usage'] = { ...opts.resume?.usage };
  let finishReason: string | undefined;
  const emit = opts.onEvent ?? (() => {});
  let available = opts.tools;
  let retryPrepared: Awaited<ReturnType<NonNullable<AgentRunOptions['prepareStep']>>> | undefined;
  let emptyRetries = 0;
  let resuming = opts.resume;
  // a run re-entered after its first step: every step before it called tools (the loop goes on only then)
  const earlierTools = (opts.resume?.step ?? 0) > 0;

  for (let stepIndex = resuming?.step ?? 0; stepIndex < maxSteps; stepIndex++) {
    if (opts.signal?.aborted) break;
    const prepared = resuming ? undefined : retryPrepared ?? await opts.prepareStep?.(stepIndex);
    retryPrepared = undefined;
    if (prepared) { messages = prepared.messages; available = prepared.tools; }
    if (resuming) available = resuming.tools;
    if (opts.signal?.aborted) break;
    const toolsByName = new Map(available.map(t => [t.name, t]));
    emit({ type: 'step', index: stepIndex });
    const isLast = stepIndex === maxSteps - 1;
    const req = stepRequest(prepared?.request ?? opts.request, messages, available, toolMode, isLast);
    const tokenizerModel = req.model === opts.request.model ? opts.tokenizerModel ?? req.model : req.model;
    if (!resuming && opts.contextLimit && countMessagesTokens(req.messages, tokenizerModel) + (req.tools?.length ? countTokens(JSON.stringify(req.tools), tokenizerModel) : 0) + (req.max_tokens ?? 0) > opts.contextLimit) {
      throw new Error('Encoded prompt and tools exceed the context budget');
    }
    const replayed = resuming;
    resuming = undefined;

    let text = '';
    let reasoning = '';
    let signature = '';
    let reasoningTokens = 0;
    const images: string[] = [];
    const pending = new Map<number, { id?: string; name?: string; args: string }>();
    const gate = new TextGate(s => emit({ type: 'text', delta: s }));
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onAbort);
    if (opts.signal?.aborted) controller.abort();

    try {
      const events = replayed
        ? replayed.events(controller.signal)
        : opts.stream(req, controller.signal, { step: { index: stepIndex, toolMode, tools: available.map(t => t.name), usage: { ...usage } } });
      for await (const ev of events) {
        if (opts.signal?.aborted) break;
        if (ev.type === 'text') {
          text += ev.delta;
          if (toolMode === 'text') {
            gate.push(ev.delta);
            const held = gate.heldCall;
            const call = held === undefined ? undefined : parsePartialJSON(held) as { name?: unknown; arguments?: unknown; args?: unknown } | undefined;
            if (call && typeof call.name === 'string' && call.name) emit({ type: 'tool_delta', index: 0, name: call.name, args: call.arguments ?? call.args ?? {} });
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
        } else if (ev.type === 'image') {
          images.push(ev.url);
        } else if (ev.type === 'tool_call') {
          const p = pending.get(ev.index) ?? { args: '' };
          if (ev.id) p.id = ev.id;
          if (ev.name) p.name = (p.name ?? '') + ev.name;
          if (ev.argsDelta) p.args += ev.argsDelta;
          pending.set(ev.index, p);
          if (p.name) emit({ type: 'tool_delta', index: ev.index, id: p.id, name: p.name, args: parsePartialJSON(p.args) ?? {} });
        } else if (ev.type === 'usage') {
          usage.input = (usage.input ?? 0) + (ev.input ?? 0);
          usage.output = (usage.output ?? 0) + (ev.output ?? 0);
          usage.cached = (usage.cached ?? 0) + (ev.cached ?? 0);
          if (ev.cacheWrite) usage.cacheWrite = (usage.cacheWrite ?? 0) + ev.cacheWrite;
          if (ev.reasoning) reasoningTokens += ev.reasoning;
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
        !replayed &&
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
      const partial = { text, reasoning: reasoning || undefined, signature: signature || undefined, reasoningTokens: reasoningTokens || undefined, ...(images.length ? { images } : {}) };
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

    const step: AgentStep = { text: text || undefined, reasoning: reasoning || undefined, signature: signature || undefined, reasoningTokens: reasoningTokens || undefined, ...(images.length ? { images } : {}) };
    if (!calls.length && !text.trim() && !images.length && (earlierTools || steps.some(s => s.toolCalls?.length)) && emptyRetries < MAX_EMPTY_RETRIES) {
      // some models (Gemini) end the turn with an empty answer right after tool results: ask again
      emptyRetries++;
      retryPrepared = prepared;
      stepIndex--;
      continue;
    }
    emptyRetries = 0; // the limit is for empty answers in a row: a long run meets several apart
    if (!calls.length) {
      steps.push(step);
      await opts.onStep?.(step, stepIndex);
      break;
    }
    await opts.beforeTools?.(step, stepIndex);

    // execute tools: in the order written, a run of read-only calls at the same time
    const records: AgentToolCall[] = [];
    const queued = calls.map(call => {
      const tool = toolsByName.get(call.name);
      const rec: AgentToolCall = { id: call.id, name: call.name, args: safeParseArgs(call.arguments), stealth: tool?.stealth, status: 'running' };
      return { tool, rec, readOnly: !!tool && isReadOnly(tool, rec.args) };
    });
    for (let i = 0; i < queued.length;) {
      let j = i + 1;
      if (queued[i].readOnly) while (j < queued.length && queued[j].readOnly) j++;
      const batch = queued.slice(i, j);
      i = j;
      const started: Array<{ tool?: AgentTool; rec: AgentToolCall }> = [];
      for (const { tool, rec } of batch) {
        if (opts.signal?.aborted || isLast) {
          rec.status = 'cancelled'; rec.error = isLast ? 'Tool step limit reached' : 'Cancelled before execution'; rec.result = `Error: ${rec.error}`;
          continue;
        }
        emit({ type: 'tool_start', call: rec });
        await opts.onTool?.(rec);
        started.push({ tool, rec });
      }
      const running = started.map(({ tool, rec }) => executeTool(tool, rec, opts));
      // results come back in the order the calls were written, whichever finishes first
      for (let k = 0; k < started.length; k++) {
        await running[k];
        const rec = started[k].rec;
        emit({ type: 'tool_end', call: rec });
        await opts.onTool?.(rec);
      }
      records.push(...batch.map(b => b.rec));
    }
    step.toolCalls = records;
    steps.push(step);
    await opts.onStep?.(step, stepIndex);
    if (opts.signal?.aborted || records.some(r => r.stealth)) break;

    // the next step extends a copy: the request just sent keeps what it sent (its record, a cache renewal)
    messages = [...messages];
    if (toolMode === 'native') {
      messages.push({ role: 'assistant', content: text, tool_calls: calls, ...(reasoning ? { reasoning } : {}), ...(signature ? { reasoningSignature: signature, reasoningTokens: reasoningTokens || undefined } : {}) });
      for (const r of records) {
        const blocks = toolResultBlocks(r.result ?? '', r.images);
        messages.push({ role: 'tool', content: r.result ?? '', tool_call_id: r.id, name: r.name, ...(blocks ? { blocks } : {}) });
      }
    } else {
      const callText = calls.map(c => `<tool_call>{"name": ${JSON.stringify(c.name)}, "arguments": ${c.arguments}}</tool_call>`).join('\n');
      messages.push({ role: 'assistant', content: [text, callText].filter(Boolean).join('\n') });
      const content = records.map(r => `<tool_result name="${r.name}">\n${r.result}\n</tool_result>`).join('\n') + '\nContinue your reply.';
      const blocks = toolResultBlocks(content, records.flatMap(r => r.images ?? []));
      messages.push({ role: 'user', content, ...(blocks ? { blocks } : {}) });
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
