import { describe, expect, it } from 'vitest';
import { tokenizeScript, commandCompletion, indentScript } from '../src/core/slash-editor';

describe('STscript editor without evaluation', () => {
  it('preserves all text, including nested macros, escaped pipes, closures and incomplete strings', () => {
    const script = '/let x {{setvar::x::{{arg::input}}}} | /run {: /pass "<script> | /wrong" :} | /pass a\\|b | /# comment /hidden | /pass "open';
    const tokens = tokenizeScript(script);
    expect(tokens.map(token => token.text).join('')).toBe(script);
    expect(tokens.filter(token => token.kind === 'command').map(token => token.text)).toEqual(['/let', '/run', '/pass', '/pass', '/pass']);
    expect(tokens.find(token => token.kind === 'macro')?.text).toBe('{{setvar::x::{{arg::input}}}}');
    expect(tokens.filter(token => token.kind === 'comment').map(token => token.text)).toEqual(['/# comment /hidden ']);
  });
  it('completes only actual command tokens and replaces the full command when the cursor is inside it', () => {
    const names = ['qr-list', 'qr-get', 'return'];
    expect(commandCompletion('/qr-later value', 5, names)).toEqual({ start: 1, end: 9, names: ['qr-list'] });
    const script = '/run {: /qr- :}';
    expect(commandCompletion(script, 12, names)?.names).toEqual(['qr-get', 'qr-list']);
    for (const text of ['/pass " /qr-', '/pass {{arg::/qr-', '/# /qr-', '/pass path/qr-']) {
      expect(commandCompletion(text, text.length, names)).toBeUndefined();
    }
  });
  it('indents and outdents selected lines without including the following unselected line', () => {
    const text = 'alpha\nbeta\ngamma';
    const indented = indentScript(text, 0, 11);
    expect(indented).toEqual({ text: '\talpha\n\tbeta\ngamma', start: 1, end: 13 });
    expect(indentScript(indented.text, 0, 13, true)).toEqual({ text, start: 0, end: 11 });
    expect(indentScript('\nnext', 0, 1)).toEqual({ text: '\t\nnext', start: 1, end: 2 });
  });
  it('highlights closure parameters and nested block comments without offering commands inside comments', () => {
    const text = '/run {: who="default" action={: /pass OK :} /* /hidden | /* /hidden *| *| /pass {{var::who}} :}';
    const tokens = tokenizeScript(text);
    expect(tokens.map(token => token.text).join('')).toBe(text);
    expect(tokens.filter(token => token.kind === 'command').map(token => token.text)).toEqual(['/run', '/pass', '/pass']);
    expect(tokens.filter(token => token.kind === 'comment').map(token => token.text)).toEqual(['/* /hidden | /* /hidden *| *|']);
    expect(commandCompletion(text, text.indexOf('/hidden') + 4, ['hidden'])).toBeUndefined();
    const caret = text.lastIndexOf('/pass') + 3;
    expect(commandCompletion(text, caret, ['pass'])?.names).toEqual(['pass']);
  });
  it('outdents at the start of a line and handles both tabs and spaces', () => {
    expect(indentScript('    text', 0, 0, true)).toEqual({ text: 'text', start: 0, end: 0 });
    expect(indentScript('\tfirst\n  second', 0, 15, true, 4).text).toBe('first\nsecond');
    expect(indentScript('abcdef', 2, 4)).toEqual({ text: 'ab\tef', start: 3, end: 3 });
  });
});
