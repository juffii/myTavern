/**
 * The counting worker: counts texts with the same tokenizers the page uses, off the main thread
 * (token-counts.ts). A model it cannot load here answers null, and the page counts those itself.
 */
import { encodeText } from '@core/tokens';
import { loadTokenizerHere } from './tokenizer-load';

export interface CountRequest { id: number; model: string; texts: string[] }
export interface CountReply { id: number; counts: Array<number | null>; error?: string }

self.onmessage = async (e: MessageEvent<CountRequest>) => {
  const { id, model, texts } = e.data;
  try {
    if (!(await loadTokenizerHere(model))) {
      (self as unknown as Worker).postMessage({ id, counts: texts.map(() => null) } satisfies CountReply);
      return;
    }
    (self as unknown as Worker).postMessage({ id, counts: texts.map(t => encodeText(t, model).length) } satisfies CountReply);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, counts: texts.map(() => null), error: err instanceof Error ? err.message : String(err) } satisfies CountReply);
  }
};
