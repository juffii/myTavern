import { describe, expect, it } from 'vitest';
import { changesOf, diffValues, planRevert, recordChange, resourceKey, valueHash, type ResourceDoc } from '../src/core/agent/changes';
import type { AgentToolCall, ChatMessage, ResourceChange, ResourceRef } from '../src/core/st/types';

const book: ResourceRef = { kind: 'world', name: 'Book' };
const docsOf = (...docs: Array<[ResourceRef, unknown]>) => new Map<string, ResourceDoc>(docs.map(([ref, value]) => [resourceKey(ref), value === undefined ? { exists: false } : { exists: true, value }]));
let at = 0;
const change = (over: Partial<ResourceChange> & Pick<ResourceChange, 'type'>): ResourceChange => ({ id: `c${++at}`, at, resource: book, ...over });
const edit = (before: unknown, after: unknown, resource = book) => change({ type: 'edit', resource, values: diffValues(before, after) });
const entry = (content: string, extra: Record<string, unknown> = {}) => ({ uid: 1, comment: 'E', content, ...extra });

describe('diffing what a write changed', () => {
  it('keeps the smallest changed values: objects by key, same-length arrays by index', () => {
    const values = diffValues(
      { entries: { 1: entry('old'), 2: entry('same') }, list: [1, 2, 3], tags: ['a'], gone: 1 },
      { entries: { 1: entry('new'), 2: entry('same'), 3: entry('added') }, list: [1, 9, 3], tags: ['a', 'b'] },
    );
    expect(values).toEqual([
      { path: ['entries', '1', 'content'], had: true, before: 'old', after: valueHash('new') },
      { path: ['entries', '3'], had: false, after: valueHash(entry('added')) },
      { path: ['list', 1], had: true, before: 2, after: valueHash(9) },
      { path: ['tags'], had: true, before: ['a'], after: valueHash(['a', 'b']) },
      { path: ['gone'], had: true, before: 1, after: '-' },
    ]);
    expect(diffValues({ a: 1 }, { a: 1 })).toEqual([]);
  });

  it('hashes values whatever their key order', () => {
    expect(valueHash({ a: 1, b: { c: 2, d: undefined } })).toBe(valueHash({ b: { c: 2 }, a: 1 }));
  });
});

