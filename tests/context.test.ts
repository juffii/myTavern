import { describe, expect, it } from 'vitest';
import { ChatSession, type SessionConfig } from '../src/core/session';
import { EventBus } from '../src/core/events';
import { DEFAULT_WI_SETTINGS } from '../src/core/worldinfo/scan';
import type { LLMMessage, LLMRequest, LLMStreamEvent } from '../src/core/llm/types';
import type { Character, ChatMessage, Preset } from '../src/core/st/types';
import { DEFAULT_SETTINGS, normalizeSettings, normalizeEntries, allPrompts, presetKey, presetBody, BUILTIN_PROMPTS, type PromptEntry } from '../src/core/context/settings';
import {
  applyPending, applySummary, chatState, cleanSummary, clearToolResults, compactionMessages, coverage, fingerprint, lastSettled, measure, peekState, renderPrompt, requestBoundary, roundsAfter, settledBefore, undoApplied,
  NO_TOOLS_NOTE, SUMMARY_MESSAGE_ID, STATE_KEY, type ChatContextState, type Summary,
} from '../src/core/context/compress';
import { inlineProfile } from '../src/core/llm/connections';
import { analyzePrefix, diffExcerpt, hitRate, renewalMessages } from '../src/core/context/cache';
import { UsageCollector, bucketUnit, bucketize, groupUsage, toCSV, totals, type UsageRecord } from '../src/core/context/usage';
import {
  billedModel, costOf, defaultPricing, findModelPrice, flattenCatalog, lookupCatalog, matchModel, modelKey, normalizePricing, syncPricing, type PricingFile,
} from '../src/core/context/pricing';

const msg = (i: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  name: i % 2 ? 'Knight' : 'Alice', is_user: i % 2 === 0, is_system: false, mes: `message ${i}`,
  extra: { mytavern: { schemaVersion: 1, id: `m${i}` } }, ...extra,
});
const chatOf = (n: number) => Array.from({ length: n }, (_, i) => msg(i));
const summary = (over: Partial<Summary> & Pick<Summary, 'toId'>): Summary => ({
  id: over.toId, text: `summary to ${over.toId}`, toIndex: 0, messages: 1, sourceTokens: 100, tokens: 10, createdAt: 1, ...over,
});
const stateOf = (over: Partial<ChatContextState> = {}): ChatContextState => ({ version: 2, summaries: [], ...over });
const applyOpts = { inHistory: true, role: 'system' as const, template: '<s>{{summary}}</s>', userName: 'Alice', charName: 'Knight' };
/** A step or tool floor of reply `r`, written by its swipe `op`, and the reply showing swipe `op`. */
const stepOf = (id: string, op: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ ...msg(1), mes: id, extra: { mytavern: { schemaVersion: 1, id, responseId: 'r', operationId: op, intermediate: true } }, ...over });
const replyOf = (op: string): ChatMessage => ({ ...msg(1), mes: `reply ${op}`, extra: { mytavern: { schemaVersion: 1, id: 'r', responseId: 'r', operationId: op } } });

