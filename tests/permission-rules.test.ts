import { describe, expect, it } from 'vitest';
import { commandParts, parseRule, suggestRules, verdict, type Rules } from '../examples/lyra/src/rules';
import { SHELL } from '../src/core/agent/permissions';

const folder = (allow: string[], deny: string[] = []): Rules => ({ set: { allow, deny }, base: 'D:/games/snake' });
const bash = (detail: string) => ({ target: SHELL, access: 'run' as const, detail });
const file = (path: string, access: 'read' | 'write' = 'write') => ({ target: { kind: 'files' as const, name: path.replace(/\/[^/]*$/, '') }, access, detail: path });

describe('permission rules', () => {
  it('parses rules', () => {
    expect(parseRule('Bash(npm run test:*)')).toEqual({ kind: 'Bash', spec: 'npm run test:*' });
    expect(parseRule('WebSearch')).toEqual({ kind: 'WebSearch' });
    expect(parseRule('Delete(x)')).toBeNull();
  });

  it('allows commands by prefix, exactly, or every part of a compound one', () => {
    const rules = [folder(['Bash(npm run test:*)', 'Bash(git status)'])];
    expect(verdict(rules, bash('npm run test -- --watch=false'))?.allow).toBe(true);
    expect(verdict(rules, bash('npm run test'))?.allow).toBe(true);
    expect(verdict(rules, bash('npm run testing'))).toBeUndefined();
    expect(verdict(rules, bash('git status && npm run test'))?.allow).toBe(true);
    expect(verdict(rules, bash('git status && rm -rf x'))).toBeUndefined();
    expect(verdict(rules, bash('npm run test $(rm -rf x)'))).toBeUndefined();
    expect(commandParts('echo "a && b" | grep a; ls')).toEqual(['echo "a && b"', 'grep a', 'ls']);
  });

  it('lets a deny rule win, in any part', () => {
    const rules = [folder(['Bash'], ['Bash(git push:*)'])];
    expect(verdict(rules, bash('git status && git push --force'))).toEqual({ allow: false, rule: 'Bash(git push:*)' });
    expect(verdict(rules, bash('ls'))?.allow).toBe(true);
  });

  it('matches files relative to the rule\'s folder; Edit includes reading', () => {
    const rules = [folder(['Edit(src/**)'])];
    expect(verdict(rules, file('D:/games/snake/src/a/b.js'))?.allow).toBe(true);
    expect(verdict(rules, file('d:/games/snake/src/b.js', 'read'))?.allow).toBe(true);
    expect(verdict(rules, file('D:/games/snake/index.html'))).toBeUndefined();
    expect(verdict([folder(['Read(**)'])], file('D:/games/snake/x.js'))).toBeUndefined();
    expect(verdict([{ set: { allow: ['Edit(D:/notes/*.md)'] }, base: null }], file('D:/notes/a.md'))?.allow).toBe(true);
  });

  it('matches sites, resources by name, and kinds alone', () => {
    const rules = [folder(['WebFetch(domain:github.com)', 'Lorebook(测试*)', 'PlayTest(Lyra)'])];
    expect(verdict(rules, { target: { kind: 'web', name: 'raw.github.com' }, access: 'read' })?.allow).toBe(true);
    expect(verdict(rules, { target: { kind: 'web', name: '' }, access: 'read' })).toBeUndefined();
    expect(verdict(rules, { target: { kind: 'world', name: '测试书' }, access: 'write' })?.allow).toBe(true);
    expect(verdict(rules, { target: { kind: 'character', name: 'Lyra.png' }, access: 'run' })?.allow).toBe(true);
    expect(verdict(rules, { target: { kind: 'character', name: 'Lyra.png' }, access: 'write' })).toBeUndefined();
  });

  it('suggests rules for always allowing in a folder', () => {
    expect(suggestRules(bash('npm run test -- -u && git status'), 'D:/games/snake')).toEqual(['Bash(npm run test:*)', 'Bash(git status:*)']);
    expect(suggestRules(bash('ls -la'), null)).toEqual(['Bash(ls:*)']);
    expect(suggestRules(file('D:/games/snake/src/a.js'), 'D:/games/snake')).toEqual(['Edit(src/**)']);
    expect(suggestRules(file('D:/games/snake/a.js'), 'D:/games/snake')).toEqual(['Edit(**)']);
    expect(suggestRules(file('D:/other/a.js', 'read'), 'D:/games/snake')).toEqual(['Read(D:/other/**)']);
    expect(suggestRules({ target: { kind: 'web', name: 'github.com' }, access: 'read' }, null)).toEqual(['WebFetch(domain:github.com)']);
  });
});
