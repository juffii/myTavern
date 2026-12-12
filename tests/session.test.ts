import { describe, expect, it } from 'vitest';
import { ChatSession, type SessionConfig, type SessionDeps } from '../src/core/session';
import { buildAnthropicBody } from '../src/server/llm/anthropic';
import { EventBus, tavern_events } from '../src/core/events';
import { normalizeWorldEntry } from '../src/core/st/card';
import { DEFAULT_WI_SETTINGS } from '../src/core/worldinfo/scan';
import { getMessageVariables } from '../src/core/st/chat';
import type { LLMRequest, LLMStreamEvent } from '../src/core/llm/types';
import type { Character, ChatMessage, Preset } from '../src/core/st/types';
import { branchMessages } from '../src/core/st/history';
import { changesOf, recordChange, valueHash } from '../src/core/agent/changes';
import type { ReplyStep } from '../src/core/generation-job';

const preset: Preset = {
  prompts: [
    { identifier: 'main', role: 'system', content: 'You are {{char}}.', system_prompt: true },
    { identifier: 'worldInfoBefore', marker: true },
    { identifier: 'charDescription', marker: true },
    { identifier: 'chatHistory', marker: true },
  ],
  prompt_order: [{ character_id: 100001, order: ['main', 'worldInfoBefore', 'charDescription', 'chatHistory'].map(identifier => ({ identifier, enabled: true })) }],
  openai_max_context: 50000,
  openai_max_tokens: 500,
};

const character: Character = {
  avatar: 'Knight.png',
  name: 'Knight',
  data: { name: 'Knight', description: 'A knight.', personality: '', scenario: '', first_mes: 'Halt!', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: { world: 'W' } },
};

const entries = [
  normalizeWorldEntry({ uid: 0, comment: '[InitVar] init', content: '主角:\n  金币: 10\n', disable: true }, 0),
  normalizeWorldEntry({ uid: 1, key: ['dragon'], comment: 'Dragon', content: 'Dragons hoard gold.' }, 1),
  normalizeWorldEntry({ uid: 2, key: ['zzz'], comment: 'Silver', content: 'Silver hurts dragons.' }, 2),
];

function scriptedStream(steps: LLMStreamEvent[][]) {
  const requests: LLMRequest[] = [];
  let i = 0;
  const stream = async function* (req: LLMRequest): AsyncGenerator<LLMStreamEvent> {
    requests.push(structuredClone(req));
    const step = steps[Math.min(i++, steps.length - 1)];
    for (const ev of step) yield ev;
  };
  return { stream, requests };
}

function makeSession(stream: (req: LLMRequest) => AsyncIterable<LLMStreamEvent>, deps: Partial<SessionDeps> = {}) {
  const messages: ChatMessage[] = [{ name: 'Knight', is_user: false, mes: 'Halt!', swipes: ['Halt!'], swipe_id: 0 }];
  const config = {
    userName: 'Alice',
    persona: null,
    preset,
    presetName: 'p',
    wi: { ...DEFAULT_WI_SETTINGS, budgetPercent: 100 },
    regex: { global: [], preset: [], character: [] },
    layout: 'tail',
    toolMode: 'native',
    enabledTools: ['lore_search', 'lore_read', 'roll_dice'],
    loreMode: 'auto',
    lorePlacement: {},
    postProcessing: 'none',
    maxSteps: 4,
    request: {},
    maxContext: 50000,
    maxTokens: 500,
    model: 'scripted',
    api: 'test',
  } as SessionConfig;
  const events = new EventBus();
  const saved: number[] = [];
  const session = new ChatSession(character, { user_name: 'Alice', character_name: 'Knight', chat_metadata: { variables: {} } }, messages, 'chat', [{ name: 'W', source: 'character', entries }], config, {
    stream,
    persist: async s => void saved.push(s.messages.length),
    events,
    globals: () => ({}),
    extraTools: () => [
      { name: 'lore_read', description: 'Extension provided reader', parameters: {}, run: async () => 'Silver hurts dragons.' },
      { name: 'roll_dice', description: 'Extension provided dice', parameters: {}, run: async () => '4' },
    ],
    ...deps,
  });
  return { session, events, saved };
}

