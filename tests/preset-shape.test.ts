import { describe, expect, it } from 'vitest';
import { DEFAULT_PROMPT_ORDER, GLOBAL_ORDER_ID, normalizePreset } from '../src/core/st/preset';

/** A character card: real files look like this, and they are not presets at all. */
const card = {
  spec: 'chara_card_v3',
  spec_version: '3.0',
  data: { name: 'A card', description: '', first_mes: '<start>' },
  first_mes: '<start>',
  character_book: { entries: [] },
};

/** ST's Default.json, as the server passes it in. */
const defaults = {
  prompts: [
    { identifier: 'main', name: 'Main Prompt', content: 'Write {{char}}...', system_prompt: true },
    { identifier: 'jailbreak', name: 'Jailbreak Prompt', content: '', system_prompt: true },
    { identifier: 'chatHistory', name: 'Chat History', marker: true },
  ],
  prompt_order: [{ character_id: GLOBAL_ORDER_ID, order: [{ identifier: 'main', enabled: true }, { identifier: 'jailbreak', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
} as any;

const ids = (preset: { prompts: Array<{ identifier: string }> }) => preset.prompts.map(p => p.identifier);
const order = (preset: { prompt_order: Array<{ character_id: number; order: Array<{ identifier: string }> }> }) => preset.prompt_order[0].order.map(o => o.identifier);

describe('normalizePreset (ST PromptManager.sanitizeServiceSettings)', () => {
  it('replaces an empty prompt list with the default one, as ST does on load', () => {
    const preset = normalizePreset(card, defaults);
    expect(ids(preset)).toEqual(['main', 'jailbreak', 'chatHistory']);
    expect(order(preset)).toEqual(['main', 'chatHistory', 'jailbreak']);
    // the file's own fields stay: only the preset parts it lacks are filled in
    expect(preset.spec).toBe('chara_card_v3');
  });

  it('appends the default prompts a partial list is missing', () => {
    const preset = normalizePreset({ prompts: [{ identifier: 'main', content: 'mine' }], prompt_order: [{ character_id: GLOBAL_ORDER_ID, order: [{ identifier: 'main', enabled: true }] }] }, defaults);
    expect(ids(preset)).toEqual(['main', 'jailbreak', 'chatHistory']);
    expect(preset.prompts[0].content).toBe('mine');
    // the order keeps what the file had; ST only completes the list
    expect(order(preset)).toEqual(['main']);
  });

  it('completes a missing order with the default one and drops rows pointing at nothing', () => {
    // the missing default prompts were appended first, so the default order's rows all have a prompt
    const withoutOrder = normalizePreset({ prompts: [{ identifier: 'main' }] }, defaults);
    expect(order(withoutOrder)).toEqual(['main', 'chatHistory', 'jailbreak']);

    const noFallback = normalizePreset({ prompts: [{ identifier: 'main' }] });
    expect(order(noFallback)).toEqual(['main']);

    const deadRows = normalizePreset({ prompts: [{ identifier: 'main' }], prompt_order: [{ character_id: GLOBAL_ORDER_ID, order: [{ identifier: 'main' }, { identifier: 'gone' }] }] });
    expect(order(deadRows)).toEqual(['main']);
  });

  it('gives a prompt without an identifier one, like ST getUuidv4', () => {
    const preset = normalizePreset({ prompts: [{ content: 'no identifier' }, { identifier: 'main' }, { identifier: 'main', content: 'duplicate' }, 42] });
    expect(preset.prompts).toHaveLength(2);
    expect(preset.prompts[1].identifier).toBe('main');
    expect(preset.prompts[0].identifier).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('leaves a file with no prompts and no defaults without prompts, and without taking anything else away', () => {
    const preset = normalizePreset(card);
    expect(preset.prompts).toEqual([]);
    expect(preset.prompt_order).toEqual([{ character_id: GLOBAL_ORDER_ID, order: [] }]);
    expect(preset.extensions).toEqual({});
    expect(DEFAULT_PROMPT_ORDER).toHaveLength(12);
  });

  it('survives whatever the file held', () => {
    for (const raw of [null, 'not a preset', [1, 2, 3], 7]) {
      const preset = normalizePreset(raw, defaults);
      expect(ids(preset)).toEqual(['main', 'jailbreak', 'chatHistory']);
    }
  });

  it("keeps what extensions stored on the order rows and entries, as ST saves presets as they came", () => {
    const raw = {
      prompts: [{ identifier: 'main' }],
      prompt_order: [{
        character_id: 100000,
        order: [{ identifier: 'main', enabled: true, extension: { note: 'entry field' } }],
        xiaobai_ext: { scheduledTasks: [{ id: 't', name: 'Task', commands: '/echo hi' }] },
      }],
    };
    const preset = normalizePreset(raw);
    expect(preset.prompt_order[0].xiaobai_ext).toEqual({ scheduledTasks: [{ id: 't', name: 'Task', commands: '/echo hi' }] });
    expect((preset.prompt_order[0].order[0] as any).extension).toEqual({ note: 'entry field' });
    // and what one normalize kept, another leaves alone
    expect(normalizePreset(preset).prompt_order[0]).toEqual(preset.prompt_order[0]);
  });
});