describe('context manager settings', () => {
  it('fills defaults, clamps thresholds and keeps the optional parameters only when they are numbers', () => {
    const s = normalizeSettings({
      occupancy: { hud: false, cacheTtl: 5 }, cache: { long: true, ttl: { a: 5, b: 'x', c: 600 }, renewal: { enabled: true, before: 1, maxItems: 99, retention: 5, requireReported: false, notify: 'loud' } }, usage: { retentionDays: -2 },
      compression: {
        notify: 'x',
        api: { mode: 'other', temperature: 'hot', topK: 40, maxTokens: 'x', retries: 9, connection: { source: 'nowhere', postProcessing: 'odd', extraHeaders: { 'X-A': '1', bad: 2 }, extraBody: { seed: 7 } } },
        preset: { prepareAt: { value: 0, unit: 'percent' }, applyAfter: { value: 250, unit: 'percent' }, injection: { mode: 'in_chat', role: 'narrator' }, toolClearing: { batch: 0, keep: -1 } },
      },
    });
    expect(s.occupancy).toEqual({ hud: false });
    expect(s.cache).toEqual({ ttl: { a: 30, c: 600 }, renewal: { enabled: true, before: 5, autoAdd: false, maxItems: 20, retention: 60, requireReported: false, notify: 'failure' } });
    expect(s.usage.retentionDays).toBe(0);
    expect(s.compression.notify).toBe(true);
    expect(s.compression.preset.prepareAt).toEqual({ value: 1, unit: 'percent' });
    expect(s.compression.preset.applyAfter).toEqual({ value: 100, unit: 'percent' });
    expect(s.compression.preset.injection).toMatchObject({ mode: 'history', role: 'system' });
    expect(s.compression.preset.toolClearing).toMatchObject({ batch: 1, keep: 0 });
    const api = s.compression.api;
    expect(api).toMatchObject({ mode: 'chat', temperature: null, topK: 40, maxTokens: DEFAULT_SETTINGS.compression.api.maxTokens, retries: 5 });
    expect(api.connection).toMatchObject({ source: 'custom', postProcessing: 'none', extraHeaders: { 'X-A': '1' }, extraBody: { seed: 7 }, key: '' });
    expect(normalizeSettings({ compression: { preset: { applyAfter: { value: 12.6, unit: 'rounds' }, prepareAt: { value: 5, unit: 'weeks' } } } }).compression.preset)
      .toMatchObject({ applyAfter: { value: 13, unit: 'rounds' }, prepareAt: { value: 5, unit: 'percent' } });
  });

  it('offers one built-in preset per kind of chat', () => {
    expect(BUILTIN_PROMPTS.map(p => [p.id, p.name])).toEqual([['story', 'Story'], ['chat', 'Chat'], ['agent', 'Agent session']]);
    expect(normalizeSettings({}).compression.preset).toEqual({ id: 'story', ...presetBody(BUILTIN_PROMPTS[0]) });
  });

  it('keeps one context marker in a prompt and lists built-in prompts before custom ones', () => {
    const entries = normalizeEntries([{ id: 'a', role: 'user', content: 'x' }, { id: 'a', marker: true, content: 'ignored' }, { marker: true }, 'junk']);
    expect(entries.map(e => [e.id, !!e.marker, e.content])).toEqual([['a', false, 'x'], ['a-1', true, '']]);
    expect(normalizeEntries([{ role: 'user', content: 'x' }])[0].marker).toBe(true);
    const s = normalizeSettings({ prompts: [{ id: 'mine', name: 'Mine', entries: [] }, { id: 'story', name: 'shadow', entries: [] }, { bad: true }] });
    expect(allPrompts(s).map(p => p.id)).toEqual([...BUILTIN_PROMPTS.map(p => p.id), 'mine']);
    const body = presetBody(BUILTIN_PROMPTS[0]);
    expect(presetKey(BUILTIN_PROMPTS[0])).toBe(presetKey({ ...body, entries: body.entries.map(e => ({ ...e, id: 'other' })) }));
    expect(presetKey(BUILTIN_PROMPTS[0])).not.toBe(presetKey({ ...body, targetLength: 99 }));
    // a preset loaded and normalized, or with its keys set in another order, is not changed
    const agent = BUILTIN_PROMPTS[2];
    const loaded = normalizeSettings(JSON.parse(JSON.stringify({ compression: { preset: { id: 'agent', ...presetBody(agent) } } }))).compression.preset;
    expect(presetKey(loaded)).toBe(presetKey(agent));
    expect(presetKey({ ...body, prepareAt: { unit: body.prepareAt.unit, value: body.prepareAt.value } })).toBe(presetKey(body));
  });

  it('keeps thresholds, placement, tool clearing, the prompt and its variables in the preset', () => {
    const agent = BUILTIN_PROMPTS.find(p => p.id === 'agent')!;
    expect(agent).toMatchObject({ targetLength: 4000, toolClearing: { enabled: true, params: true } });
    expect(agent.injection.template).toContain('{{summary}}');
    // a stored preset lacking settings takes them from the built-in it was loaded from
    expect(normalizeSettings({ compression: { preset: { id: 'agent', entries: agent.entries } } }).compression.preset).toMatchObject({ id: 'agent', targetLength: 4000, toolClearing: { enabled: true } });
    const s = normalizeSettings({ prompts: [{ id: 'mine', name: 'Mine', entries: agent.entries, prepareAt: { value: 40, unit: 'percent' }, toolClearing: { enabled: true, keep: 9 } }] });
    expect(s.prompts[0]).toMatchObject({ id: 'mine', name: 'Mine', prepareAt: { value: 40 }, toolClearing: { enabled: true, keep: 9 }, targetLength: 1200 });
  });
});

describe('applying a summary', () => {
  it('puts one summary message in place of every message it covers', () => {
    const chat = chatOf(10);
    const r = applySummary(chat, stateOf({ summaries: [summary({ toId: 'm5', text: 'They met.' })] }), applyOpts);
    expect(r.removed).toBe(6);
    expect(r.chat.map(m => m.mes)).toEqual(['<s>They met.</s>', 'message 6', 'message 7', 'message 8', 'message 9']);
    expect(r.chat[0].extra?.mytavern?.id).toBe(SUMMARY_MESSAGE_ID);
    expect(r.chat[0].extra?.type).toBe('narrator');
    // kept messages are the chat's own objects
    expect(r.chat[1]).toBe(chat[6]);
    expect(applySummary(chat, stateOf({ summaries: [summary({ toId: 'm5' })] }), { ...applyOpts, inHistory: false }).chat.map(m => m.mes)).toEqual(['message 6', 'message 7', 'message 8', 'message 9']);
  });

  it('falls back to an earlier summary when the newest one lost its last message, and leaves the chat alone when off', () => {
    const chat = chatOf(10).filter(m => m.extra?.mytavern?.id !== 'm7');
    const state = stateOf({ summaries: [summary({ toId: 'm3', text: 'old' }), summary({ toId: 'm7', text: 'new' })] });
    expect(coverage(chat, state)).toMatchObject({ boundary: 3, summary: { text: 'old' } });
    expect(applySummary(chat, state, applyOpts).chat[0].mes).toBe('<s>old</s>');
    expect(applySummary(chat, { ...state, disabled: true }, applyOpts).chat).toBe(chat);
    expect(applySummary(chat, stateOf({ summaries: [summary({ toId: 'm3', text: '  ' })] }), applyOpts).chat).toBe(chat);
  });

  it('is in effect only while its last message belongs to the swipe shown', () => {
    // a summary made between the tool steps of swipe A, then swipe B shown
    const chat = [...chatOf(4), stepOf('a1', 'A'), stepOf('b1', 'B'), replyOf('B')];
    const state = stateOf({ summaries: [summary({ toId: 'm2', text: 'old' }), summary({ toId: 'a1', text: 'swipe A' })] });
    expect(coverage(chat, state)).toMatchObject({ boundary: 2, summary: { text: 'old' } });
    chat[6] = replyOf('A');
    expect(coverage(chat, state)).toMatchObject({ boundary: 4, summary: { text: 'swipe A' } });
  });
});

