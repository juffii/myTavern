/**
 * Undoing what tool calls changed. A call that writes a world book, preset or character card, or
 * the chat's variables, keeps on itself (`AgentToolCall.changes`) the values it changed, as they
 * were before, with a hash of what they became. The changes travel with the chat's messages, so
 * regenerating, swiping, deleting or branching can undo the ones of the messages it leaves behind.
 *
 * Undoing works newest first, value by value. A value that no longer is what the change made of
 * it was changed again since (by hand, another chat): a conflict, skipped unless forced. One that
 * is already what it was before was undone already, and nothing needs doing.
 */
import { isEqual } from 'lodash-es';
import type { AgentToolCall, ChatMessage, ResourceChange, ResourceRef, ValueChange } from '../st/types';
import { hashString } from '../context/cache';

export const CHAT_VARS: ResourceRef = { kind: 'chatvars', name: '' };
/** hash of a value that does not exist */
const ABSENT = '-';

/** JSON with sorted keys, so equal values hash the same whatever their key order. */
function stable(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
}

export const valueHash = (v: unknown): string => hashString(stable(v));

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The values that differ, as small as they come: objects by key, arrays of the same length by index. */
export function diffValues(before: unknown, after: unknown, path: Array<string | number> = []): ValueChange[] {
  if (isEqual(before, after)) return [];
  if (isObject(before) && isObject(after)) {
    const out: ValueChange[] = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const had = before[k] !== undefined, has = after[k] !== undefined;
      if (had && has) out.push(...diffValues(before[k], after[k], [...path, k]));
      else if (had || has) out.push({ path: [...path, k], had, ...(had ? { before: before[k] } : {}), after: has ? valueHash(after[k]) : ABSENT });
    }
    return out;
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    return before.flatMap((b, i) => diffValues(b, after[i], [...path, i]));
  }
  return [{ path, had: true, before, after: valueHash(after) }];
}

let lastAt = 0;
/** Keep a change on the call that made it. */
export function recordChange(call: AgentToolCall, change: Omit<ResourceChange, 'id' | 'at'>): ResourceChange {
  lastAt = Math.max(Date.now(), lastAt + 1);
  const full: ResourceChange = { id: crypto.randomUUID(), at: lastAt, ...change };
  (call.changes ??= []).push(full);
  return full;
}

/**
 * The changes made by the tool calls of `messages`, and those scripts recorded on them, oldest first. With `swipes`, the calls of every
 * swipe of a reply (it is going away whole), otherwise of the swipe shown.
 */
