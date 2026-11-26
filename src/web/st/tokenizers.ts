import { configureTokenizers, encodeText, decodeText, getTokenizerModel, hasLocalTokenizer, tokenizerModelForType, tokenizers } from '@core/tokens';
import { promptState as st } from './state';
import { warmCounter } from './token-counts';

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
 * Warm the counting worker for a model: it loads the tokenizer off the main thread (token-counts.ts). The page
 * never loads one itself: counts it needs and has not kept come from the worker ahead of time, or the server.
 */
export function preloadTokenizer(model = activeTokenizerModel()): Promise<void> {
  return warmCounter(getTokenizerModel(model));
}
/** A few seconds on, when the page is idle: not while the first screen loads. */
const settled = () => new Promise<void>(resolve => {
  setTimeout(() => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 2000 });
    else resolve();
  }, 3000);
});
/** preloadTokenizer once `after` resolves and the page is idle. */
export function preloadTokenizerAfter(after: Promise<unknown>, model = activeTokenizerModel()): Promise<void> {
  return after.then(settled).then(() => preloadTokenizer(model));
}
/** Whether counting for `model` needs no server round trip: its tokenizer is loaded in this context. */
export function countsLocally(model = activeTokenizerModel()): boolean {
  return hasLocalTokenizer(getTokenizerModel(model));
}
export function installTokenizers(): void {
  configureTokenizers(activeTokenizerModel, (text, model) => {
    const key = keyOf(model, text);
    const cached = cache.get(key);
    if (cached) return cached;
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
  if (!text || hasLocalTokenizer(model)) return encodeText(text, model);
  // the token ids come from the server (ST /api/tokenizers/*/encode); counts alone: countTokensAsync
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
  if (!ids.length || hasLocalTokenizer(model)) return decodeText(ids, model);
  const response = await fetch(`/api/tokenizers/${encodeURIComponent(model)}/decode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
  if (!response.ok) throw new Error(`Tokenizer ${model} failed: ${await response.text()}`);
  const result = await response.json();
  if (typeof result.text !== 'string') throw new Error('Invalid tokenizer response');
  return result.text;
}