describe('pending summaries', () => {
  const pendingOf = (chat: ChatMessage[], to: number, from = 0) => summary({ id: 'p', toId: `m${to}`, fromId: `m${from}`, toIndex: to, fingerprint: fingerprint(chat, from, to) });

  it('are applied only while the messages they cover are unchanged', () => {
    const chat = chatOf(10);
    const state = stateOf({ pending: pendingOf(chat, 7) });
    expect(coverage(chat, state).pending).toMatchObject({ to: 7 });
    expect(coverage(chat, state).pending?.outdated).toBeUndefined();
    const edited = chat.map((m, i) => (i === 4 ? { ...m, mes: 'edited' } : m));
    expect(coverage(edited, state).pending?.outdated).toBe('changed');
    const hidden = chat.map((m, i) => (i === 2 ? { ...m, is_system: true } : m));
    expect(coverage(hidden, state).pending?.outdated).toBe('changed');
    expect(coverage(chat.slice(0, 7), state).pending).toMatchObject({ to: -1, outdated: 'gone' });
    // messages after it may change freely
    expect(coverage([...chat.slice(0, 9), { ...chat[9], mes: 'swiped' }], state).pending?.outdated).toBeUndefined();
    expect(coverage(chat, { ...state, summaries: [summary({ toId: 'm8' })] }).pending?.outdated).toBe('covered');
  });

  it('may start at a step of a swipe not shown, and are gone when they end in one', () => {
    const chat = [...chatOf(4), stepOf('a1', 'A'), stepOf('b1', 'B'), replyOf('B')];
    const pending = (toId: string) => summary({ id: 'p', toId, fromId: 'a1', toIndex: 6, fingerprint: fingerprint(chat, 4, 6) });
    const state = stateOf({ summaries: [summary({ toId: 'm3' })], pending: pending('r') });
    expect(coverage(chat, state).pending).toMatchObject({ to: 6 });
    expect(coverage(chat, state).pending?.outdated).toBeUndefined();
    expect(coverage(chat, { ...state, pending: pending('a1') }).pending).toMatchObject({ to: -1, outdated: 'gone' });
  });

  it('take effect when applied and undo to the one before', () => {
    const chat = chatOf(12);
    const state = stateOf({ summaries: [summary({ toId: 'm3', text: 'first' })], pending: pendingOf(chat, 9, 4) });
    const applied = applyPending(state, 1234);
    expect(applied?.appliedAt).toBe(1234);
    expect(state.pending).toBeUndefined();
    expect(coverage(chat, state)).toMatchObject({ boundary: 9, summary: { id: 'p' } });
    expect(undoApplied(state, chat)?.id).toBe('p');
    expect(coverage(chat, state)).toMatchObject({ boundary: 3, summary: { text: 'first' } });
    expect(undoApplied(state, chat)?.text).toBe('first');
    expect(undoApplied(state, chat)).toBeNull();
    expect(applyPending(state)).toBeNull();
  });

  it('are all kept once applied, so a fallback is never dropped', () => {
    const state = stateOf({ summaries: [summary({ toId: 'm1', text: 'first' })] });
    // summaries whose last message is gone (replies regenerated after being compressed midway)
    for (let i = 0; i < 9; i++) {
      state.pending = summary({ id: `gone${i}`, toId: `gone${i}` });
      applyPending(state);
    }
    expect(state.summaries).toHaveLength(10);
    expect(coverage(chatOf(6), state)).toMatchObject({ boundary: 1, summary: { text: 'first' } });
  });

  it('migrates the first version’s summaries into one applied summary', () => {
    const metadata: Record<string, any> = { [STATE_KEY]: { summaries: [{ id: 'a', text: 'A', toId: 'm3', toIndex: 3, messages: 4, sourceTokens: 40, tokens: 4, createdAt: 5 }, { id: 'b', text: 'B', toId: 'm7', toIndex: 7, messages: 4, sourceTokens: 40, tokens: 4, createdAt: 9 }, { id: 'c', text: 'C', toId: 'm9', disabled: true }], pinned: ['m1'] } };
    expect(peekState(metadata).summaries).toEqual([expect.objectContaining({ text: 'A\n\nB', toId: 'm7', messages: 8, sourceTokens: 80, tokens: 8, appliedAt: 9 })]);
    // peeking does not migrate in place, using the state does
    expect(metadata[STATE_KEY].version).toBeUndefined();
    expect(chatState(metadata)).toMatchObject({ version: 2, summaries: [{ toId: 'm7' }] });
    expect(metadata[STATE_KEY].pinned).toBeUndefined();
    expect(chatState({})).toEqual({ version: 2, summaries: [] });
  });
});

