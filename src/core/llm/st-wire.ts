/**
 * The ST chat-completions wire form of an LLMRequest.
 *
 * SillyTavern extensions rewrite generation requests by patching `window.fetch` and matching
 * `/api/backends/<source>/generate`: they read `body.messages`, `body.tools` and the sampler fields,
 * and replace them with whatever the model should really receive. myTavern's own transport used to
 * be invisible to them (`/api/llm/stream` with a provider-neutral body). The page now sends this wire
 * form and the server rebuilds the request from it, so every ST extension of that class works here
 * unchanged.
 *
 * The wire body is a projection of the request: reasoning signatures and other per-message myTavern
 * extras do not survive a rewrite (cache breakpoints are placed anew, and the preset settings the wire
 * form does not carry come from the original request), which is what an extension asked for when it rewrote the
 * messages. When nothing rewrote it, the server keeps the original request (fingerprint match), so
 * the common path loses nothing.
 */
import { toSTMessage, fromSTMessage } from './content';
import type { LLMMessage, LLMRequest, LLMTool } from './types';

/** Key order does not matter for the fingerprint: the same wire content always stringifies the same. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

const SAMPLERS: Array<[keyof LLMRequest, string]> = [
  ['temperature', 'temperature'],
  ['top_p', 'top_p'],
  ['top_k', 'top_k'],
  ['max_tokens', 'max_tokens'],
  ['frequency_penalty', 'frequency_penalty'],
  ['presence_penalty', 'presence_penalty'],
  ['min_p', 'min_p'],
  ['top_a', 'top_a'],
  ['repetition_penalty', 'repetition_penalty'],
  ['seed', 'seed'],
  ['reasoning_effort', 'reasoning_effort'],
  ['verbosity', 'verbosity'],
  ['stop', 'stop'],
  ['logit_bias', 'logit_bias'],
  ['response_format', 'response_format'],
  ['json_schema', 'json_schema'],
];

/** The ST/OpenAI view of the request: what an ST extension expects in the fetch body. */
export function toSTWire(request: LLMRequest, opts: { stream?: boolean } = {}): Record<string, any> {
  const messages = request.messages.map(m => {
    const st = toSTMessage(m) as any;
    const out: Record<string, any> = { role: st.role, content: st.content };
    if (st.name) out.name = st.name;
    if (st.tool_call_id) out.tool_call_id = st.tool_call_id;
    if (Array.isArray(st.tool_calls) && st.tool_calls.length) {
      out.tool_calls = st.tool_calls.map((c: any) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }));
    }
    if (st.reasoning) out.reasoning_content = st.reasoning;
    if (st.reasoningSignature) out.reasoning_signature = st.reasoningSignature;
    return out;
  });
  const body: Record<string, any> = { model: request.model, messages, stream: opts.stream ?? request.stream ?? true };
  if (request.tools?.length) body.tools = request.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
  if (request.tool_choice) body.tool_choice = request.tool_choice;
  for (const [from, to] of SAMPLERS) if (request[from] !== undefined) body[to] = request[from];
  return body;
}

/** A tool as SillyTavern and the OpenAI API write it ({ type: 'function', function: {…} }), or already as ours. */
export const toolOf = (t: any): LLMTool | null => {
  const f = t?.function ?? t;
  if (!f || typeof f.name !== 'string' || !f.name) return null;
  return {
    name: f.name,
    description: typeof f.description === 'string' ? f.description : '',
    parameters: (f.parameters ?? { type: 'object', properties: {} }) as Record<string, unknown>,
  };
};

/**
 * Cache breakpoints for messages with no prompt layout behind them (a body an extension rewrote, an
 * extension's own request), at the ends of the prefixes later requests share: the leading system messages,
 * the history before the latest user message, that message, and the request end. The adapter keeps as
 * many as the provider takes, the latest first.
 */
export function placeCacheBreakpoints(messages: LLMMessage[]): LLMMessage[] {
  const at = new Set<number>();
  const systemEnd = messages.findIndex(m => m.role !== 'system');
  if (systemEnd > 0) at.add(systemEnd - 1);
  const lastUser = messages.findLastIndex(m => m.role === 'user');
  if (lastUser > 0 && messages[lastUser - 1].role !== 'system') at.add(lastUser - 1);
  if (lastUser >= 0) at.add(lastUser);
  if (messages.length) at.add(messages.length - 1);
  return messages.map((m, i) => {
    const { cache: _cache, ...rest } = m;
    return at.has(i) ? { ...rest, cache: true } : rest;
  });
}

/**
 * A tool choice as the OpenAI API writes it: a word, or the one function to call ({ type: 'function',
 * function: { name } }, Anthropic's { type: 'tool' }), which is 'required' here; 'any' is Anthropic's word for it.
 */
export function toolChoiceOf(choice: unknown): LLMRequest['tool_choice'] {
  if (choice === 'auto' || choice === 'none' || choice === 'required') return choice;
  if (choice === 'any' || (choice && typeof choice === 'object')) return 'required';
  return undefined;
}

/**
 * Back from the wire: the request the provider adapter runs. Anything the extension dropped is gone.
 * `original`: the request the page built, for what the wire form does not carry (the cache lifetime, web
 * search, the system prompt switch …): settings of the preset, not the prompt an extension rewrites.
 * Cache breakpoints are placed anew on the messages.
 */
