import { describe, expect, it } from 'vitest';
import { ChatSession, type SessionConfig, type SessionDeps } from '../src/core/session';
import { EventBus, tavern_events } from '../src/core/events';
import { normalizeWorldEntry } from '../src/core/st/card';
import { DEFAULT_WI_SETTINGS } from '../src/core/worldinfo/scan';
import { getMessageVariables } from '../src/core/st/chat';
import type { LLMRequest, LLMStreamEvent } from '../src/core/llm/types';
import type { Character, ChatMessage, Preset } from '../src/core/st/types';
import { branchMessages } from '../src/core/st/history';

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
    characterVars: () => ({}),
    presetVars: () => ({}),
    scriptVars: () => ({}),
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

  it('quiet and custom prompts leave main-chat messages, lore timers and extension prompts intact', async () => {
    const { stream } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    await session.sendUserMessage('dragon');
    const before = structuredClone({ header: session.header, messages: session.messages });
    session.generating = true; // background generation may overlap a foreground operation
    expect(await session.generate('quiet', { quietPrompt: 'Summarize' })).toBe('Answer');
    await session.buildCustomPrompt({ injects: [{ content: 'Temporary' }], overrides: { chat_history: { author_note: 'temporary note' } } });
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

describe('preset anchors', () => {
  const answer: LLMStreamEvent[] = [{ type: 'text', delta: 'Answer' }, { type: 'done' }];
  const call: LLMStreamEvent[] = [{ type: 'tool_call', index: 0, id: 'tail-tool', name: 'lore_read', argsDelta: '{}' }, { type: 'done' }];
  const tails = (messages: LLMRequest['messages']) => messages.filter(m => m.sourceId?.startsWith('anchor:input:'));
  const marks = (r: LLMRequest) => r.messages.flatMap((m, i) => m.cache ? [i] : []);
  const at = (r: LLMRequest, f: (m: LLMRequest['messages'][number]) => boolean) => r.messages.findLastIndex(f);
  function configure(session: ChatSession, anchor = 'input') {
    session.config.preset = structuredClone(preset);
    session.config.preset.prompts.push(
      { identifier: 'tail', name: 'Tail', role: 'system', content: '{{incvar::tailBuilds}}TAIL {{lastUserMessage}} / {{getvar::tailValue}}', mytavern: { anchor } },
      { identifier: 'tail-user', role: 'user', content: 'USER_TAIL', mytavern: { anchor } },
      { identifier: 'tail-assistant', role: 'assistant', content: 'ASSISTANT_TAIL', mytavern: { anchor } },
    );
    session.config.preset.prompt_order[0].order.push(...['tail', 'tail-user', 'tail-assistant'].map(identifier => ({ identifier, enabled: true })));
    session.vars.insertOrAssign({ tailValue: 'original' }, { type: 'chat' });
  }

  it('keeps post-history entries at the request end by default, evaluated for every request like ST', async () => {
    const { stream, requests } = scriptedStream([call, answer]);
    const { session } = makeSession(stream);
    configure(session, 'request');
    await session.send('dragon');
    expect(session.header.chat_metadata.variables?.tailBuilds).toBe(2);
    for (const r of requests) expect(r.messages.slice(-3).map(m => m.content)).toEqual([expect.stringContaining('TAIL dragon / original'), 'USER_TAIL', 'ASSISTANT_TAIL']);
    expect(at(requests[1], m => m.content.includes('TAIL dragon'))).toBeGreaterThan(at(requests[1], m => m.role === 'tool'));
    expect(tails(requests[1].messages)).toEqual([]);
    expect(session.messages.some(m => m.extra?.mytavern?.anchored)).toBe(false);
    // breakpoints: the preset prefix, the latest input, the end of history (extended by tool steps) and the request end
    for (const r of requests) {
      expect(marks(r)).toEqual([...new Set([at(r, m => m.content === '[Start a new Chat]'), at(r, m => m.sourceId === 'lore-W#1'), at(r, m => m.role === 'tool' || m.sourceId === 'lore-W#1'), r.messages.length - 1])]);
    }
  });

  it('renders input-anchored entries once, saves them before tools and keeps them before later tool records', async () => {
    const { stream, requests } = scriptedStream([call, answer]);
    const saved: ChatMessage[][] = [];
    const { session, events } = makeSession(stream, { persist: async s => { saved.push(structuredClone(s.messages)); } });
    configure(session);
    let evaluated = 0;
    events.on(tavern_events.CHAT_COMPLETION_SETTINGS_READY, (data: any) => {
      for (const m of tails(data.messages)) if (!m.frozen && m.role === 'system') {
        evaluated++;
        m.content += ' / rendered';
        m.blocks = [{ type: 'text', text: m.content }];
      }
      session.vars.insertOrAssign({ tailValue: 'changed' }, { type: 'chat' });
    });
    await session.send('dragon');
    expect(evaluated).toBe(1);
    expect(session.header.chat_metadata.variables?.tailBuilds).toBe(1);
    expect(tails(requests[0].messages).map(m => m.role)).toEqual(['system', 'user']);
    // an assistant entry cannot follow the input; it keeps its position at the request end
    for (const r of requests) expect(r.messages.at(-1)?.content).toBe('ASSISTANT_TAIL');
    expect(tails(requests[1].messages).map(({ frozen, ...m }) => m)).toEqual(tails(requests[0].messages));
    expect(tails(requests[1].messages).every(m => m.frozen)).toBe(true);
    expect(tails(requests[1].messages)[0].content).toContain('TAIL dragon / original / rendered');
    expect(at(requests[1], m => m.content === 'USER_TAIL')).toBeLessThan(requests[1].messages.findIndex(m => m.tool_calls));
    expect(saved[0].find(m => m.is_user)?.extra?.mytavern?.anchored?.input.messages).toEqual(tails(requests[0].messages).map(({ cache, ...m }) => m));
    // breakpoints: the preset prefix, the latest input, its attachments, the end of history and the request end
    for (const r of requests) {
      const attached = (m: LLMRequest['messages'][number]) => !!m.sourceId?.startsWith('anchor:input:');
      expect(marks(r)).toEqual([...new Set([at(r, m => m.content === '[Start a new Chat]'), at(r, m => m.sourceId === 'lore-W#1'), at(r, attached), at(r, m => m.role === 'tool' || attached(m)), r.messages.length - 1])]);
    }
    const before = structuredClone(session.messages);
    expect(tails((await session.preview()).messages)).toEqual(tails(requests[1].messages));
    expect(session.messages).toEqual(before);
    expect(session.header.chat_metadata.variables?.tailBuilds).toBe(1);
  });

  it('replaces the active attachments on new input, preserves lore/tools, and restores the original rendering on a branch or reload', async () => {
    const { stream, requests } = scriptedStream([call, answer, answer]);
    const { session } = makeSession(stream);
    configure(session);
    await session.send('dragon A');
    const original = structuredClone(session.messages[1].extra!.mytavern!.anchored!.input.messages);
    session.vars.insertOrAssign({ tailValue: 'next' }, { type: 'chat' });
    await session.send('B');
    const last = requests.at(-1)!.messages;
    expect(tails(last)).toHaveLength(2);
    expect(tails(last)[0].content).toContain('TAIL B / next');
    expect(last.some(m => m.content.includes('TAIL dragon A'))).toBe(false);
    expect(last.filter(m => m.role === 'tool')).toHaveLength(1);
    expect(last.some(m => m.content === 'Dragons hoard gold.')).toBe(true);
    expect(session.header.chat_metadata.variables?.tailBuilds).toBe(2);

    const reloaded = new ChatSession(character, JSON.parse(JSON.stringify(session.header)), JSON.parse(JSON.stringify(session.messages)), 'reloaded', [], structuredClone(session.config), {
      stream, events: new EventBus(), persist: async () => {}, globals: () => ({}), characterVars: () => ({}), presetVars: () => ({}), scriptVars: () => ({}),
    });
    expect(tails((await reloaded.preview()).messages).map(m => m.content)).toEqual(tails(last).map(m => m.content));
    reloaded.messages = branchMessages(reloaded.messages, 1);
    const branchTail = tails((await reloaded.preview()).messages);
    expect(branchTail.map(m => m.content)).toEqual(original.map(m => m.content));
    branchTail[0].content = 'branch edit';
    expect(session.messages[1].extra!.mytavern!.anchored!.input.messages).toEqual(original);
  });

  it('reuses the rendering for continue, swipe, regeneration and edited inputs, and renders again after the entries change', async () => {
    const { stream, requests } = scriptedStream([call, answer]);
    const { session } = makeSession(stream);
    configure(session);
    await session.send('dragon');
    const original = tails(requests[0].messages).map(m => m.content);
    await session.editMessage(1, 'edited');
    for (const type of ['continue', 'swipe', 'regenerate'] as const) {
      await session.generate(type);
      expect(tails(requests.at(-1)!.messages).map(m => m.content)).toEqual(original);
    }
    expect(session.header.chat_metadata.variables?.tailBuilds).toBe(1);
    session.config.preset.prompts.find(p => p.identifier === 'tail')!.content = 'CHANGED_PRESET';
    await session.generate('swipe');
    expect(tails(requests.at(-1)!.messages).map(m => m.content)).toEqual(['CHANGED_PRESET', 'USER_TAIL']);
    expect(session.messages[1].extra!.mytavern!.anchored!.input.messages[0].content).toBe('CHANGED_PRESET');
    session.config.preset.prompt_order[0].order.find(e => e.identifier === 'tail-user')!.enabled = false;
    await session.generate('regenerate');
    expect(tails(requests.at(-1)!.messages).map(m => m.content)).toEqual(['CHANGED_PRESET']);
  });

  it('does not capture preview content and reuses the durable rendering after a failed request', async () => {
    const { stream, requests } = scriptedStream([[{ type: 'error', message: 'unavailable', status: 503 }], answer]);
    const { session } = makeSession(stream);
    configure(session);
    await session.sendUserMessage('input');
    await session.preview();
    expect(session.messages[1].extra!.mytavern!.anchored).toBeUndefined();
    expect(session.header.chat_metadata.variables?.tailBuilds).toBeUndefined();
    await expect(session.generate('normal')).rejects.toThrow('unavailable');
    const original = structuredClone(session.messages[1].extra!.mytavern!.anchored!.input.messages);
    expect(original).toHaveLength(2);
    await session.generate('normal');
    expect(tails(requests[1].messages).map(m => m.content)).toEqual(original.map(m => m.content));
    expect(session.header.chat_metadata.variables?.tailBuilds).toBe(1);
  });

  it('renders entries anchored after the input was sent on its next generation, and builds custom inputs in isolation', async () => {
    const { stream, requests } = scriptedStream([answer]);
    const { session } = makeSession(stream);
    await session.send('old');
    expect(session.messages[1].extra!.mytavern!.anchored).toBeUndefined();
    configure(session);
    await session.generate('continue');
    expect(tails(requests.at(-1)!.messages).map(m => m.content)).toEqual([expect.stringContaining('TAIL old / original'), 'USER_TAIL']);
    expect(session.messages[1].extra!.mytavern!.anchored?.input.messages).toHaveLength(2);
    const before = structuredClone({ messages: session.messages, header: session.header });
    const custom = await session.buildCustomPrompt({ userInput: 'custom', maxChatHistory: 0 });
    expect(tails(custom)[0].content).toContain('TAIL custom / original');
    expect(custom.some(m => m.content === 'custom')).toBe(true);
    expect(custom.some(m => m.content === 'old')).toBe(false);
    expect({ messages: session.messages, header: session.header }).toEqual(before);
    await session.send('new');
    const raw = await session.buildCustomPrompt({ order: ['chat_history', 'user_input'], userInput: 'raw' });
    expect(tails(raw)).toEqual([]);
    expect(raw.at(-1)?.content).toBe('raw');
  });
});