describe('compression thresholds', () => {
  it('measures percent of the window, tokens and replies', () => {
    expect(measure({ value: 60, unit: 'percent' }, { tokens: 70000, rounds: 3, window: 128000 })).toEqual({ unit: 'percent', current: 70000, target: 76800, due: false });
    expect(measure({ value: 20000, unit: 'tokens' }, { tokens: 20000, rounds: 3, window: 128000 }).due).toBe(true);
    expect(measure({ value: 3, unit: 'rounds' }, { tokens: 0, rounds: 3, window: 128000 })).toMatchObject({ current: 3, target: 3, due: true });
    expect(measure({ value: 0, unit: 'percent' }, { tokens: 0, rounds: 0, window: 128000 }).due).toBe(true);
  });

  it('counts replies and stops before a response still being generated', () => {
    const chat = chatOf(10);
    expect(roundsAfter(chat, -1)).toBe(5);
    expect(roundsAfter(chat, 5)).toBe(2);
    expect(lastSettled(chat)).toBe(9);
    const steps: ChatMessage[] = [
      ...chatOf(4),
      { name: 'Knight', is_user: false, is_system: false, mes: 'Let me look.', extra: { mytavern: { schemaVersion: 1, id: 'step', responseId: 'r1', intermediate: true } } },
      { name: 'System', is_user: false, is_system: true, mes: '', extra: { tool_invocations: [{ id: 't', name: 'look', parameters: '{}', result: 'x' }], mytavern: { schemaVersion: 1, id: 'tool', responseId: 'r1' } } },
    ];
    expect(lastSettled(steps)).toBe(3);
    // a response with tool steps counts as one reply
    expect(roundsAfter([...steps, { ...msg(5), extra: { mytavern: { schemaVersion: 1, id: 'final', responseId: 'r1' } } }], 3)).toBe(1);
  });

  it('ends a summary made between tool steps before the latest record, past another swipe’s records', () => {
    const tool = (id: string, op: string) => stepOf(id, op, { is_system: true, mes: '', extra: { tool_invocations: [{ id, name: 'look', parameters: '{}', result: 'x' }], mytavern: { schemaVersion: 1, id, responseId: 'r', operationId: op, intermediate: true } } });
    // swipe B's first tool record follows swipe A's; B's reply is being written
    const chat = [...chatOf(4), tool('a1', 'A'), tool('b1', 'B'), replyOf('B')];
    expect(settledBefore(chat, 'b1')).toBe(3);
    expect(settledBefore([...chat.slice(0, 6), stepOf('b2', 'B'), tool('b3', 'B'), replyOf('B')], 'b3')).toBe(6);
    expect(settledBefore(chat, 'missing')).toBe(-1);
  });

  it('ends a summary made before a request at the request’s own turn', () => {
    const chat = chatOf(6);
    // a new input; the copy a generation sends
    expect(requestBoundary(chatOf(5), chatOf(5).map(m => ({ ...m })))).toBe(3);
    // a swipe or regeneration sends the history before the reply; a continue, the reply it continues
    expect(requestBoundary(chat, chat.slice(0, 5))).toBe(3);
    expect(requestBoundary(chat, chat)).toBe(4);
    // between tool steps: before the step's latest tool record
    const tool: ChatMessage = { name: 'System', is_user: false, is_system: true, mes: '', extra: { tool_invocations: [{ id: 't', name: 'look', parameters: '{}', result: 'x' }], mytavern: { schemaVersion: 1, id: 'tool', responseId: 'r1' } } };
    expect(requestBoundary([...chat, tool], [...chat, tool])).toBe(5);
    expect(requestBoundary([], [])).toBe(-1);
  });
});

describe('the summarizing request', () => {
  const entry = (over: Partial<PromptEntry>): PromptEntry => ({ id: over.id ?? over.content ?? 'e', name: '', role: 'user', content: '', enabled: true, ...over });
  const context = [{ role: 'system' as const, content: 'You are Knight.' }, { role: 'user' as const, content: 'Hi' }];

  it('fills our placeholders and runs ST macros on the prompt but never on the user’s instructions', () => {
    const out = renderPrompt('Summarize for {{char}} in {{target_length}} words.\n{{instructions}}\n\n\nDone.', {
      instructions: 'keep {{user}} as is', targetLength: 300, substitute: text => text.replace(/\{\{char\}\}/g, 'Knight').replace(/\{\{user\}\}/g, 'Alice'),
    });
    expect(out).toBe('Summarize for Knight in 300 words.\n- 额外要求：keep {{user}} as is\n\nDone.');
  });

  it('puts the prompt’s messages around the chat request, skipping disabled and empty ones', () => {
    const entries = [
      entry({ role: 'system', content: 'Before.' }), entry({ id: 'ctx', marker: true, role: 'system' }), entry({ content: 'Summarize in {{target_length}}.' }),
      entry({ content: 'off', enabled: false }), entry({ content: '{{instructions}}' }), entry({ role: 'assistant', content: '<summary>' }),
    ];
    const built = compactionMessages(entries, context, { instructions: '', targetLength: 50, tools: true });
    expect(built.messages.map(m => [m.role, m.content])).toEqual([
      ['system', 'Before.'], ['system', 'You are Knight.'], ['user', 'Hi'], ['user', `Summarize in 50.\n\n${NO_TOOLS_NOTE}`], ['assistant', '<summary>'],
    ]);
    expect(built).toMatchObject({ prefill: '<summary>', before: 1 });
    // the chat's own message objects are passed through
    expect(built.messages[1]).toBe(context[0]);
    for (const p of BUILTIN_PROMPTS) expect(compactionMessages(p.entries, context, { instructions: '', targetLength: 50 })).toMatchObject({ prefill: '', before: 0 });
  });

  it('extracts the summary from a reply', () => {
    expect(cleanSummary('<think>hmm</think><analysis>notes</analysis>\n<summary>\nThe plot.\n</summary>')).toBe('The plot.');
    expect(cleanSummary('<summary>cut off')).toBe('cut off');
    // a prefilled opening tag is put back in front of the reply
    expect(cleanSummary('<summary>' + 'The plot.</summary>')).toBe('The plot.');
    expect(cleanSummary('```\nplain\n```')).toBe('plain');
  });

  it('builds a profile from an inline connection', () => {
    expect(inlineProfile({ source: 'deepseek', baseUrl: '', model: ' deepseek-chat ', key: 'sk', extraHeaders: { A: '1', B: 2 as any } })).toMatchObject({
      id: 'inline', name: 'DeepSeek', provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', extraHeaders: { A: '1' },
    });
    expect(inlineProfile({ name: 'Mine', source: 'claude', baseUrl: 'https://proxy.example/', model: 'c', key: '' })).toMatchObject({ name: 'Mine', provider: 'anthropic', baseUrl: 'https://proxy.example' });
    expect(inlineProfile({ source: 'nope', baseUrl: 'http://x/v1', model: 'm', key: '' }).source).toBe('custom');
  });
});

