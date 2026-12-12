/**
 * Counting without blocking the page. The page runs no tokenizer: counts come from a worker that loads
 * them, kept in core's count cache (and per chat in IndexedDB, token-store.ts), where countTokens finds them.
 *
 * - settle(run): runs `run` with estimates for the texts not counted yet, counts those in the worker,
 *   and runs it again, until a pass needs no new count. Prompt building does the same (countMissing).
 * - countSoon(): a count for a render; an estimate until the worker has it, then `onReady`.
 * - countTokensAsync(): ST getTokenCountAsync.
 *
 * Models the worker cannot load, or no worker at all, count on the server.
 */
import { countTokens, estimateMisses, getTokenizerModel, hasLocalTokenizer, peekTokenCount, primeTokenCount, type TokenMisses } from '@core/tokens';
import { activeTokenizerModel, encodeTextAsync } from './tokenizers';
import type { CountReply, CountRequest } from './tokenizer-worker';

let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, (counts: Array<number | null>) => void>();

function counter(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./tokenizer-worker.ts', import.meta.url), { type: 'module', name: 'tokenizer' });
    worker.onmessage = (e: MessageEvent<CountReply>) => {
      if (e.data.error) console.warn('[tokenizer] the counting worker failed; counting in the page', e.data.error);
      waiting.get(e.data.id)?.(e.data.counts);
      waiting.delete(e.data.id);
    };
    worker.onerror = e => {
      console.warn('[tokenizer] the counting worker stopped; counting in the page', e.message);
      worker?.terminate();
      worker = null;
      for (const done of waiting.values()) done([]);
      waiting.clear();
    };
  } catch (err) {
    console.warn('[tokenizer] no counting worker; counting in the page', err);
    worker = null;
  }
  return worker;
}

function countInWorker(model: string, texts: string[]): Promise<Array<number | null>> {
  const w = counter();
  if (!w) return Promise.resolve([]);
  const id = ++nextId;
  return new Promise(resolve => {
    waiting.set(id, resolve);
    w.postMessage({ id, model, texts } satisfies CountRequest);
  });
}

/** Has the worker load `model`'s tokenizer now, so the first counts do not wait for it. */
export async function warmCounter(model: string): Promise<void> {
  await countInWorker(getTokenizerModel(model), []);
}

/**
 * Counts of `texts` without the main thread: kept counts, then the worker, then the server for what the worker
 * cannot count (ST counts on the server). Each is kept where countTokens finds it; null where nothing could count.
 */
async function countMany(model: string, texts: string[]): Promise<Array<number | null>> {
  const out: Array<number | null> = texts.map(t => peekTokenCount(t, model) ?? null);
  const todo = texts.map((t, i) => [t, i] as const).filter(([, i]) => out[i] === null);
  if (!todo.length) return out;
  const counts = await countInWorker(model, todo.map(([t]) => t));
  await Promise.all(todo.map(async ([text, i], k) => {
    const n = counts[k] ?? (await encodeTextAsync(text, model).catch(() => null))?.length ?? null;
    if (n !== null) primeTokenCount(text, model, n);
    out[i] = n;
  }));
  return out;
}

/** Counts of several texts in one trip to the worker; null where nothing could count. */
export function countTextsAsync(texts: string[], model = activeTokenizerModel()): Promise<Array<number | null>> {
  return countMany(getTokenizerModel(model), texts);
}

/** Counts the texts of `misses` off the main thread and keeps the counts, where core's countTokens finds them. */
export async function countOffThread(misses: TokenMisses): Promise<void> {
  await Promise.all([...misses].map(([model, set]) => countMany(model, [...set])));
}

/** ST getTokenCountAsync: a count that never runs a tokenizer on the main thread. */
export async function countTokensAsync(text: string, model = activeTokenizerModel()): Promise<number> {
  if (!text) return 0;
  const [n] = await countMany(getTokenizerModel(model), [text]);
  if (n === null) throw new Error(`Tokenizer ${getTokenizerModel(model)} could not count`);
  return n;
}

/**
 * `run` until its counts are all known: each pass gets a TokenMisses to estimate into (pass it to
 * buildPrompt's estimate, or wrap synchronous work in estimating()); the last pass gets none and
 * counts what is still missing itself.
 */
export async function settle<T>(run: (estimate?: TokenMisses) => T | Promise<T>, passes = 3): Promise<T> {
  for (let i = 0; i < passes; i++) {
    const misses: TokenMisses = new Map();
    const result = await run(misses);
    if (!misses.size) return result;
    await countOffThread(misses);
  }
  return run(undefined);
}

/** `fn` (synchronous) with estimates collected into `estimate`, or as it is without one. */
export const estimating = <T>(estimate: TokenMisses | undefined, fn: () => T): T => (estimate ? estimateMisses(estimate, fn) : fn());

const queued: TokenMisses = new Map();
const readyCallbacks = new Set<() => void>();
let flushing = false;

function flush(): void {
  if (flushing) return;
  flushing = true;
  setTimeout(async () => {
    const batch = new Map([...queued].map(([m, s]) => [m, new Set(s)]));
    queued.clear();
    const callbacks = [...readyCallbacks];
    readyCallbacks.clear();
    try {
      await countOffThread(batch);
    } finally {
      flushing = false;
      for (const done of callbacks) done();
      if (queued.size) flush();
    }
  }, 0);
}

/**
 * The count of `text` for a render: known counts at once, otherwise undefined while the worker counts
 * it, and `onReady` is called when it has. Short texts are counted here.
 */
export function countSoon(text: string, model: string, onReady: () => void): number | undefined {
  const known = peekTokenCount(text, model);
  if (known !== undefined) return known;
  const selected = getTokenizerModel(model);
  // a short text counts at once where the tokenizer is here; elsewhere it would wait on the server
  if (text.length < 64 && hasLocalTokenizer(selected)) return countTokens(text, model);
  let set = queued.get(selected);
  if (!set) queued.set(selected, set = new Set());
  set.add(text);
  readyCallbacks.add(onReady);
  flush();
  return undefined;
}
