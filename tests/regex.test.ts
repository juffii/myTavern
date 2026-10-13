import { describe, expect, it } from 'vitest';
import { applyRegexScripts, findRegexFor, normalizeRegexScript, regexFromString, regexSkipReason, runRegexScript } from '../src/core/regex';
import { applyRegexPreset, captureRegexPreset, importRegexScripts, moveRegexScripts, regexPresetChanged, type RegexLists } from '../src/core/regex-management';

const script = (id: string, patch = {}) => normalizeRegexScript({ id, scriptName: id, findRegex: '/a/g', replaceString: 'b', placement: [2], ...patch });
const lists = (): RegexLists => ({ global: [script('a'), script('b', { disabled: true }), script('c')], preset: [script('p')], character: [script('r')] });

describe('regex execution compatibility', () => {
  it('uses bare expressions as regexes and supports unescaped slashes in literals', () => {
    expect(runRegexScript(script('a', { findRegex: 'a+', replaceString: 'x' }), 'aa aa')).toBe('x aa');
    expect(regexFromString('/<a>(.*?)</a>/g')?.source).toBe('<a>(.*?)<\\/a>');
    expect(regexFromString('/[/g')).toBeNull();
  });
  it('handles numbered/named groups, match aliases, trim strings and replacement macros', () => {
    const s = script('a', { findRegex: '/(?<word>hello)-(world)/g', replaceString: '$0|{{match}}|$1|$2|$<word>|{{char}}', trimStrings: ['{{trim}}'] });
    const hooks = { substitute: (s: string) => s.replaceAll('{{trim}}', 'lo').replaceAll('{{char}}', 'Alice'), substituteEscaped: (s: string) => s };
    expect(runRegexScript(s, 'hello-world', hooks)).toBe('hel-world|hel-world|hel|world|hel|Alice');
  });
  it('never exposes the callback offset, input or groups object as missing captures', () => {
    expect(runRegexScript(script('a', { findRegex: '/(a)/g', replaceString: '$2|$3|$99' }), 'x a')).toBe('x ||');
    expect(runRegexScript(script('a', { findRegex: '/(?<x>a)/g', replaceString: '$2|$3|$4|$<missing>' }), 'a')).toBe('|||');
  });
  it('resets compiled regex state on consecutive runs', () => {
    const s = script('a');
    expect(runRegexScript(s, 'aa')).toBe('bb');
    expect(runRegexScript(s, 'aa')).toBe('bb');
  });
  it('evaluates find macros once when the debugger passes a compiled expression', () => {
    let calls = 0;
    const hooks = { substitute: (_s: string) => { calls++; return '/a/g'; }, substituteEscaped: (s: string) => s };
    const s = script('a', { findRegex: '{{pattern}}', substituteRegex: 1, replaceString: '' });
    const compiled = findRegexFor(s, hooks);
    expect(runRegexScript(s, 'a', { ...hooks, substitute: s => s }, compiled)).toBe('');
    expect(calls).toBe(1);
  });
  it('shares stage, edit, placement and depth filtering with the debugger', () => {
    const s = script('a', { markdownOnly: true, promptOnly: true, minDepth: 1, maxDepth: 2 });
    expect(regexSkipReason(s, 2, { isPrompt: true, depth: 1 })).toBeNull();
    expect(applyRegexScripts('a', [s], 2, { isPrompt: true, depth: 1 })).toBe('b');
    for (const opts of [{}, { isMarkdown: true, depth: 0 }, { isPrompt: true, depth: 3 }, { isMarkdown: true, depth: 1, isEdit: true }]) {
      expect(regexSkipReason(s, 2, opts)).not.toBeNull();
      expect(applyRegexScripts('a', [s], 2, opts)).toBe('a');
    }
    expect(regexSkipReason(s, 1, { isMarkdown: true })).not.toBeNull();
  });
});

describe('regex management', () => {
  it('round-trips ST switch presets without overwriting scripts or losing newly added ones', () => {
    const original = lists();
    const saved = captureRegexPreset(original, 'state', 'State');
    expect(saved.global).toEqual([{ id: 'a' }, { id: 'c' }]);
    expect(saved.scoped).toEqual([{ id: 'r' }]);
    const modified = lists();
    modified.global = [script('c', { disabled: true }), script('new'), script('b'), script('a', { replaceString: 'edited' })];
    expect(regexPresetChanged(modified, saved)).toBe(true);
    const applied = applyRegexPreset(modified, saved);
    expect(applied.global.map(s => [s.id, s.disabled])).toEqual([['a', false], ['c', false], ['new', true], ['b', true]]);
    expect(applied.global[0].replaceString).toBe('edited');
    expect(regexPresetChanged(applied, saved)).toBe(false);
    expect(modified.global[0].disabled).toBe(true);
    expect(regexPresetChanged({ ...original, global: [original.global[2], original.global[1], original.global[0]] }, saved)).toBe(true);
  });
  it('preserves extra imported fields and resolves duplicate IDs across scopes/files', () => {
    const data = [script('a', { extra: { preserved: true } }), script('a')];
    const result = importRegexScripts(data, ['a']);
    expect(new Set(result.map(s => s.id)).size).toBe(2);
    expect(result.every(s => s.id !== 'a')).toBe(true);
    expect(result[0].extra).toEqual({ preserved: true });
    expect(importRegexScripts(script('unique'))[0].id).toBe('unique');
    expect(() => importRegexScripts([script('ok'), null])).toThrow('Item 2');
    expect(() => importRegexScripts({ name: 'preset', global: [] })).toThrow();
    expect(() => importRegexScripts({ ...script('bad'), placement: '2' })).toThrow();
  });
  it('moves across scopes in execution order and leaves nonselected scripts intact', () => {
    const original = lists();
    original.character.push(script('a'));
    const moved = moveRegexScripts(original, { global: ['a'], preset: ['p'], character: ['r'] }, 'character');
    expect(moved.global.map(s => s.id)).toEqual(['b', 'c']);
    expect(moved.preset).toEqual([]);
    expect(moved.character.map(s => s.scriptName)).toEqual(['r', 'a', 'a', 'p']);
    expect(new Set(moved.character.map(s => s.id)).size).toBe(4);
    expect(original.global).toHaveLength(3);
  });
});
