import { describe, expect, it } from 'vitest';
import { ToolRegistry } from '../src/core/agent/registry';
import { runAgent } from '../src/core/agent/loop';
import { toolHistory } from '../src/core/st/history';
import { buildOpenAIBody } from '../src/server/llm/openai';
import { buildAnthropicBody } from '../src/server/llm/anthropic';
import type { ConnectionProfile, LLMRequest, LLMStreamEvent } from '../src/core/llm/types';

describe('ST tool registry and protocol', () => {
  it('supports registration, async predicates, formatting, invocation and owner cleanup', async () => {
    const registry = new ToolRegistry();
    registry.forOwner('card-A').registerFunctionTool({ name: 'echo', description: '', parameters: {}, displayName: 'Echo',
      action: args => ({ value: args.value }), shouldRegister: async () => true, formatMessage: args => `Echo ${args.value}` });
    expect(await registry.formatToolCallMessage('echo', '{"value":3}')).toBe('Echo 3');
    expect(await registry.invokeFunctionTool('echo', '{"value":3}')).toBe('{"value":3}');
    const data: any = {};
    await registry.registerFunctionToolsOpenAI(data);
    expect(data.tools[0].function.name).toBe('echo');
    registry.forOwner('card-B').registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'B' });
    registry.releaseOwner('card-A');
    expect(await registry.invokeFunctionTool('echo', '{}')).toBe('B');
    registry.releaseOwner('card-B');
    expect(registry.tools).toHaveLength(0);
    expect(await registry.invokeFunctionTool('echo', '{}')).toBeInstanceOf(Error);
  });

  it('keeps switched-off tools registered but out of requests until they are unregistered', async () => {
    const registry = new ToolRegistry();
    registry.forOwner('card-A').registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'A' });
    registry.setToolEnabled('echo', false);
    expect(registry.tools).toHaveLength(1);
    expect(registry.agentTools()).toHaveLength(0);
    const data: any = {};
    await registry.registerFunctionToolsOpenAI(data);
    expect(data.tools).toBeUndefined();
    expect(await registry.invokeFunctionTool('echo', '{}')).toBe('A');
    registry.registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'A2' });
    expect(registry.isToolEnabled('echo')).toBe(false);
    registry.releaseOwner('card-A');
    registry.unregisterFunctionTool('echo');
    registry.registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'B' });
    expect(registry.isToolEnabled('echo')).toBe(true);
    expect(registry.agentTools()).toHaveLength(1);
  });

  it('stops after stealth tools without inventing a followup result', async () => {
    let requests = 0;
    const result = await runAgent({ messages: [], tools: [{ name: 'hidden', description: '', parameters: {}, stealth: true, run: () => 'private' }],
      toolMode: 'native', host: {}, request: {}, stream: async function* () {
        requests++;
        yield { type: 'tool_call', index: 0, id: 's', name: 'hidden', argsDelta: '{}' };
        yield { type: 'done' };
      } });
    expect(requests).toBe(1);
    expect(result.steps[0].toolCalls?.[0].stealth).toBe(true);
    expect(toolHistory({ name: 'A', is_user: false, mes: '', extra: { agent: { steps: result.steps } } })).toEqual([]);
  });

  it('encodes native history as text on fallback without rerunning preparation', async () => {
    let prepares = 0;
    const requests: LLMRequest[] = [];
    const result = await runAgent({ messages: [], tools: [], toolMode: 'native', host: {}, request: {},
      prepareStep: async () => { prepares++; return { request: {}, tools: [{ name: 'echo', description: '', parameters: {}, run: () => '' }], messages: [
        { role: 'assistant', content: '', tool_calls: [{ id: 'old', name: 'echo', arguments: '{}' }] },
        { role: 'tool', content: 'old result', tool_call_id: 'old' },
      ] }; },
      stream: async function* (req): AsyncGenerator<LLMStreamEvent> {
        requests.push(req);
        if (requests.length === 1) yield { type: 'error', message: 'tools not supported', status: 400 };
        else yield { type: 'text', delta: 'Done' };
      } });
    expect(result.toolMode).toBe('text');
    expect(prepares).toBe(1);
    expect(requests[1].messages.some(m => m.role === 'tool' || m.tool_calls)).toBe(false);
    expect(requests[1].messages.some(m => m.content.includes('old result'))).toBe(true);
    expect(requests[1].messages.some(m => m.content.includes('<tool_call>'))).toBe(true);
  });

  it('recovers legacy tool traces and exposes interrupted outcomes without executing them', () => {
    const legacy = toolHistory({ name: 'A', is_user: false, mes: 'Final', extra: { agent: { steps: [{ toolCalls: [{ id: '1', name: 'read', args: { key: 1 }, result: 'result' }] }] } } });
    expect(legacy.map(m => m.role)).toEqual(['assistant', 'tool']);
    const interrupted = toolHistory({ name: 'A', is_user: false, mes: '', extra: { mytavern: { schemaVersion: 1, id: 'm', audit: [{ id: '2', name: 'write', args: {}, status: 'unknown' }] } } });
    expect(interrupted[1].content).toContain('outcome unknown');
  });
});

describe('provider encoding', () => {
  const profile = { id: 'test', type: 'openai', baseUrl: 'https://example.test', model: 'test' } as unknown as ConnectionProfile;
  const request: LLMRequest = { messages: [
    { role: 'user', content: 'Image', blocks: [{ type: 'text', text: 'Image' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] },
    { role: 'assistant', content: '', reasoning: 'Thinking', reasoningSignature: 'signature', tool_calls: [{ id: 'c', name: 'read', arguments: '{"x":1}' }] },
    { role: 'tool', tool_call_id: 'c', content: 'Result' },
  ], top_k: 12, json_schema: { name: 'answer', schema: { type: 'object' } } };

  it('keeps image blocks, empty tool-call content and schema settings in OpenAI requests', () => {
    const body: any = buildOpenAIBody(profile, request);
    expect(body.messages[0].content[1].type).toBe('image_url');
    expect(body.messages[1].tool_calls[0].function.arguments).toBe('{"x":1}');
    expect(body.messages[2].tool_call_id).toBe('c');
    expect(body.top_k).toBe(12);
    expect(body.response_format.type).toBe('json_schema');
  });

  it('keeps Anthropic thinking signatures with tool use and structured image input', () => {
    const body: any = buildAnthropicBody(profile, request);
    expect(body.messages[0].content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } });
    expect(body.messages[1].content[0]).toEqual({ type: 'thinking', thinking: 'Thinking', signature: 'signature' });
    expect(body.messages[1].content[1].type).toBe('tool_use');
    expect(body.messages[2].content[0].tool_use_id).toBe('c');
    expect(body.output_config.format).toEqual({ type: 'json_schema', schema: { type: 'object' } });
  });
});
