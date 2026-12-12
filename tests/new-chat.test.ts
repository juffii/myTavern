import { describe, expect, it } from 'vitest';
import { newChatIntro } from '../src/core/st/new-chat';

const card = (new_chat: unknown) => ({ mytavern: { new_chat } });

describe('new chat intro of a card', () => {
  it('is a text, or a text with prompts', () => {
    expect(newChatIntro(card(' Ask me anything. '))).toEqual({ text: 'Ask me anything.', prompts: [] });
    expect(newChatIntro(card({ text: 'Hi', prompts: ['One', '', 2, ' Two '] }))).toEqual({ text: 'Hi', prompts: ['One', 'Two'] });
    expect(newChatIntro(card({ prompts: ['Only prompts'] }))).toEqual({ text: '', prompts: ['Only prompts'] });
  });
  it("is given per language: the page's, its base language, English, then the first", () => {
    const field = card({ en: { text: 'English', prompts: ['A'] }, 'zh-CN': 'Chinese', ja: { text: 'Japanese' } });
    expect(newChatIntro(field, 'zh-cn')?.text).toBe('Chinese');
    expect(newChatIntro(field, 'ja-jp')?.text).toBe('Japanese');
    expect(newChatIntro(field, 'fr-fr')).toEqual({ text: 'English', prompts: ['A'] });
    expect(newChatIntro(card({ de: 'Deutsch' }), 'fr-fr')?.text).toBe('Deutsch');
  });
  it('is absent for cards without one, and for values that are not one', () => {
    for (const extensions of [undefined, null, {}, { mytavern: {} }, card(''), card(7), card([]), card({ text: 3 }), card({ en: { text: '' } }), card({ text: '', prompts: [] })]) {
      expect(newChatIntro(extensions)).toBeNull();
    }
  });
  it('keeps to a few short prompts', () => {
    const intro = newChatIntro(card({ text: 'x'.repeat(2000), prompts: Array.from({ length: 20 }, (_, i) => `p${i}`.padEnd(500, '.')) }))!;
    expect(intro.text.length).toBe(600);
    expect(intro.prompts.length).toBe(6);
    expect(intro.prompts[0].length).toBe(200);
  });
});
