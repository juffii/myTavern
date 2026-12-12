/**
 * Saving a change instead of the whole thing: the page keeps what the server has (as JSON text), works out
 * the JSON Patch (RFC 6902: add, remove, replace) that turns it into what the page has now, and the server
 * applies that to its copy. A chat of a few hundred messages is megabytes; a reply added to it is a few KB.
 *
 * Both sides work on plain JSON values (what JSON.parse returns): the page's objects go through
 * JSON.stringify first, so what is compared is what would be written.
 */
export type PatchOp =
  | { op: 'add' | 'replace'; path: string; value: unknown }
  | { op: 'remove'; path: string };

export class PatchError extends Error {}

type Json = unknown;
const isObject = (v: Json): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);
const escape = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
const unescape = (key: string) => key.replace(/~1/g, '/').replace(/~0/g, '~');

/** The operations that turn `from` into `to`, appended to `ops`; `path` is where they are in the document. */
export function diff(from: Json, to: Json, path = '', ops: PatchOp[] = []): PatchOp[] {
  if (from === to) return ops;
  if (isObject(from) && isObject(to)) {
    for (const key of Object.keys(from)) if (!(key in to)) ops.push({ op: 'remove', path: `${path}/${escape(key)}` });
    for (const key of Object.keys(to)) {
      if (key in from) diff(from[key], to[key], `${path}/${escape(key)}`, ops);
      else ops.push({ op: 'add', path: `${path}/${escape(key)}`, value: to[key] });
    }
    return ops;
  }
  if (Array.isArray(from) && Array.isArray(to)) return diffList(from.map(x => JSON.stringify(x)), to.map(x => JSON.stringify(x)), path, ops);
  if (JSON.stringify(from) !== JSON.stringify(to)) ops.push({ op: 'replace', path, value: to });
  return ops;
}

/**
 * The same for a list, given each item as JSON text (a chat keeps its messages that way between saves, so
 * an unchanged message costs one string comparison). Items are matched from both ends: what was appended,
 * cut off, inserted or deleted in one place comes out as adds and removes there; where the two lists have
 * as many items in between, those are compared one by one, each changed item giving only its changed parts.
 */
export function diffList(from: string[], to: string[], path = '', ops: PatchOp[] = []): PatchOp[] {
  let head = 0;
  while (head < from.length && head < to.length && from[head] === to[head]) head++;
  let tail = 0;
  while (tail < from.length - head && tail < to.length - head && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
  const gone = from.length - head - tail, come = to.length - head - tail;
  if (gone === come) {
    for (let i = head; i < head + gone; i++) if (from[i] !== to[i]) diff(JSON.parse(from[i]), JSON.parse(to[i]), `${path}/${i}`, ops);
    return ops;
  }
  // from the highest index down, so each removal leaves the indices before it as they were
  for (let i = head + gone - 1; i >= head; i--) ops.push({ op: 'remove', path: `${path}/${i}` });
  for (let i = head; i < head + come; i++) ops.push({ op: 'add', path: `${path}/${i}`, value: JSON.parse(to[i]) });
  return ops;
}

/** Applies `ops` to `doc`, changing it in place. Throws PatchError when an operation does not fit the document. */
export function applyPatch<T>(doc: T, ops: PatchOp[]): T {
  for (const op of ops) {
    if (!op || typeof op.path !== 'string' || !op.path.startsWith('/')) throw new PatchError(`bad path ${String(op?.path)}`);
    const keys = op.path.slice(1).split('/').map(unescape);
    const last = keys.pop() as string;
    let parent: Json = doc;
    for (const key of keys) {
      const next: Json = Array.isArray(parent) ? parent[index(key, parent.length - 1)] : isObject(parent) && Object.hasOwn(parent, key) ? parent[key] : undefined;
      if (next === undefined || next === null || typeof next !== 'object') throw new PatchError(`nothing at ${op.path}`);
      parent = next;
    }
    if (Array.isArray(parent)) {
      if (op.op === 'add') parent.splice(last === '-' ? parent.length : index(last, parent.length), 0, op.value);
      else if (op.op === 'replace') parent[index(last, parent.length - 1)] = op.value;
      else if (op.op === 'remove') parent.splice(index(last, parent.length - 1), 1);
      else throw new PatchError(`unsupported operation ${String((op as { op: unknown }).op)}`);
    } else if (isObject(parent)) {
      if (last === '__proto__') throw new PatchError('bad key');
      if (op.op === 'add') parent[last] = op.value;
      else if (!Object.hasOwn(parent, last)) throw new PatchError(`nothing at ${op.path}`);
      else if (op.op === 'replace') parent[last] = op.value;
      else if (op.op === 'remove') delete parent[last];
      else throw new PatchError(`unsupported operation ${String((op as { op: unknown }).op)}`);
    } else throw new PatchError(`nothing at ${op.path}`);
  }
  return doc;
}

/**
 * A short digest of a JSON text, the same on the page and the server (the page may have no crypto.subtle: it
 * is missing over plain http on a LAN address). It names what a change was worked out against, where there is
 * no file to take a version from (settings): two 32-bit FNV-1a variants and the length, not a security measure.
 */
export function textHash(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15);
  }
  return `${text.length.toString(36)}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

/** An array index from a path segment, no greater than `max`. */
function index(key: string, max: number): number {
  if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) > max) throw new PatchError(`bad index ${key}`);
  return Number(key);
}
