/** Prompt manager order edits: placing, inserting below the selection and stepping rows. */
import { describe, expect, it } from 'vitest';
import { placeEntry, sameOrder, slotBelow, slotStep } from '../src/web/ui/prompt-order';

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

describe('sameOrder', () => {
  it('compares items by identity and position', () => {
    expect(sameOrder(order, [...order])).toBe(true);
    expect(sameOrder(order, placeEntry(order, order[0], null))).toBe(false);
    expect(sameOrder(order, order.slice(1))).toBe(false);
  });
});