describe('tool result clearing', () => {
  const tool = (i: number, result = 'r'.repeat(500)): ChatMessage => ({
    name: 'System', is_user: false, is_system: true, mes: '', extra: { tool_invocations: [{ id: `t${i}`, name: `look${i}`, parameters: '{}', result }], mytavern: { schemaVersion: 1, id: `tool${i}` } },
  });
  const opts = { keep: 2, batch: 3, minChars: 100, placeholder: '[cleared {{name}}]' };

  it('clears old results a batch at a time, keeping the newest and the short ones', () => {
    const chat = [msg(0), ...[1, 2, 3, 4].map(i => tool(i)), tool(5, 'short')];
    // 5 records, 2 kept: 3 clearable, one batch of 3
    const out = clearToolResults(chat, opts);
    expect(out.cleared).toBe(3);
    expect(out.chat.slice(1).map(m => m.extra!.tool_invocations![0].result)).toEqual(['[cleared look1]', '[cleared look2]', '[cleared look3]', 'r'.repeat(500), 'short']);
    expect(out.chat[0]).toBe(chat[0]);
    expect(chat[1].extra!.tool_invocations![0].result).toBe('r'.repeat(500));
    // one more record does not move the cleared part (the prompt stays the same)
    expect(clearToolResults([...chat, tool(6)], opts).cleared).toBe(3);
    expect(clearToolResults(chat.slice(0, 5), opts)).toMatchObject({ cleared: 0 });
    expect(clearToolResults([...chat, tool(6)], { ...opts, batch: 1 }).cleared).toBe(4);
  });

  it('clears a result with pictures, whatever the length of its text, and the pictures with it', () => {
    const shot = (i: number) => { const t = tool(i, 'The picture'); t.extra!.tool_invocations![0].images = ['/user/images/tool-results/a.png']; return t; };
    const out = clearToolResults([msg(0), shot(1), shot(2), shot(3), tool(4), tool(5)], opts);
    expect(out.chat[1].extra!.tool_invocations![0]).toEqual({ id: 't1', name: 'look1', parameters: '{}', result: '[cleared look1]' });
  });

  it('counts only the records of the swipe shown', () => {
    const swiped = (i: number, op: string): ChatMessage => {
      const t = tool(i);
      t.extra!.mytavern = { schemaVersion: 1, id: `tool${i}`, responseId: 'r', operationId: op, intermediate: true };
      return t;
    };
    // two records sent, two kept: nothing to clear
    const chat = [msg(0), tool(1), swiped(2, 'A'), swiped(3, 'B'), replyOf('B')];
    expect(clearToolResults(chat, { ...opts, batch: 1 }).cleared).toBe(0);
    expect(clearToolResults([...chat, tool(4)], { ...opts, batch: 1 }).chat[1].extra!.tool_invocations![0].result).toBe('[cleared look1]');
  });

  it('also clears long string arguments when asked', () => {
    const write = (i: number): ChatMessage => ({
      name: 'System', is_user: false, is_system: true, mes: '',
      extra: { tool_invocations: [{ id: `w${i}`, name: 'write_file', parameters: JSON.stringify({ path: 'a.txt', content: 'c'.repeat(300) }), result: 'ok' }], mytavern: { schemaVersion: 1, id: `w${i}` } },
    });
    const chat = [write(1), write(2), write(3), write(4), write(5)];
    expect(clearToolResults(chat, opts).cleared).toBe(0);
    const out = clearToolResults(chat, { ...opts, params: true });
    expect(out.cleared).toBe(3);
    const args = JSON.parse(out.chat[0].extra!.tool_invocations![0].parameters);
    expect(args).toEqual({ path: 'a.txt', content: '[较早的调用参数已清理，原有 300 字]' });
    expect(out.chat[0].extra!.tool_invocations![0].result).toBe('ok');
    expect(out.chat[4]).toBe(chat[4]);
  });
});

