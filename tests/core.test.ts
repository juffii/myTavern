import { describe, expect, it } from 'vitest';
import { substituteMacros, type MacroEnv } from '../src/core/macros/engine';
import { applyRegexScripts, normalizeRegexScript, parseRegexFromString } from '../src/core/regex';
import { checkWorldInfo, DEFAULT_WI_SETTINGS } from '../src/core/worldinfo/scan';
import { normalizeWorldEntry } from '../src/core/st/card';
import { estimateTokens } from '../src/core/tokens';
import { chatDepths } from '../src/core/st/history';
import type { ChatMessage } from '../src/core/st/types';

function env(extra: Partial<MacroEnv> = {}): MacroEnv & { store: Record<string, unknown>; globals: Record<string, unknown> } {
  const store: Record<string, unknown> = {};
  const globals: Record<string, unknown> = {};
  return {
    user: 'Alice',
    char: 'Bob',
    store,
    globals,
    vars: {
      getLocal: n => store[n],
      setLocal: (n, v) => (store[n] = v),
      deleteLocal: n => delete store[n],
      getGlobal: n => globals[n],
      setGlobal: (n, v) => (globals[n] = v),
      deleteGlobal: n => delete globals[n],
    },
    ...extra,
  };
}

describe('macros', () => {
  it('substitutes names and legacy tags', () => {
    expect(substituteMacros('{{user}} meets {{char}} <USER>', env())).toBe('Alice meets Bob Alice');
  });

  it('handles setvar/getvar ordering and nesting', () => {
    const e = env();
    expect(substituteMacros('{{setvar::x::5}}{{getvar::x}}', e)).toBe('5');
    expect(substituteMacros('{{setvar::y::{{getvar::x}}0}}{{getvar::y}}', e)).toBe('50');
    expect(substituteMacros('{{addvar::x::2}}{{getvar::x}}', e)).toBe('7');
    expect(substituteMacros('{{incvar::x}}', e)).toBe('8');
  });

  it('supports comments, trim, newline, noop', () => {
    expect(substituteMacros('a{{// hidden}}b{{noop}}c', env())).toBe('abc');
    expect(substituteMacros('a\n\n{{trim}}\n\nb', env())).toBe('ab');
    expect(substituteMacros('a{{newline}}b', env())).toBe('a\nb');
  });

  it('supports if/else blocks and shorthands', () => {
    const e = env();
    e.store.flag = '1';
    expect(substituteMacros('{{if .flag}}yes{{else}}no{{/if}}', e)).toBe('yes');
    expect(substituteMacros('{{if !.flag}}yes{{else}}no{{/if}}', e)).toBe('no');
    expect(substituteMacros('{{.n = 3}}{{.n++}}{{.n}}', e)).toBe('44');
    expect(substituteMacros('{{.missing ?? fallback}}', e)).toBe('fallback');
  });

  it('random/pick/roll forms', () => {
    const e = env({ random: () => 0 });
    expect(substituteMacros('{{random::a::b}}', e)).toBe('a');
    expect(substituteMacros('{{random:x,y}}', e)).toBe('x');
    expect(substituteMacros('{{random: m :: n,o }}', e)).toBe('m');
    expect(substituteMacros('{{random:A|B|C}}', e)).toBe('A|B|C');
    expect(substituteMacros('{{roll:1d6}}', e)).toBe('1');
    expect(['p', 'q']).toContain(substituteMacros('{{pick::p::q}}', e));
  });

  it('leaves unknown macros for later passes', () => {
    expect(substituteMacros('{{get_message_variable::stat_data.hp}}', env())).toBe('{{get_message_variable::stat_data.hp}}');
    expect(substituteMacros('{{unknown::{{user}}}}', env())).toBe('{{unknown::Alice}}');
  });
});

describe('regex', () => {
  it('parses ST regex literal', () => {
    expect(parseRegexFromString('/ab+/gi')?.flags).toBe('gi');
    expect(parseRegexFromString('plain')).toBeNull();
  });

  it('applies scripts with placement / promptOnly / markdownOnly', () => {
    const scripts = [
      normalizeRegexScript({ scriptName: 'hide', findRegex: '/<x>[\\s\\S]*?<\\/x>/g', replaceString: '', placement: [2], promptOnly: true }),
      normalizeRegexScript({ scriptName: 'pretty', findRegex: '/\\*\\*(.+?)\\*\\*/g', replaceString: '<b>$1</b>', placement: [2], markdownOnly: true }),
    ];
    const text = 'hi <x>secret</x> **bold**';
    expect(applyRegexScripts(text, scripts, 2, { isPrompt: true })).toBe('hi  **bold**');
    expect(applyRegexScripts(text, scripts, 2, { isMarkdown: true })).toBe('hi <x>secret</x> <b>bold</b>');
    expect(applyRegexScripts(text, scripts, 1, { isPrompt: true })).toBe(text);
  });

  it('respects depth limits', () => {
    const s = [normalizeRegexScript({ findRegex: '/a/g', replaceString: 'b', placement: [2], promptOnly: true, minDepth: 2 })];
    expect(applyRegexScripts('a', s, 2, { isPrompt: true, depth: 1 })).toBe('a');
    expect(applyRegexScripts('a', s, 2, { isPrompt: true, depth: 2 })).toBe('b');
  });
});

