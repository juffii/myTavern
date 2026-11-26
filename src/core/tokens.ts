/** Tokenizer selection and message accounting follow SillyTavern's tokenizers.js. */
import { getStringHash } from './hash';

export const tokenizers = {
  NONE: 0, GPT2: 1, OPENAI: 2, LLAMA: 3, NERD: 4, NERD2: 5, API_CURRENT: 6,
  MISTRAL: 7, YI: 8, API_TEXTGENERATIONWEBUI: 9, API_KOBOLD: 10, CLAUDE: 11,
  LLAMA3: 12, GEMMA: 13, JAMBA: 14, QWEN2: 15, COMMAND_R: 16, NEMO: 17,
  DEEPSEEK: 18, COMMAND_A: 19, BEST_MATCH: 99,
} as const;

export function getTokenizerModel(model = '', source = ''): string {
  if (source === 'claude' || source === 'anthropic') return 'claude';
  if (source === 'deepseek') return 'deepseek';
  if (source === 'makersuite' || source === 'google') return 'gemma';
  const m = model.toLowerCase();
  if (/gpt-5|gpt-6|gpt-4o|chatgpt-4o|gpt-4\.[15]|^o[134](?:-|$)/.test(m)) return 'gpt-4o';
  if (m.includes('gpt-4')) return 'gpt-4';
  if (m.includes('gpt-3.5-turbo-0301')) return 'gpt-3.5-turbo-0301';
  if (m.includes('gpt-3.5-turbo')) return 'gpt-3.5-turbo';
  if (m === 'gpt2') return 'gpt2';
  if (m.includes('claude')) return 'claude';
  if (/llama-?3/.test(m)) return 'llama3';
  if (m.includes('llama')) return 'llama';
  if (m.includes('mistral')) return 'mistral';
  if (m.includes('yi')) return 'yi';
  if (m.includes('deepseek')) return 'deepseek';
  if (/gemma|gemini|learnlm/.test(m)) return 'gemma';
  if (m.includes('jamba')) return 'jamba';
  if (m.includes('qwen2')) return 'qwen2';
  if (m.includes('command-r')) return 'command-r';
  if (m.includes('command-a')) return 'command-a';
  if (m.includes('nemo')) return 'nemo';
  if (m === 'nerdstash' || m === 'nerdstash_v2') return m;
  return 'gpt-3.5-turbo';
}

export function tokenizerModelForType(type: number, model?: string): string {
  if (type === tokenizers.OPENAI || type === tokenizers.BEST_MATCH) return getTokenizerModel(model ?? currentModel());
  const names: Record<number, string> = { 1: 'gpt2', 3: 'llama', 4: 'nerdstash', 5: 'nerdstash_v2', 7: 'mistral', 8: 'yi', 11: 'claude', 12: 'llama3', 13: 'gemma', 14: 'jamba', 15: 'qwen2', 16: 'command-r', 17: 'nemo', 18: 'deepseek', 19: 'command-a' };
  if (!names[type]) throw new Error(`Unsupported tokenizer: ${type}`);
  return names[type];
}

/** ST's SentencePiece tokenizers (a .model file); the others are Hugging Face tokenizer.json or tiktoken. */
export const SENTENCEPIECE_TOKENIZERS: ReadonlySet<string> = new Set(['llama', 'nerdstash', 'nerdstash_v2', 'mistral', 'yi', 'gemma', 'jamba']);

type Encoder = (text: string, model: string) => number[];
let currentModel = () => 'gpt-3.5-turbo';
let externalEncoder: Encoder | undefined;
let stillLoading: ((model: string) => boolean) | undefined;
const localEncoders = new Map<string, (text: string) => number[]>();
const localDecoders = new Map<string, (ids: number[]) => string>();

/**
 * The browser provides the active profile and a server bridge for ST's WASM tokenizers. While `loading`
 * says a model's tokenizer is on its way, countTokens estimates instead of blocking on that bridge.
 */