describe('ChatSession.generate', () => {
  it('runs tools, pins lore and emits ST events; leaves MVU to the card script', async () => {
    const { stream, requests } = scriptedStream([
      [
        { type: 'tool_call', index: 0, id: 'c1', name: 'lore_read', argsDelta: '{"ids":["W#2"]}' },
        { type: 'done', finishReason: 'tool_calls' },
      ],
      [
        { type: 'text', delta: 'The dragon flees from silver. ' },
        { type: 'text', delta: "<UpdateVariable>_.add('主角.金币', 5);//loot</UpdateVariable>" },
        { type: 'usage', input: 100, output: 20, cached: 60 },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const { session, events } = makeSession(stream);
    const fired: string[] = [];
    for (const e of [tavern_events.MESSAGE_SENT, tavern_events.GENERATION_STARTED, tavern_events.MESSAGE_RECEIVED, tavern_events.GENERATION_ENDED]) {
      events.on(e, () => void fired.push(e));
    }

    await session.send('I see a dragon!');
    const reply = session.messages.at(-1)!;
    expect(reply.mes).toContain('The dragon flees from silver.');
    // update commands are the card's MVU script's business: the session neither parses nor rewrites them
    expect(reply.mes).toContain("<UpdateVariable>_.add('主角.金币', 5);//loot</UpdateVariable>");
    expect(reply.mes).not.toContain('<StatusPlaceHolderImpl/>');
    expect(getMessageVariables(session.messages[0])?.stat_data).toBeUndefined();
    expect(getMessageVariables(reply)?.stat_data).toBeUndefined();
    expect(requests[0].tools?.map(t => t.name)).not.toContain('state_update');

    expect(session.messages[2].extra?.tool_invocations?.[0].name).toBe('lore_read');
    expect(session.messages[1].extra?.mytavern?.lore?.map(l => l.id)).toEqual(['W#1']);
    expect(reply.extra?.agent?.usage).toEqual({ input: 100, output: 20, cached: 60 });

    // second request carried the tool result back to the model
    expect(requests[1].messages.some(m => m.role === 'tool' && m.content.includes('Silver hurts dragons.'))).toBe(true);
    expect(fired).toEqual(expect.arrayContaining(['message_sent', 'generation_started', 'message_received', 'generation_ended']));

    // next turn: persisted lore sits before the reply in history; not injected again
    const { stream: s2, requests: r2 } = scriptedStream([[{ type: 'text', delta: 'More.' }, { type: 'done' }]]);
    (session as any).deps.stream = s2;
    await session.send('The dragon returns.');
    const msgs = r2[0].messages;
    const replyIdx = msgs.findIndex(m => m.content.startsWith('The dragon flees'));
    expect(msgs[replyIdx - 1].content).toContain('Silver hurts dragons.');
    expect(session.messages[4].extra?.agent?.injected).toBeUndefined();
  });

  it('falls back to the text tool protocol when native tools are rejected', async () => {
    let call = 0;
    const stream = async function* (req: LLMRequest): AsyncGenerator<LLMStreamEvent> {
      call++;
      if (req.tools?.length) {
        yield { type: 'error', message: '400 tools are not supported', status: 400 };
        return;
      }
      if (call === 2) {
        yield { type: 'text', delta: 'Let me roll. <tool_call>{"name": "roll_dice", "arguments": {"expr": "1d6"}}</tool_call> ignored tail' };
        yield { type: 'done' };
        return;
      }
      yield { type: 'text', delta: 'You rolled well.' };
      yield { type: 'done' };
    };
    const { session } = makeSession(stream);
    await session.send('roll for me');
    const reply = session.messages[session.messages.length - 1];
    expect(session.config.toolMode).toBe('text');
    expect(reply.mes).toContain('You rolled well.');
    expect(reply.mes).not.toContain('<tool_call>');
    expect(session.messages.find(m => m.extra?.tool_invocations)?.extra?.tool_invocations?.[0].name).toBe('roll_dice');
  });

  it('receives a step\'s text before its tools run, and keeps what listeners made of it (ST finalizeIntermediaryMessage)', async () => {
    const { stream } = scriptedStream([
      [{ type: 'text', delta: 'Which way?' }, { type: 'tool_call', index: 0, id: 'a', name: 'ask', argsDelta: '{}' }, { type: 'done', finishReason: 'tool_calls' }],
      [{ type: 'text', delta: 'Left it is.' }, { type: 'done' }],
    ]);
    const seen: string[] = [];
    const { session, events } = makeSession(stream, { extraTools: () => [
      { name: 'ask', description: 'Waits for the user', parameters: {}, run: async () => { seen.push('tool'); return 'left'; } },
    ] });
    const inherited: unknown[] = [];
    events.on(tavern_events.MESSAGE_RECEIVED, (id: number) => {
      const m = session.messages[id];
      seen.push(`received ${m.mes}`);
      inherited.push(getMessageVariables(m)?.stat_data);
      // what a variable framework does on receipt: edit the text and the message's variables
      m.mes += ' <StatusPlaceHolderImpl/>';
      m.variables = [{ stat_data: { turn: seen.length } }];
    });
    await session.send('go');
    expect(seen).toEqual(['received Which way?', 'tool', 'received Left it is.']);
    // the tool phase does not write the streamed text back over the received message
    expect(session.messages.find(m => m.mes.startsWith('Which way?'))!.mes).toBe('Which way? <StatusPlaceHolderImpl/>');
    // the next message starts from the variables the step got on receipt
    expect(inherited).toEqual([undefined, { turn: 1 }]);
  });
});

describe('a chat longer than the context window', () => {
  it('still sends a request when tools are on: the history makes room for their definitions', async () => {
    const { stream, requests } = scriptedStream([[{ type: 'text', delta: 'On we go.' }, { type: 'done', finishReason: 'stop' }]]);
    const big = { name: 'archive', description: 'Searches the royal archive for a record. '.repeat(200), parameters: { type: 'object', properties: { query: { type: 'string' } } }, run: async () => 'nothing' };
    const { session } = makeSession(stream, { extraTools: () => [big] });
    session.config.maxContext = 6000;
    for (let i = 0; i < 60; i++) session.messages.push({ name: i % 2 ? 'Knight' : 'Alice', is_user: i % 2 === 0, mes: `Turn ${i}. `.repeat(80) });
    await session.send('And then?');
    expect(session.lastError).toBeFalsy();
    expect(requests).toHaveLength(1);
    expect(requests[0].tools?.map(t => t.name)).toContain('archive');
    // the oldest turns are left out, the newest and the input are sent
    const sent = requests[0].messages.map(m => m.content).join('\n');
    expect(sent).not.toContain('Turn 0. ');
    expect(sent).toContain('Turn 59. ');
    expect(sent).toContain('And then?');
    expect(session.messages.at(-1)?.mes).toBe('On we go.');
  });
});

describe('conversation lifecycle', () => {
  const answer: LLMStreamEvent[] = [{ type: 'text', delta: 'Answer' }, { type: 'done' }];
  const call = (name: string, id = 'c'): LLMStreamEvent[] => [{ type: 'tool_call', index: 0, id, name, argsDelta: '{}' }, { type: 'done' }];

  it('registers no built-in tools', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream, { extraTools: undefined });
    await session.send('Hi');
    expect(requests[0].tools).toBeUndefined();
  });

  it('re-evaluates registered tools and lifecycle hooks for every request', async () => {
    let enabled = false;
    const { stream, requests } = scriptedStream([call('enable'), call('next', 'c2'), answer]);
    const { session, events } = makeSession(stream, { extraTools: () => [
      { name: 'enable', description: '', parameters: {}, shouldRegister: () => !enabled, run: () => { enabled = true; return 'enabled'; } },
      { name: 'next', description: '', parameters: {}, shouldRegister: async () => enabled, run: () => 'result' },
    ] });
    let settings = 0;
    events.on(tavern_events.CHAT_COMPLETION_SETTINGS_READY, () => { settings++; });
    await session.send('Go');
    expect(requests.map(r => r.tools?.map(t => t.name))).toEqual([['enable'], ['next'], ['next']]);
    expect(settings).toBe(3);
    expect(requests[2].messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['c', 'c2']);
  });

  it('stops between tools, saves completed results and never starts another request', async () => {
    let second = 0;
    let session: ChatSession;
    const snapshots: ChatMessage[][] = [];
    const { stream, requests } = scriptedStream([[...call('stop').slice(0, 1), { type: 'tool_call', index: 1, id: 'c2', name: 'second', argsDelta: '{}' }, { type: 'done' }], answer]);
    ({ session } = makeSession(stream, { extraTools: () => [
      { name: 'stop', description: '', parameters: {}, run: () => { session.stop(); return 'saved result'; } },
      { name: 'second', description: '', parameters: {}, run: () => { second++; return 'bad'; } },
    ], persist: async s => { snapshots.push(structuredClone(s.messages)); } }));
    await session.send('Go');
    expect(second).toBe(0);
    expect(requests).toHaveLength(1);
    const record = session.messages.find(m => m.extra?.tool_invocations);
    expect(record?.extra?.tool_invocations?.map(c => c.result)).toEqual(['saved result', 'Error: Cancelled before execution']);
    expect(snapshots.some(chat => chat.some(m => m.extra?.mytavern?.audit?.some(c => c.status === 'running')))).toBe(true);
    const preview = await session.preview();
    expect(preview.messages.filter(m => m.role === 'tool')).toHaveLength(2);
  });

  it('retains successful tool history when a later request fails', async () => {
    const { stream } = scriptedStream([call('lore_read'), [{ type: 'error', message: 'network unavailable', status: 503 }]]);
    const { session } = makeSession(stream);
    await expect(session.send('dragon')).rejects.toThrow('network unavailable');
    const preview = await session.preview();
    expect(preview.messages.find(m => m.role === 'tool')?.content).toBe('Silver hurts dragons.');
  });

  it('keeps tool histories scoped to their swipe candidate', async () => {
    const { stream, requests } = scriptedStream([call('lore_read', 'old'), answer, call('roll_dice', 'new'), [{ type: 'text', delta: 'New answer' }, { type: 'done' }]]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('swipe');
    expect(requests[2].messages.some(m => m.tool_call_id === 'old')).toBe(false);
    expect(requests[3].messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['new']);
    let preview = await session.preview();
    expect(preview.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['new']);
    await session.setSwipe(session.messages.length - 1, 0);
    preview = await session.preview();
    expect(preview.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['old']);
    expect(session.messages.at(-1)?.mes).toBe('Answer');
  });

  it('regeneration removes the replaced tool operation from the active history', async () => {
    const { stream } = scriptedStream([call('lore_read'), answer, answer]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('regenerate');
    expect((await session.preview()).messages.some(m => m.role === 'tool')).toBe(false);
  });

  const say = (text: string): LLMStreamEvent[] => [{ type: 'text', delta: text }, { type: 'done' }];
  const textThenCall = (text: string, name: string, id: string): LLMStreamEvent[] => [{ type: 'text', delta: text }, ...call(name, id)];
  const toolIds = async (session: ChatSession) => (await session.preview()).messages.filter(m => m.role === 'tool').map(m => m.tool_call_id);

  it('a swipe whose first step writes text keeps the swipes on the final message alone', async () => {
    const { stream } = scriptedStream([textThenCall('Look A', 'lore_read', 'old'), say('Final A'), textThenCall('Look B', 'roll_dice', 'new'), say('Final B')]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('swipe');
    const reply = session.messages.at(-1)!;
    const step = session.messages.findIndex(m => m.mes === 'Look B');
    expect(session.messages[step].swipes).toEqual(['Look B']);
    expect(reply.swipes).toEqual(['Final A', 'Final B']);
    await session.editMessage(step, 'Look B, edited');
    expect(reply.swipes).toEqual(['Final A', 'Final B']);
    await session.setSwipe(session.messages.length - 1, 0);
    expect(await toolIds(session)).toEqual(['old']);
  });

  it('deleting a swipe of an agent reply deletes that swipe\'s steps and tool floors', async () => {
    const { stream } = scriptedStream([call('lore_read', 'old'), say('Final A'), textThenCall('Look B', 'roll_dice', 'new'), say('Final B')]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('swipe');
    session.deleteSwipe(session.messages.length - 1, 1);
    expect(session.messages.map(m => m.mes)).toEqual(['Halt!', 'dragon', expect.stringContaining('lore_read'), 'Final A']);
    expect(await toolIds(session)).toEqual(['old']);
  });

  it('deleting the final message of a swiped agent reply drops the steps of its other swipes', async () => {
    const { stream } = scriptedStream([call('lore_read', 'old'), say('Final A'), call('roll_dice', 'new'), say('Final B')]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('swipe');
    await session.deleteMessages(session.messages.length - 1, 1);
    expect(session.messages).toHaveLength(3);
    expect(await toolIds(session)).toEqual(['new']);
  });

  it('records of a reply with no final message count only for its latest swipe', async () => {
    const { stream } = scriptedStream([call('lore_read', 'old'), say('Final A'), call('roll_dice', 'new'), say('Final B')]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('swipe');
    // as a script deleting the message directly, or between two steps of a swipe
    session.messages.pop();
    expect(await toolIds(session)).toEqual(['new']);
  });

  it('keeps what a tool call changes on the call, and names the messages each operation leaves behind', async () => {
    let session!: ChatSession;
    const { stream } = scriptedStream([call('write', 'w1'), say('Final A'), call('write', 'w2'), say('Final B')]);
    ({ session } = makeSession(stream, { extraTools: () => [{ name: 'write', description: '', parameters: {}, run: () => {
      const vars = (session.header.chat_metadata.variables ??= {});
      vars.todo = [...(vars.todo ?? []), 'step'];
      // as the app records a write to a world book
      recordChange(session.activeToolCall!, { resource: { kind: 'world', name: 'W' }, type: 'edit', values: [] });
      return 'ok';
    } }] }));
    await session.send('go');
    const calls = session.messages.find(m => m.extra?.tool_invocations)?.extra?.mytavern?.audit;
    expect(calls?.[0].changes?.map(c => c.resource.kind)).toEqual(['world', 'chatvars']);
    expect(calls?.[0].changes?.[1].values).toEqual([{ path: ['todo'], had: false, after: valueHash(['step']) }]);
    expect(session.activeToolCall).toBeUndefined();
    await session.generate('swipe');
    const reply = session.messages.length - 1;
    // a new swipe replaces the shown one's; regenerating drops every swipe's
    expect(changesOf(session.shownSwipe(reply)).map(c => c.resource.kind)).toEqual(['world', 'chatvars']);
    expect(changesOf(session.regenerateTarget(), { swipes: true })).toHaveLength(4);
    // deleting the reply keeps the shown swipe's tool floor and drops the other swipe's
    expect(session.removedBy(reply, 1)).toHaveLength(2);
    expect(changesOf(session.removedBy(reply, 1), { swipes: true }).map(c => c.at)).toEqual(changesOf(session.messages.slice(2, 3)).map(c => c.at));
  });

  it('continuing a swiped reply into tool calls keeps its swipes on the final message', async () => {
    const { stream } = scriptedStream([say('First'), say('Second'), textThenCall(' more', 'roll_dice', 'c'), say('Tail')]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('swipe');
    await session.generate('continue');
    const reply = session.messages.at(-1)!;
    expect(reply.swipes).toEqual(['First', 'Tail']);
    expect(session.messages.find(m => m.mes === 'Second more')?.swipes).toEqual(['Second more']);
    await session.setSwipe(session.messages.length - 1, 0);
    expect(reply.mes).toBe('First');
    const preview = await session.preview();
    expect(preview.messages.some(m => m.role === 'tool' || String(m.content).includes('Second more'))).toBe(false);
  });

  it('a swipe stopped after its tool calls stays a reply that can be swiped back', async () => {
    let session: ChatSession;
    const { stream } = scriptedStream([answer, call('stop')]);
    ({ session } = makeSession(stream, { extraTools: () => [{ name: 'stop', description: '', parameters: {}, run: () => { session.stop(); return 'stopped'; } }] }));
    await session.send('dragon');
    await session.generate('swipe');
    const reply = session.messages.at(-1)!;
    expect(reply.is_system).toBeFalsy();
    expect(reply.swipes).toHaveLength(2);
    await session.swipe(session.messages.length - 1, 'left');
    expect(reply.mes).toBe('Answer');
    expect(reply.is_system).toBeFalsy();
  });

  it('editing old user content never regenerates or deletes later messages; branches copy attachments', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    const reply = structuredClone(session.messages.at(-1));
    const attached = structuredClone(session.messages[1].extra?.mytavern?.lore);
    await session.editMessage(1, 'Edited');
    expect(requests).toHaveLength(1);
    expect(session.messages.at(-1)).toEqual(reply);
    expect(session.messages[1].extra?.mytavern?.lore).toEqual(attached);
    const branch = branchMessages(session.messages, 1);
    expect(branch).toHaveLength(2);
    branch[1].extra!.mytavern!.lore![0].content = 'branch edit';
    expect(session.messages[1].extra?.mytavern?.lore).toEqual(attached);
  });

  it('preview isolates macro variables and never invokes extension hooks, predicates or filters', async () => {
    const { stream } = scriptedStream([answer]);
    let effects = 0;
    const { session, events } = makeSession(stream, { extraTools: () => { effects++; return []; }, customMacros: () => { effects++; return new Map(); } });
    session.config.preset = structuredClone(preset);
    session.config.preset.prompts![0].content = '{{incvar::count}} {{getvar::count}}';
    session.setExtensionPrompt('test', 'X', 1, 0, false, 0, () => { effects++; return true; });
    events.on(tavern_events.GENERATE_AFTER_DATA, () => { effects++; });
    const before = structuredClone(session.header);
    await session.preview();
    await session.preview();
    expect(session.header).toEqual(before);
    expect(effects).toBe(0);
  });

  it('quiet and prepared prompts leave main-chat messages, lore timers and extension prompts intact', async () => {
    const { stream } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    await session.sendUserMessage('dragon');
    const before = structuredClone({ header: session.header, messages: session.messages });
    session.generating = true; // background generation may overlap a foreground operation
    expect(await session.generate('quiet', { quietPrompt: 'Summarize' })).toBe('Answer');
    await session.prepareOpenAIMessages({ messages: [{ role: 'user', content: 'custom' }] });
    expect({ header: session.header, messages: session.messages }).toEqual(before);
    expect(session.extensionPrompts).toEqual({});
    session.generating = false;
  });

  it('preserves structured message blocks and request settings from ST hooks', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session, events } = makeSession(stream);
    events.on(tavern_events.CHAT_COMPLETION_SETTINGS_READY, (data: any) => {
      data.top_k = 17;
      data.json_schema = { name: 'answer', schema: { type: 'object' } };
      data.messages.push({ role: 'user', content: [{ type: 'text', text: 'See' }, { type: 'image_url', image_url: { url: 'https://example.test/image.png' } }] });
    });
    await session.send('Hello');
    expect(requests[0].top_k).toBe(17);
    expect(requests[0].json_schema).toEqual({ name: 'answer', schema: { type: 'object' } });
    expect(requests[0].messages.at(-1)?.blocks).toHaveLength(2);
  });

  it('drops messages a request hook left empty, keeping their cache breakpoint', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session, events } = makeSession(stream);
    events.on(tavern_events.CHAT_COMPLETION_SETTINGS_READY, (data: any) => {
      // like prompt template entries whose condition is off: the text renders to nothing
      data.messages.push({ role: 'user', content: 'KEPT' }, { role: 'user', content: '' }, { role: 'system', content: '  \n', cache: true });
    });
    await session.send('Hello');
    const sent = requests[0].messages;
    expect(sent.some(m => !m.content.trim() && !m.tool_calls?.length && m.role !== 'tool')).toBe(false);
    expect(sent.at(-1)).toMatchObject({ content: 'KEPT', cache: true });
  });

  it('does not retry unrelated HTTP errors as text tool calls', async () => {
    const { stream, requests } = scriptedStream([[{ type: 'error', message: 'invalid context length', status: 400 }]]);
    const { session } = makeSession(stream);
    await expect(session.send('Hi')).rejects.toThrow('invalid context length');
    expect(requests).toHaveLength(1);
  });

  it('continue retains the current candidate tool history', async () => {
    const { stream, requests } = scriptedStream([call('lore_read'), answer, [{ type: 'text', delta: ' continued' }, { type: 'done' }]]);
    const { session } = makeSession(stream);
    await session.send('dragon');
    await session.generate('continue');
    expect(session.messages.at(-1)?.mes).toBe('Answer continued');
    expect(requests[2].messages.filter(m => m.role === 'tool')).toHaveLength(1);
    expect((await session.preview()).messages.filter(m => m.role === 'tool')).toHaveLength(1);
  });

  it('joins a continuation with the continue postfix, and adds nothing when the continuation is empty', async () => {
    const { stream } = scriptedStream([[{ type: 'text', delta: 'Answer' }, { type: 'done' }], [{ type: 'text', delta: 'continued' }, { type: 'done' }], [{ type: 'done' }]]);
    const { session } = makeSession(stream);
    session.config.continuePostfix = '\n';
    session.config.toolMode = 'off';
    await session.send('Hi');
    await session.generate('continue');
    expect(session.messages.at(-1)?.mes).toBe('Answer\ncontinued');
    await session.generate('continue');
    expect(session.messages.at(-1)?.mes).toBe('Answer\ncontinued');
  });

  it('rejects prompt-hook reentry promptly and releases its preparation context', async () => {
    const { stream } = scriptedStream([answer]);
    let scopes = 0;
    const { session, events } = makeSession(stream, { enterPromptContext: () => { scopes++; return () => { scopes--; }; } });
    let rejected = false;
    events.on(tavern_events.CHAT_COMPLETION_PROMPT_READY, async () => {
      await expect(session.generate('quiet')).rejects.toThrow('Prompt preparation is already running');
      rejected = true;
    });
    await session.send('Hi');
    expect(rejected).toBe(true);
    expect(scopes).toBe(0);
  });

  it('lets script requests sent at once prepare in turn; one waiting on a preparation that never ends is refused', async () => {
    const { stream } = scriptedStream([answer]);
    let inside = 0, most = 0;
    const { session } = makeSession(stream, { enterPromptContext: () => { inside++; most = Math.max(most, inside); return () => { inside--; }; } });
    const [a, b, c] = [session.createRequestContext(), session.createRequestContext(), session.createRequestContext()];
    const order: string[] = [];
    const prepare = async (s: ChatSession, name: string) => {
      const release = await s.queuePromptPreparation();
      order.push(name);
      await new Promise(r => setTimeout(r, 5));
      release();
    };
    await Promise.all([prepare(a, 'a'), prepare(b, 'b'), prepare(c, 'c')]);
    expect([order, most, inside]).toEqual([['a', 'b', 'c'], 1, 0]);
    // the chat's own generation still refuses at once while one prepares
    const release = await a.queuePromptPreparation();
    expect(() => session.beginPromptPreparation()).toThrow('Prompt preparation is already running');
    // a holder that doesn't let go (a hook generating from inside its own preparation): refused, not left hanging
    await expect(b.queuePromptPreparation(20)).rejects.toThrow('Prompt preparation is already running');
    release();
    (await c.queuePromptPreparation(20))();
    expect(inside).toBe(0);
  });

  it('serializes immutable save snapshots', async () => {
    const { stream } = scriptedStream([answer]);
    let release!: () => void;
    const firstWrite = new Promise<void>(r => { release = r; });
    const saved: string[] = [];
    let calls = 0;
    const { session } = makeSession(stream, { persist: async s => { if (++calls === 1) await firstWrite; saved.push(s.messages[0].mes); } });
    const first = session.flush();
    session.messages[0].mes = 'Changed';
    const second = session.flush();
    release(); await Promise.all([first, second]);
    expect(saved).toEqual(['Halt!', 'Changed']);
  });

  it('preserves script-owned data written during a tool-only step', async () => {
    const { stream } = scriptedStream([call('update'), answer]);
    let session: ChatSession;
    ({ session } = makeSession(stream, { extraTools: () => [{ name: 'update', description: '', parameters: {}, run: () => {
      const target = session.messages.at(-1)!;
      target.variables = [{ stat_data: { coins: 12 } }];
      target.extra!.script_owned = { touched: true };
      return 'Updated by original script';
    } }] }));
    await session.send('Hi');
    expect(getMessageVariables(session.messages.at(-1)!)?.stat_data).toEqual({ coins: 12 });
    expect(session.messages.at(-1)?.extra?.script_owned).toEqual({ touched: true });
  });
});

describe('shared in-chat lifecycles', () => {
  const answer: LLMStreamEvent[] = [{ type: 'text', delta: 'Answer' }, { type: 'done' }];
  const call: LLMStreamEvent[] = [{ type: 'tool_call', index: 0, id: 'lifecycle-tool', name: 'lore_read', argsDelta: '{}' }, { type: 'done' }];
  const snapshots = (r: Pick<LLMRequest, 'messages'>) => r.messages.filter(m => m.sourceId?.startsWith('history-entry:'));
  function configure(session: ChatSession, lifecycle?: 'persistent' | 'turn', depth = 0) {
    session.config.preset = structuredClone(preset);
    session.config.preset.prompts.push({ identifier: 'snapshot', name: 'Snapshot', role: 'system',
      content: '{{incvar::builds}}PRESET {{lastUserMessage}}', injection_position: 1, injection_depth: depth, mytavern: { lifecycle } });
    session.config.preset.prompt_order[0].order.push({ identifier: 'snapshot', enabled: true });
    session.books.push({ name: 'Lifecycle', source: 'chat', entries: [normalizeWorldEntry({ uid: 0, constant: true,
      position: 4, depth, role: 1, content: '{{incvar::loreBuilds}}LORE {{lastUserMessage}}', mytavern: { lifecycle } }, 0)] });
  }

  it('defaults both sources to single-turn, renders once and retains sent template results through tool steps', async () => {
    const { stream, requests } = scriptedStream([call, answer]);
    const saved: ChatMessage[][] = [];
    const { session, events } = makeSession(stream, { persist: async s => { saved.push(structuredClone(s.messages)); } });
    configure(session);
    let rendered = 0;
    events.on(tavern_events.CHAT_COMPLETION_SETTINGS_READY, (data: any) => {
      for (const m of snapshots(data)) if (!m.frozen) {
        rendered++;
        m.content += ' rendered';
        m.blocks = [{ type: 'text', text: m.content }];
      }
    });
    await session.send('dragon');
    expect(rendered).toBe(2);
    expect(session.header.chat_metadata.variables).toMatchObject({ builds: 1, loreBuilds: 1 });
    expect(snapshots(requests[0]).map(m => [m.role, m.content])).toEqual([['user', '1LORE dragon rendered'], ['system', '1PRESET dragon rendered']]);
    expect(snapshots(requests[1]).every(m => m.frozen)).toBe(true);
    expect(snapshots(requests[1]).map(m => m.blocks)).toEqual(snapshots(requests[0]).map(m => m.blocks));
    const toolAt = requests[1].messages.findIndex(m => m.tool_calls);
    expect(requests[1].messages.findIndex(m => m.content === '1PRESET dragon rendered')).toBeLessThan(toolAt);
    expect(saved[0].find(m => m.is_user)?.extra?.mytavern?.historyEntries).toHaveLength(2);
    await session.send('next');
    expect(snapshots(requests.at(-1)!).map(m => m.content)).toEqual(['2LORE next rendered', '2PRESET next rendered']);
    expect(session.header.chat_metadata.variables).toMatchObject({ builds: 2, loreBuilds: 2 });
  });

  it('persistent preset prompts add one snapshot each turn, a world entry one while the history holds it; old values stay when disabled', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    configure(session, 'persistent');
    await session.send('first');
    await session.send('second');
    expect(snapshots(requests[1]).map(m => m.content)).toEqual(['1LORE first', '1PRESET first', '2PRESET second']);
    const list = requests[1].messages.map(m => m.content);
    expect(list.indexOf('1PRESET first')).toBeLessThan(list.indexOf('Answer'));
    session.config.preset.prompt_order[0].order.find(p => p.identifier === 'snapshot')!.enabled = false;
    session.books.find(b => b.name === 'Lifecycle')!.entries[0].disable = true;
    await session.send('third');
    expect(snapshots(requests[2]).map(m => m.content)).toEqual(snapshots(requests[1]).map(m => m.content));
    expect(session.header.chat_metadata.variables).toMatchObject({ builds: 2, loreBuilds: 1 });
  });

  it('counts individual messages for both depths and freezes the insertion boundary within the turn', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    await session.send('earlier');
    session.messages.push({ name: 'Knight', is_user: false, mes: 'Second assistant message' });
    configure(session, 'turn', 2);
    await session.send('now');
    const texts = requests.at(-1)!.messages.map(m => m.content);
    expect(texts.indexOf('1PRESET now')).toBeGreaterThan(texts.indexOf('Answer'));
    expect(texts.indexOf('1PRESET now')).toBeLessThan(texts.indexOf('Second assistant message'));
    expect(texts.indexOf('1LORE now')).toBeLessThan(texts.indexOf('Second assistant message'));
    await session.generate('continue');
    const continued = requests.at(-1)!.messages.map(m => m.content);
    expect(continued.indexOf('1PRESET now')).toBeLessThan(continued.indexOf('Second assistant message'));
    expect(snapshots(requests.at(-1)!)).toHaveLength(2);
  });

  it('restores single-turn snapshots on reload and branching without evaluating them again', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    configure(session);
    await session.send('first');
    const original = structuredClone(session.messages[1].extra!.mytavern!.historyEntries!);
    await session.send('second');
    const reloaded = new ChatSession(character, JSON.parse(JSON.stringify(session.header)), JSON.parse(JSON.stringify(session.messages)), 'reload', [], structuredClone(session.config), {
      stream, events: new EventBus(), persist: async () => {}, globals: () => ({}),
    });
    const restored = await reloaded.preview();
    expect(snapshots(restored).map(m => m.content)).toEqual(snapshots(requests[1]).map(m => m.content));
    reloaded.messages = branchMessages(reloaded.messages, 1);
    const branch = await reloaded.preview();
    expect(snapshots(branch).map(m => m.content)).toEqual(['1LORE first', '1PRESET first']);
    expect(session.messages[1].extra!.mytavern!.historyEntries).toEqual(original);
  });

  it('keeps the same snapshot for edits, continue, swipe and regenerate; configuration edits apply next turn', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    configure(session);
    await session.send('first');
    await session.editMessage(1, 'edited');
    session.config.preset.prompts.find(p => p.identifier === 'snapshot')!.content = 'CHANGED';
    session.books.find(b => b.name === 'Lifecycle')!.entries[0].content = 'CHANGED_LORE';
    for (const type of ['continue', 'swipe', 'regenerate'] as const) {
      await session.generate(type);
      expect(snapshots(requests.at(-1)!).map(m => m.content)).toEqual(['1LORE first', '1PRESET first']);
    }
    await session.send('next');
    expect(snapshots(requests.at(-1)!).map(m => m.content)).toEqual(['CHANGED_LORE', 'CHANGED']);
  });

  it('expires a single-turn snapshot even if its source no longer activates in the next turn', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    configure(session);
    const entry = session.books.find(b => b.name === 'Lifecycle')!.entries[0];
    entry.constant = false; entry.key = ['activate']; entry.scanDepth = 1;
    await session.send('activate');
    expect(snapshots(requests[0])).toHaveLength(1);
    expect(requests[0].messages.some(m => m.content === '1LORE activate')).toBe(true);
    session.config.preset.prompt_order[0].order.find(p => p.identifier === 'snapshot')!.enabled = false;
    await session.send('different');
    expect(snapshots(requests[1])).toEqual([]);
    expect(requests[1].messages.some(m => m.content.includes('LORE activate'))).toBe(false);
  });

  it.each(['turn', 'persistent'] as const)('applies %s lifecycle and identity to green entries independently of stored position and depth', async lifecycle => {
    const { stream, requests } = scriptedStream([call, answer]);
    const { session, events } = makeSession(stream);
    session.books.push({ name: 'GreenLifecycle', source: 'chat', entries: [normalizeWorldEntry({ uid: 0,
      key: ['activate'], scanDepth: 1, position: 4, depth: 99, role: 2,
      content: '{{incvar::greenBuilds}}GREEN {{lastUserMessage}}', mytavern: { lifecycle } }, 0)] });
    const green = (r: Pick<LLMRequest, 'messages'>) => r.messages.filter(m => m.sourceId?.startsWith('lore-GreenLifecycle#0:'));
    events.on(tavern_events.CHAT_COMPLETION_SETTINGS_READY, (data: any) => {
      for (const m of green(data)) if (!m.frozen) m.content += ' rendered';
    });
    await session.send('activate first');
    expect(green(requests[0]).map(m => [m.role, m.content])).toEqual([['assistant', '1GREEN activate first rendered']]);
    expect(requests[0].messages.indexOf(green(requests[0])[0])).toBeGreaterThan(requests[0].messages.findIndex(m => m.content === 'activate first'));
    expect(green(requests[1]).map(m => m.content)).toEqual(['1GREEN activate first rendered']);
    expect(green(requests[1]).every(m => m.frozen)).toBe(true);
    await session.send('activate second');
    // a persistent entry the history still holds is not added (or rendered) again
    const expected = lifecycle === 'persistent' ? ['1GREEN activate first rendered'] : ['2GREEN activate second rendered'];
    const builds = lifecycle === 'persistent' ? 1 : 2;
    expect(green(requests.at(-1)!).map(m => m.content)).toEqual(expected);
    expect(session.header.chat_metadata.variables?.greenBuilds).toBe(builds);
    expect(session.messages.filter(m => m.is_user).flatMap(m => m.extra?.mytavern?.lore ?? []).map(l => l.lifecycle)).toEqual(lifecycle === 'persistent' ? [lifecycle] : [lifecycle, lifecycle]);
    await session.send('different');
    expect(green(requests.at(-1)!).map(m => m.content)).toEqual(lifecycle === 'persistent' ? expected : []);
    expect(session.header.chat_metadata.variables?.greenBuilds).toBe(builds);
  });

  it('does not persist previews and retains rendered snapshots after a failed API request', async () => {
    const { stream, requests } = scriptedStream([[{ type: 'error', message: 'unavailable', status: 503 }], answer]);
    const { session } = makeSession(stream);
    configure(session);
    await session.sendUserMessage('input');
    await session.preview();
    expect(session.messages[1].extra!.mytavern!.historyEntries).toBeUndefined();
    expect(session.header.chat_metadata.variables?.builds).toBeUndefined();
    await expect(session.generate('normal')).rejects.toThrow('unavailable');
    expect(session.messages[1].extra!.mytavern!.historyEntries).toHaveLength(2);
    await session.generate('normal');
    expect(snapshots(requests[1]).map(m => m.content)).toEqual(snapshots(requests[0]).map(m => m.content));
    expect(session.header.chat_metadata.variables).toMatchObject({ builds: 1, loreBuilds: 1 });
  });

  it('honors assistant identity and does not evaluate an empty preset snapshot again in the same turn', async () => {
    const { stream, requests } = scriptedStream([call, answer]);
    let emptyBuilds = 0;
    const { session } = makeSession(stream, { customMacros: () => new Map([['emptybuild', () => { emptyBuilds++; return ''; }]]) });
    configure(session);
    session.config.preset.prompts.find(p => p.identifier === 'snapshot')!.role = 'assistant';
    session.config.preset.prompts.push({ identifier: 'empty', role: 'system', content: '{{emptybuild}}', injection_position: 1, injection_depth: 0 });
    session.config.preset.prompt_order[0].order.push({ identifier: 'empty', enabled: true });
    session.books.find(b => b.name === 'Lifecycle')!.entries.push(normalizeWorldEntry({ uid: 1, constant: true, position: 4, depth: 0, content: '{{emptybuild}}' }, 1));
    await session.send('input');
    expect(snapshots(requests[0]).find(m => m.content === '1PRESET input')?.role).toBe('assistant');
    expect(emptyBuilds).toBe(2);
    expect(session.messages[1].extra!.mytavern!.historyEntries?.find(e => e.key === 'preset:empty')?.messages).toEqual([]);
    expect(session.messages[1].extra!.mytavern!.historyEntries?.find(e => e.key === 'lore:Lifecycle#1')?.messages).toEqual([]);
  });

  it('prepares a prompt from what an extension gives, as ST prepareOpenAIMessages', async () => {
    const { stream } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    await session.sendUserMessage('dragon');
    const before = structuredClone({ header: session.header, messages: session.messages });
    // the chat newest first, as ST setOpenAIMessages makes it
    const messages = await session.prepareOpenAIMessages({
      charDescription: 'A given knight.', worldInfoBefore: 'Given lore.', bias: 'Well,',
      messages: [{ role: 'user', content: 'now' }, { role: 'assistant', content: 'earlier', name: 'Knight' }],
    });
    expect(messages.map(m => [m.role, m.content])).toEqual([
      ['system', 'You are Knight.'],
      ['system', 'Given lore.'],
      ['system', 'A given knight.'],
      ['system', '[Start a new Chat]'],
      ['assistant', 'earlier'],
      ['user', 'now'],
      ['assistant', 'Well,'],
    ]);
    const text = messages.map(m => m.content).join('\n');
    // not the card's description, nor the scanned lore (the dragon entry), nor the stored chat
    expect(text).not.toContain('A knight.');
    expect(text).not.toContain('Dragons hoard gold.');
    expect(text).not.toContain('Halt!');
    expect({ header: session.header, messages: session.messages }).toEqual(before);
  });

  it('leaves the extension prompts ST\'s Generate sets itself to the generation, except in a prepared prompt', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    session.setExtensionPrompt('2_floating_prompt', 'STALE NOTE', 1, 0, false, 0);
    session.setExtensionPrompt('customDepthWI-0-0', 'STALE DEPTH', 1, 0, false, 0);
    session.setExtensionPrompt('mine', 'MY PROMPT', 1, 0, false, 0);
    await session.send('hello');
    const sent = requests[0].messages.map(m => m.content).join('\n');
    expect(sent).toContain('MY PROMPT');
    expect(sent).not.toContain('STALE');
    const prepared = (await session.prepareOpenAIMessages({ messages: [{ role: 'user', content: 'hi' }] })).map(m => m.content).join('\n');
    expect(prepared).toContain('STALE NOTE');
    expect(prepared).toContain('STALE DEPTH');
  });

  it('leaves relative preset prompts evaluated per request', async () => {
    const { stream, requests } = scriptedStream([call, answer]);
    const { session } = makeSession(stream);
    configure(session);
    session.config.preset.prompts.find(p => p.identifier === 'snapshot')!.injection_position = 0;
    await session.send('input');
    expect(session.header.chat_metadata.variables?.builds).toBe(2);
    expect(requests[1].messages.at(-1)?.content).toBe('2PRESET input');
  });
});

