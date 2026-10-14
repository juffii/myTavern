import { describe, expect, it } from 'vitest';
import { checkWorldInfo, DEFAULT_WI_SETTINGS, type WIScanInput } from '../src/core/worldinfo/scan';
import { normalizeWorldEntry } from '../src/core/st/card';
import { estimateTokens } from '../src/core/tokens';

function scan(entries: any[], patch: Partial<WIScanInput> = {}) {
  return checkWorldInfo({
    books: [{ name: 'W', source: 'character', entries: entries.map((e, i) => normalizeWorldEntry({ uid: i, ...e }, i)) }],
    chat: ['dragon'], globalScanData: { trigger: 'normal', personaDescription: '', characterDescription: '', characterPersonality: '', characterDepthPrompt: '', scenario: '', creatorNotes: '' },
    settings: { ...DEFAULT_WI_SETTINGS, depth: 2, budgetPercent: 100, maxContext: 10000 }, substitute: s => s, countTokens: estimateTokens,
    ...patch,
  });
}

describe('world-book activation compatibility', () => {
  it('retains in-chat entries with message depth and migrates the old after position', () => {
    const r = scan([{ constant: true, position: 4, depth: 0, content: 'Before' }, { constant: true, position: 4, depth: 99, content: 'After', mytavern: { historyPosition: 'after' } }]);
    expect(r.inChat.map(e => [e.content, e.depth])).toEqual([['After', 0], ['Before', 0]]);
    expect(r.depthEntries).toEqual([]);
  });

  it('keeps outlet values separate from ordinary green attachments', () => {
    const r = scan([{ key: ['dragon'], position: 7, outletName: 'Town', content: 'Outlet' }, { key: ['dragon'], position: 5, content: 'Green' }]);
    expect(r.conditional.map(e => e.content)).toEqual(['Green']);
    expect(r.outlets.Town).toEqual(['Outlet']);
    expect(r.examples).toEqual([]);
  });

  it('counts tokens for the budget only when the entries could reach it', () => {
    const entries = ['甲'.repeat(40), 'B'.repeat(40), 'C'.repeat(40)].map((content, i) => ({ constant: true, order: i, content }));
    let calls = 0;
    const countTokens = (text: string) => { calls++; return text.length; };
    // 3 bytes per CJK character: at most about 220 tokens, far under the budget
    expect(scan(entries, { countTokens }).activated).toHaveLength(3);
    expect(calls).toBe(0);
    // a tight budget still counts and overflows as before
    const tight = scan(entries, { countTokens, settings: { ...DEFAULT_WI_SETTINGS, depth: 2, budgetPercent: 100, maxContext: 100 } });
    expect(calls).toBeGreaterThan(0);
    expect(tight.overflowed).toBe(true);
    expect(tight.activated).toHaveLength(2);
  });

  it('attaches green entries regardless of their saved position and message depth', () => {
    const r = scan([{ key: ['dragon'], position: 4, depth: 99, role: 2, content: 'Green' }]);
    expect(r.conditional.map(e => e.content)).toEqual(['Green']);
    expect(r.inChat).toEqual([]);
  });

  it('reuses the owning user activation without rechecking probability or evaluating its snapshot', () => {
    let randomCalls = 0;
    let contentCalls = 0;
    const entries = [{ key: ['dragon'], useProbability: true, probability: 50, content: '{{incvar::x}}' }];
    const patch = { random: () => { randomCalls++; return .1; }, substitute: (s: string) => { if (s.includes('incvar')) contentCalls++; return s; } };
    const first = scan(entries, patch);
    expect(first.conditional).toHaveLength(1);
    const next = scan(entries, { ...patch, chat: ['edited'], reuseConditional: ['W#0'], frozenConditional: { 'W#0': 'Original rendered value' } });
    expect(next.conditional[0].content).toBe('Original rendered value');
    expect(randomCalls).toBe(1);
    expect(contentCalls).toBe(1);
  });

  it('lets scripts activate an additional green entry during a reused request', () => {
    const r = scan([{ key: ['never'], content: 'Forced' }], { reuseConditional: [], forced: [{ world: 'W', uid: 0 }] });
    expect(r.conditional.map(e => e.content)).toEqual(['Forced']);
  });

  it('retains sticky at the same floor and evaluates preview against a cloned timer store', () => {
    const timed = { sticky: {}, cooldown: {} };
    const entries = [{ key: ['dragon'], content: 'Sticky', sticky: 3, cooldown: 2 }];
    scan(entries, { timed });
    const saved = structuredClone(timed);
    expect(scan(entries, { timed, chat: ['other'] }).conditional).toHaveLength(1);
    expect(timed).toEqual(saved);
    expect(scan(entries, { timed, chat: ['other', 'other'], isDryRun: true }).conditional).toHaveLength(1);
    scan(entries, { timed, chat: ['1', '2', '3', '4', '5'], isDryRun: true });
    expect(timed).toEqual(saved);
  });
});
