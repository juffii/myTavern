/** Conversation layout, atomic history groups and input-owned prompt attachments. */
import { describe, expect, it } from 'vitest';
import { assemble } from '../src/core/prompt/assemble';
import { layoutPrompt, type LayoutOptions } from '../src/core/prompt/layout';
import { promptAnchor, setPromptAnchor } from '../src/core/prompt/anchors';
import type { GenerationType } from '../src/core/prompt/plan';
import { VariableStore } from '../src/core/vars';
import { normalizeWorldEntry } from '../src/core/st/card';
import { DEFAULT_WI_SETTINGS } from '../src/core/worldinfo/scan';
import type { Character, ChatMessage, ChatMetadata, Preset, PresetPrompt } from '../src/core/st/types';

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
  normalizeWorldEntry({ uid: 2, key: ['dragon'], content: 'GREEN: dragons fear silver.', position: 1, order: 2 }, 2),
  normalizeWorldEntry({ uid: 3, key: ['castle'], content: 'DEPTH-ONCE: the castle gate is {{getvar::gate}}.', position: 4, depth: 0, order: 3 }, 3),
  normalizeWorldEntry({ uid: 4, constant: true, content: 'DEPTH-PERSIST: always answer in prose.', position: 4, depth: 2, order: 4 }, 4),
];

interface BuildOptions {
  layout?: Partial<LayoutOptions>;
  type?: GenerationType;
  preset?: Preset;
  character?: Character;
}

function build(chat: ChatMessage[], metadata: ChatMetadata, o: BuildOptions = {}) {
  const vars = new VariableStore({
    chat: () => chat,
    metadata: () => metadata,
    globals: () => ({}),
    characterVars: () => ({}),
    presetVars: () => ({}),
    scriptVars: () => ({}),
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
    books: [{ name: 'World', source: 'character', entries }],
    regex: [],
    vars,
    wiSettings: { ...DEFAULT_WI_SETTINGS, depth: 2, budgetPercent: 100 },
    random: () => 0.5,
  });
  return layoutPrompt(plan, { mode: 'conversation', ...o.layout });
}

const lines = (r: { messages: Array<{ role: string; content: string }> }) => r.messages.map(m => `${m.role}: ${m.content}`);

