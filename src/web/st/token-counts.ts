/**
 * Counting without blocking the page. The tokenizer is synchronous and a long chat takes seconds to
 * count, so views that only show counts (the context preview, compression's regions) count in a worker:
 *
 * - settle(run): runs `run` with estimates for the texts not counted yet, counts those in the worker,
 *   and runs it again, until a pass needs no new count; core's count cache then answers every count.
 * - countSoon(): a count for a render; an estimate until the worker has it, then `onReady`.
 *
 * Models the worker cannot load count through the server; without workers the page counts itself.
 */
import { countTokens, estimateMisses, getTokenizerModel, peekTokenCount, primeTokenCount, type TokenMisses } from '@core/tokens';
import { encodeTextAsync } from './tokenizers';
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

/** Counts the texts of `misses` off the main thread and keeps the counts, where core's countTokens finds them. */
export async function countOffThread(misses: TokenMisses): Promise<void> {
  await Promise.all([...misses].map(async ([model, set]) => {
    const texts = [...set].filter(t => peekTokenCount(t, model) === undefined);
    if (!texts.length) return;
    const counts = await countInWorker(model, texts);
    await Promise.all(texts.map(async (text, i) => {
      const n = counts[i] ?? (await encodeTextAsync(text, model).catch(() => null))?.length;
      if (n !== undefined && n !== null) primeTokenCount(text, model, n);
    }));
  }));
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
  if (text.length < 64) return countTokens(text, model);
  const selected = getTokenizerModel(model);
  let set = queued.get(selected);
  if (!set) queued.set(selected, set = new Set());
  set.add(text);
  readyCallbacks.add(onReady);
  flush();
  return undefined;
}
