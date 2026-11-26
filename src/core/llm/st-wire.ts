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
 * The wire body is a projection of the request: cache hints, reasoning signatures and other myTavern
 * extras do not survive a rewrite, which is exactly what an extension asked for when it rewrote the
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

const toolOf = (t: any): LLMTool | null => {
  const f = t?.function ?? t;
  if (!f || typeof f.name !== 'string' || !f.name) return null;
  return {
    name: f.name,
    description: typeof f.description === 'string' ? f.description : '',
    parameters: (f.parameters ?? { type: 'object', properties: {} }) as Record<string, unknown>,
  };
};

/** Back from the wire: the request the provider adapter runs. Anything the extension dropped is gone. */
export function fromSTWire(body: Record<string, any>): LLMRequest {
  const messages: LLMMessage[] = (Array.isArray(body.messages) ? body.messages : []).map((m: any) => {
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
  });
  const request: LLMRequest = { messages };
  if (typeof body.model === 'string' && body.model) request.model = body.model;
  if (Array.isArray(body.tools)) {
    const tools = body.tools.map(toolOf).filter((t: LLMTool | null): t is LLMTool => !!t);
    if (tools.length) request.tools = tools;
  }
  if (body.tool_choice === 'auto' || body.tool_choice === 'none' || body.tool_choice === 'required') request.tool_choice = body.tool_choice;
  if (typeof body.stream === 'boolean') request.stream = body.stream;
  for (const [from, to] of SAMPLERS) {
    const value = body[to];
    if (value !== undefined) (request as any)[from] = value;
  }
  return request;
}

/** The fingerprint the page sends so the server knows whether a hook rewrote the wire body. */
export function wireFingerprint(body: Record<string, any>): string {
  return stableStringify(body);
}