describe('generation interceptors', () => {
  const reply = (text: string) => scriptedStream([[{ type: 'text', delta: text }, { type: 'done', finishReason: 'stop' }]]);
  const sent = (req: LLMRequest) => req.messages.map(m => m.content).join('\n');

  it('edit a copy of the prompt chat, in order, without touching the saved chat', async () => {
    const { stream, requests } = reply('Ok.');
    const seen: Array<[number, string]> = [];
    const { session } = makeSession(stream, {
      interceptors: () => [
        (chat, contextSize, _abort, type) => {
          seen.push([contextSize, type]);
          chat.at(-1)!.mes = 'EDITED INPUT';
          chat.splice(chat.length - 1, 0, { name: 'Note', is_user: false, is_system: false, mes: 'INSERTED NOTE' });
        },
        chat => void seen.push([chat.length, 'second']),
      ],
    });
    await session.send('original input');
    expect(seen).toEqual([[49500, 'normal'], [3, 'second']]);
    expect(sent(requests[0])).toContain('EDITED INPUT');
    expect(sent(requests[0])).toContain('INSERTED NOTE');
    expect(sent(requests[0])).not.toContain('original input');
    expect(session.messages.map(m => m.mes)).toEqual(['Halt!', 'original input', 'Ok.']);
  });

  it('chat macros read the chat itself, not the interceptors\' copy (ST: chat vs coreChat)', async () => {
    const { stream, requests } = reply('Ok.');
    const { session } = makeSession(stream, {
      // as LittleWhiteBox's planner marks its slot: on the copy of the last user message only
      interceptors: () => [chat => { chat.at(-1)!.mes += ' [MARK]'; }],
    });
    session.config.preset = structuredClone(preset);
    session.config.preset.prompts![0].content = 'LAST={{lastUserMessage}} MSG={{lastMessage}}';
    await session.send('hello');
    const text = sent(requests[0]);
    expect(text).toContain('LAST=hello MSG=hello');
    expect(text.match(/\[MARK\]/g)).toHaveLength(1);
  });

  it('abort skips the generation; immediately also skips later interceptors', async () => {
    const { stream, requests } = reply('never');
    let later = 0;
    const { session } = makeSession(stream, { interceptors: () => [(_chat, _size, abort) => abort(true), () => void later++] });
    await session.send('hello');
    expect(requests).toHaveLength(0);
    expect(later).toBe(0);
    expect(session.messages.map(m => m.mes)).toEqual(['Halt!', 'hello']);
    expect(session.generating).toBe(false);

    const swiped = reply('first');
    let abortSwipe = false;
    const { session: s2 } = makeSession(swiped.stream, { interceptors: () => [(_chat, _size, stop) => { if (abortSwipe) stop(); }] });
    await s2.send('hi');
    abortSwipe = true;
    await s2.generate('swipe');
    expect(swiped.requests).toHaveLength(1);
    expect(s2.messages.at(-1)!.swipes).toEqual(['first']);
    abortSwipe = false;
    await s2.generate('swipe');
    expect(swiped.requests).toHaveLength(2);
    expect(s2.messages.at(-1)!.swipes).toHaveLength(2);
  });
});

