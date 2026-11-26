import { describe, expect, it } from 'vitest';
import { fromSTWire, stableStringify, toSTWire, wireFingerprint } from '../src/core/llm/st-wire';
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
