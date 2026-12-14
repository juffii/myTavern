import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '../src/core/agent/registry';
import { parsePartialJSON, runAgent, stepRequest } from '../src/core/agent/loop';
import { toolResultBlocks, toolResultOf } from '../src/core/agent/tools';
import { toolHistory } from '../src/core/st/history';
import { buildOpenAIBody, streamOpenAI } from '../src/server/llm/openai';
import { buildAnthropicBody } from '../src/server/llm/anthropic';
import type { ConnectionProfile, LLMRequest, LLMStreamEvent } from '../src/core/llm/types';

describe('ST tool registry and protocol', () => {
  it('supports registration, async predicates, formatting, invocation and the app a tool belongs to', async () => {
    const registry = new ToolRegistry();
    const a = { id: 'character:A.png', name: 'A' }, b = { id: 'character:B.png', name: 'B' };
    registry.registerFunctionTool({ name: 'echo', description: '', parameters: {}, displayName: 'Echo',
      action: (args: any) => ({ value: args.value }), shouldRegister: async () => true, formatMessage: (args: any) => `Echo ${args.value}` }, a);
    expect(registry.ownerOf('echo')).toEqual(a);
    expect(await registry.formatToolCallMessage('echo', '{"value":3}')).toBe('Echo 3');
    expect(await registry.invokeFunctionTool('echo', '{"value":3}')).toBe('{"value":3}');
    const data: any = {};
    await registry.registerFunctionToolsOpenAI(data);
    expect(data.tools[0].function.name).toBe('echo');
    // registered again by another app: the tool is that app's now
    registry.registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'B' }, b);
    expect(registry.ownerOf('echo')).toEqual(b);
    expect(await registry.invokeFunctionTool('echo', '{}')).toBe('B');
    // found by the page when none is given
    registry.resolveOwner = tool => (tool.name === 'found' ? a : undefined);
    registry.registerFunctionTool({ name: 'found', description: '', parameters: {}, action: () => '' });
    expect(registry.ownerOf('found')).toEqual(a);
    registry.unregisterFunctionTool('echo');
    registry.unregisterFunctionTool('found');
    expect(registry.ownerOf('echo')).toBeUndefined();
    expect(registry.tools).toHaveLength(0);
    expect(await registry.invokeFunctionTool('echo', '{}')).toBeInstanceOf(Error);
  });

  it('keeps switched-off tools registered but out of requests until they are unregistered', async () => {
    const registry = new ToolRegistry();
    registry.registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'A' });
    registry.setToolEnabled('echo', false);
    expect(registry.tools).toHaveLength(1);
    expect(registry.agentTools()).toHaveLength(0);
    const data: any = {};
    await registry.registerFunctionToolsOpenAI(data);
    expect(data.tools).toBeUndefined();
    expect(await registry.invokeFunctionTool('echo', '{}')).toBe('A');
    registry.registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'A2' });
    expect(registry.isToolEnabled('echo')).toBe(false);
    registry.unregisterFunctionTool('echo');
    registry.registerFunctionTool({ name: 'echo', description: '', parameters: {}, action: () => 'B' });
    expect(registry.isToolEnabled('echo')).toBe(true);
    expect(registry.agentTools()).toHaveLength(1);
  });

  it('prunes the tools of a script that has unloaded, with one change notice', () => {
    const registry = new ToolRegistry();
    const dead = () => 'x', live = () => 'y';
    registry.registerFunctionTool({ name: 'roll', description: '', parameters: {}, action: dead }, { id: 'character:A.png', name: 'A' });
    registry.registerFunctionTool({ name: 'clock', description: '', parameters: {}, action: dead });
    registry.registerFunctionTool({ name: 'keep', description: '', parameters: {}, action: live });
    registry.setToolEnabled('clock', false);
    const changed = vi.fn();
    registry.subscribe(changed);
    registry.prune(t => t.action === dead);
    expect(registry.tools.map(t => t.name)).toEqual(['keep']);
    expect(registry.ownerOf('roll')).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(1);
    registry.prune(t => t.action === dead);
    expect(changed).toHaveBeenCalledTimes(1);
    registry.registerFunctionTool({ name: 'clock', description: '', parameters: {}, action: live });
    expect(registry.isToolEnabled('clock')).toBe(true);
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

  it('runs read-only calls of a step together, the others one at a time, and keeps the written order', async () => {
    const log: string[] = [];
    let running = 0, most = 0;
    const tool = (name: string, readOnly: boolean | ((a: any) => boolean), ms: number) => ({
      name, description: '', parameters: {}, readOnly,
      run: async (a: { id: string }) => {
        running++; most = Math.max(most, running); log.push(`start ${a.id}`);
        await new Promise(r => setTimeout(r, ms));
        running--; log.push(`end ${a.id}`);
        return a.id;
      },
    });
    const ends: string[] = [];
    let requests = 0;
    const result = await runAgent({ messages: [], toolMode: 'native', host: {}, request: {},
      tools: [tool('read', true, 30), tool('write', false, 5), tool('maybe', (a: any) => a.id !== 'm2', 5)],
      onEvent: e => { if (e.type === 'tool_end') ends.push(e.call.id); },
      stream: async function* (): AsyncGenerator<LLMStreamEvent> {
        if (requests++) { yield { type: 'done' }; return; }
        const calls = [['r1', 'read'], ['r2', 'read'], ['m1', 'maybe'], ['w1', 'write'], ['r3', 'read'], ['m2', 'maybe']];
        for (const [i, [id, name]] of calls.entries()) yield { type: 'tool_call', index: i, id, name, argsDelta: JSON.stringify({ id }) };
        yield { type: 'done' };
      } });
    // r1, r2 and m1 run together (r1 and r2 take longer than m1, yet results stay in order); w1 waits for them; r3 and m2 (not read-only by its arguments) one by one
    expect(most).toBe(3);
    expect(log.slice(0, 3)).toEqual(['start r1', 'start r2', 'start m1']);
    expect(log.indexOf('start w1')).toBeGreaterThan(log.indexOf('end r2'));
    expect(log.indexOf('start m2')).toBeGreaterThan(log.indexOf('end r3'));
    expect(ends).toEqual(['r1', 'r2', 'm1', 'w1', 'r3', 'm2']);
    expect(result.steps[0].toolCalls?.map(c => c.result)).toEqual(['r1', 'r2', 'm1', 'w1', 'r3', 'm2']);
  });

  it('a running call says what it is doing: the card hears it, and it is gone once the call ends', async () => {
    const heard: Array<string | undefined> = [];
    let requests = 0;
    const result = await runAgent({ messages: [], toolMode: 'native', host: {}, request: {},
      tools: [{ name: 'slow', description: '', parameters: {}, run: (_a, host) => { host.status?.('half done'); host.status?.('almost'); return 'ok'; } }],
      onEvent: e => { if (e.type === 'tool_status') heard.push(e.call.activity); },
      stream: async function* (): AsyncGenerator<LLMStreamEvent> {
        if (requests++) { yield { type: 'done' }; return; }
        yield { type: 'tool_call', index: 0, id: 's1', name: 'slow', argsDelta: '{}' };
        yield { type: 'done' };
      } });
    expect(heard).toEqual(['half done', 'almost']);
    const call = result.steps[0].toolCalls![0];
    expect(call.result).toBe('ok');
    expect(call.activity).toBeUndefined();
  });

  it('leaves the messages of a sent request as they were sent', async () => {
    const sent: Array<{ req: LLMRequest; length: number }> = [];
    let prepared = 0;
    await runAgent({ messages: [], tools: [{ name: 'echo', description: '', parameters: {}, run: () => 'ok' }],
      toolMode: 'native', host: {}, request: {},
      // a step prepared from the chat, as a session does: the loop's next step extends it
      prepareStep: async () => ({ messages: prepared++ ? [] : [{ role: 'user', content: 'Hi' }], tools: [{ name: 'echo', description: '', parameters: {}, run: () => 'ok' }], request: {} }),
      stream: async function* (req): AsyncGenerator<LLMStreamEvent> {
        sent.push({ req, length: req.messages.length });
        if (sent.length === 1) yield { type: 'tool_call', index: 0, id: 'e', name: 'echo', argsDelta: '{}' };
        yield { type: 'done' };
      } });
    for (const { req, length } of sent) expect(req.messages).toHaveLength(length);
  });

  it('asks again when the model answers a tool result with nothing, but not forever', async () => {
    const run = (empties: number) => {
      let requests = 0;
      return runAgent({ messages: [], tools: [{ name: 'echo', description: '', parameters: {}, run: () => 'ok' }],
        toolMode: 'native', host: {}, request: {}, stream: async function* (): AsyncGenerator<LLMStreamEvent> {
          requests++;
          if (requests === 1) yield { type: 'tool_call', index: 0, id: 'e', name: 'echo', argsDelta: '{}' };
          else if (requests === 2 + empties) yield { type: 'text', delta: 'Done' };
          yield { type: 'done', finishReason: requests === 1 ? 'tool_calls' : 'stop' };
        } }).then(result => ({ result, requests }));
    };
    const retried = await run(2);
    expect(retried.requests).toBe(4);
    expect(retried.result.text).toBe('Done');
    expect(retried.result.steps).toHaveLength(2);
    const gaveUp = await run(5);
    expect(gaveUp.requests).toBe(4);
    expect(gaveUp.result.text).toBe('');
  });

  it('allows empty answers again after the model got going, so a long run is not cut short', async () => {
    let requests = 0;
    // tool call, empty, empty, tool call, empty, empty, tool call, empty, answer
    const script = ['call', '', '', 'call', '', '', 'call', '', 'Done'];
    const result = await runAgent({ messages: [], tools: [{ name: 'echo', description: '', parameters: {}, run: () => 'ok' }], maxSteps: 10,
      toolMode: 'native', host: {}, request: {}, stream: async function* (): AsyncGenerator<LLMStreamEvent> {
        const next = script[requests++];
        if (next === 'call') yield { type: 'tool_call', index: 0, id: `e${requests}`, name: 'echo', argsDelta: '{}' };
        else if (next) yield { type: 'text', delta: next };
        yield { type: 'done', finishReason: next === 'call' ? 'tool_calls' : 'stop' };
      } });
    expect(requests).toBe(script.length);
    expect(result.text).toBe('Done');
  });

  it('keeps offering tools without a step limit (maxSteps 0)', async () => {
    let requests = 0;
    const result = await runAgent({ messages: [], tools: [{ name: 'echo', description: '', parameters: {}, run: () => 'ok' }], maxSteps: 0,
      toolMode: 'native', host: {}, request: {}, stream: async function* (req): AsyncGenerator<LLMStreamEvent> {
        requests++;
        expect(req.tools?.length).toBe(1);
        if (requests <= 80) yield { type: 'tool_call', index: 0, id: `e${requests}`, name: 'echo', argsDelta: '{}' };
        else yield { type: 'text', delta: 'Done' };
        yield { type: 'done', finishReason: requests <= 80 ? 'tool_calls' : 'stop' };
      } });
    expect(requests).toBe(81);
    expect(result.text).toBe('Done');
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

  it('reads JSON cut off mid-stream', () => {
    expect(parsePartialJSON('{"path": "a.txt", "content": "line 1\\nli')).toEqual({ path: 'a.txt', content: 'line 1\nli' });
    expect(parsePartialJSON('{"path": "a.txt", "cont')).toEqual({ path: 'a.txt' });
    expect(parsePartialJSON('{"path": "a.txt", "content":')).toEqual({ path: 'a.txt' });
    expect(parsePartialJSON('{"a": tr')).toEqual({});
    expect(parsePartialJSON('{"list": [1, 2, {"x": "y\\')).toEqual({ list: [1, 2, { x: 'y' }] });
    expect(parsePartialJSON('{"q": "\\u00')).toEqual({ q: '' });
    expect(parsePartialJSON('')).toBeUndefined();
  });

  it('reports tool calls while they stream, in both protocols', async () => {
    const tools = [{ name: 'write', description: '', parameters: {}, run: () => 'ok' }];
    const native: any[] = [];
    let n = 0;
    await runAgent({ messages: [], tools, toolMode: 'native', host: {}, request: {}, onEvent: e => { if (e.type === 'tool_delta') native.push(e.args); },
      stream: async function* (): AsyncGenerator<LLMStreamEvent> {
        if (n++) { yield { type: 'text', delta: 'Done' }; return; }
        yield { type: 'tool_call', index: 0, id: 'c', name: 'write', argsDelta: '{"path":"a",' };
        yield { type: 'tool_call', index: 0, argsDelta: '"content":"he' };
        yield { type: 'tool_call', index: 0, argsDelta: 'llo"}' };
      } });
    expect(native).toEqual([{ path: 'a' }, { path: 'a', content: 'he' }, { path: 'a', content: 'hello' }]);

    const text: any[] = [];
    n = 0;
    await runAgent({ messages: [], tools, toolMode: 'text', host: {}, request: {}, onEvent: e => { if (e.type === 'tool_delta') text.push([e.name, e.args]); },
      stream: async function* (): AsyncGenerator<LLMStreamEvent> {
        if (n++) { yield { type: 'text', delta: 'Done' }; return; }
        yield { type: 'text', delta: 'Writing <tool_call>{"name": "write", "arguments": {"content": "he' };
        yield { type: 'text', delta: 'llo"}}</tool_call>' };
      } });
    expect(text.at(0)).toEqual(['write', { content: 'he' }]);
    expect(text.at(-1)).toEqual(['write', { content: 'hello' }]);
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

  describe('OpenRouter reasoning', () => {
    const openrouter = { id: 'or', provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.5' } as ConnectionProfile;
    const details = [{ type: 'reasoning.text', text: 'Thinking', signature: 'sig', format: 'anthropic-claude-v1', index: 0 }];
    afterEach(() => { vi.unstubAllGlobals(); });

    it('asks for reasoning through the reasoning object and hands reasoning_details back on tool turns', () => {
      const body: any = buildOpenAIBody(openrouter, { reasoning_effort: 'max', messages: [
        { role: 'assistant', content: '', reasoning: 'Thinking', reasoningSignature: JSON.stringify(details), tool_calls: [{ id: 'c', name: 'read', arguments: '{}' }] },
      ] });
      expect(body.reasoning).toEqual({ effort: 'xhigh' });
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.messages[0].reasoning_details).toEqual(details);
      expect(body.messages[0].reasoning_content).toBeUndefined();
      expect(buildOpenAIBody(profile, { ...request, reasoning_effort: 'high' })).toMatchObject({ reasoning_effort: 'high', messages: [{}, { reasoning_content: 'Thinking' }, {}] });
      expect(buildAnthropicBody(profile, { messages: [{ role: 'assistant', content: 'x', reasoning: 'T', reasoningSignature: JSON.stringify(details) }] }).messages).toSatisfy((m: any[]) => m.every(x => x.content.every((b: any) => b.type !== 'thinking')));
    });

    it('joins streamed reasoning_details into one signature event', async () => {
      const chunks = [
        { choices: [{ delta: { reasoning: 'Think', reasoning_details: [{ type: 'reasoning.text', text: 'Think', format: 'anthropic-claude-v1', index: 0 }] } }] },
        { choices: [{ delta: { reasoning: 'ing', reasoning_details: [{ type: 'reasoning.text', text: 'ing', index: 0 }] } }] },
        { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: '', signature: 'sig', index: 0 }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
      ];
      const sse = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
      vi.stubGlobal('fetch', async () => new Response(sse, { headers: { 'content-type': 'text/event-stream' } }));
      const events: LLMStreamEvent[] = [];
      for await (const ev of streamOpenAI(openrouter, 'k', { messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal)) events.push(ev);
      expect(events.filter(e => e.type === 'reasoning').map(e => (e as any).delta).join('')).toBe('Thinking');
      const signature = events.find(e => e.type === 'signature') as any;
      expect(JSON.parse(signature.delta)).toEqual(details);
    });
  });
});

describe('pictures in tool results', () => {
  const png = 'data:image/png;base64,YQ==';
  const parts = [{ type: 'text', text: 'Screenshot' }, { type: 'image_url', image_url: { url: png } }];

  it('splits content parts into text and pictures; other values stay text', () => {
    expect(toolResultOf(parts)).toEqual({ text: 'Screenshot', images: [png] });
    expect(toolResultOf({ a: 1 })).toEqual({ text: '{"a":1}', images: [] });
    expect(toolResultOf([1, 2])).toEqual({ text: '[1,2]', images: [] });
    expect(toolResultBlocks('x')).toBeUndefined();
  });

  it('records the pictures of a call and sends them with its result, now and from the chat', async () => {
    const sent: LLMRequest[] = [];
    const result = await runAgent({ messages: [{ role: 'user', content: 'Look' }], tools: [{ name: 'shot', description: '', parameters: {}, run: () => parts }],
      toolMode: 'native', host: {}, request: {},
      stream: async function* (req): AsyncGenerator<LLMStreamEvent> {
        sent.push(req);
        if (sent.length === 1) yield { type: 'tool_call', index: 0, id: 's', name: 'shot', argsDelta: '{}' };
        yield { type: 'done' };
      } });
    const call = result.steps[0].toolCalls![0];
    expect([call.result, call.images]).toEqual(['Screenshot', [png]]);
    expect(sent[1].messages.at(-1)).toMatchObject({ role: 'tool', content: 'Screenshot', blocks: [{ type: 'text' }, { type: 'image_url', image_url: { url: png } }] });
    // saved as a tool_invocations record, replayed from the chat
    const replay = toolHistory({ name: 'A', is_user: false, mes: '', extra: { tool_invocations: [{ id: 's', name: 'shot', parameters: '{}', result: 'Screenshot', images: [png] }] } });
    expect(replay[1].blocks?.[1]).toEqual({ type: 'image_url', image_url: { url: png } });
    // the text protocol carries them on the user message of the results
    const text = stepRequest({}, replay, [], 'text');
    expect(text.messages[1]).toMatchObject({ role: 'user', blocks: [{ type: 'text' }, { type: 'image_url' }] });
  });

  const profile = { id: 'test', type: 'openai', baseUrl: 'https://example.test', model: 'test' } as unknown as ConnectionProfile;
  const request: LLMRequest = { messages: [
    { role: 'user', content: 'Look' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', name: 'shot', arguments: '{}' }, { id: 'b', name: 'list', arguments: '{}' }] },
    { role: 'tool', tool_call_id: 'a', content: 'Screenshot', blocks: toolResultBlocks('Screenshot', [png]) },
    { role: 'tool', tool_call_id: 'b', content: 'files' },
    { role: 'assistant', content: 'Seen' },
  ] };

  it('Anthropic: the picture inside the tool_result', () => {
    const body: any = buildAnthropicBody(profile, request);
    expect(body.messages[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: 'Screenshot' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } }] });
    expect(body.messages[2].content[1]).toEqual({ type: 'tool_result', tool_use_id: 'b', content: 'files' });
  });

  it('Chat Completions: text tool messages, the pictures in a user message after the step\'s results', () => {
    const body: any = buildOpenAIBody(profile, request);
    expect(body.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'user', 'assistant']);
    expect(body.messages[2].content).toBe('Screenshot');
    expect(body.messages[4].content[1]).toEqual({ type: 'image_url', image_url: { url: png } });
  });

  it('Chat Completions of a service that reads them: the picture in the tool message', () => {
    for (const baseUrl of ['https://api.deepseek.com/v1', 'https://openrouter.ai/api/v1', 'https://api.moonshot.cn/v1', 'https://open.bigmodel.cn/api/paas/v4', 'https://dashscope.aliyuncs.com/compatible-mode/v1']) {
      const body: any = buildOpenAIBody({ ...profile, baseUrl }, request);
      expect(body.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant']);
      expect(body.messages[2].content).toEqual([{ type: 'text', text: 'Screenshot' }, { type: 'image_url', image_url: { url: png } }]);
      expect(body.messages[3].content).toBe('files');
    }
  });
});
