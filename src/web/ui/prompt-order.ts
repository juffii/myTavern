/** Order edits for the prompt manager list, kept free of DOM and preset state so they can be tested. */

/**
 * `entry` placed right before `before` (null or unknown: at the end); an existing item with its id is moved.
 * Works on the prompt order and on the preset's prompts alike.
 */
export function placeEntry<T extends { identifier: string }>(order: T[], entry: T, before: string | null): T[] {
  if (entry.identifier === before) return order;
  const rest = order.filter(o => o.identifier !== entry.identifier);
  const at = before === null ? -1 : rest.findIndex(o => o.identifier === before);
  rest.splice(at === -1 ? rest.length : at, 0, entry);
  return rest;
}

/**
 * The `before` target that puts a new entry right below `after` among the `visible` ids;
 * with no `after` the entry goes to the top, where ST's prompt manager inserts.
 */
export function slotBelow(visible: string[], after: string | null): string | null {
  if (after === null) return visible[0] ?? null;
  const i = visible.indexOf(after);
  if (i === -1) return visible[0] ?? null;
  return visible[i + 1] ?? null;
}

/** The `before` target that moves `id` one visible row up (-1) or down (+1); undefined when it cannot move. */
export function slotStep(visible: string[], id: string, step: -1 | 1): string | null | undefined {
  const i = visible.indexOf(id);
  if (i === -1) return undefined;
  if (step === -1) return i === 0 ? undefined : visible[i - 1];
  if (i === visible.length - 1) return undefined;
  return visible[i + 2] ?? null;
}

/** Whether two lists hold the same items in the same order. */
export function sameOrder<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * `entries` placed together, in their given order, right before `before` (null or unknown: at the end); existing
 * items with their ids are moved. A `before` among the moved ids means the first remaining item after it.
 */
export function placeEntries<T extends { identifier: string }>(order: T[], entries: T[], before: string | null): T[] {
  const ids = new Set(entries.map(e => e.identifier));
  if (before !== null && ids.has(before)) {
    const i = order.findIndex(o => o.identifier === before);
    before = order.slice(i + 1).find(o => !ids.has(o.identifier))?.identifier ?? null;
  }
  const rest = order.filter(o => !ids.has(o.identifier));
  const at = before === null ? -1 : rest.findIndex(o => o.identifier === before);
  rest.splice(at === -1 ? rest.length : at, 0, ...entries);
  return rest;
}

/**
 * The `ids` among the `visible` ones stepped one visible row up (-1) or down (+1): each run of them swaps with the
 * row next to it, and a run already at that end stays. Items that are not visible keep their places.
 */
export function stepEntries<T extends { identifier: string }>(order: T[], visible: string[], ids: ReadonlySet<string>, step: -1 | 1): T[] {
  const next = [...visible];
  const at = (i: number) => (step === -1 ? i : next.length - 1 - i);
  for (let i = 1; i < next.length; i++) {
    const [a, b] = [at(i - 1), at(i)];
    if (ids.has(next[b]) && !ids.has(next[a])) [next[a], next[b]] = [next[b], next[a]];
  }
  const shown = new Set(visible);
  const byId = new Map(order.map(o => [o.identifier, o]));
  let k = 0;
  return order.map(o => (shown.has(o.identifier) ? byId.get(next[k++])! : o));
}

/** The selected rows of a list; `anchor` is the row picked last, where a Shift range starts and New / Insert land. */
export type RowPick = { ids: string[]; anchor: string | null };
export const NO_PICK: RowPick = { ids: [], anchor: null };

/**
 * `pick` after a click on `id` among the `list` rows: `only` picks just it (none when it already was the only one),
 * `toggle` (Ctrl / ⌘) adds or drops it, `range` (Shift) picks every row from the anchor to it.
 */
export function pickRow(pick: RowPick, list: string[], id: string, mode: 'only' | 'toggle' | 'range'): RowPick {
  if (mode === 'range' && pick.anchor !== null && list.includes(pick.anchor)) {
    const [a, b] = [list.indexOf(pick.anchor), list.indexOf(id)].sort((x, y) => x - y);
    return { ids: list.slice(a, b + 1), anchor: pick.anchor };
  }
  if (mode === 'toggle') {
    if (!pick.ids.includes(id)) return { ids: [...pick.ids, id], anchor: id };
    const ids = pick.ids.filter(x => x !== id);
    return { ids, anchor: pick.anchor === id ? (ids[ids.length - 1] ?? null) : pick.anchor };
  }
  return pick.ids.length === 1 && pick.ids[0] === id ? NO_PICK : { ids: [id], anchor: id };
}

/** `pick` without `ids`, which left its list. */
export function unpick(pick: RowPick, ids: string[]): RowPick {
  return { ids: pick.ids.filter(x => !ids.includes(x)), anchor: pick.anchor !== null && ids.includes(pick.anchor) ? null : pick.anchor };
}