describe('a reply taken up at a step its page left (core/generation-job.ts)', () => {
  const steps: LLMStreamEvent[][] = [
    [
      { type: 'tool_call', index: 0, id: 'c1', name: 'lore_read', argsDelta: '{"ids":["W#2"]}' },
      { type: 'done', finishReason: 'tool_calls' },
    ],
    [
      { type: 'text', delta: 'The dragon flees ' },
      { type: 'text', delta: 'from silver.' },
      { type: 'usage', input: 100, output: 20, cached: 60 },
      { type: 'done', finishReason: 'stop' },
    ],
  ];
  const strip = (messages: ChatMessage[]) => JSON.parse(JSON.stringify(messages, (k, v) => (/^(id|responseId|operationId|send_date|gen_started|gen_finished)$/.test(k) ? undefined : v)));

  it('comes out as the reply of a page that stayed, and sends no request for that step', async () => {
    const whole = scriptedStream(steps);
    const { session: stayed } = makeSession(whole.stream);
    await stayed.generate('normal', { userInput: 'Hi' });

    // a page that went while its first step's answer came: the chat it had saved, and what the step's request said
    let left: { messages: ChatMessage[]; reply: ReplyStep } | undefined;
    const { session: gone } = makeSession(async function* (_req: LLMRequest, _signal?: AbortSignal, meta?: { reply?: ReplyStep }) {
      left ??= { messages: structuredClone(gone.messages), reply: meta!.reply! };
      throw new Error('the page closed');
    });
    await gone.generate('normal', { userInput: 'Hi' }).catch(() => {});
    expect(left!.reply).toMatchObject({ type: 'normal', step: 0, index: 2, swipe: 0, tools: ['lore_read', 'roll_dice'] });
    expect(left!.messages[2].extra?.mytavern?.id).toBe(left!.reply.message);

    const rest = scriptedStream([steps[1]]);
    const { session: next, events } = makeSession(rest.stream);
    next.messages = left!.messages;
    const seen: string[] = [];
    for (const name of [tavern_events.GENERATION_STARTED, tavern_events.MESSAGE_RECEIVED, tavern_events.GENERATION_ENDED]) events.on(name, () => void seen.push(name));
    await next.generate(left!.reply.type, { resume: { reply: left!.reply, events: async function* () { for (const ev of steps[0]) yield ev; } } });
    expect(rest.requests).toHaveLength(1);
    expect(strip(next.messages)).toEqual(strip(stayed.messages));
    expect(seen).toEqual([tavern_events.GENERATION_STARTED, tavern_events.MESSAGE_RECEIVED, tavern_events.GENERATION_ENDED]);
  });
});