describe('world info', () => {
  const entry = (o: any) => normalizeWorldEntry(o, o.uid);
  it('activates by keyword, constant, secondary logic and recursion', () => {
    const books = [
      {
        name: 'w',
        source: 'character' as const,
        entries: [
          entry({ uid: 1, key: ['dragon'], content: 'Dragons breathe fire. See castle.', order: 10 }),
          entry({ uid: 2, key: ['castle'], content: 'The castle is old.', order: 20 }),
          entry({ uid: 3, constant: true, content: 'Always.', order: 5 }),
          entry({ uid: 4, key: ['dragon'], keysecondary: ['ice'], selective: true, selectiveLogic: 0, content: 'Ice dragon.', order: 1 }),
          entry({ uid: 5, key: ['nothing'], content: 'never', order: 1 }),
        ],
      },
    ];
    const res = checkWorldInfo({
      books,
      chat: ['I see a dragon'],
      globalScanData: { personaDescription: '', characterDescription: '', characterPersonality: '', characterDepthPrompt: '', scenario: '', creatorNotes: '', trigger: 'normal' },
      settings: { ...DEFAULT_WI_SETTINGS, recursive: true, maxContext: 10000, budgetPercent: 100 },
      substitute: s => s,
      countTokens: estimateTokens,
      random: () => 0,
    });
    const ids = res.activated.map(e => e.uid).sort();
    expect(ids).toEqual([1, 2, 3]);
    expect(res.worldInfoBefore).toBe('Always.');
    expect(res.conditional.map(e => e.content)).toEqual(['Dragons breathe fire. See castle.', 'The castle is old.']);
  });
});

describe('depth units', () => {
  const user = (mes: string): ChatMessage => ({ name: 'Alice', is_user: true, mes });
  const bot = (mes: string, extra?: ChatMessage['extra']): ChatMessage => ({ name: 'Bob', is_user: false, mes, extra });
  const step = (id: string, intermediate = true) => ({ mytavern: { schemaVersion: 1 as const, id, responseId: 'r1', ...(intermediate ? { intermediate } : {}) } });
  const record = (extra: ChatMessage['extra'] = {}): ChatMessage => ({ name: 'System', is_user: false, is_system: true, mes: '', extra: { ...extra, tool_invocations: [{ id: 'a', name: 'read', parameters: '{}', result: 'R' }] } });

  it('counts one message per unit without tools, like ST, and skips hidden messages', () => {
    const chat = [bot('hi'), user('a'), { ...bot('hidden'), is_system: true }, bot('b'), user('c')];
    const d = chatDepths(chat);
    expect([0, 1, 2, 3, 4].map(i => d.depthOf(i))).toEqual([3, 2, 2, 1, 0]);
    expect(d.completed).toBe(4);
    expect(d.indexAt(1)).toBe(3);
  });

  it('groups a whole response, with myTavern steps or ST tool records, into one unit', () => {
    const mine = [user('a'), bot('prose', step('s1')), record(step('t1')), bot('final', step('r1', false)), user('b')];
    expect(chatDepths(mine).units).toEqual([[0], [1, 2, 3], [4]]);
    const st = [user('a'), record(), bot('final'), user('b')];
    expect(chatDepths(st).units).toEqual([[0], [1, 2], [3]]);
  });

  it('leaves the response in progress out of a completed count', () => {
    const chat = [user('a'), bot('prose', step('s1')), record(step('t1'))];
    expect(chatDepths(chat).depthOf(0)).toBe(1);
    const d = chatDepths(chat, { completed: true });
    expect([d.depthOf(0), d.depthOf(1), d.completed]).toEqual([0, -1, 1]);
    expect(chatDepths([user('a'), bot('b')], { completed: true, continuing: true }).depthOf(1)).toBe(-1);
  });
});