export function configureTokenizers(model: () => string, encode: Encoder, loading?: (model: string) => boolean): void {
  currentModel = model;
  externalEncoder = encode;
  stillLoading = loading;
}
export function registerTokenizer(model: string, encode: (text: string) => number[], decode?: (ids: number[]) => string): void {
  localEncoders.set(model, encode);
  if (decode) localDecoders.set(model, decode);
}
type TiktokenEncoding = {
  encode(text: string, options: { allowedSpecial: Set<string>; disallowedSpecial: Set<string> }): number[];
  decode(ids: number[]): string;
};
/** A gpt-tokenizer encoding for `model`; ./tiktoken.ts registers them in Node, tokenizer-load.ts in the page. */
export function registerTiktoken(model: string, { encode, decode }: TiktokenEncoding): void {
  // User text can contain special-token spellings; encode them literally instead of failing.
  registerTokenizer(model, text => encode(text, { allowedSpecial: new Set(), disallowedSpecial: new Set() }), ids => decode(ids));
}
export function hasLocalTokenizer(model: string): boolean {
  return localEncoders.has(getTokenizerModel(model));
}
export function isTiktokenModel(model: string): boolean {
  return model.startsWith('gpt-') || model === 'gpt2';
}
export function encodeText(text: string | undefined | null, model?: string): number[] {
  if (!text) return [];
  const selected = getTokenizerModel(model ?? currentModel());
  const local = localEncoders.get(selected);
  if (local) return local(text);
  if (!externalEncoder) throw new Error(`Tokenizer ${selected} has not been loaded`);
  return externalEncoder(text, selected);
}
// ---- counts: cached, and estimated where counting would block -------------------------------------------

/** Texts whose count is kept, by tokenizer; the oldest go first past CACHE_CHARS of text in all. */
const counted = new Map<string, Map<string, number>>();
const CACHE_CHARS = 8_000_000;
/** texts shorter than this count faster than they hash and are not kept, where the tokenizer is here */
const CACHE_MIN = 64;
/** Whether `text` is too small to keep: counting it here is cheaper (a count from elsewhere is always kept). */
const tooShort = (model: string, text: string) => text.length < CACHE_MIN && localEncoders.has(model);
let cachedChars = 0;
const cacheOrder: Array<[string, string]> = [];
let orderStart = 0;

/**
 * Counts kept between visits, by `<tokenizer>\0<ST getStringHash of the text>` (ST keeps a chat's counts in
 * IndexedDB the same way): consulted when a text is not in `counted`. `fresh`: counts made since last taken.
 */
const stored = new Map<string, number>();
const fresh = new Map<string, number>();
const storedKey = (model: string, text: string) => `${model}\0${getStringHash(text)}`;

/** Counts kept from an earlier visit (a chat's, as ST's tokenCache). */
export function useStoredCounts(entries: Iterable<[string, number]>): void {
  stored.clear();
  for (const [key, n] of entries) stored.set(key, n);
}

/** The counts made since the last call, to keep (ST saveTokenCache). */
export function takeFreshCounts(): Array<[string, number]> {
  const out = [...fresh];
  fresh.clear();
  return out;
}

function fromStore(model: string, text: string): number | undefined {
  if (!stored.size || tooShort(model, text) || text.length > CACHE_CHARS / 4) return undefined;
  const n = stored.get(storedKey(model, text));
  if (n !== undefined) cacheSet(model, text, n, false);
  return n;
}

function cacheSet(model: string, text: string, n: number, keep = true): void {
  if (tooShort(model, text) || text.length > CACHE_CHARS / 4) return;
  let byText = counted.get(model);
  if (!byText) counted.set(model, byText = new Map());
  if (byText.has(text)) return;
  byText.set(text, n);
  if (keep) {
    const key = storedKey(model, text);
    stored.set(key, n);
    fresh.set(key, n);
  }
  cacheOrder.push([model, text]);
  cachedChars += text.length;
  while (cachedChars > CACHE_CHARS && orderStart < cacheOrder.length) {
    const [m, t] = cacheOrder[orderStart];
    cacheOrder[orderStart++] = undefined as never;
    if (counted.get(m)?.delete(t)) cachedChars -= t.length;
  }
  if (orderStart > 4096 && orderStart * 2 > cacheOrder.length) { cacheOrder.splice(0, orderStart); orderStart = 0; }
}

/** The count of `text` if it is known without running the tokenizer. */
export function peekTokenCount(text: string | undefined | null, model?: string): number | undefined {
  if (!text) return 0;
  const selected = getTokenizerModel(model ?? currentModel());
  return counted.get(selected)?.get(text) ?? fromStore(selected, text);
}

/** A count made elsewhere (a worker, the server) with the same tokenizer. */
export function primeTokenCount(text: string, model: string, n: number): void {
  cacheSet(getTokenizerModel(model), text, n);
}