describe('cache diagnostics', () => {
  const m = (content: string, cache?: boolean): LLMMessage => ({ role: 'user', content, ...(cache ? { cache } : {}) });
  const count = (msgs: LLMMessage[]) => msgs.reduce((n, x) => n + x.content.length, 0);

  it('classifies requests against the previous one', () => {
    expect(analyzePrefix(null, { messages: [m('a')] }, count).kind).toBe('first');
    const appended = analyzePrefix({ messages: [m('aa'), m('bb')] }, { messages: [m('aa', true), m('bb'), m('cc')] }, count);
    expect(appended).toMatchObject({ kind: 'appended', sharedMessages: 2, sharedTokens: 4, totalTokens: 6, divergeAt: -1, breakpoints: [0], breakpointTokens: 2 });
    const changed = analyzePrefix({ messages: [m('aa'), m('time: 10:00, rest')] }, { messages: [m('aa'), m('time: 10:05, rest'), m('x')] }, count);
    expect(changed).toMatchObject({ kind: 'changed', sharedMessages: 1, divergeAt: 1, role: 'user' });
    expect(changed.diff!.offset).toBe(10);
    expect(analyzePrefix({ messages: [m('a')], tools: [{ name: 't', description: '', parameters: {} }] }, { messages: [m('a')] }, count).kind).toBe('tools');
    expect(analyzePrefix({ messages: [m('a'), m('b')] }, { messages: [m('a')] }, count).kind).toBe('removed');
    expect(analyzePrefix({ messages: [m('a')] }, { messages: [m('a', true)] }, count).kind).toBe('identical');
    // a picture is a part of the sent message and still `images` in a preview
    const sent: LLMMessage = { role: 'user', content: 'look', blocks: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'user/images/a.png', detail: 'auto' } }] };
    expect(analyzePrefix({ messages: [sent] }, { messages: [{ role: 'user', content: 'look', images: [{ url: 'user/images/a.png' }] }, m('b')] }, count).kind).toBe('appended');
    expect(analyzePrefix({ messages: [sent] }, { messages: [m('look')] }, count).kind).toBe('changed');
  });

  it('shows where two texts differ', () => {
    expect(diffExcerpt('same prefix A tail', 'same prefix B tail', 4)).toEqual({ offset: 12, before: '…fix A tai…', after: '…fix B tai…' });
    expect(hitRate(1000, 250)).toBe(0.25);
    expect(hitRate(0, 0)).toBeNull();
  });

  it('renews only the hour-long prefix, without the five-minute tail', () => {
    const turn: LLMMessage[] = [
      { role: 'system', content: 'Rules', cache: true }, m('Hi'), { role: 'assistant', content: 'Hello' }, m('Next', true),
      { role: 'system', content: 'Kept lore', cache: true }, { role: 'system', content: 'Turn lore', cache: true, cacheShort: true }, m('Tail', true),
    ];
    expect(renewalMessages(turn).map(x => x.content)).toEqual(['Rules', 'Hi', 'Hello', 'Next', 'Kept lore']);
    // nothing short, or a cut that would end on a reply: sent whole
    expect(renewalMessages(turn.map(({ cacheShort, ...x }) => x))).toHaveLength(7);
    expect(renewalMessages([m('Hi'), { role: 'assistant', content: 'Hello', cache: true }, { role: 'user', content: 'x', cache: true, cacheShort: true }])).toHaveLength(3);
  });
});

