import { configureTokenizers, encodeText, decodeText, getTokenizerModel, hasLocalTokenizer, isTiktokenModel, tokenizerModelForType, tokenizers } from '@core/tokens';
import { promptState as st } from './state';
import { loadTokenizerHere } from './tokenizer-load';

// Model + exact text keys prevent stale counts after editing text or switching profiles.
const cache = new Map<string, number[]>();
const pending = new Map<string, Promise<number[]>>();
const keyOf = (model: string, text: string) => JSON.stringify([model, text]);
function remember(key: string, ids: number[]): number[] {
  // Avoid retaining large prompt bodies and an unbounded number of editable-field versions.
  if (key.length <= 32768) {
    if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
    cache.set(key, ids);
  }
  return ids;
}
export function activeTokenizerModel(): string {
  const settings = st.settings;
  const profile = settings?.profiles.find(p => p.id === settings.activeProfile) ?? settings?.profiles[0];
  const model = getTokenizerModel(profile?.model, profile?.source ?? profile?.provider);
  const type = Number(settings?.powerUser.tokenizer ?? tokenizers.BEST_MATCH);
  return type === tokenizers.BEST_MATCH || type === tokenizers.OPENAI || type === tokenizers.NONE || type === tokenizers.API_CURRENT || type === tokenizers.API_TEXTGENERATIONWEBUI || type === tokenizers.API_KOBOLD ? model : tokenizerModelForType(type, model);
}
const endpoint = (model: string) => `/api/tokenizers/${encodeURIComponent(model)}/encode`;
function validate(result: any): number[] {
  if (!Array.isArray(result.ids) || !result.ids.every((id: unknown) => typeof id === 'number' && Number.isInteger(id))) throw new Error('Invalid tokenizer response');
  return result.ids;
}
/**
 * Load a model's tokenizer into the page so counts no longer go to the server (tokenizer-load.ts). Until it
 * is ready, or when it cannot load, counting falls back to server requests.
 */
export function preloadTokenizer(model = activeTokenizerModel()): Promise<void> {
  return loadTokenizerHere(model).then(() => undefined, error => {
    console.warn(`[tokenizer] ${getTokenizerModel(model)} could not load in the browser; counting on the server`, error);
  });
}
/** Whether counting for `model` needs no server round trip: tiktoken, or a tokenizer loaded in the page. */
export function countsLocally(model = activeTokenizerModel()): boolean {
  model = getTokenizerModel(model);
  return isTiktokenModel(model) || hasLocalTokenizer(model);
}
/** Waits for `model`'s tokenizer to load in the page, at most `ms`: a stuck download leaves counting to the server. */
export function tokenizerReady(model = activeTokenizerModel(), ms = 15000): Promise<void> {
  return Promise.race([preloadTokenizer(model), new Promise<void>(resolve => setTimeout(resolve, ms))]);
}
export function installTokenizers(): void {
  configureTokenizers(activeTokenizerModel, (text, model) => {
    const key = keyOf(model, text);
    const cached = cache.get(key);
    if (cached) return cached;
    void preloadTokenizer(model);
    // ST's synchronous compatibility API also uses a synchronous server request.
    const request = new XMLHttpRequest();
    request.open('POST', endpoint(model), false);
    request.setRequestHeader('Content-Type', 'application/json');
    request.send(JSON.stringify({ text }));
    if (request.status !== 200) throw new Error(`Tokenizer ${model} failed: ${request.responseText}`);
    return remember(key, validate(JSON.parse(request.responseText)));
  });
}
export async function encodeTextAsync(text: string, model = activeTokenizerModel()): Promise<number[]> {
  model = getTokenizerModel(model);
  if (!text || isTiktokenModel(model) || hasLocalTokenizer(model)) return encodeText(text, model);
  // Profile switches and asynchronous display counts must also load the browser tokenizer.
  // Tokenizers that cannot load in the page keep the asynchronous server fallback.
  await preloadTokenizer(model);
  if (hasLocalTokenizer(model)) return encodeText(text, model);
  const key = keyOf(model, text);
  const cached = cache.get(key);
  if (cached) return [...cached];
  let task = pending.get(key);
  if (!task) {
    task = fetch(endpoint(model), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })
      .then(async response => {
        if (!response.ok) throw new Error(`Tokenizer ${model} failed: ${await response.text()}`);
        return remember(key, validate(await response.json()));
      }).finally(() => pending.delete(key));
    pending.set(key, task);
  }
  return [...await task];
}
export function getTextTokens(type: number, text: string): Promise<number[]> {
  if (type === tokenizers.NONE) return Promise.resolve([]);
  return encodeTextAsync(String(text ?? ''), tokenizerModelForType(type, activeTokenizerModel()));
}
export async function decodeTextAsync(ids: number[], model = activeTokenizerModel()): Promise<string> {
  model = getTokenizerModel(model);
  if (!ids.length || isTiktokenModel(model) || hasLocalTokenizer(model)) return decodeText(ids, model);
  const response = await fetch(`/api/tokenizers/${encodeURIComponent(model)}/decode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
  if (!response.ok) throw new Error(`Tokenizer ${model} failed: ${await response.text()}`);
  const result = await response.json();
  if (typeof result.text !== 'string') throw new Error('Invalid tokenizer response');
  return result.text;
}
