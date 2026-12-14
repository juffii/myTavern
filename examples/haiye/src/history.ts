/**
 * Undo in SillyTavern. myTavern records what a tool call or a script changes in the chat's variables on the
 * message, and undoes it when the message is regenerated, swiped away or deleted (recordChanges); SillyTavern
 * has nothing like it, so there the scripts keep their own record:
 *
 * - each change to one of the card's chat variables is a diff (a `Change`), kept on the message it belongs to,
 *   as a Tavern Helper message variable (`骇夜·改动`): per swipe, so a swipe has its own changes;
 * - the chat variable `骇夜·账` lists the changes in effect, in the order they were made;
 * - when messages go (deleted, regenerated, swiped away, left out of a branch), the changes in effect that are
 *   on no message any more are undone, newest first, from the end of the chat back (plan); when a swipe comes
 *   back, its changes are made again.
 *
 * A tool call's changes belong to the tool message SillyTavern adds after the calls; a button's (a purchase,
 * starting over) to the chat's last message, as myTavern records them.
 */

/** the message variable holding the changes made while that message was written */
export const RECORDS = '骇夜·改动';
/** the chat variable listing the changes in effect, oldest first */
export const LEDGER = '骇夜·账';

/**
 * One step of a diff, at a path of object keys: items added at an array's end or start (the record's newest-first
 * log, the world's turns), or a value set, added (no `was`) or taken away (no `now`).
 */
export type Op =
  | { p: string[]; add: unknown[]; at: 'end' | 'start' }
  | { p: string[]; was?: unknown; now?: unknown };

/** A change to one chat variable. */
export interface Change { id: string; v: string; ops: Op[] }

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const copy = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

/** What turns `a` into `b`. */
export function diff(a: unknown, b: unknown, p: string[] = []): Op[] {
  if (same(a, b)) return [];
  if (isObj(a) && isObj(b)) {
    const out: Op[] = [];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (b[k] === undefined) { if (a[k] !== undefined) out.push({ p: [...p, k], was: copy(a[k]) }); }
      else if (a[k] === undefined) out.push({ p: [...p, k], now: copy(b[k]) });
      else out.push(...diff(a[k], b[k], [...p, k]));
    }
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b) && b.length > a.length) {
    const n = b.length - a.length;
    if (same(a, b.slice(0, a.length))) return [{ p, add: copy(b.slice(a.length)), at: 'end' }];
    if (same(a, b.slice(n))) return [{ p, add: copy(b.slice(0, n)), at: 'start' }];
  }
  const op: Op = { p };
  if (a !== undefined) op.was = copy(a);
  if (b !== undefined) op.now = copy(b);
  return [op];
}

function at(root: unknown, p: string[]): unknown {
  let x = root;
  for (const k of p) x = isObj(x) ? x[k] : undefined;
  return x;
}

/** One op forwards (`now`) or backwards (`was`); returns the root, which an op at the root replaces. */
function step(root: unknown, op: Op, dir: 'now' | 'was'): unknown {
  if ('add' in op) {
    const list = at(root, op.p);
    if (!Array.isArray(list)) return root;
    const n = op.add.length;
    if (dir === 'now') {
      if (op.at === 'end') list.push(...copy(op.add));
      else list.unshift(...copy(op.add));
      return root;
    }
    // the items where they are now: something not recorded (a hand edit) may have been added beside them since
    const key = JSON.stringify(op.add), here = (i: number) => JSON.stringify(list.slice(i, i + n)) === key;
    let i = op.at === 'end' ? list.length - n : 0;
    if (!here(i)) {
      const found = op.at === 'end'
        ? [...Array(Math.max(0, list.length - n + 1)).keys()].reverse().find(here)
        : [...Array(Math.max(0, list.length - n + 1)).keys()].find(here);
      if (found !== undefined) i = found;
    }
    list.splice(Math.max(0, i), n);
    return root;
  }
  const has = dir in op, value = copy(op[dir]);
  if (!op.p.length) return has ? value : undefined;
  if (!isObj(root)) { if (!has) return root; root = {}; }
  let parent = root as Obj;
  for (const k of op.p.slice(0, -1)) {
    if (!isObj(parent[k])) { if (!has) return root; parent[k] = {}; }
    parent = parent[k] as Obj;
  }
  const last = op.p[op.p.length - 1];
  if (has) parent[last] = value;
  else delete parent[last];
  return root;
}

/** Makes a change again on a variable's value (changed in place where it can be); returns the new value. */
export function redo(value: unknown, ops: Op[]): unknown {
  for (const op of ops) value = step(value, op, 'now');
  return value;
}
/** Undoes a change on a variable's value, last op first; returns the new value. */
export function undo(value: unknown, ops: Op[]): unknown {
  for (const op of [...ops].reverse()) value = step(value, op, 'was');
  return value;
}

/**
 * An entry of the ledger: a change in effect, by its id while a message holds it, whole once its message went
 * and it stays in effect (see plan), so it can still be undone after the page is opened again.
 */
export type Entry = string | Change;
export const entryId = (e: Entry): string => (typeof e === 'string' ? e : e.id);

/**
 * What to undo and redo so that the changes in effect are the ones on the messages (`present`, in the chat's
 * order), and the ledger after it. `keep`: changes made and not on a message yet (a tool call's, until its
 * message is added), which stay.
 *
 * Only the changes after the last one still on a message are undone, newest first. One whose message went
 * from the middle of the chat stays in effect (the story after it was written on it) and stays in the ledger:
 * once the messages after it go too, it is undone with theirs. SillyTavern deletes a range of messages oldest
 * first, one at a time, so this is also how a range is undone. Likewise only the changes on a message after the
 * last one in effect are made again (a swipe brought back): the ones before it are taken to be in effect
 * already. With no ledger yet, what is on the messages is in effect.
 */
export function plan(ledger: Entry[] | undefined, present: Change[], keep: Iterable<string> = []): { revert: Entry[]; apply: Change[]; ledger: Entry[] } {
  if (!ledger) return { revert: [], apply: [], ledger: present.map(c => c.id) };
  const want = new Set([...present.map(c => c.id), ...keep]);
  let k = ledger.length - 1;
  while (k >= 0 && !want.has(entryId(ledger[k]))) k--;
  const revert = ledger.slice(k + 1).reverse();
  const kept = ledger.slice(0, k + 1);
  const inEffect = new Set(kept.map(entryId));
  let j = present.length - 1;
  while (j >= 0 && !inEffect.has(present[j].id)) j--;
  const apply = present.slice(j + 1).filter(c => !inEffect.has(c.id));
  return { revert, apply, ledger: [...kept, ...apply.map(c => c.id)] };
}

/** A new change's id. */
export const changeId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
