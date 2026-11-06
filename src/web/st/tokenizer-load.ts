/**
 * Loads a model's tokenizer into this JavaScript context (the page or the counting worker): Hugging Face
 * tokenizers from their tokenizer.json, SentencePiece ones from their .model, both served by
 * /api/tokenizers/<model>/. Nothing here reads page state, so the worker runs the same code.
 */
import { getTokenizerModel, hasLocalTokenizer, isTiktokenModel, registerTokenizer, SENTENCEPIECE_TOKENIZERS } from '@core/tokens';

/** Runs a SentencePiece .model with the server's library; it reads the file through fs (fs-shim). */
async function loadSentencePiece(model: string, bytes: Uint8Array): Promise<void> {
  const [{ SentencePieceProcessor }, { provideFile, forgetFile }] = await Promise.all([import('@agnai/sentencepiece-js'), import('./fs-shim')]);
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

/** Whether `model` counts here without the server once this resolves; a failed load can be tried again. */
export function loadTokenizerHere(model: string): Promise<boolean> {
  model = getTokenizerModel(model);
  if (isTiktokenModel(model) || hasLocalTokenizer(model)) return Promise.resolve(true);
  let task = loads.get(model);
  if (!task) {
    task = (async () => {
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
      loads.delete(model);
      throw error;
    });
    loads.set(model, task);
  }
  return task;
}
