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
