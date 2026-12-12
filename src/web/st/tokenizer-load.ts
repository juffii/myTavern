/**
 * Loads a model's tokenizer into the counting worker (tokenizer-worker.ts; the page loads none): tiktoken from
 * its own chunk, Hugging Face tokenizers from their tokenizer.json, SentencePiece ones from their .model,
 * both served by /api/tokenizers/<model>/. Nothing here reads page state, so the worker runs the same code.
 */
import { getTokenizerModel, hasLocalTokenizer, isTiktokenModel, registerTiktoken, registerTokenizer, SENTENCEPIECE_TOKENIZERS } from '@core/tokens';

const tiktokenEncoding = (model: string) => (model === 'gpt-4o'
  ? import('gpt-tokenizer/encoding/o200k_base')
  : model === 'gpt2' ? import('gpt-tokenizer/encoding/r50k_base') : import('gpt-tokenizer/encoding/cl100k_base'));

/**
 * The SentencePiece library. As it loads it takes a context without `document` for Node and asks for Node's
 * `url` module, which no bundle has: a worker has no `document`, so the one field the library reads is there
 * while it loads. (Without this every count for these tokenizers went to the server, one request each.)
 */
async function sentencePieceLibrary(): Promise<typeof import('@agnai/sentencepiece-js')> {
  const scope = globalThis as { document?: unknown };
  const stood = typeof scope.document === 'undefined';
  if (stood) scope.document = { baseURI: String(self.location?.href ?? ''), currentScript: null };
  try {
    return await import('@agnai/sentencepiece-js');
  } finally {
    if (stood) delete scope.document;
  }
}

/** Runs a SentencePiece .model with the server's library; it reads the file through fs (fs-shim). */
async function loadSentencePiece(model: string, bytes: Uint8Array): Promise<void> {
  const [{ SentencePieceProcessor }, { provideFile, forgetFile }] = await Promise.all([sentencePieceLibrary(), import('./fs-shim')]);
  const path = `${model}.model`;
  provideFile(path, bytes);
  const instance = new SentencePieceProcessor();
  try {
    await instance.load(path);
  } finally {
    forgetFile(path);
  }
  registerTokenizer(model, text => instance.encodeIds(text), ids => instance.decodeIds(ids));
}

const loads = new Map<string, Promise<boolean>>();

/** A failed load is tried again after this long, not at every count: the file is MB. */
const RETRY_AFTER_MS = 60_000;

/** Whether `model` counts here without the server once this resolves; a failed load can be tried again later. */
export function loadTokenizerHere(model: string): Promise<boolean> {
  model = getTokenizerModel(model);
  if (hasLocalTokenizer(model)) return Promise.resolve(true);
  let task = loads.get(model);
  if (!task) {
    task = (async () => {
      if (isTiktokenModel(model)) {
        registerTiktoken(model, await tiktokenEncoding(model));
        return true;
      }
      const sentencePiece = SENTENCEPIECE_TOKENIZERS.has(model);
      const file = fetch(`/api/tokenizers/${encodeURIComponent(model)}/${sentencePiece ? 'model' : 'json'}`);
      if (sentencePiece) {
        const response = await file;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        await loadSentencePiece(model, new Uint8Array(await response.arrayBuffer()));
        return true;
      }
      const [{ Tokenizer }, response] = await Promise.all([import('@agnai/web-tokenizers'), file]);
      // the server has no tokenizer.json for it: it counts there
      if (response.status === 404) return false;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const instance = await Tokenizer.fromJSON(await response.arrayBuffer());
      registerTokenizer(model, text => Array.from(instance.encode(text)), ids => instance.decode(Int32Array.from(ids)));
      return true;
    })().catch(error => {
      setTimeout(() => loads.delete(model), RETRY_AFTER_MS);
      throw error;
    });
    loads.set(model, task);
  }
  return task;
}