describe('the connection of a request', () => {
  it('goes with every step of a reply, beside the model that belongs to it', async () => {
    const steps: LLMStreamEvent[][] = [
      [{ type: 'tool_call', index: 0, id: 'c1', name: 'roll_dice', argsDelta: '{}' }, { type: 'done', finishReason: 'tool_calls' }],
      [{ type: 'text', delta: 'A four.' }, { type: 'done', finishReason: 'stop' }],
    ];
    const sent: Array<{ connection?: string; model?: string }> = [];
    const stream: SessionDeps['stream'] = async function* (req, _signal, meta) {
      const step = steps[sent.length];
      sent.push({ connection: meta?.connection, model: req.model });
      for (const ev of step) yield ev;
    };
    const { session } = makeSession(stream as (req: LLMRequest) => AsyncIterable<LLMStreamEvent>);
    session.config.connection = 'profile-a';
    session.config.request = { model: 'model-a' };
    await session.send('I roll the die');
    expect(sent).toEqual([{ connection: 'profile-a', model: 'model-a' }, { connection: 'profile-a', model: 'model-a' }]);
  });
});

describe('request hooks and tool records', () => {
  it('leave what a tool returned and the arguments of its call as they were', async () => {
    const { stream, requests } = scriptedStream([
      [{ type: 'tool_call', index: 0, id: 'c1', name: 'roll_dice', argsDelta: '{"note":"MACRO"}' }, { type: 'done', finishReason: 'tool_calls' }],
      [{ type: 'text', delta: 'Read.' }, { type: 'done', finishReason: 'stop' }],
      [{ type: 'text', delta: 'Again.' }, { type: 'done', finishReason: 'stop' }],
    ]);
    const { session, events } = makeSession(stream, {
      extraTools: () => [{ name: 'roll_dice', description: 'Reads a file', parameters: {}, run: async () => 'the file says MACRO' }],
    });
    // an extension that evaluates its macros in every message of the prompt, in place (as Tavern Helper does)
    const rewrite = (list: any[]) => {
      for (const m of list) {
        if (typeof m.content === 'string') m.content = m.content.replaceAll('MACRO', 'null');
        for (const call of m.tool_calls ?? []) call.arguments = call.arguments.replaceAll('MACRO', 'null');
      }
    };
    events.on(tavern_events.CHAT_COMPLETION_PROMPT_READY, (data: any) => rewrite(data.chat));
    events.on(tavern_events.CHAT_COMPLETION_SETTINGS_READY, (data: any) => rewrite(data.messages));

    await session.send('Tell me about MACRO');
    await session.send('And MACRO again');
    for (const req of requests.slice(1)) {
      expect(req.messages.find(m => m.role === 'tool')?.content, 'the result').toBe('the file says MACRO');
      expect(req.messages.find(m => m.tool_calls)?.tool_calls?.[0].arguments, 'the call').toBe('{"note":"MACRO"}');
    }
    // the rest of the prompt is the extension's to rewrite
    expect(requests[2].messages.filter(m => m.role === 'user').map(m => m.content)).toEqual(['Tell me about null', 'And null again']);
    // and the prompt as built, which a preview is compared with, is as it was before the hooks
    const built = (session as any).lastPrompt.built as Array<{ role: string; content: string }>;
    expect(built.filter(m => m.role === 'user').map(m => m.content)).toEqual(['Tell me about MACRO', 'And MACRO again']);
  });
});
