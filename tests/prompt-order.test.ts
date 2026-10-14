/** Prompt manager order edits: placing, inserting below the selection and stepping rows, one or several at once. */
import { describe, expect, it } from 'vitest';
import { NO_PICK, pickRow, placeEntries, placeEntry, sameOrder, slotBelow, slotStep, stepEntries, unpick } from '../src/web/ui/prompt-order';

const order = ['a', 'b', 'c', 'd'].map(identifier => ({ identifier, enabled: true }));
const ids = (o: typeof order) => o.map(x => x.identifier).join('');

describe('prompt order edits', () => {
  it('moves an existing entry before another one or to the end', () => {
    expect(ids(placeEntry(order, order[3], 'b'))).toBe('adbc');
    expect(ids(placeEntry(order, order[0], null))).toBe('bcda');
    expect(ids(placeEntry(order, order[1], 'b'))).toBe('abcd');
    expect(placeEntry(order, order[1], 'c')[1]).toBe(order[1]);
  });

  it('adds a new entry, at the end when the target is unknown', () => {
    expect(ids(placeEntry(order, { identifier: 'x', enabled: true }, 'c'))).toBe('abxcd');
    expect(ids(placeEntry(order, { identifier: 'x', enabled: true }, 'missing'))).toBe('abcdx');
  });

  it('targets the slot right below the selection, or the top without one', () => {
    const visible = ['a', 'b', 'c'];
    expect(slotBelow(visible, 'a')).toBe('b');
    expect(slotBelow(visible, 'c')).toBe(null);
    expect(slotBelow(visible, null)).toBe('a');
    expect(slotBelow([], null)).toBe(null);
    expect(ids(placeEntry(order, { identifier: 'x', enabled: true }, slotBelow(['a', 'b', 'c', 'd'], 'b')))).toBe('abxcd');
  });

  it('steps a row up or down among the visible rows', () => {
    const visible = ['a', 'b', 'c'];
    expect(slotStep(visible, 'a', -1)).toBe(undefined);
    expect(slotStep(visible, 'b', -1)).toBe('a');
    expect(slotStep(visible, 'a', 1)).toBe('c');
    expect(slotStep(visible, 'b', 1)).toBe(null);
    expect(slotStep(visible, 'c', 1)).toBe(undefined);
    expect(ids(placeEntry(order, order[0], slotStep(['a', 'b', 'c', 'd'], 'a', 1)!))).toBe('bacd');
  });
});

describe('moving several entries', () => {
  const pick = (...xs: string[]) => xs.map(x => order.find(o => o.identifier === x) ?? { identifier: x, enabled: true });

  it('places entries together, in the given order, before another one or at the end', () => {
    expect(ids(placeEntries(order, pick('a', 'c'), 'd'))).toBe('bacd');
    expect(ids(placeEntries(order, pick('b', 'd'), 'a'))).toBe('bdac');
    expect(ids(placeEntries(order, pick('a', 'c'), null))).toBe('bdac');
    expect(ids(placeEntries(order, pick('x', 'y'), 'b'))).toBe('axybcd');
    expect(placeEntries(order, pick('b', 'c'), 'a')[0]).toBe(order[1]);
  });

  it('lands before the next remaining entry when the target is one of the moved ones', () => {
    expect(ids(placeEntries(order, pick('a', 'c'), 'c'))).toBe('bacd');
    expect(ids(placeEntries(order, pick('c', 'd'), 'd'))).toBe('abcd');
  });

  it('steps runs of entries past their neighbours, keeping a run at the end in place', () => {
    const visible = ['a', 'b', 'c', 'd'];
    expect(ids(stepEntries(order, visible, new Set(['c', 'd']), -1))).toBe('acdb');
    expect(ids(stepEntries(order, visible, new Set(['b', 'd']), -1))).toBe('badc');
    expect(ids(stepEntries(order, visible, new Set(['a', 'c']), -1))).toBe('acbd');
    expect(ids(stepEntries(order, visible, new Set(['a', 'c']), 1))).toBe('badc');
    expect(ids(stepEntries(order, visible, new Set(['a', 'b']), 1))).toBe('cabd');
    expect(sameOrder(stepEntries(order, visible, new Set(['a', 'b']), -1), order)).toBe(true);
    expect(sameOrder(stepEntries(order, visible, new Set(['c', 'd']), 1), order)).toBe(true);
  });

  it('steps among the visible rows and leaves hidden ones where they are', () => {
    expect(ids(stepEntries(order, ['a', 'c', 'd'], new Set(['c']), -1))).toBe('cbad');
    expect(ids(stepEntries(order, ['a', 'c', 'd'], new Set(['a']), 1))).toBe('cbad');
  });
});

describe('picking rows', () => {
  const list = ['a', 'b', 'c', 'd'];

  it('picks one row, and none on a second click', () => {
    expect(pickRow(NO_PICK, list, 'b', 'only')).toEqual({ ids: ['b'], anchor: 'b' });
    expect(pickRow({ ids: ['b'], anchor: 'b' }, list, 'b', 'only')).toEqual(NO_PICK);
    expect(pickRow({ ids: ['a', 'b'], anchor: 'b' }, list, 'b', 'only')).toEqual({ ids: ['b'], anchor: 'b' });
  });

  it('toggles rows, moving the anchor to the last one picked', () => {
    expect(pickRow({ ids: ['a'], anchor: 'a' }, list, 'c', 'toggle')).toEqual({ ids: ['a', 'c'], anchor: 'c' });
    expect(pickRow({ ids: ['a', 'c'], anchor: 'c' }, list, 'c', 'toggle')).toEqual({ ids: ['a'], anchor: 'a' });
    expect(pickRow({ ids: ['a', 'c'], anchor: 'c' }, list, 'a', 'toggle')).toEqual({ ids: ['c'], anchor: 'c' });
    expect(pickRow({ ids: ['a'], anchor: 'a' }, list, 'a', 'toggle')).toEqual(NO_PICK);
  });

  it('picks a range from the anchor, which stays', () => {
    expect(pickRow({ ids: ['b'], anchor: 'b' }, list, 'd', 'range')).toEqual({ ids: ['b', 'c', 'd'], anchor: 'b' });
    expect(pickRow({ ids: ['b', 'c', 'd'], anchor: 'b' }, list, 'a', 'range')).toEqual({ ids: ['a', 'b'], anchor: 'b' });
    expect(pickRow(NO_PICK, list, 'c', 'range')).toEqual({ ids: ['c'], anchor: 'c' });
  });

  it('drops rows that left the list', () => {
    expect(unpick({ ids: ['a', 'b', 'c'], anchor: 'b' }, ['b', 'c'])).toEqual({ ids: ['a'], anchor: null });
    expect(unpick({ ids: ['a', 'b'], anchor: 'a' }, ['b'])).toEqual({ ids: ['a'], anchor: 'a' });
  });
});

describe('sameOrder', () => {
  it('compares items by identity and position', () => {
    expect(sameOrder(order, [...order])).toBe(true);
    expect(sameOrder(order, placeEntry(order, order[0], null))).toBe(false);
    expect(sameOrder(order, order.slice(1))).toBe(false);
  });
});