export function changesOf(messages: ChatMessage[], { swipes = false } = {}): ResourceChange[] {
  const seen = new Set<string>();
  const out: ResourceChange[] = [];
  for (const m of messages) {
    for (const extra of [m.extra, ...(swipes ? (m.swipe_info ?? []).map(i => i.extra) : [])]) {
      for (const c of [...(extra?.mytavern?.audit ?? []).flatMap(call => call.changes ?? []), ...(extra?.mytavern?.changes ?? [])]) {
        if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

export const resourceKey = (r: ResourceRef) => `${r.kind}\u0000${r.name}`;

/** Every resource undoing `changes` reads or writes (a rename's new name too). */
export function resourcesOf(changes: ResourceChange[]): ResourceRef[] {
  const refs = new Map<string, ResourceRef>();
  for (const c of changes) {
    refs.set(resourceKey(c.resource), c.resource);
    if (c.type === 'rename' && c.to) refs.set(resourceKey({ kind: c.resource.kind, name: c.to }), { kind: c.resource.kind, name: c.to });
  }
  return [...refs.values()];
}

/** A resource as it is now; `value` is the whole document (a card, a book, a preset, the variables). */
export interface ResourceDoc { exists: boolean; value?: unknown }

export type RevertStep =
  /** save the resource; `created` when it does not exist (a deletion undone) */
  | { type: 'write'; resource: ResourceRef; value: unknown; created?: boolean }
  /** delete it (a creation undone) */
  | { type: 'remove'; resource: ResourceRef }
  /** rename it back to `to` */
  | { type: 'rename'; resource: ResourceRef; to: string };

export interface RevertIssue {
  change: ResourceChange;
  path?: Array<string | number>;
  /** changed: no longer what the change made of it; missing: the resource is gone; exists: the name is taken; unsupported: cannot be undone */
  reason: 'changed' | 'missing' | 'exists' | 'unsupported';
}

export interface RevertPlan {
  steps: RevertStep[];
  /** values (or whole resources) undone, by resource key */
  undone: Map<string, { resource: ResourceRef; values: number; created?: boolean; deleted?: boolean; renamed?: string }>;
  /** already undone */
  done: number;
  conflicts: RevertIssue[];
}

function getPath(doc: unknown, path: Array<string | number>): { has: boolean; value?: unknown } {
  let cur: any = doc;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object' || !(k in cur) || cur[k] === undefined) return { has: false };
    cur = cur[k];
  }
  return { has: true, value: cur };
}

function setPath(doc: any, path: Array<string | number>, value: unknown, had: boolean): unknown {
  if (!path.length) return had ? structuredClone(value) : undefined;
  if (doc === null || typeof doc !== 'object') doc = {};
  let cur = doc;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i];
    if (cur[k] === null || typeof cur[k] !== 'object') cur[k] = typeof path[i + 1] === 'number' ? [] : {};
    cur = cur[k];
  }
  const last = path.at(-1)!;
  if (had) cur[last] = structuredClone(value);
  else if (Array.isArray(cur)) cur.splice(Number(last), 1);
  else delete cur[last];
  return doc;
}

/**
 * How to undo `changes` (any order) on the resources as they are in `docs` (by resourceKey; missing
 * ones count as not existing). Pure: the caller loads the documents and carries out the steps.
 * With `force`, values changed since are undone too.
 */
export function planRevert(changes: ResourceChange[], docs: Map<string, ResourceDoc>, force = false): RevertPlan {
  const work = new Map<string, { resource: ResourceRef; exists: boolean; value: unknown; dirty: boolean; created: boolean }>();
  const open = (resource: ResourceRef) => {
    const key = resourceKey(resource);
    let w = work.get(key);
    if (!w) {
      const d = docs.get(key);
      w = { resource, exists: !!d?.exists, value: d?.exists ? structuredClone(d.value) : undefined, dirty: false, created: false };
      work.set(key, w);
    }
    return w;
  };
  const plan: RevertPlan = { steps: [], undone: new Map(), done: 0, conflicts: [] };
  const undone = (resource: ResourceRef) => {
    const key = resourceKey(resource);
    let u = plan.undone.get(key);
    if (!u) plan.undone.set(key, (u = { resource, values: 0 }));
    return u;
  };
  const flush = (w: ReturnType<typeof open>) => {
    if (!w.dirty) return;
    plan.steps.push({ type: 'write', resource: w.resource, value: structuredClone(w.value), ...(w.created ? { created: true } : {}) });
    w.dirty = false;
    w.created = false;
  };

  for (const change of [...changes].sort((a, b) => b.at - a.at)) {
    const w = open(change.resource);
    switch (change.type) {
      case 'edit': {
        if (!w.exists) { plan.conflicts.push({ change, reason: 'missing' }); break; }
        for (const v of change.values ?? []) {
          const cur = getPath(w.value, v.path);
          const now = cur.has ? valueHash(cur.value) : ABSENT;
          if (now !== v.after && now === (v.had ? valueHash(v.before) : ABSENT)) { plan.done++; continue; }
          if (now !== v.after && !force) { plan.conflicts.push({ change, path: v.path, reason: 'changed' }); continue; }
          w.value = setPath(w.value, v.path, v.before, v.had);
          w.dirty = true;
          undone(change.resource).values++;
        }
        break;
      }
      case 'create': {
        if (!w.exists) { plan.done++; break; }
        if (valueHash(w.value) !== change.after && !force) { plan.conflicts.push({ change, reason: 'changed' }); break; }
        // pending edits of a resource about to go are not written
        w.dirty = false;
        w.exists = false;
        w.value = undefined;
        plan.steps.push({ type: 'remove', resource: change.resource });
        undone(change.resource).created = true;
        break;
      }
      case 'delete': {
        // a card is not kept when deleted: its picture and chats could not come back with it
        if (change.content === undefined) { plan.conflicts.push({ change, reason: 'unsupported' }); break; }
        if (w.exists && valueHash(w.value) === valueHash(change.content)) { plan.done++; break; }
        if (w.exists && !force) { plan.conflicts.push({ change, reason: 'exists' }); break; }
        w.created ||= !w.exists;
        w.exists = true;
        w.value = structuredClone(change.content);
        w.dirty = true;
        undone(change.resource).deleted = true;
        break;
      }
      case 'rename': {
        // a card's rename moves its file and chats, and its old display name is not kept
        if (change.resource.kind === 'character') { plan.conflicts.push({ change, reason: 'unsupported' }); break; }
        const from = open({ kind: change.resource.kind, name: change.to ?? '' });
        if (!from.exists && w.exists) { plan.done++; break; }
        if (!from.exists || w.exists) { plan.conflicts.push({ change, reason: from.exists ? 'exists' : 'missing' }); break; }
        flush(from);
        plan.steps.push({ type: 'rename', resource: from.resource, to: change.resource.name });
        Object.assign(w, { exists: true, value: from.value, dirty: false, created: false });
        Object.assign(from, { exists: false, value: undefined, dirty: false });
        undone(change.resource).renamed = change.to;
        break;
      }
      default:
        plan.conflicts.push({ change, reason: 'unsupported' });
    }
  }
  for (const w of work.values()) flush(w);
  return plan;
}
