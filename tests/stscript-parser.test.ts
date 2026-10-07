import { describe, it, expect } from 'vitest';
import { StscriptSyntaxParser } from '../src/core/stscript-parser';
import { SyntaxClosure, PARSER_FLAG } from '../src/core/stscript-model';

const commands = Object.fromEntries(['pass', 'return', 'break', 'run', 'let', 'times', 'getvar', 'getglobalvar', 'parser-flag', 'capture'].map(name => [name, { name, splitUnnamedArgument: ['let', 'times', 'capture'].includes(name), splitUnnamedArgumentCount: name === 'let' ? 1 : undefined, unnamedArgumentList: [{}] }]));
const parse = (text: string) => new StscriptSyntaxParser(commands, { [PARSER_FLAG.STRICT_ESCAPING]: true }).parse(text);
describe('native STscript grammar', () => {
  it('preserves whitespace in text, quotes and split-count tails', () => {
    const ast = parse('/pass alpha  beta\n gamma | /let x " two  words "');
    expect(ast.executorList[0].unnamedArgumentList[0].value).toBe('alpha  beta\n gamma');
    expect(ast.executorList[1].unnamedArgumentList.map(a => a.value)).toEqual(['x', ' two  words ']);
  });
  it('parses closure parameters, nested defaults and immediate invocation', () => {
    const ast = parse('/let f {: x="default value" y={: /pass 2 :}() /pass {{var::x}} :} | /pass {: /return inner :}()');
    const closure = ast.executorList[0].unnamedArgumentList[1].value as SyntaxClosure;
    expect(closure.argumentList.map(a => a.name)).toEqual(['x', 'y']);
    expect((closure.argumentList[1].value as SyntaxClosure).executeNow).toBe(true);
    expect((ast.executorList[1].unnamedArgumentList[0].value as SyntaxClosure).executeNow).toBe(true);
  });
  it('distinguishes pipes, pipe breaks, escaped delimiters and nested macro pipes', () => {
    const ast = parse('/pass a\\|b | /pass \\{: literal \\:} || /pass {{random::a|b::{{pipe}}}}');
    expect(ast.executorList).toHaveLength(3);
    expect(ast.executorList[0].unnamedArgumentList[0].value).toBe('a|b');
    expect(ast.executorList[1].unnamedArgumentList[0].value).toBe('{: literal \\:}');
    expect(ast.executorList[2].injectPipe).toBe(false);
  });
  it('handles block comments and shorthand calls with named arguments', () => {
    const ast = parse('/* ignored | /unknown *| /let f {: /pass ok :} | /:f arg="two words"');
    expect(ast.executorList.map(c => c.name)).toEqual(['let', ':']);
    expect(ast.executorList[1].namedArgumentList[0].value).toBe('two words');
  });
  it('keeps repeated named arguments and metadata-driven argument splitting', () => {
    const ast = parse('/capture tag=a tag=b "hello world" [1, 2]');
    expect(ast.executorList[0].namedArgumentList.map(a => a.value)).toEqual(['a', 'b']);
    expect(ast.executorList[0].unnamedArgumentList.map(a => a.value)).toEqual(['hello world', '[1, 2]']);
  });
  it('applies parser flags to the following commands and diagnoses incomplete syntax', () => {
    const ast = new StscriptSyntaxParser(commands).parse('/parser-flag STRICT_ESCAPING on | /pass "a|b"');
    expect(ast.executorList[0].parserFlags[1]).toBe(true);
    expect(ast.executorList[0].unnamedArgumentList[0].value).toBe('a|b');
    for (const source of ['/pass "unfinished', '/run {: /pass no', '/capture [1,2', '/does-not-exist']) expect(() => parse(source)).toThrow();
  });
});
