/** Conversation layout, atomic history groups and input-owned prompt attachments. */
import { describe, expect, it } from 'vitest';
import { assemble, type AssembleInput, type PromptReasoningSettings } from '../src/core/prompt/assemble';
import { layoutPrompt, type LayoutOptions } from '../src/core/prompt/layout';
import { lifecycleOf, setLifecycle, migratePromptLifecycle, migrateWorldLifecycle } from '../src/core/prompt/lifecycle';
import type { GenerationType } from '../src/core/prompt/plan';
import { VariableStore } from '../src/core/vars';
import { countTokens } from '../src/core/tokens';
import { normalizeWorldEntry } from '../src/core/st/card';
import { DEFAULT_WI_SETTINGS } from '../src/core/worldinfo/scan';
import type { Character, ChatMessage, ChatMetadata, Preset, PresetPrompt, RegexScript } from '../src/core/st/types';
import { normalizeRegexScript } from '../src/core/regex';

const character: Character = {
  avatar: 'Bob.png',
  name: 'Bob',
  data: {
    name: 'Bob',
    description: 'Bob is a knight.',
    personality: '',
    scenario: '',
    first_mes: 'Hello traveler.',
    mes_example: '',
    creator_notes: '',
    system_prompt: '',
    post_history_instructions: '',
    alternate_greetings: [],
    tags: [],
    creator: '',
    character_version: '',
    extensions: {},
  },
};

const preset: Preset = {
  prompts: [
    { identifier: 'main', name: 'Main', role: 'system', content: 'You are {{char}}.', system_prompt: true },
    { identifier: 'jailbreak', name: 'Post-history', role: 'system', content: 'Stay in character.', system_prompt: true },
    { identifier: 'worldInfoBefore', marker: true, system_prompt: true },
    { identifier: 'charDescription', marker: true, system_prompt: true },
    { identifier: 'worldInfoAfter', marker: true, system_prompt: true },
    { identifier: 'chatHistory', marker: true, system_prompt: true },
  ],
  prompt_order: [
    {
      character_id: 100001,
      order: ['main', 'worldInfoBefore', 'charDescription', 'worldInfoAfter', 'chatHistory', 'jailbreak'].map(identifier => ({ identifier, enabled: true })),
    },
  ],
  openai_max_context: 100000,
  openai_max_tokens: 1000,
};

const entries = [
  normalizeWorldEntry({ uid: 1, constant: true, content: 'BLUE: the kingdom of Aster.', position: 0, order: 1 }, 1),
  normalizeWorldEntry({ uid: 2, key: ['dragon'], content: 'GREEN: dragons fear silver.', position: 1, role: 2, order: 2 }, 2),
  normalizeWorldEntry({ uid: 3, constant: true, content: 'DEPTH-ONCE: the castle gate is {{getvar::gate}}.', position: 4, depth: 0, order: 3 }, 3),
  normalizeWorldEntry({ uid: 4, constant: true, content: 'DEPTH-PERSIST: always answer in prose.', position: 4, depth: 2, order: 4 }, 4),
];

interface BuildOptions {
  layout?: Partial<LayoutOptions>;
  type?: GenerationType;
  preset?: Preset;
  character?: Character;
  regex?: RegexScript[];
  entries?: typeof entries;
  promptReasoning?: PromptReasoningSettings;
  replayReasoning?: AssembleInput['replayReasoning'];
  model?: string;
}

function build(chat: ChatMessage[], metadata: ChatMetadata, o: BuildOptions = {}) {
  const vars = new VariableStore({
    chat: () => chat,
    metadata: () => metadata,
    globals: () => ({}),
    changed: () => {},
  });
  const { plan } = assemble({
    type: o.type ?? 'normal',
    character: o.character ?? character,
    userName: 'Alice',
    persona: null,
    chat,
    metadata,
    chatId: 't',
    preset: o.preset ?? preset,
    books: [{ name: 'World', source: 'character', entries: o.entries ?? entries }],
    regex: o.regex ?? [],
    vars,
    wiSettings: { ...DEFAULT_WI_SETTINGS, depth: 2, budgetPercent: 100 },
    random: () => 0.5,
    promptReasoning: o.promptReasoning,
    replayReasoning: o.replayReasoning,
    model: o.model,
  });
  return layoutPrompt(plan, { mode: 'conversation', ...o.layout });
}

