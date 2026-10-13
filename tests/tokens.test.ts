import { describe, expect, it } from 'vitest';
import { countMessageTokens, countMessagesTokens, countTokens, encodeText, decodeText, getTokenizerModel, tokenizerModelForType, tokenizers } from '../src/core/tokens';

describe('SillyTavern tokenizer accounting', () => {
  it.each([
    ['gpt-3.5-turbo', [9906, 11, 1917, 0]],
    ['gpt-4o', [13225, 11, 2375, 0]],
    ['gpt2', [15496, 11, 995, 0]],
  ])('returns actual %s token IDs', (model, ids) => {
    expect(encodeText('Hello, world!', model as string)).toEqual(ids);
    expect(countTokens('Hello, world!', model as string)).toBe(4);
    expect(decodeText(ids as number[], model as string)).toBe('Hello, world!');
  });

  it('counts multilingual, whitespace and literal special-token text', () => {
    expect(countTokens('你好，世界！', 'gpt-4o')).toBe(4);
    expect(countTokens('你好，世界！', 'gpt-3.5-turbo')).toBe(7);
    expect(countTokens(' ', 'gpt-4o')).toBe(1);
    expect(countTokens('🧙‍♀️你好', 'gpt-4o')).toBeGreaterThan(1);
    expect(countTokens('<|endoftext|>', 'gpt-4o')).toBeGreaterThan(1);
    expect(countTokens(null)).toBe(0);
    expect(encodeText('')).toEqual([]);
  });

  it('selects the ST model tokenizer and its unknown-model fallback', () => {
    expect(getTokenizerModel('gpt-4.1-mini')).toBe('gpt-4o');
    expect(getTokenizerModel('o3-mini')).toBe('gpt-4o');
    expect(getTokenizerModel('claude-sonnet-4-5')).toBe('claude');
    expect(getTokenizerModel('other-model', 'anthropic')).toBe('claude');
    expect(getTokenizerModel('deepseek-chat')).toBe('deepseek');
    expect(getTokenizerModel('meta-llama/llama-3.3-70b')).toBe('llama3');
    expect(getTokenizerModel('gemini-2.5-pro')).toBe('gemma');
    expect(getTokenizerModel('unknown')).toBe('gpt-3.5-turbo');
    expect(tokenizerModelForType(tokenizers.GPT2, 'claude')).toBe('gpt2');
    expect(tokenizerModelForType(tokenizers.CLAUDE, 'gpt-4o')).toBe('claude');
    expect(tokenizerModelForType(tokenizers.OPENAI, 'gpt-4o')).toBe('gpt-4o');
  });

  it('includes encoded roles, names and message framing in the prompt budget', () => {
    const messages = [{ role: 'system', content: 'Hello, world!' }, { role: 'user', name: 'Alice', content: 'Hi' }];
    expect(countMessageTokens(messages[0], 'gpt-4o')).toBe(8);
    expect(countMessageTokens(messages[1], 'gpt-4o')).toBe(7);
    expect(countMessagesTokens(messages, 'gpt-4o')).toBe(18);
    expect(countMessagesTokens([], 'gpt-4o')).toBe(3);
  });

  it('includes tool calls, results, structured blocks and retained reasoning', () => {
    const base = { role: 'assistant', content: 'Hi' };
    expect(countMessageTokens({ ...base, tool_calls: [{ id: 'call_1', name: 'read', arguments: '{"query":"你好"}' }] }, 'gpt-4o')).toBeGreaterThan(countMessageTokens(base, 'gpt-4o'));
    expect(countMessageTokens({ ...base, reasoning: 'Think carefully.' }, 'gpt-4o')).toBeGreaterThan(countMessageTokens(base, 'gpt-4o'));
    expect(countMessageTokens({ role: 'tool', content: 'Result', tool_call_id: 'call_1' }, 'gpt-4o')).toBeGreaterThan(countMessageTokens({ role: 'tool', content: 'Result' }, 'gpt-4o'));
    expect(countMessageTokens({ ...base, blocks: [{ type: 'text', text: 'Long structured content.' }] }, 'gpt-4o')).toBeGreaterThan(countMessageTokens(base, 'gpt-4o'));
  });

  it('counts a signed thinking replay at the thinking tokens reported, not its summary', () => {
    const base = { role: 'assistant', content: 'Hi', reasoning: 'A short summary.' };
    const plain = countMessageTokens({ role: 'assistant', content: 'Hi' }, 'gpt-4o');
    expect(countMessageTokens({ ...base, reasoningSignature: 'sig', reasoningTokens: 5000 }, 'gpt-4o')).toBe(plain + 5000);
    // without a signature the text itself is what gets replayed (DeepSeek), or nothing reported to go by
    expect(countMessageTokens({ ...base, reasoningTokens: 5000 }, 'gpt-4o')).toBe(countMessageTokens(base, 'gpt-4o'));
    expect(countMessageTokens({ ...base, reasoningSignature: 'sig' }, 'gpt-4o')).toBe(countMessageTokens(base, 'gpt-4o'));
  });

  it.each(['gpt-4o', 'gpt-3.5-turbo-0301', 'gemma', 'claude'])('keeps %s message framing when supplied with asynchronous fragment counts', model => {
    const message = { role: 'assistant', name: 'Alice', content: 'Hello', reasoning: 'Thinking', tool_call_id: 'call_1', tool_calls: [{ id: 'call_1' }] };
    const fragments = new Map<string, number>();
    countMessageTokens(message, model, text => { fragments.set(text ?? '', 0); return 0; });
    for (const text of fragments.keys()) fragments.set(text, countTokens(text, 'gpt-4o'));
    expect(countMessageTokens(message, model, text => fragments.get(text ?? '')!))
      .toBe(countMessageTokens(message, model, text => countTokens(text, 'gpt-4o')));
    expect(fragments.size).toBeGreaterThan(0);
  });
});