export function fromSTWire(body: Record<string, any>, original?: LLMRequest): LLMRequest {
  const request = readSTWire(body);
  request.messages = placeCacheBreakpoints(request.messages);
  if (!original) return request;
  const carried = new Set<string>(['messages', 'model', 'tools', 'tool_choice', 'stream', ...SAMPLERS.map(([from]) => from)]);
  const kept = Object.fromEntries(Object.entries(original).filter(([k]) => !carried.has(k)));
  return { ...kept, ...request };
}

/**
 * A message as SillyTavern and the OpenAI API write it: its tool calls as { id, type: 'function', function },
 * its thinking as reasoning_content (or ours, as they are already).
 */
export function messageOfWire(m: any): LLMMessage {
  const base = fromSTMessage(m) as LLMMessage;
  const out: LLMMessage = { role: base.role, content: base.content ?? '' };
  if (base.name) out.name = base.name;
  if (base.blocks?.length) out.blocks = base.blocks;
  if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
    out.tool_calls = m.tool_calls.map((c: any, i: number) => {
      const args = c?.function?.arguments ?? c?.arguments;
      return {
        id: String(c?.id ?? `call_${i}`),
        name: String(c?.function?.name ?? c?.name ?? ''),
        arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
      };
    });
  }
  if (typeof m.tool_call_id === 'string') out.tool_call_id = m.tool_call_id;
  const reasoning = m.reasoning_content ?? m.reasoning;
  if (typeof reasoning === 'string' && reasoning) out.reasoning = reasoning;
  if (typeof m.reasoning_signature === 'string' && m.reasoning_signature) out.reasoningSignature = m.reasoning_signature;
  return out;
}

function readSTWire(body: Record<string, any>): LLMRequest {
  const messages: LLMMessage[] = (Array.isArray(body.messages) ? body.messages : []).map(messageOfWire);
  const request: LLMRequest = { messages };
  if (typeof body.model === 'string' && body.model) request.model = body.model;
  if (Array.isArray(body.tools)) {
    const tools = body.tools.map(toolOf).filter((t: LLMTool | null): t is LLMTool => !!t);
    if (tools.length) request.tools = tools;
  }
  const choice = toolChoiceOf(body.tool_choice);
  if (choice && request.tools?.length) request.tool_choice = choice;
  else if (choice === 'auto' || choice === 'none') request.tool_choice = choice;
  if (typeof body.stream === 'boolean') request.stream = body.stream;
  for (const [from, to] of SAMPLERS) {
    const value = body[to];
    if (value !== undefined) (request as any)[from] = value;
  }
  return request;
}

/** The parts of a request that are most of its size: lists of objects (messages, tool definitions). */
const BULK = ['messages', 'tools'] as const;
/** What an item of the request has that the same item read back from the wire form has not, or has otherwise. */
type ItemPatch = { set?: Record<string, unknown>; drop?: string[] } | 0;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The request as it travels beside its wire form, without sending the prompt twice: of each message and
 * tool only what the wire form does not give back (fromSTWire) is sent, as a patch on the item read back.
 * `fromWire` holds the patches, for restoreRequest.
 */
export function slimRequest(request: LLMRequest, wire: Record<string, any>): { request: Partial<LLMRequest>; fromWire: Record<string, ItemPatch[]> } {
  const back = fromSTWire(wire) as Record<string, any>;
  const slim: Record<string, any> = { ...request };
  const fromWire: Record<string, ItemPatch[]> = {};
  for (const key of BULK) {
    const own = slim[key], read = back[key];
    if (!Array.isArray(own) || !Array.isArray(read) || own.length !== read.length || !own.every(isRecord) || !read.every(isRecord)) continue;
    fromWire[key] = own.map((item, i): ItemPatch => {
      const other = read[i] as Record<string, unknown>;
      const set = Object.fromEntries(Object.entries(item).filter(([k, v]) => !(k in other) || stableStringify(v) !== stableStringify(other[k])));
      const drop = Object.keys(other).filter(k => !(k in item));
      return Object.keys(set).length || drop.length ? { ...(Object.keys(set).length ? { set } : {}), ...(drop.length ? { drop } : {}) } : 0;
    });
    delete slim[key];
  }
  return { request: slim, fromWire };
}

/** The request slimRequest sent, whole again: its messages and tools are read from the untouched wire form and patched. */
export function restoreRequest(request: Partial<LLMRequest>, fromWire: unknown, wire: Record<string, any>): LLMRequest {
  if (!isRecord(fromWire)) return request as LLMRequest;
  const back = fromSTWire(wire) as Record<string, any>;
  const restored: Record<string, any> = { ...request };
  for (const key of BULK) {
    const patches = fromWire[key], read = back[key];
    if (!Array.isArray(patches) || !Array.isArray(read) || patches.length !== read.length) continue;
    restored[key] = read.map((item, i) => {
      const patch = patches[i] as ItemPatch;
      if (!patch) return item;
      const out: Record<string, unknown> = { ...item, ...(patch.set ?? {}) };
      for (const k of patch.drop ?? []) delete out[k];
      return out;
    });
  }
  return restored as LLMRequest;
}

/** The fingerprint the page sends so the server knows whether a hook rewrote the wire body. */
export function wireFingerprint(body: Record<string, any>): string {
  // a hash and the length, not the text: the body is the whole prompt, and sending it a second time as its
  // own fingerprint doubled every request. It has to notice a rewrite, not resist forgery (cyrb53)
  const text = stableStringify(body);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}
