import { describe, expect, it, vi } from 'vitest';
import ejs from 'ejs';
import { templateFeatures, TemplateCompileCache } from '../src/core/prompt-template';
import { applyTemplateInjections, parseTemplateInjection } from '../src/core/prompt-template-inject';

describe('Prompt Template compatibility', () => {
  it('fills defaults without replacing live settings or dropping extension fields', () => {
    const current = { enabled: false, unknown: { custom: true }, cache_enabled: 2 };
    const ext = { EjsTemplate: current };
    expect(templateFeatures(ext)).toBe(current);
    expect(templateFeatures(ext)).toBe(current);
    expect(current).toMatchObject({ enabled: false, unknown: { custom: true }, cache_enabled: 2, depth_limit: -1 });
  });

  it('caches compilation, while executing against fresh variables every time', async () => {
    const cache = new TemplateCompileCache<any>();
    const options = { async: true, client: true };
    const compile = vi.fn(() => ejs.compile('<%= value %>', options));
    const a = cache.getOrCompile('<%= value %>', options, true, 64, compile);
    const b = cache.getOrCompile('<%= value %>', options, true, 64, compile);
    expect(await a({ value: 'first' })).toBe('first');
    expect(await b({ value: 'second' })).toBe('second');
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('separates source, delimiter, strict locals and escape functions', () => {
    const cache = new TemplateCompileCache<number>();
    let calls = 0;
    const compile = () => ++calls;
    expect(cache.getOrCompile('A', { delimiter: '%', _with: true }, true, 64, compile)).toBe(1);
    expect(cache.getOrCompile('A', { _with: true, delimiter: '%' }, true, 64, compile)).toBe(1);
    expect(cache.getOrCompile('B', { delimiter: '%' }, true, 64, compile)).toBe(2);
    expect(cache.getOrCompile('A', { delimiter: '?' }, true, 64, compile)).toBe(3);
    expect(cache.getOrCompile('A', { _with: false, destructuredLocals: ['foo'] }, true, 64, compile)).toBe(4);
    expect(cache.getOrCompile('A', { _with: false, destructuredLocals: ['bar'] }, true, 64, compile)).toBe(5);
    const escape = (text: string) => text;
    expect(cache.getOrCompile('A', { escape }, true, 64, compile)).toBe(6);
    expect(cache.getOrCompile('A', { escape }, true, 64, compile)).toBe(6);
    expect(cache.getOrCompile('A', { escape: (text: string) => text }, true, 64, compile)).toBe(7);
  });

  it('evicts the least recently used function, supports unlimited size and retries compilation errors', () => {
    const cache = new TemplateCompileCache<number>();
    let calls = 0;
    const get = (text: string, size = 2, enabled = true) => cache.getOrCompile(text, {}, enabled, size, () => ++calls);
    get('a'); get('b'); expect(get('a')).toBe(1); get('c'); expect(get('b')).toBe(4);
    get('free', 0); get('other', 0); expect(get('free', 0)).toBe(5);
    expect(get('free', 0, false)).toBe(7);
    const failure = vi.fn(() => { throw Error('invalid syntax'); });
    expect(() => cache.getOrCompile('bad', {}, true, 64, failure)).toThrow('invalid syntax');
    expect(() => cache.getOrCompile('bad', {}, true, 64, failure)).toThrow('invalid syntax');
    expect(failure).toHaveBeenCalledTimes(2);
  });
});

describe('@INJECT documented behavior', () => {
  const messages = [{ role: 'system', content: 'main' }, { role: 'user', content: 'hello' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'help me' }];
  const apply = (comment: string) => applyTemplateInjections(messages, [{ comment, content: 'INJECT' }]).map(x => x.content);

  it('supports one-based, zero and negative positions', () => {
    expect(apply('@INJECT pos=0')).toEqual(['INJECT', 'main', 'hello', 'reply', 'help me']);
    expect(apply('@INJECT pos=1')).toEqual(apply('@INJECT pos=0'));
    expect(apply('@INJECT pos=3')).toEqual(['main', 'hello', 'INJECT', 'reply', 'help me']);
    expect(apply('@INJECT pos=-1')).toEqual(['main', 'hello', 'reply', 'INJECT', 'help me']);
    expect(apply('@INJECT pos=99')).toEqual(['main', 'hello', 'reply', 'help me', 'INJECT']);
  });

  it('targets the original role occurrence without drifting as messages are inserted', () => {
    const entries = [
      { comment: '@INJECT target=user,index=-1,at=after,role=assistant', content: 'last' },
      { comment: '@INJECT target=user,index=1,at=before', content: 'first' },
      { comment: '@INJECT pos=2', content: 'pos', order: -1 },
    ];
    expect(applyTemplateInjections(messages, entries).map(x => x.content)).toEqual(['main', 'pos', 'first', 'hello', 'reply', 'help me', 'last']);
    expect(apply('@INJECT target=assistant,index=-1,at=after')).toEqual(['main', 'hello', 'reply', 'INJECT', 'help me']);
    expect(apply('@INJECT target=user,index=9')).toEqual(messages.map(x => x.content));
  });

  it('matches quoted regex with spaces and commas after positional injections', () => {
    expect(apply('@INJECT regex="help me",at=after')).toEqual(['main', 'hello', 'reply', 'help me', 'INJECT']);
    const entries = [{ comment: '@INJECT pos=1', content: 'a,b' }, { comment: "@INJECT regex='a,b'", content: 'regex' }];
    expect(applyTemplateInjections(messages, entries).map(x => x.content)).toEqual(['regex', 'a,b', 'main', 'hello', 'reply', 'help me']);
    expect(parseTemplateInjection('@INJECT regex="role=user,pos=2"')).toMatchObject({ mode: 'regex', role: 'system' });
  });

  it('preserves order ties, rejects malformed instructions, and leaves original metadata intact', () => {
    const frozen = { role: 'assistant', content: 'original', frozen: true, tool_calls: [{ id: 'call' }] };
    const entries = ['a', 'b', 'c'].map(content => ({ comment: '@INJECT pos=0', content, order: 5 }));
    const result = applyTemplateInjections([frozen], entries);
    expect(result.map(x => x.content)).toEqual(['a', 'b', 'c', 'original']);
    expect(result[3]).toBe(frozen);
    expect(frozen).toEqual({ role: 'assistant', content: 'original', frozen: true, tool_calls: [{ id: 'call' }] });
    for (const invalid of ['@INJECT regex="["', '@INJECT pos=oops', '@INJECT target=tool', '@INJECTED pos=1', 'normal entry', '@INJECT']) expect(parseTemplateInjection(invalid)).toBeNull();
  });
});
