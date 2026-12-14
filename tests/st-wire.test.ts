import { describe, expect, it } from 'vitest';
import { fromSTWire, messageOfWire, stableStringify, toolChoiceOf, toolOf, toSTWire, wireFingerprint } from '../src/core/llm/st-wire';
import type { LLMRequest } from '../src/core/llm/types';

const request: LLMRequest = {
  model: 'test-model',
  temperature: 0.8,
  max_tokens: 400,
  stream: false,
  tool_choice: 'auto',
  messages: [
    { role: 'system', content: 'You are {{char}}.', name: 'System' },
    { role: 'user', content: 'Hello' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'call_1', name: 'look', arguments: '{"at":"sky"}' }],
    },
    { role: 'tool', content: 'blue', tool_call_id: 'call_1' },
  ],
  tools: [{ name: 'look', description: 'Look around', parameters: { type: 'object', properties: { at: { type: 'string' } } } }],
};

describe('ST wire form', () => {
  it('projects a request the way ST extensions expect', () => {
    const wire = toSTWire(request);
    expect(wire.model).toBe('test-model');
    expect(wire.stream).toBe(false);
    expect(wire.temperature).toBe(0.8);
    expect(wire.tools[0]).toEqual({ type: 'function', function: request.tools![0] });
    expect(wire.messages[2].tool_calls[0]).toEqual({ id: 'call_1', type: 'function', function: { name: 'look', arguments: '{"at":"sky"}' } });
    expect(wire.messages[3].tool_call_id).toBe('call_1');
  });

  it('rebuilds a request from a rewritten wire body', () => {
    const wire = toSTWire(request);
    wire.messages = [{ role: 'system', content: 'REWRITTEN' }, { role: 'user', content: 'go' }];
    wire.tools = [{ type: 'function', function: { name: 'display', description: '', parameters: { type: 'object', properties: {} } } }];
    const rebuilt = fromSTWire(wire);
    expect(rebuilt.messages.map(m => m.content)).toEqual(['REWRITTEN', 'go']);
    expect(rebuilt.tools?.[0].name).toBe('display');
    expect(rebuilt.temperature).toBe(0.8);
    expect(rebuilt.stream).toBe(false);
  });

  it('keeps the preset settings and places cache breakpoints anew on a rewritten body', () => {
    const original: LLMRequest = { ...request, cache_retention: 'long', web_search: true, use_sysprompt: false, reasoning_effort: 'high' };
    const wire = toSTWire(original);
    wire.messages = [
      { role: 'system', content: 'Rules' }, { role: 'system', content: 'Lore' }, { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello' }, { role: 'user', content: 'Again' }, { role: 'system', content: 'Note' },
    ];
    delete wire.temperature;
    const rebuilt = fromSTWire(wire, original);
    // settings the wire form does not carry come from the page's request; what it carries is the extension's
    expect(rebuilt).toMatchObject({ cache_retention: 'long', web_search: true, use_sysprompt: false, reasoning_effort: 'high' });
    expect(rebuilt).not.toHaveProperty('temperature');
    expect(rebuilt.messages.map(m => m.content)).toEqual(['Rules', 'Lore', 'Hi', 'Hello', 'Again', 'Note']);
    // the system prefix, the history before the latest input, the input, the request end
    expect(rebuilt.messages.map(m => !!m.cache)).toEqual([false, true, false, true, true, true]);
    // an extension's own request: breakpoints, no settings of a page request
    const own = fromSTWire({ messages: [{ role: 'user', content: 'Hi' }] });
    expect(own.messages[0].cache).toBe(true);
    expect(own).not.toHaveProperty('cache_retention');
  });

  it('keeps ST content arrays as blocks with the text in content', () => {
    const rebuilt = fromSTWire({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }],
    });
    expect(rebuilt.messages[0].content).toBe('look');
    expect(rebuilt.messages[0].blocks).toHaveLength(2);
  });

  it('fingerprints the same content the same way, whatever the key order', () => {
    const a = { messages: [{ role: 'user', content: 'x' }], temperature: 1 };
    const b = { temperature: 1, messages: [{ content: 'x', role: 'user' }] };
    expect(wireFingerprint(a)).toBe(wireFingerprint(b));
    expect(wireFingerprint({ ...a, stream: true })).toBe(wireFingerprint(toSTWire({ messages: [{ role: 'user', content: 'x' }], temperature: 1 })));
    expect(stableStringify({ b: 1, a: undefined })).toBe('{"b":1}');
    expect(wireFingerprint({ ...a, tools: [] })).not.toBe(wireFingerprint(a));
  });
});