const lines = (r: { messages: Array<{ role: string; content: string }> }) => r.messages.map(m => `${m.role}: ${m.content}`);

describe('conversation layout', () => {
  const metadata: ChatMetadata = { variables: { gate: 'open' }, note_prompt: 'NOTE', note_depth: 1, note_position: 1, note_interval: 1 };
  const chat: ChatMessage[] = [{ name: 'Bob', is_user: false, mes: 'Greeting' }, { name: 'Alice', is_user: true, mes: 'dragon castle' }];

  it('uses the configured depth for in-chat entries and keeps ordinary green attachments', () => {
    const r = build(chat, structuredClone(metadata));
    const texts = r.messages.map(m => m.content);
    const user = texts.indexOf('dragon castle');
    expect(texts.findIndex(x => x.includes('DEPTH-PERSIST'))).toBeLessThan(texts.indexOf('Greeting'));
    expect(texts.findIndex(x => x.includes('GREEN:'))).toBeGreaterThan(user);
    expect(r.messages.find(m => m.content.includes('GREEN:'))?.role).toBe('assistant');
    expect(texts.findIndex(x => x.includes('DEPTH-ONCE:'))).toBeGreaterThan(user);
    expect(texts.indexOf('NOTE')).toBeLessThan(user);
    expect(r.newLore.map(l => l.id)).toEqual(['World#2']);
    expect(r.newHistoryEntries.map(e => e.key).sort()).toEqual(['lore:World#3', 'lore:World#4']);
  });

  it('ends the attachments the next turn keeps with a cache breakpoint, before those that expire', () => {
    const kept = structuredClone(entries);
    setLifecycle(kept[1], 'persistent');
    const cached = (r: ReturnType<typeof build>) => r.messages.flatMap(m => (m.cache ? [m.content.split(':')[0]] : []));
    // the green entry stays next turn, the depth-0 entry goes: the next turn reads up to the green one
    expect(cached(build(chat, structuredClone(metadata), { entries: kept }))).toEqual(['[Start a new Chat]', 'dragon castle', 'GREEN', 'DEPTH-ONCE', 'Stay in character.']);
    // a green entry of this turn only: nothing after the input is kept
    expect(cached(build(chat, structuredClone(metadata)))).toEqual(['[Start a new Chat]', 'dragon castle', 'DEPTH-ONCE', 'Stay in character.']);
    // the breakpoints after what the next turn reads take the short lifetime
    const short = (r: ReturnType<typeof build>) => r.messages.flatMap(m => (m.cacheShort ? [m.content.split(':')[0]] : []));
    expect(short(build(chat, structuredClone(metadata), { entries: kept }))).toEqual(['DEPTH-ONCE', 'Stay in character.']);
    expect(short(build(chat, structuredClone(metadata)))).toEqual(['DEPTH-ONCE', 'Stay in character.']);
  });

  it('reuses the original green snapshot when hit again after edits or variable changes', () => {
    const first = build(chat, structuredClone(metadata));
    const history = structuredClone(chat);
    history[1].extra = { mytavern: { schemaVersion: 1, id: 'user', lore: first.newLore, historyEntries: first.newHistoryEntries.map(e => ({ ...e, lifecycle: 'persistent' })) } };
    const next = build([...history, { name: 'Bob', is_user: false, mes: 'Reply' }], { ...metadata, variables: { gate: 'closed' } });
    expect(next.newLore).toEqual([]);
    expect(next.messages.filter(m => m.content.includes('GREEN:'))).toHaveLength(1);
    expect(next.messages.find(m => m.content.includes('DEPTH-ONCE'))?.content).toContain('open');
    expect(next.messages.find(m => m.content.includes('DEPTH-ONCE'))?.frozen).toBe(true);
    expect(next.messages.findIndex(m => m.content.includes('DEPTH-ONCE'))).toBeLessThan(next.messages.findIndex(m => m.content === 'Reply'));
  });

  it('recalls legacy lore owner bundles after cropping without creating another snapshot', () => {
    const first = build(chat, structuredClone(metadata));
    const history = structuredClone(chat);
    history[1].extra = { mytavern: { schemaVersion: 1, id: 'user', lore: first.newLore.map(({ lifecycle, sourceId, ...l }) => l), historyEntries: first.newHistoryEntries.map(e => ({ ...e, lifecycle: 'persistent' })) } };
    const filler = Array.from({ length: 30 }, (_, i) => ({ name: 'Bob', is_user: false, mes: `filler ${i} `.repeat(60) }));
    const next = build([...history, ...filler, { name: 'Alice', is_user: true, mes: 'dragon castle again' }], structuredClone(metadata), { preset: { ...preset, openai_max_context: 1800, openai_max_tokens: 300 } });
    expect(next.includedHistory).toBeLessThan(next.totalHistory);
    // the oldest left out, counted as the layout dropped them
    expect(next.omittedHistory[0]).toBe(0);
    expect(next.omittedHistory).toEqual([...next.omittedHistory].sort((a, b) => a - b));
    expect(next.includedHistory).toBe(next.totalHistory - next.omittedHistory.length);
    expect(next.newLore).toEqual([]);
    expect(next.messages.some(m => m.content === 'dragon castle')).toBe(true);
    expect(next.messages.filter(m => m.content.includes('GREEN:'))).toHaveLength(1);
    expect(next.tokens).toBeLessThanOrEqual(1500);
  });

  it('leaves room for the tool definitions a request carries beside its messages', () => {
    const filler = Array.from({ length: 30 }, (_, i) => ({ name: 'Bob', is_user: false, mes: `filler ${i} `.repeat(60) }));
    const long = [...structuredClone(chat), ...filler, { name: 'Alice', is_user: true, mes: 'go on' }];
    const small = { preset: { ...preset, openai_max_context: 1800, openai_max_tokens: 300 } };
    const plain = build(long, structuredClone(metadata), small);
    // a long chat fills the budget to within one message
    expect(plain.tokens).toBeGreaterThan(1500 - 250);
    const toolDefinitions = JSON.stringify([{ name: 'lookup', description: 'Looks a thing up in the archive. '.repeat(40), parameters: { type: 'object', properties: { query: { type: 'string' } } } }]);
    const reserved = countTokens(toolDefinitions, 'gpt-4o');
    expect(reserved).toBeGreaterThan(250);
    const withTools = build(long, structuredClone(metadata), { ...small, layout: { toolDefinitions } });
    // older messages make way: messages and tools together stay inside what the reply leaves of the window
    expect(withTools.omittedHistory.length).toBeGreaterThan(plain.omittedHistory.length);
    expect(withTools.tokens + reserved).toBeLessThanOrEqual(1500);
    expect(withTools.messages.some(m => m.content === 'go on')).toBe(true);
  });

  it('does not count a message a prompt regex empties as left out', () => {
    const strip = normalizeRegexScript({ scriptName: 'ui', findRegex: '/<ui>[\\s\\S]*?<\\/ui>/g', replaceString: '', placement: [2], promptOnly: true });
    const r = build([{ name: 'Bob', is_user: false, mes: '<ui>status panel</ui>' }, ...chat.slice(1)], structuredClone(metadata), { regex: [strip] });
    expect(r.messages.some(m => m.content.includes('status panel'))).toBe(false);
    expect(r.omittedHistory).toEqual([]);
    expect(r.includedHistory).toBe(r.totalHistory);
  });

  it('keeps complete native tool call/result groups together under cropping', () => {
    const tool: ChatMessage = { name: 'System', is_user: false, is_system: true, mes: '', extra: { tool_invocations: [
      { id: 'a', name: 'read', parameters: '{}', result: 'RESULT_A' },
      { id: 'b', name: 'read', parameters: '{}', result: 'RESULT_B' },
    ] } };
    const r = build([...chat, tool], structuredClone(metadata));
    expect(r.messages.filter(m => m.tool_calls).flatMap(m => m.tool_calls!.map(c => c.id))).toEqual(['a', 'b']);
    expect(r.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['a', 'b']);
    expect(() => build([...chat, { ...tool, extra: { tool_invocations: [{ id: 'c', name: 'read', parameters: '{}', result: 'x'.repeat(10000) }] } }], {}, { preset: { ...preset, openai_max_context: 1000, openai_max_tokens: 500 } })).toThrow(/budget/);
  });

  it('keeps tool-provided lore independently of lifecycle and does not attach a scanned duplicate', () => {
    const history = structuredClone(chat);
    history[1].extra = { agent: { injected: [{ id: 'World#2', title: 'Tool lore', content: 'TOOL GREEN', via: 'tool', lifecycle: 'turn' }] } };
    const next = build([...history, { name: 'Bob', is_user: false, mes: 'Reply' }, { name: 'Alice', is_user: true, mes: 'dragon again' }], structuredClone(metadata));
    expect(next.messages.filter(m => m.content === 'TOOL GREEN')).toHaveLength(1);
    expect(next.newLore).toEqual([]);
  });

  it('retains author-note placement and the preset post-history section', () => {
    expect(lines(build(chat, { ...metadata, note_position: 2 })).slice(0, 2)).toEqual(['system: NOTE', 'system: You are Bob.']);
    expect(build(chat, structuredClone(metadata)).messages.at(-1)?.content).toBe('Stay in character.');
    expect(build(chat, {}, { preset: { ...preset, assistant_prefill: 'Prefill' } }).messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Prefill' });
    // ST: impersonation has its own prefill, quiet generations none
    const prefills = { ...preset, assistant_prefill: 'Prefill', assistant_impersonation: 'As Alice' };
    expect(build(chat, {}, { preset: prefills, type: 'impersonate' }).messages.at(-1)).toMatchObject({ role: 'assistant', content: 'As Alice' });
    expect(build(chat, {}, { preset: prefills, type: 'quiet' }).messages.some(m => m.content === 'Prefill')).toBe(false);
    expect(() => build([{ name: 'Alice', is_user: true, mes: 'x'.repeat(10000) }], { ...metadata, note_depth: 0 }, { preset: { ...preset, openai_max_context: 1000, openai_max_tokens: 500 } })).toThrow(/budget/);
  });

  it('keeps post-history entries and examples at the end of each request by default, evaluated like ST', () => {
    const p = structuredClone(preset);
    p.prompts.push({ identifier: 'dialogueExamples', marker: true }, { identifier: 'depth', role: 'system', content: 'DEPTH', injection_position: 1, injection_depth: 0 });
    p.prompt_order[0].order.push({ identifier: 'dialogueExamples', enabled: true }, { identifier: 'depth', enabled: true });
    const c = structuredClone(character);
    c.data.post_history_instructions = 'CARD_TAIL';
    c.data.mes_example = '<START>\nAlice: Example input\nBob: Example output';
    const first = build(chat, {}, { preset: p, character: c });
    expect(first.newHistoryEntries.some(e => e.key === 'preset:depth')).toBe(true);
    expect(first.messages.slice(-4).map(m => m.content)).toEqual(['CARD_TAIL', '[Example Chat]', 'Example input', 'Example output']);
    c.data.post_history_instructions = 'CHANGED';
    // a tool step of the response being generated
    const step: ChatMessage = { name: 'Bob', is_user: false, mes: 'After tool', extra: { mytavern: { schemaVersion: 1, id: 's1', responseId: 'r1', intermediate: true } } };
    const next = build([...chat, step], {}, { preset: p, character: c });
    const texts = next.messages.map(m => m.content);
    expect(texts).not.toContain('CARD_TAIL');
    expect(texts.indexOf('DEPTH')).toBeLessThan(texts.indexOf('After tool'));
    expect(texts.indexOf('CHANGED')).toBeGreaterThan(texts.indexOf('DEPTH'));
  });

  it('counts one model response with its steps and tool records as a single depth unit', () => {
    const r1 = (id: string, intermediate: boolean) => ({ mytavern: { schemaVersion: 1 as const, id, responseId: 'r1', ...(intermediate ? { intermediate } : {}) } });
    const history: ChatMessage[] = [
      { name: 'Bob', is_user: false, mes: 'Greeting' },
      { name: 'Alice', is_user: true, mes: 'first input' },
      { name: 'Bob', is_user: false, mes: 'Step prose', extra: r1('s1', true) },
      { name: 'System', is_user: false, is_system: true, mes: '', extra: { ...r1('t1', true), tool_invocations: [{ id: 'a', name: 'read', parameters: '{}', result: 'RESULT_A' }] } },
      { name: 'Bob', is_user: false, mes: 'Final reply', extra: r1('r1', false) },
      { name: 'Alice', is_user: true, mes: 'second input' },
    ];
    const texts = build(history, { note_prompt: 'NOTE', note_depth: 2, note_position: 1, note_interval: 1 }).messages.map(m => m.content);
    expect(texts.indexOf('NOTE')).toBeGreaterThan(texts.indexOf('first input'));
    expect(texts.indexOf('NOTE')).toBeLessThan(texts.indexOf('Step prose'));
  });

  it('counts depth from the end of the completed history, leaving out the response in progress', () => {
    const p = structuredClone(preset);
    p.prompts.push({ identifier: 'depth', role: 'system', content: 'DEPTH', injection_position: 1, injection_depth: 0 });
    p.prompt_order[0].order.push({ identifier: 'depth', enabled: true });
    const note = { note_prompt: 'NOTE', note_depth: 0, note_position: 1, note_interval: 1 };
    // a finished reply is the end of the history: depth 0 follows it, as in ST
    const done = build([...chat, { name: 'Bob', is_user: false, mes: 'Reply' }], note, { preset: p }).messages.map(m => m.content);
    expect(done.indexOf('DEPTH')).toBeGreaterThan(done.indexOf('Reply'));
    expect(done.indexOf('NOTE')).toBeGreaterThan(done.indexOf('Reply'));
    // a continued reply is still being generated: depth 0 stays after the input
    const cont = build([...chat, { name: 'Bob', is_user: false, mes: 'Reply' }], note, { preset: p, type: 'continue' }).messages.map(m => m.content);
    expect(cont.indexOf('DEPTH')).toBeGreaterThan(cont.indexOf('dragon castle'));
    expect(cont.indexOf('NOTE')).toBeLessThan(cont.indexOf('Reply'));
  });

  it('sorts in-chat world info and preset prompts at the same depth together by their order', () => {
    const withTail = (order: number) => {
      const p = structuredClone(preset);
      p.prompts.push({ identifier: 'tail', role: 'system', content: 'TAIL', injection_position: 1, injection_depth: 0, injection_order: order });
      p.prompt_order[0].order.push({ identifier: 'tail', enabled: true });
      return p;
    };
    const greetingOnly = chat.slice(0, 1);
    for (const history of [chat, greetingOnly]) {
      for (const [order, after] of [[1000, true], [2, false]] as const) {
        const texts = build(history, {}, { preset: withTail(order) }).messages.map(m => m.content);
        const tail = texts.findIndex(x => x.includes('TAIL'));
        const lore = texts.findIndex(x => x.includes('DEPTH-ONCE'));
        expect(tail >= 0 && lore >= 0).toBe(true);
        // the world info entry has order 3: TAIL at 1000 goes below it, at 2 above it
        expect(tail > lore, `order ${order}, ${history.length} messages`).toBe(after);
      }
    }
  });

  it('keeps in-chat entries as separate messages with or without an input, even when system messages are squashed', () => {
    const p = { ...structuredClone(preset), squash_system_messages: true };
    for (const id of ['TAIL_A', 'TAIL_B']) {
      p.prompts.push({ identifier: id, role: 'system', content: id, injection_position: 1, injection_depth: 0, injection_order: 100 });
      p.prompt_order[0].order.push({ identifier: id, enabled: true });
    }
    for (const history of [chat, chat.slice(0, 1)]) {
      const texts = build(history, {}, { preset: p }).messages.map(m => m.content);
      for (const part of ['TAIL_A', 'TAIL_B', 'DEPTH-ONCE']) expect(texts.filter(x => x.includes(part)), `${part}, ${history.length} messages`).toHaveLength(1);
      expect(texts.some(x => x.includes('TAIL_A') && x.includes('TAIL_B')), `${history.length} messages`).toBe(false);
      expect(texts.some(x => x.includes('TAIL_') && x.includes('DEPTH-ONCE')), `${history.length} messages`).toBe(false);
      // the order holds: world info (order 3) above the two prompts (order 100), which keep the prompt order
      expect(texts.findIndex(x => x.includes('DEPTH-ONCE'))).toBeLessThan(texts.indexOf('TAIL_A'));
      expect(texts.indexOf('TAIL_A')).toBeLessThan(texts.indexOf('TAIL_B'));
    }
  });

  it('puts triggered lore at the end of the history when there is no input yet, before depth 0 entries', () => {
    const p = structuredClone(preset);
    p.prompts.push({ identifier: 'tail', role: 'system', content: 'TAIL', injection_position: 1, injection_depth: 0 });
    p.prompt_order[0].order.push({ identifier: 'tail', enabled: true });
    const texts = build([{ name: 'Bob', is_user: false, mes: 'A dragon greets you.' }], {}, { preset: p }).messages.map(m => m.content);
    const green = texts.findIndex(x => x.includes('GREEN:'));
    expect(green).toBeGreaterThan(texts.indexOf('A dragon greets you.'));
    expect(green).toBeLessThan(texts.findIndex(x => x.includes('TAIL')));
  });

  it('keeps the latest input at regex depth 0 between tool steps', () => {
    const latestOnly = normalizeRegexScript({ scriptName: 'latest only', findRegex: '/.*/s', replaceString: '', placement: [1], promptOnly: true, minDepth: 1, maxDepth: null });
    const step: ChatMessage = { name: 'Bob', is_user: false, mes: 'Step prose', extra: { mytavern: { schemaVersion: 1, id: 's1', responseId: 'r1', intermediate: true } } };
    const older: ChatMessage[] = [{ name: 'Alice', is_user: true, mes: 'old input' }, { name: 'Bob', is_user: false, mes: 'Old reply' }];
    const texts = build([...older, ...chat, step], {}, { regex: [latestOnly] }).messages.map(m => m.content);
    expect(texts).not.toContain('old input');
    expect(texts).toContain('dragon castle');
  });

  it('migrates legacy configuration and keeps lifecycle independent from role and depth', () => {
    const old: PresetPrompt = { identifier: 'tail', role: 'system', mytavern: { anchor: 'input', other: 1 } };
    const migrated = migratePromptLifecycle(old);
    expect(migrated.injection_position).toBe(1);
    expect(migrated.injection_depth).toBe(0);
    expect(lifecycleOf(migrated)).toBe('turn');
    expect(old.mytavern).toEqual({ anchor: 'input', other: 1 });
    setLifecycle(migrated, 'persistent');
    expect(migrated.mytavern).toEqual({ lifecycle: 'persistent', other: 1 });
    migrated.role = 'assistant'; migrated.injection_depth = 3;
    expect(lifecycleOf(migrated)).toBe('persistent');
    setLifecycle(migrated, 'turn');
    expect(migrated.mytavern).toEqual({ other: 1 });
    expect(migrateWorldLifecycle({ position: 4, depth: 99, mytavern: { historyPosition: 'after' } })).toMatchObject({ position: 4, depth: 0 });
  });

  it('reserves current-turn snapshots together with their target messages under cropping', () => {
    const p = { ...structuredClone(preset), openai_max_context: 800, openai_max_tokens: 200 };
    Object.assign(p.prompts.find(x => x.identifier === 'jailbreak')!, { injection_position: 1, injection_depth: 0 });
    const initial = build(chat, {}, { preset: p }).newHistoryEntries;
    const h = structuredClone(chat);
    h[1].extra = { mytavern: { schemaVersion: 1, id: 'latest', historyEntries: initial } };
    h.push({ name: 'Bob', is_user: false, mes: 'Intermediate' });
    const result = build(h, {}, { preset: p });
    expect(result.messages.map(m => m.content)).toContain('Stay in character.');
    expect(result.tokens).toBeLessThanOrEqual(600);
    h[1].extra!.mytavern!.historyEntries!.find(e => e.key === 'preset:jailbreak')!.messages[0].content = 'LARGE_SUFFIX'.repeat(4000);
    expect(() => build(h, {}, { preset: p })).toThrow(/budget/);
  });
});

describe('reasoning in prompts', () => {
  const template = { addToPrompts: true, maxAdditions: 1, prefix: '<think>', suffix: '</think>', separator: '\n' };
  const chat: ChatMessage[] = [
    { name: 'Bob', is_user: false, mes: 'Greeting', extra: { reasoning: 'first thought' } },
    { name: 'Alice', is_user: true, mes: 'hello' },
    { name: 'Bob', is_user: false, mes: 'Reply', extra: { reasoning: 'second thought' } },
    { name: 'Alice', is_user: true, mes: 'again' },
  ];
  const texts = (o: BuildOptions) => build(chat, {}, { entries: [], ...o }).messages.map(m => m.content);

  it('goes before the text of the newest replies, up to the limit', () => {
    expect(texts({ promptReasoning: template })).toEqual(expect.arrayContaining(['Greeting', '<think>second thought</think>\nReply']));
    expect(texts({ promptReasoning: { ...template, maxAdditions: 2 } })).toEqual(expect.arrayContaining(['<think>first thought</think>\nGreeting', '<think>second thought</think>\nReply']));
    expect(texts({ promptReasoning: { ...template, addToPrompts: false } })).toEqual(expect.arrayContaining(['Greeting', 'Reply']));
  });

  it('stays with a continued message even when not added to prompts, and out of {{lastChatMessage}}', () => {
    const p = { ...structuredClone(preset), continue_nudge_prompt: '[Continue: {{lastChatMessage}}]' };
    const r = build(chat.slice(0, 3), {}, { entries: [], type: 'continue', preset: p, promptReasoning: { ...template, addToPrompts: false } });
    const all = r.messages.map(m => m.content);
    expect(all).toContain('<think>second thought</think>\nReply');
    expect(all).toContain('[Continue: Reply]');
    expect(all).toContain('Greeting');
  });

  it('sends earlier replies\' own reasoning natively with All Messages, the same model\'s only; signatures to the model that made them', () => {
    const signed: ChatMessage[] = [
      { name: 'Bob', is_user: false, mes: 'Greeting', extra: { reasoning: 'first thought', reasoning_signature: 'sig1', model: 'm' } },
      { name: 'Alice', is_user: true, mes: 'hello' },
      { name: 'Bob', is_user: false, mes: 'Reply', extra: { reasoning: 'second thought', reasoning_signature: 'sig2', model: 'other' } },
      { name: 'Alice', is_user: true, mes: 'again' },
    ];
    const replies = (o: BuildOptions) => build(signed, {}, { entries: [], model: 'm', ...o }).messages
      .filter(m => m.role === 'assistant' && /Greeting|Reply/.test(m.content))
      .map(m => [m.content, m.reasoning, m.reasoningSignature]);
    expect(replies({})).toEqual([['Greeting', undefined, undefined], ['Reply', undefined, undefined]]);
    expect(replies({ replayReasoning: { signatures: true } })).toEqual([['Greeting', undefined, 'sig1'], ['Reply', undefined, undefined]]);
    // another model's thinking is not this one's
    expect(replies({ replayReasoning: { all: true } })).toEqual([['Greeting', 'first thought', 'sig1'], ['Reply', undefined, undefined]]);
    // Add to Prompts leaves out what goes natively: on Claude only signed thinking does
    expect(replies({ replayReasoning: { all: true, signedOnly: true }, promptReasoning: { ...template, maxAdditions: 2 } }))
      .toEqual([['Greeting', 'first thought', 'sig1'], ['<think>second thought</think>\nReply', undefined, undefined]]);
  });
});

describe('image entries', () => {
  const picture = 'data:image/png;base64,iVBORw0KGgo=';
  const chat: ChatMessage[] = [{ name: 'Bob', is_user: false, mes: 'Greeting' }, { name: 'Alice', is_user: true, mes: 'show the map' }];
  const images = [
    normalizeWorldEntry({ uid: 1, comment: 'map.png', key: ['map'], content: 'A map of Aster', role: 0, mytavern: { image: picture } }, 1),
    normalizeWorldEntry({ uid: 2, comment: 'crest.jpg', constant: true, position: 0, depth: 1, content: '', mytavern: { image: picture } }, 2),
  ];

  it('send their picture with a user message where they are placed, the caption as its text', () => {
    const r = build(chat, {}, { entries: images });
    const map = r.messages.find(m => m.content === 'A map of Aster')!;
    expect(map).toMatchObject({ role: 'user', images: [{ url: picture }] });
    expect(r.messages.indexOf(map)).toBeGreaterThan(r.messages.findIndex(m => m.content === 'show the map'));
    // a constant one goes in the chat at its depth, its name standing in for a missing caption
    const crest = r.messages.find(m => m.content === 'crest.jpg')!;
    expect(crest).toMatchObject({ role: 'user', images: [{ url: picture }] });
    // depth 1: in front of the latest message
    expect(r.messages.indexOf(crest)).toBe(r.messages.findIndex(m => m.content === 'show the map') - 1);
    expect(r.messages.some(m => m.content.includes('base64'))).toBe(false);
  });

  it('send only the caption, with the entry\'s role, when the preset does not inline media', () => {
    const r = build(chat, {}, { entries: images, preset: { ...preset, media_inlining: false } });
    const map = r.messages.find(m => m.content === 'A map of Aster')!;
    expect(map.role).toBe('system');
    expect(map.images).toBeUndefined();
  });
});