describe('planning a rollback', () => {
  it('undoes edits newest first, back to the first one’s before', () => {
    const v1 = { entries: { 1: entry('one') } }, v2 = { entries: { 1: entry('two') } }, v3 = { entries: { 1: entry('three'), 2: entry('x') } };
    const plan = planRevert([edit(v1, v2), edit(v2, v3)], docsOf([book, v3]));
    expect(plan.conflicts).toEqual([]);
    expect(plan.steps).toEqual([{ type: 'write', resource: book, value: v1 }]);
    expect(plan.undone.get(resourceKey(book))?.values).toBe(3);
  });

  it('leaves what was changed since, unless forced, and skips what was undone already', () => {
    const before = { entries: { 1: entry('a', { key: ['k'] }) } }, after = { entries: { 1: entry('b', { key: ['k', 'l'] }) } };
    const changes = [edit(before, after)];
    // the content was edited by hand afterwards; the keys were not
    const now = { entries: { 1: entry('by hand', { key: ['k', 'l'] }) } };
    const plan = planRevert(changes, docsOf([book, now]));
    expect(plan.conflicts).toMatchObject([{ reason: 'changed', path: ['entries', '1', 'content'] }]);
    expect(plan.steps).toEqual([{ type: 'write', resource: book, value: { entries: { 1: entry('by hand', { key: ['k'] }) } } }]);
    expect(planRevert(changes, docsOf([book, now]), true).steps).toEqual([{ type: 'write', resource: book, value: before }]);
    // already undone: nothing to write, nothing to ask
    const again = planRevert(changes, docsOf([book, before]));
    expect(again).toMatchObject({ steps: [], conflicts: [], done: 2 });
    expect(again.undone.size).toBe(0);
  });

  it('removes what was created, edits and all, unless it changed since', () => {
    const created = { entries: {} }, filled = { entries: { 1: entry('x') } };
    const changes = [change({ type: 'create', after: valueHash(created) }), edit(created, filled)];
    expect(planRevert(changes, docsOf([book, filled])).steps).toEqual([{ type: 'remove', resource: book }]);
    expect(planRevert(changes, docsOf([book, { entries: { 1: entry('y') } }])).conflicts.map(c => c.reason)).toEqual(['changed', 'changed']);
    expect(planRevert(changes, docsOf([book, undefined])).done).toBe(1);
  });

  it('brings back what was deleted, and renames back what was renamed', () => {
    const content = { entries: { 1: entry('kept') } };
    expect(planRevert([change({ type: 'delete', content })], docsOf([book, undefined])).steps).toEqual([{ type: 'write', resource: book, value: content, created: true }]);
    expect(planRevert([change({ type: 'delete', content })], docsOf([book, { entries: {} }])).conflicts).toMatchObject([{ reason: 'exists' }]);
    // edited, renamed, edited again: the newer edit is written under the new name before renaming back
    const renamed: ResourceRef = { kind: 'world', name: 'New' };
    const v1 = { entries: { 1: entry('1') } }, v2 = { entries: { 1: entry('2') } }, v3 = { entries: { 1: entry('3') } };
    const plan = planRevert([edit(v1, v2), change({ type: 'rename', to: 'New' }), edit(v2, v3, renamed)], docsOf([renamed, v3], [book, undefined]));
    expect(plan.steps).toEqual([
      { type: 'write', resource: renamed, value: v2 },
      { type: 'rename', resource: renamed, to: 'Book' },
      { type: 'write', resource: book, value: v1 },
    ]);
  });

  it('says what cannot be undone: a card’s picture, deletion or rename', () => {
    const card: ResourceRef = { kind: 'character', name: 'A.png' };
    const plan = planRevert([change({ type: 'image', resource: card }), change({ type: 'delete', resource: card }), change({ type: 'rename', resource: card, to: 'B.png' })], docsOf());
    expect(plan.conflicts.map(c => c.reason)).toEqual(['unsupported', 'unsupported', 'unsupported']);
    expect(plan.steps).toEqual([]);
  });
});

describe('changes kept on tool calls', () => {
  it('are collected from the messages’ calls, oldest first, every swipe’s when asked', () => {
    const call = (): AgentToolCall => ({ id: 'c', name: 'write', args: {} });
    const [a, b, c] = [call(), call(), call()];
    const first = recordChange(a, { resource: book, type: 'edit', values: [] });
    const second = recordChange(b, { resource: book, type: 'edit', values: [] });
    const third = recordChange(c, { resource: book, type: 'edit', values: [] });
    expect(second.at).toBeGreaterThan(first.at);
    const reply: ChatMessage = { name: 'K', is_user: false, mes: '', extra: { mytavern: { schemaVersion: 1, id: 'r', audit: [c] } }, swipe_info: [{ extra: { mytavern: { schemaVersion: 1, id: 'r', audit: [a] } } }] };
    const record: ChatMessage = { name: 'S', is_user: false, is_system: true, mes: '', extra: { mytavern: { schemaVersion: 1, id: 't', audit: [b] } } };
    expect(changesOf([reply, record]).map(x => x.id)).toEqual([second.id, third.id]);
    expect(changesOf([reply, record, reply], { swipes: true }).map(x => x.id)).toEqual([first.id, second.id, third.id]);
  });

  it('include those scripts recorded on the messages', () => {
    const call: AgentToolCall = { id: 'c', name: 'write', args: {} };
    const byTool = recordChange(call, { resource: book, type: 'edit', values: [] });
    const byScript = recordChange({ id: 's', name: 'script', args: {} }, { resource: book, type: 'edit', values: [] });
    const reply: ChatMessage = { name: 'K', is_user: false, mes: '', extra: { mytavern: { schemaVersion: 1, id: 'r', audit: [call], changes: [byScript] } } };
    expect(changesOf([reply]).map(x => x.id)).toEqual([byTool.id, byScript.id]);
  });
});