describe('the request beside its wire form', () => {
  // what the page keeps on messages that the wire form does not carry
  const rich: LLMRequest = {
    ...request,
    cache_ttl: '1h',
    messages: request.messages.map((m, i) => ({ ...m, ...(i === 1 ? { cache_control: { type: 'ephemeral' }, mytavern_id: 'm1' } : {}) })) as LLMRequest['messages'],
  } as LLMRequest;

  it('is restored whole from the patches and the untouched wire form', async () => {
    const { slimRequest, restoreRequest } = await import('../src/core/llm/st-wire');
    const wire = toSTWire(rich);
    const slim = slimRequest(rich, wire);
    expect(slim.request.messages).toBeUndefined();
    expect(slim.request.tools).toBeUndefined();
    const sent = JSON.parse(JSON.stringify(slim));
    expect(stableStringify(restoreRequest(sent.request, sent.fromWire, JSON.parse(JSON.stringify(wire))))).toBe(stableStringify(rich));
  });

  it('does not repeat the text of the messages', async () => {
    const { slimRequest } = await import('../src/core/llm/st-wire');
    const long: LLMRequest = { ...rich, messages: [...rich.messages, { role: 'user', content: 'x'.repeat(5000) }] };
    expect(JSON.stringify(slimRequest(long, toSTWire(long))).length).toBeLessThan(2000);
  });

  it('is taken as sent when the page sent it whole', async () => {
    const { restoreRequest } = await import('../src/core/llm/st-wire');
    expect(restoreRequest(rich, undefined, toSTWire(rich))).toBe(rich);
  });

  it('has a short fingerprint that changes with the body', () => {
    const wire = toSTWire(rich);
    expect(wireFingerprint(wire).length).toBeLessThan(40);
    expect(wireFingerprint({ ...wire, temperature: 0.7 })).not.toBe(wireFingerprint(wire));
  });
});

describe('tools in the OpenAI form', () => {
  const wire = { type: 'function', function: { name: 'world', description: 'd', parameters: { type: 'object', properties: {} } } };

  it('read as ours, and a forced function is required', () => {
    expect(toolOf(wire)).toEqual({ name: 'world', description: 'd', parameters: { type: 'object', properties: {} } });
    expect(toolOf({ name: 'x', description: '', parameters: {} })).toEqual({ name: 'x', description: '', parameters: {} });
    expect(toolOf({ type: 'function', function: {} })).toBeNull();
    expect(toolChoiceOf({ type: 'function', function: { name: 'world' } })).toBe('required');
    expect(toolChoiceOf('any')).toBe('required');
    expect(toolChoiceOf('auto')).toBe('auto');
    expect(toolChoiceOf(undefined)).toBeUndefined();
  });

  it('a request on the wire that forces a function keeps it required', () => {
    const r = fromSTWire({ messages: [{ role: 'user', content: 'hi' }], tools: [wire], tool_choice: { type: 'function', function: { name: 'world' } } });
    expect(r.tools?.map(t => t.name)).toEqual(['world']);
    expect(r.tool_choice).toBe('required');
  });

  it("an extension's own messages: earlier tool calls and their thinking read as ours, ours left as they are", () => {
    const call = { role: 'assistant', content: '', reasoning_content: '先想想', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'world', arguments: '{"a":1}' } }] };
    const ours = { role: 'assistant' as const, content: '', reasoning: '先想想', tool_calls: [{ id: 'c1', name: 'world', arguments: '{"a":1}' }] };
    expect(messageOfWire(call)).toEqual(ours);
    expect(messageOfWire(ours)).toEqual(ours);
    expect(messageOfWire({ role: 'tool', tool_call_id: 'c1', content: '好' })).toEqual({ role: 'tool', content: '好', tool_call_id: 'c1' });
  });
});