describe('pricing', () => {
  const pricing = (over: Partial<PricingFile> = {}): PricingFile => ({ ...defaultPricing(), ...over });

  it('matches models across providers, dates and dot/dash spellings', () => {
    expect(modelKey('anthropic/claude-sonnet-4.5')).toBe('claude-sonnet-4-5');
    expect(modelKey('claude-sonnet-4-5-20250929')).toBe('claude-sonnet-4-5');
    expect(modelKey('gpt-4o-2024-08-06')).toBe('gpt-4o');
    expect(modelKey('deepseek/deepseek-chat:free')).toBe('deepseek-chat');
    const models = defaultPricing().models;
    expect(findModelPrice('anthropic/claude-sonnet-4.5', models)?.id).toBe('claude-sonnet-4-5');
    expect(findModelPrice('claude-haiku-4-5-20251001', models)?.id).toBe('claude-haiku-4-5-20251001');
    expect(findModelPrice('claude-haiku-4-5-20990101', models)?.id).toBe('claude-haiku-4-5');
    expect(findModelPrice('gpt-4o-mini', models)?.id).toBe('gpt-4o-mini');
    expect(findModelPrice('claude-does-not-exist', models)).toBeUndefined();
    expect(findModelPrice('my-model-v2', [{ id: 'my-model-*', input: 1, output: 1 }])?.id).toBe('my-model-*');
    expect(matchModel('/^deepseek-(chat|reasoner)$/', 'DeepSeek-Chat')).toBe(true);
    expect(matchModel('[broken', 'x')).toBe(false);
  });

  it('normalizes a hand-edited file', () => {
    const p = normalizePricing({ currency: '¥', rate: 7.2, defaults: { a: { multiplier: 2, mode: 'request' }, b: { mode: 'odd' } }, sync: { auto: true }, models: [{ id: 'x', input: 1, output: -1 }, { id: 'X', input: 2, output: 2 }, { name: 'no id' }] });
    expect(p).toMatchObject({ currency: '¥', rate: 7.2, defaults: { a: { multiplier: 2, mode: 'request' }, b: { multiplier: 1, mode: 'response' } }, sync: { auto: true, common: true } });
    expect(p.models).toEqual([{ id: 'x', input: 1, output: 0, source: 'manual' }]);
    expect(normalizePricing(null).models.length).toBeGreaterThan(5);
  });

  it('prices cached input separately, by the billed model, times the multiplier', () => {
    const rec = { model: 'router/auto', responseModel: 'claude-sonnet-4-5', profileId: 'p', input: 1_000_000, cacheRead: 600_000, cacheWrite: 100_000, output: 100_000 };
    // 300k plain at 3, 600k read at 0.3, 100k written at 3.75, 100k out at 15
    expect(costOf(rec, pricing())!.value).toBeCloseTo(0.9 + 0.18 + 0.375 + 1.5, 6);
    expect(costOf(rec, pricing({ defaults: { p: { multiplier: 2, mode: 'response' } }, rate: 7 }))!.value).toBeCloseTo((0.9 + 0.18 + 0.375 + 1.5) * 14, 6);
    // the requested model has no price: billing falls back to the one that answered
    expect(billedModel(rec, pricing({ defaults: { p: { multiplier: 1, mode: 'request' } } }))).toBe('router/auto');
    expect(costOf(rec, pricing({ defaults: { p: { multiplier: 1, mode: 'request' } } }))!.model).toBe('claude-sonnet-4-5');
    expect(costOf({ ...rec, cost: 0.5 }, pricing({ defaults: { p: { multiplier: 3, mode: 'reported' } }, rate: 7 }))).toEqual({ value: 3.5, reported: true, model: 'claude-sonnet-4-5', multiplier: 1 });
    expect(costOf({ ...rec, responseModel: 'unknown', model: 'unknown' }, pricing())).toBeNull();
    // 40k of the writes at the 1h lifetime: twice the input price (6) instead of 3.75
    expect(costOf({ ...rec, cacheWriteLong: 40_000 }, pricing())!.value).toBeCloseTo(0.9 + 0.18 + 0.06 * 3.75 + 0.04 * 6 + 1.5, 6);
  });

  it('reads models.dev and syncs synced rows, adding recently used models', () => {
    const api = {
      anthropic: { id: 'anthropic', models: { 'claude-sonnet-4-5': { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 } } } },
      reseller: { id: 'reseller', models: { 'claude-sonnet-4-5': { id: 'claude-sonnet-4-5', name: 'Resold', cost: { input: 9, output: 9 } }, free: { id: 'free', name: 'No price' } } },
      openrouter: { id: 'openrouter', models: { 'google/gemini-3.8-flash': { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash', cost: { input: 0.5, output: 3, cache_read: 0.05 } } } },
    };
    const catalog = flattenCatalog(api);
    expect(catalog.map(c => `${c.provider}/${c.id}`)).toEqual(['anthropic/claude-sonnet-4-5', 'openrouter/google/gemini-3.8-flash', 'reseller/claude-sonnet-4-5']);
    expect(lookupCatalog('anthropic/claude-sonnet-4.5', catalog)?.provider).toBe('anthropic');
    expect(lookupCatalog('google/gemini-3.8-flash', catalog)?.name).toBe('Gemini 3.8 Flash');
    const file = pricing({ models: [
      { id: 'claude-sonnet-4-5', name: 'Mine', input: 1, output: 1, source: 'models.dev' },
      { id: 'gemini-3.8-flash', input: 9, output: 9, source: 'manual' },
    ] });
    const r = syncPricing(file, catalog, ['google/gemini-3.8-flash', 'anthropic/claude-sonnet-4.5', 'nowhere'], 42);
    expect(r).toMatchObject({ updated: 1, added: 0 });
    expect(r.file.models[0]).toMatchObject({ id: 'claude-sonnet-4-5', name: 'Mine', input: 3, cacheWrite: 3.75, updatedAt: 42 });
    // a manual price for the same model stands; nothing to add
    expect(r.file.models[1]).toMatchObject({ input: 9, source: 'manual' });
    const fresh = syncPricing(pricing({ models: [] }), catalog, ['google/gemini-3.8-flash'], 1);
    expect(fresh.added).toBe(1);
    expect(fresh.file.models[0]).toMatchObject({ id: 'google/gemini-3.8-flash', input: 0.5, source: 'models.dev' });
    expect(syncPricing(pricing({ models: [], sync: { auto: false, common: false } }), catalog, ['google/gemini-3.8-flash']).added).toBe(0);
    expect(r.file.sync.lastSync).toBe(42);
  });
});

describe('usage accounting', () => {
  const pricing = defaultPricing();
  const rec = (over: Partial<UsageRecord>): UsageRecord => ({ id: 'x', t: new Date(2026, 9, 7, 12).getTime(), source: 'chat', model: 'claude-sonnet-4-5', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, duration: 1000, status: 'ok', ...over });

  it('totals, groups, buckets and exports CSV', () => {
    const list = [
      rec({ input: 1000, cacheRead: 800, output: 100, reasoning: 40, ttft: 500, duration: 2500 }),
      rec({ source: 'compress', model: 'deepseek-chat', input: 3000, output: 300, ttft: 1000, duration: 4000, t: new Date(2026, 9, 5, 9).getTime() }),
      rec({ status: 'error', error: 'boom, "quoted"' }),
    ];
    const t = totals(list, pricing);
    expect(t).toMatchObject({ requests: 3, errors: 1, input: 4000, output: 400, reasoning: 40, cacheRead: 800, unpriced: 0 });
    expect(t.hitRate).toBeCloseTo(0.2);
    expect(t.ttft).toBe(750);
    expect(t.speed).toBeCloseTo((400 / 5000) * 1000);
    expect(t.savings).toBeCloseTo((800 * (3 - 0.3)) / 1e6);
    expect(groupUsage(list, r => r.source, pricing).map(g => [g.key, g.totals.requests])).toEqual([['chat', 2], ['compress', 1]]);
    const days = bucketize(list, new Date(2026, 9, 5).getTime(), new Date(2026, 9, 7, 23).getTime(), 'day');
    expect(days.map(d => [d.label, d.records.length])).toEqual([['10/5', 1], ['10/6', 0], ['10/7', 2]]);
    expect(bucketize(list, new Date(2026, 9, 7, 10).getTime(), new Date(2026, 9, 7, 13).getTime(), 'hour').map(b => b.records.length)).toEqual([0, 0, 2, 0]);
    expect(bucketUnit(86400000)).toBe('hour');
    expect(bucketUnit(30 * 86400000)).toBe('day');
    const csv = toCSV(list, pricing).split('\n');
    expect(csv[0]).toMatch(/^time,source,profile,provider,model,response_model/);
    expect(csv[3]).toContain('"boom, ""quoted"""');
  });

  it('collects the last value of each usage field and the answering model', () => {
    const c = new UsageCollector(1000);
    c.event({ type: 'usage', input: 500, cached: 200, cacheWrite: 50, model: 'claude-sonnet-4-5-20250929' }, 1100);
    c.event({ type: 'text', delta: 'Hi' }, 1300);
    c.event({ type: 'usage', output: 10 }, 1400);
    c.event({ type: 'usage', input: 500, output: 25, reasoning: 5, cost: 0.01 }, 1500);
    c.event({ type: 'done', finishReason: 'stop' }, 1500);
    expect(c.record({ source: 'chat', model: 'claude-sonnet-4-5' }, false, 2000)).toMatchObject({
      t: 1000, input: 500, output: 25, reasoning: 5, cacheRead: 200, cacheWrite: 50, cost: 0.01, ttft: 300, duration: 1000, status: 'ok', finish: 'stop', responseModel: 'claude-sonnet-4-5-20250929',
    });
    expect(new UsageCollector(0).record({ source: 'chat', model: 'm' }, true, 5)).toMatchObject({ status: 'aborted' });
    const same = new UsageCollector(0);
    same.event({ type: 'usage', model: 'm' });
    expect(same.record({ source: 'chat', model: 'm' }, false).responseModel).toBeUndefined();
  });
});

describe('compression in a generation', () => {
  const preset: Preset = {
    prompts: [{ identifier: 'main', role: 'system', content: 'You are {{char}}.', system_prompt: true }, { identifier: 'chatHistory', marker: true }],
    prompt_order: [{ character_id: 100001, order: ['main', 'chatHistory'].map(identifier => ({ identifier, enabled: true })) }],
    openai_max_context: 50000,
    openai_max_tokens: 500,
  };
  const character: Character = {
    avatar: 'K.png', name: 'Knight',
    data: { name: 'Knight', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} },
  };
  const config = (over: Partial<SessionConfig> = {}) => ({
    userName: 'Alice', persona: null, preset, presetName: 'p', wi: DEFAULT_WI_SETTINGS, regex: { global: [], preset: [], character: [] }, layout: 'conversation',
    toolMode: 'off', postProcessing: 'none', maxSteps: 2, request: {}, maxContext: 50000, maxTokens: 500, model: 'scripted', api: 'test', ...over,
  }) as SessionConfig;
  const recorder = () => {
    const requests: LLMRequest[] = [];
    const stream = async function* (req: LLMRequest): AsyncGenerator<LLMStreamEvent> {
      requests.push(structuredClone(req));
      yield { type: 'text', delta: 'Onward.' };
      yield { type: 'done', finishReason: 'stop' };
    };
    return { requests, stream };
  };
  const deps = { persist: async () => {}, globals: () => ({}) };

  it('sends the summary in place of the covered messages without changing the chat', async () => {
    const { requests, stream } = recorder();
    const header = { user_name: 'Alice', character_name: 'Knight', chat_metadata: {} as Record<string, any> };
    const state = chatState(header.chat_metadata);
    state.summaries.push(summary({ toId: 'm5', text: 'They met and fought a dragon.' }));
    const session = new ChatSession(character, header, chatOf(8), 'chat', [], config(), {
      ...deps, stream, events: new EventBus(),
      interceptors: () => [chat => { chat.splice(0, chat.length, ...applySummary(chat, state, applyOpts).chat); }],
    });
    await session.send('What now?');
    const sent = requests[0].messages.map(m => m.content);
    expect(sent).toContain('<s>They met and fought a dragon.</s>');
    expect(sent.some(c => c.includes('message 3'))).toBe(false);
    expect(sent.filter(c => /^message [67]$/.test(c))).toHaveLength(2);
    // sent as it is: template engines leave it alone (an agent's summary may quote EJS source)
    expect(requests[0].messages.find(m => m.content.startsWith('<s>'))).toMatchObject({ role: 'system', frozen: true });
    // the chat itself keeps every message
    expect(session.messages.slice(0, 8).map(m => m.mes)).toEqual(chatOf(8).map(m => m.mes));
  });

  it('dry-runs the next request exactly as a generation sends it, tools included', async () => {
    const { requests, stream } = recorder();
    const header = { user_name: 'Alice', character_name: 'Knight', chat_metadata: {} as Record<string, any> };
    const roll = { name: 'roll', description: 'Roll a die', parameters: { type: 'object', properties: {} }, run: () => '4' };
    const session = new ChatSession(character, header, chatOf(8), 'chat', [], config({ toolMode: 'native' }), { ...deps, stream, events: new EventBus(), extraTools: () => [roll] });
    await session.send('What now?');
    const { request } = await session.dryRunRequest(session.messages);
    const shape = (msgs: LLMMessage[]) => msgs.map(m => [m.role, m.content]);
    // the reply's request is a prefix of the next one: a request extending it reads the cached prefix
    expect(shape(request.messages.slice(0, requests[0].messages.length))).toEqual(shape(requests[0].messages));
    expect(request.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Onward.' });
    expect(request.tools).toEqual(requests[0].tools);
    expect(request.tool_choice).toBe('auto');
    expect(requests).toHaveLength(1);
    expect(session.messages).toHaveLength(10);
  });
});
