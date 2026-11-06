import { describe, expect, it } from 'vitest';
import { countMessagesTokens, countTokens, encodeText, estimateMisses, isEstimating, peekTokenCount, primeTokenCount, roughTokens, type TokenMisses } from '../src/core/tokens';

const model = 'gpt-4o';
const long = (seed: string) => `${seed} `.repeat(40);

describe('token count cache', () => {
  it('keeps counts of long texts and answers them again', () => {
    const text = long('cached text');
    expect(peekTokenCount(text, model)).toBeUndefined();
    const n = countTokens(text, model);
    expect(n).toBe(encodeText(text, model).length);
    expect(peekTokenCount(text, model)).toBe(n);
  });

  it('takes counts made elsewhere', () => {
    const text = long('primed elsewhere');
    primeTokenCount(text, model, 12345);
    expect(countTokens(text, model)).toBe(12345);
  });
});

describe('estimating passes', () => {
  it('estimates and collects what is not counted yet, and counts short texts', () => {
    const text = long('not counted yet');
    const misses: TokenMisses = new Map();
    const n = estimateMisses(misses, () => {
      expect(isEstimating()).toBe(true);
      expect(countTokens('short', model)).toBe(encodeText('short', model).length);
      return countTokens(text, model);
    });
    expect(isEstimating()).toBe(false);
    expect(n).toBe(roughTokens(text));
    expect([...misses.get(model)!]).toEqual([text]);
    expect(peekTokenCount(text, model)).toBeUndefined();
  });

  it('a pass after the misses are counted gives the exact counts', () => {
    const messages = [{ role: 'user', content: long('第一条消息 hello') }, { role: 'assistant', content: long('第二条 reply') }];
    const misses: TokenMisses = new Map();
    estimateMisses(misses, () => countMessagesTokens(messages, model));
    // what the worker does: count each text with the same tokenizer
    for (const [m, texts] of misses) for (const text of texts) primeTokenCount(text, m, encodeText(text, m).length);
    const again: TokenMisses = new Map();
    const settled = estimateMisses(again, () => countMessagesTokens(messages, model));
    expect(again.size).toBe(0);
    expect(settled).toBe(countMessagesTokens(messages, model));
  });

  it('a rough count reads CJK as a token a character', () => {
    expect(roughTokens('你好世界')).toBe(4);
    expect(roughTokens('abcdefgh')).toBe(2);
  });
});