describe('conversation layout', () => {
  const metadata: ChatMetadata = { variables: { gate: 'open' }, note_prompt: 'NOTE', note_depth: 1, note_position: 1, note_interval: 1 };
  const chat: ChatMessage[] = [{ name: 'Bob', is_user: false, mes: 'Greeting' }, { name: 'Alice', is_user: true, mes: 'dragon castle' }];

  it('migrates old blue depth to before history, and all ordinary green positions to user attachments', () => {
    const r = build(chat, structuredClone(metadata));
    const texts = r.messages.map(m => m.content);
    const user = texts.indexOf('dragon castle');
    expect(texts.findIndex(x => x.includes('DEPTH-PERSIST'))).toBeLessThan(texts.indexOf('Greeting'));
    expect(texts.findIndex(x => x.includes('GREEN:'))).toBeGreaterThan(user);
    expect(texts.findIndex(x => x.includes('DEPTH-ONCE:'))).toBeGreaterThan(user);
    expect(texts.indexOf('NOTE')).toBeLessThan(user);
    expect(r.newLore.map(l => l.id).sort()).toEqual(['World#2', 'World#3']);
  });

  it('reuses the original green snapshot when hit again after edits or variable changes', () => {
    const first = build(chat, structuredClone(metadata));
    const history = structuredClone(chat);
    history[1].extra = { mytavern: { schemaVersion: 1, id: 'user', lore: first.newLore } };
    const next = build([...history, { name: 'Bob', is_user: false, mes: 'Reply' }, { name: 'Alice', is_user: true, mes: 'dragon castle again' }], { ...metadata, variables: { gate: 'closed' } });
    expect(next.newLore).toEqual([]);
    expect(next.messages.filter(m => m.content.includes('GREEN:'))).toHaveLength(1);
    expect(next.messages.find(m => m.content.includes('DEPTH-ONCE'))?.content).toContain('open');
    expect(next.messages.find(m => m.content.includes('DEPTH-ONCE'))?.frozen).toBe(true);
    expect(next.messages.findIndex(m => m.content.includes('DEPTH-ONCE'))).toBeLessThan(next.messages.findIndex(m => m.content === 'Reply'));
  });

  it('recalls the original owner bundle after cropping without creating another snapshot', () => {
    const first = build(chat, structuredClone(metadata));
    const history = structuredClone(chat);
    history[1].extra = { mytavern: { schemaVersion: 1, id: 'user', lore: first.newLore } };
    const filler = Array.from({ length: 30 }, (_, i) => ({ name: 'Bob', is_user: false, mes: `filler ${i} `.repeat(60) }));
    const next = build([...history, ...filler, { name: 'Alice', is_user: true, mes: 'dragon castle again' }], structuredClone(metadata), { preset: { ...preset, openai_max_context: 1800, openai_max_tokens: 300 } });
    expect(next.includedHistory).toBeLessThan(next.totalHistory);
    expect(next.newLore).toEqual([]);
    expect(next.messages.some(m => m.content === 'dragon castle')).toBe(true);
    expect(next.messages.filter(m => m.content.includes('GREEN:'))).toHaveLength(1);
    expect(next.tokens).toBeLessThanOrEqual(1500);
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

  it('retains author-note placement and the preset post-history section', () => {
    expect(lines(build(chat, { ...metadata, note_position: 2 })).slice(0, 2)).toEqual(['system: NOTE', 'system: You are Bob.']);
    expect(build(chat, structuredClone(metadata)).messages.at(-1)?.content).toBe('Stay in character.');
    expect(build(chat, {}, { preset: { ...preset, assistant_prefill: 'Prefill' } }).messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Prefill' });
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
    expect(first.newAnchored).toEqual([]);
    expect(first.messages.slice(-4).map(m => m.content)).toEqual(['CARD_TAIL', '[Example Chat]', 'Example input', 'Example output']);
    c.data.post_history_instructions = 'CHANGED';
    const next = build([...chat, { name: 'Bob', is_user: false, mes: 'After tool' }], {}, { preset: p, character: c });
    const texts = next.messages.map(m => m.content);
    expect(texts).not.toContain('CARD_TAIL');
    expect(texts.indexOf('DEPTH')).toBeGreaterThan(texts.indexOf('After tool'));
    expect(texts.indexOf('CHANGED')).toBeGreaterThan(texts.indexOf('DEPTH'));
  });

  it('attaches input-anchored entries to the latest input and reuses the saved rendering while they are unchanged', () => {
    const p = structuredClone(preset);
    const jailbreak = p.prompts.find(x => x.identifier === 'jailbreak')!;
    jailbreak.mytavern = { anchor: 'input' };
    p.prompts.push({ identifier: 'reply', role: 'assistant', content: 'ASSISTANT_TAIL', mytavern: { anchor: 'input' } });
    p.prompt_order[0].order.push({ identifier: 'reply', enabled: true });
    const first = build(chat, structuredClone(metadata), { preset: p });
    expect(first.newAnchored.map(a => a.anchor)).toEqual(['input']);
    const [{ sig, sourcePrefix }] = first.newAnchored;
    const attached = first.messages.filter(m => m.sourceId?.startsWith(sourcePrefix));
    expect(attached.map(m => m.content)).toEqual(['Stay in character.']);
    expect(first.messages.findIndex(m => m.content === 'Stay in character.')).toBeGreaterThan(first.messages.findIndex(m => m.content === 'dragon castle'));
    expect(first.messages.at(-1)?.content).toBe('ASSISTANT_TAIL');

    const history = structuredClone(chat);
    history[1].extra = { mytavern: { schemaVersion: 1, id: 'input', anchored: { input: { sig, messages: attached.map(m => ({ ...m, content: 'SAVED' })) } } } };
    history.push({ name: 'Bob', is_user: false, mes: 'After tool' });
    const next = build(history, structuredClone(metadata), { preset: p });
    const texts = next.messages.map(m => m.content);
    expect(next.newAnchored).toEqual([]);
    expect(texts).not.toContain('Stay in character.');
    expect(texts.indexOf('SAVED')).toBeGreaterThan(texts.indexOf('dragon castle'));
    expect(texts.indexOf('SAVED')).toBeLessThan(texts.indexOf('After tool'));
    expect(next.messages.find(m => m.content === 'SAVED')?.frozen).toBe(true);

    jailbreak.content = 'Edited.';
    const edited = build(history, structuredClone(metadata), { preset: p });
    expect(edited.newAnchored.map(a => a.anchor)).toEqual(['input']);
    expect(edited.messages.map(m => m.content)).toContain('Edited.');
    expect(edited.messages.map(m => m.content)).not.toContain('SAVED');
  });

  it('falls back to the default anchor for unknown values, fixed entries, in-chat entries and disallowed roles', () => {
    const anchor = (p: PresetPrompt) => promptAnchor(p).id;
    expect(anchor({ identifier: 'x', content: '', mytavern: { anchor: 'input' } })).toBe('input');
    expect(anchor({ identifier: 'x', content: '', mytavern: { anchor: 'future' } })).toBe('request');
    expect(anchor({ identifier: 'x', content: '', mytavern: { anchor: 'constructor' } })).toBe('request');
    expect(anchor({ identifier: 'x', content: '', role: 'assistant', mytavern: { anchor: 'input' } })).toBe('request');
    expect(anchor({ identifier: 'x', content: '', injection_position: 1, mytavern: { anchor: 'input' } })).toBe('request');
    expect(anchor({ identifier: 'main', content: '', mytavern: { anchor: 'input' } })).toBe('request');
    const p: PresetPrompt = { identifier: 'x', mytavern: { anchor: 'input', other: 1 } };
    setPromptAnchor(p, 'request');
    expect(p.mytavern).toEqual({ other: 1 });
    setPromptAnchor(p, 'input');
    expect(p.mytavern).toEqual({ other: 1, anchor: 'input' });
    const q: PresetPrompt = { identifier: 'y', mytavern: { anchor: 'input' } };
    setPromptAnchor(q, 'request');
    expect('mytavern' in q).toBe(false);
  });

  it('reserves the latest input and its entire saved attachment under cropping', () => {
    const p = { ...structuredClone(preset), openai_max_context: 800, openai_max_tokens: 200 };
    p.prompts.find(x => x.identifier === 'jailbreak')!.mytavern = { anchor: 'input' };
    const [{ sig }] = build(chat, {}, { preset: p }).newAnchored;
    const h: ChatMessage[] = [
      { name: 'Bob', is_user: false, mes: 'Old'.repeat(4000) },
      { name: 'Alice', is_user: true, mes: 'Latest', extra: { mytavern: { schemaVersion: 1, id: 'latest', anchored: { input: { sig, messages: [{ role: 'system', content: 'SAVED_SUFFIX', sourceId: 'anchor:input:latest:0' }] } } } } },
      { name: 'Bob', is_user: false, mes: 'Intermediate' },
    ];
    const result = build(h, {}, { preset: p });
    expect(result.messages.map(m => m.content)).toContain('SAVED_SUFFIX');
    expect(result.messages.map(m => m.content)).toContain('Latest');
    expect(result.includedHistory).toBe(2);
    expect(result.tokens).toBeLessThanOrEqual(600);
    h[1].extra!.mytavern!.anchored!.input.messages[0].content = 'LARGE_SUFFIX'.repeat(4000);
    expect(() => build(h, {}, { preset: p })).toThrow(/budget/);
  });
});