/** Texts a pass under estimateMisses could not count, by tokenizer. */
export type TokenMisses = Map<string, Set<string>>;
let misses: TokenMisses | null = null;

/**
 * Runs `fn` (synchronous) with counts that are not cached replaced by estimates; those texts are
 * added to `into`, to be counted off the main thread before the real pass. Short texts are counted.
 */
export function estimateMisses<T>(into: TokenMisses, fn: () => T): T {
  const outer = misses;
  misses = into;
  try {
    return fn();
  } finally {
    misses = outer;
  }
}

/** Whether counts are estimates now (memos over counts must not keep them). */
export const isEstimating = () => misses !== null;

/** A rough count: a CJK character is about a token, other text about four characters. */
export function roughTokens(text: string): number {
  const wide = text.match(/[　-鿿가-힯豈-﫿＀-￯]/g)?.length ?? 0;
  return wide + Math.ceil((text.length - wide) / 4);
}

/** Whether countTokens answers for `model` with estimates for now, its tokenizer still loading: memos must not keep those. */
export function countsAreRough(model?: string): boolean {
  const selected = getTokenizerModel(model ?? currentModel());
  return !localEncoders.has(selected) && !!stillLoading?.(selected);
}

export function countTokens(text: string | undefined | null, model?: string): number {
  if (!text) return 0;
  const selected = getTokenizerModel(model ?? currentModel());
  const known = counted.get(selected)?.get(text) ?? fromStore(selected, text);
  if (known !== undefined) return known;
  // estimating: what this context would count on the server (no tokenizer here) is estimated too
  if (misses && !tooShort(selected, text)) {
    let set = misses.get(selected);
    if (!set) misses.set(selected, set = new Set());
    set.add(text);
    return roughTokens(text);
  }
  if (countsAreRough(selected)) return roughTokens(text);
  const n = encodeText(text, selected).length;
  cacheSet(selected, text, n);
  return n;
}
export function decodeText(ids: number[], model?: string): string {
  if (!ids.length) return '';
  const selected = getTokenizerModel(model ?? currentModel());
  const local = localDecoders.get(selected);
  if (local) return local(ids);
  throw new Error(`Tokenizer ${selected} has not been loaded for decoding`);
}

export interface TokenMessage {
  role?: string; content?: string | null; name?: string; tool_calls?: unknown;
  tool_call_id?: string; blocks?: unknown; reasoning?: string;
  reasoningSignature?: string; reasoningTokens?: number;
}
export function countMessageTokens(m: TokenMessage, model?: string, count = countTokens): number {
  const selected = getTokenizerModel(model ?? currentModel());
  // a signed thinking replay costs the thinking the provider reported, not its (summary) text
  const thinking = m.reasoningSignature && m.reasoningTokens ? m.reasoningTokens : 0;
  const reasoning = thinking ? '' : m.reasoning ?? '';
  const content = (m.blocks ? JSON.stringify(m.blocks) : m.content ?? '')
    + (m.tool_calls ? JSON.stringify(m.tool_calls) : '') + reasoning;
  if (isTiktokenModel(selected)) {
    const legacy = selected === 'gpt-3.5-turbo-0301';
    return thinking + (legacy ? 4 + 9 : 3) + count(m.role ?? '', selected)
      + count(m.blocks ? JSON.stringify(m.blocks) : m.content ?? '', selected)
      + count(m.tool_calls ? JSON.stringify(m.tool_calls) : '', selected) + count(reasoning, selected)
      + (m.name ? count(m.name, selected) + (legacy ? -1 : 1) : 0)
      + count(m.tool_call_id, selected);
  }
  if (SENTENCEPIECE_TOKENIZERS.has(selected)) {
    return thinking + Math.max(0, count([m.role, content, m.name, m.tool_call_id].filter(x => x !== undefined).join('\n\n'), selected) - 3);
  }
  // ST counts each message through its legacy Claude conversion: the first role becomes user.
  return thinking + Math.max(0, count(`\n\nHuman: ${m.name ? `${m.name}: ` : ''}${content}`, selected) - (selected === 'claude' ? 1 : 3));
}
export function countMessagesTokens(messages: TokenMessage[], model?: string): number {
  return 3 + messages.reduce((total, m) => total + countMessageTokens(m, model), 0);
}

/** Retained for integrations importing the old names; both now run real tokenizers. */
export const estimateTokens = countTokens;
export const estimateMessagesTokens = countMessagesTokens;
