import { describe, expect, it } from 'vitest';
import { UNSET_SENTINEL, duplicateCardName, forbiddenFileName, mergeCard, tavernCardError } from '../src/server/st-characters';

const v2 = () => ({
  spec: 'chara_card_v2', spec_version: '2.0', name: 'A',
  data: { name: 'A', description: 'd', personality: '', scenario: '', first_mes: 'hi', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: { fav: false, depth_prompt: { depth: 4 } } },
});

describe("SillyTavern's card checks", () => {
  it('accepts V1, V2 and V3 cards and names the field that failed', () => {
    expect(tavernCardError({ name: 'a', description: '', personality: '', scenario: '', first_mes: '', mes_example: '' })).toBeNull();
    expect(tavernCardError(v2())).toBeNull();
    expect(tavernCardError({ spec: 'chara_card_v3', spec_version: '3.0', data: {} })).toBeNull();
    const broken = v2() as any;
    delete broken.data.tags;
    // V1 fails first, then V2 on data.tags, then V3 on spec: ST reports the last check that failed
    expect(tavernCardError(broken)).toBe('spec');
    expect(tavernCardError({ spec: 'chara_card_v3', spec_version: '4.0', data: {} })).toBe('spec_version');
  });

  it('deep-merges an update, removes the keys set to the sentinel and never takes json_data', () => {
    const merged = mergeCard({ ...v2(), json_data: '{}' }, { data: { description: 'new', extensions: { fav: true, depth_prompt: UNSET_SENTINEL } }, json_data: 'x', extra: 1 });
    expect(merged.error).toBeUndefined();
    expect(merged.card.data.description).toBe('new');
    expect(merged.card.data.first_mes).toBe('hi');
    expect(merged.card.data.extensions).toEqual({ fav: true });
    expect(merged.card.extra).toBe(1);
    expect(merged.card.json_data).toBeUndefined();
    // a merge that leaves no valid card is refused with the field
    expect(mergeCard(v2(), { spec: 'nope' }).error).toBe('spec');
  });

  it("names a copy as ST's duplicate does", () => {
    expect(duplicateCardName('Alice.png', () => false)).toBe('Alice_1.png');
    expect(duplicateCardName('Alice_3.png', () => false)).toBe('Alice_4.png');
    const taken = new Set(['Alice_1.png', 'Alice_2.png']);
    expect(duplicateCardName('Alice.png', f => taken.has(f))).toBe('Alice_3.png');
  });

  it('refuses a file name with a path in it, as ST validates it', () => {
    expect(forbiddenFileName({ avatar_url: '../x.png' }, 'avatar_url')).toBe(true);
    expect(forbiddenFileName({ avatar_url: 'a\\b.png' }, 'avatar_url')).toBe(true);
    expect(forbiddenFileName({ avatar_url: 'ok.png' }, 'avatar_url')).toBe(false);
    expect(forbiddenFileName({}, 'avatar_url')).toBe(false);
    expect(forbiddenFileName(null, 'avatar_url')).toBe(false);
  });
});
