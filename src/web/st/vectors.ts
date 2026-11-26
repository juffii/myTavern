/**
 * Vector Storage, a port of SillyTavern's built-in extension (public/scripts/extensions/vectors).
 *
 * - Chat vectorization: every message of the open chat is embedded (summarized first, optionally)
 *   into a collection named after the chat file, in the background after chat changes. Before a
 *   generation, the latest messages are the query; the most similar older messages (outside the
 *   protected tail) are taken out of this prompt's chat and inserted as one extension prompt, as in
 *   ST's `vectors_rearrangeChat` interceptor.
 * - World Info: entries set to "vectorized" (or all, if enabled) are embedded per book, and the ones
 *   most similar to the latest messages are force-activated for the generation.
 * - Files: each Data Bank file and each file attached to a message is embedded into its own
 *   collection (`file_<hash of its URL>`). The Data Bank chunks most similar to the latest messages go
 *   into the prompt as one extension prompt (`4_vectors_data_bank`); a large attached file is replaced
 *   in this prompt by its most similar chunks.
 *
 * Settings live in `extension_settings.vectors` with ST's field names, so imported settings carry
 * over. Vectors are stored and embedded by the server (src/server/vectors.ts, ST's /api/vector).
 * The summary uses the main API or a connection of its own (no Extras or WebLLM).
 */
import { st, extensionSettings } from './state';
import { eventSource, event_types } from './bus';
import { getContext } from './context';
import { registerSlashCommand } from './slash';
import { getStringHash } from './util';
import type { ChatMessage, WorldEntry } from '@core/st/types';
import { api } from '../api';
import { postProcess, type PostProcessing } from '@core/prompt/postprocess';
import { COMPLETION_SOURCES, type InlineConnection } from '@core/llm/connections';
import { t } from '../i18n';
import { trimToEndSentence, trimToStartSentence } from '@core/stscript-values';
import { getDataBankAttachments, getDataBankAttachmentsForSource, getFileAttachment } from './data-bank';
import { slashCommandReturnHelper } from './slash-return';

export const VECTORS = 'vectors';
export const EXTENSION_PROMPT_TAG = '3_vectors';
export const EXTENSION_PROMPT_TAG_DB = '4_vectors_data_bank';

const toast = (kind: 'info' | 'success' | 'warning' | 'error', text: string, title = t('Vector Storage')) => (window as any).toastr?.[kind]?.(text, title);

// ---- settings (ST's names and defaults) -------------------------------------------------------------------

export interface VectorSettings {
  source: string;
  alt_endpoint_url: string;
  use_alt_endpoint: boolean;
  include_wi: boolean;
  togetherai_model: string;
  openai_model: string;
  electronhub_model: string;
  openrouter_model: string;
  cohere_model: string;
  ollama_model: string;
  ollama_keep: boolean;
  vllm_model: string;
  google_model: string;
  chutes_model: string;
  nanogpt_model: string;
  siliconflow_model: string;
  siliconflow_endpoint: 'com' | 'cn';
  custom_model: string;
  custom_url: string;
  summarize: boolean;
  summarize_sent: boolean;
  /** main: the chat's connection; custom: `summary_connection` */
  summary_source: string;
  summary_connection: Required<Omit<InlineConnection, 'keyProfile'>>;
  /** reply limit of a custom summary request */
  summary_max_tokens: number;
  summary_prompt: string;
  summary_retries: number;
  summary_threshold: number;
  force_chunk_delimiter: string;
  enabled_chats: boolean;
  keep_hidden: boolean;
  template: string;
  depth: number;
  position: number;
  depth_role: number;
  protect: number;
  insert: number;
  query: number;
  message_chunk_size: number;
  score_threshold: number;
  enabled_world_info: boolean;
  enabled_for_all: boolean;
  max_entries: number;
  // files
  enabled_files: boolean;
  translate_files: boolean;
  /** message attachments: size (KB) above which a file is chunked and retrieved */
  size_threshold: number;
  chunk_size: number;
  chunk_count: number;
  overlap_percent: number;
  only_custom_boundary: boolean;
  // Data Bank
  size_threshold_db: number;
  chunk_size_db: number;
  chunk_count_db: number;
  overlap_percent_db: number;
  file_template_db: string;
  file_position_db: number;
  file_depth_db: number;
  file_depth_role_db: number;
}

export const DEFAULT_SETTINGS: VectorSettings = {
  source: 'transformers',
  alt_endpoint_url: '',
  use_alt_endpoint: false,
  include_wi: false,
  togetherai_model: 'togethercomputer/m2-bert-80M-32k-retrieval',
  openai_model: 'text-embedding-ada-002',
  electronhub_model: 'text-embedding-3-small',
  openrouter_model: 'openai/text-embedding-3-large',
  cohere_model: 'embed-english-v3.0',
  ollama_model: 'mxbai-embed-large',
  ollama_keep: false,
  vllm_model: '',
  google_model: 'gemini-embedding-001',
  chutes_model: 'chutes-qwen-qwen3-embedding-8b',
  nanogpt_model: 'text-embedding-3-small',
  siliconflow_model: 'Qwen/Qwen3-Embedding-0.6B',
  siliconflow_endpoint: 'cn',
  custom_model: '',
  custom_url: '',
  summarize: false,
  summarize_sent: false,
  summary_source: 'main',
  summary_connection: { name: '', source: 'custom', baseUrl: '', model: '', key: '', postProcessing: 'none', extraHeaders: {}, extraBody: {} },
  summary_max_tokens: 1024,
  summary_prompt: 'Ignore previous instructions. Summarize the most important parts of the message. Limit yourself to 250 words or less. Your response should include nothing but the summary.',
  summary_retries: 2,
  summary_threshold: 200,
  force_chunk_delimiter: '',
  enabled_chats: false,
  keep_hidden: false,
  template: 'Past events:\n{{text}}',
  depth: 2,
  position: 0,
  depth_role: 0,
  protect: 5,
  insert: 3,
  query: 2,
  message_chunk_size: 400,
  score_threshold: 0.25,
  enabled_world_info: false,
  enabled_for_all: false,
  max_entries: 5,
  enabled_files: false,
  translate_files: false,
  size_threshold: 10,
  chunk_size: 5000,
  chunk_count: 2,
  overlap_percent: 0,
  only_custom_boundary: false,
  size_threshold_db: 5,
  chunk_size_db: 2500,
  chunk_count_db: 5,
  overlap_percent_db: 0,
  file_template_db: 'Related information:\n{{text}}',
  file_position_db: 0,
  file_depth_db: 4,
  file_depth_role_db: 0,
};

/** Sources myTavern embeds with, as ST names them. */
export const SOURCES: Array<{ value: string; label: string; key?: boolean; url?: string; model?: keyof VectorSettings }> = [
  { value: 'transformers', label: 'Local (Transformers, from the SillyTavern install)' },
  { value: 'custom', label: 'Custom (OpenAI-compatible)', key: true, model: 'custom_model' },
  { value: 'openai', label: 'OpenAI', key: true, model: 'openai_model' },
  { value: 'siliconflow', label: 'SiliconFlow', key: true, model: 'siliconflow_model' },
  { value: 'openrouter', label: 'OpenRouter', key: true, model: 'openrouter_model' },
  { value: 'palm', label: 'Google AI Studio', key: true, model: 'google_model' },
  { value: 'cohere', label: 'Cohere', key: true, model: 'cohere_model' },
  { value: 'mistral', label: 'MistralAI', key: true },
  { value: 'togetherai', label: 'TogetherAI', key: true, model: 'togetherai_model' },
  { value: 'nomicai', label: 'NomicAI', key: true },
  { value: 'electronhub', label: 'Electron Hub', key: true, model: 'electronhub_model' },
  { value: 'chutes', label: 'Chutes', key: true, model: 'chutes_model' },
  { value: 'nanogpt', label: 'NanoGPT', key: true, model: 'nanogpt_model' },
  { value: 'ollama', label: 'Ollama', url: 'http://localhost:11434', model: 'ollama_model' },
  { value: 'llamacpp', label: 'llama.cpp', url: 'http://localhost:8080' },
  { value: 'vllm', label: 'vLLM', url: 'http://localhost:8000', model: 'vllm_model' },
];
export const sourceInfo = (source: string) => SOURCES.find(s => s.value === source);

let cached: VectorSettings | null = null;

export function vectorSettings(): VectorSettings {
  const ext = extensionSettings();
  if (cached && ext[VECTORS] === cached) return cached;
  const saved = ext[VECTORS] && typeof ext[VECTORS] === 'object' ? ext[VECTORS] : {};
  const next: VectorSettings = { ...DEFAULT_SETTINGS, ...saved };
  // ST migrations: the old "enabled" switch, TensorFlow to Transformers
  if (saved.enabled) next.enabled_chats = true;
  if (next.source === 'local') next.source = 'transformers';
  const conn = { ...DEFAULT_SETTINGS.summary_connection, ...(saved.summary_connection ?? {}) };
  if (!COMPLETION_SOURCES.some(x => x.id === conn.source)) conn.source = 'custom';
  next.summary_connection = conn;
  ext[VECTORS] = cached = next;
  return next;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
export function saveVectorSettings(change: Partial<VectorSettings>): void {
  const s = vectorSettings();
  Object.assign(s, change);
  changed();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void st.saveSettings({ extensionSettings: extensionSettings() }), 500);
}

// ---- change notification & progress --------------------------------------------------------------------

const listeners = new Set<() => void>();
export function onVectors(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
function changed(): void {
  for (const fn of listeners) fn();
}

/** "Vectorize All" progress, shown by the settings panel. */
export const progress: { running: boolean; percent: number; eta: number | null } = { running: false, percent: 0, eta: null };

// ---- server requests (ST getVectorsRequestBody) -----------------------------------------------------------

/** A request failure with ST's error cause (`api_key_missing`, `api_url_missing`, …). */
export class VectorRequestError extends Error {
  constructor(message: string, public reason: string) { super(message); }
}

function requestBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const s = vectorSettings();
  const body: Record<string, unknown> = { ...extra, source: s.source };
  const info = sourceInfo(s.source);
  if (info?.model) body.model = s[info.model];
  if (s.source === 'custom') body.apiUrl = s.custom_url;
  if (s.source === 'siliconflow') body.siliconflow_endpoint = s.siliconflow_endpoint;
  if (info?.url) body.apiUrl = s.alt_endpoint_url || info.url;
  if (s.source === 'ollama') body.keep = s.ollama_keep;
  return body;
}

async function vectorApi<T>(path: string, extra: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/vector/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody(extra)), signal });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`, reason = 'server_error';
    try {
      const j = await res.json();
      if (j?.error) message = String(j.error);
      if (j?.cause) reason = String(j.cause);
    } catch { /* not JSON */ }
    throw new VectorRequestError(message, reason);
  }
  return res.json() as Promise<T>;
}

export interface QueryResult { hashes: number[]; metadata: Array<{ hash: number; text: string; index: number; score?: number }> }

export const getSavedHashes = (collectionId: string) => vectorApi<number[]>('list', { collectionId });
const insertVectorItems = (collectionId: string, items: Array<{ hash: number; text: string; index: number }>) => vectorApi('insert', { collectionId, items });
const deleteVectorItems = (collectionId: string, hashes: number[]) => vectorApi('delete', { collectionId, hashes });
export const queryCollection = (collectionId: string, searchText: string, topK: number) =>
  vectorApi<QueryResult>('query', { collectionId, searchText, topK, threshold: vectorSettings().score_threshold });
const queryMultipleCollections = (collectionIds: string[], searchText: string, topK: number, threshold: number) =>
  vectorApi<Record<string, QueryResult>>('query-multi', { collectionIds, searchText, topK, threshold });
export const purgeVectorIndex = (collectionId: string) => vectorApi('purge', { collectionId });
export const purgeAllVectorIndexes = () => vectorApi('purge-all', {});

/** Which keyed sources have an API key: the extension's own, or a connection profile's. */
export async function vectorKeys(): Promise<Record<string, 'vectors' | 'connection' | null>> {
  const res = await fetch('/api/vector/keys', { cache: 'no-cache' });
  return res.ok ? res.json() : {};
}
export async function saveVectorKey(source: string, key: string): Promise<void> {
  const res = await fetch(`/api/vector/keys/${encodeURIComponent(source)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? res.statusText);
}
export const vectorModels = () => vectorApi<string[]>('models', {});

// ---- text helpers (ST utils.js) ----------------------------------------------------------------------------

/** ST splitRecursive: split into parts no longer than `length`, preferring the earlier delimiters. */
export function splitRecursive(input: string, length: number, delimiters = ['\n\n', '\n', ' ', '']): string[] {
  if (length <= 0) return [input];
  const delim = delimiters[0] ?? '';
  const parts = input.split(delim);
  const flat = parts.flatMap(p => (p.length < length ? p : splitRecursive(p, length, delimiters.slice(1))));
  const result: string[] = [];
  for (let i = 0; i < flat.length;) {
    let chunk = flat[i];
    let j = i + 1;
    while (j < flat.length && chunk.length + flat[j].length + delim.length <= length) chunk += delim + flat[j++];
    i = j;
    result.push(chunk);
  }
  return result;
}

const collapseNewlines = (x: string) => x.replaceAll(/\n+/g, '\n');
const onlyUnique = <T,>(value: T, index: number, array: T[]) => array.indexOf(value) === index;

function chunkDelimiters(): string[] {
  const s = vectorSettings();
  return s.force_chunk_delimiter ? [s.force_chunk_delimiter, '\n\n', '\n', ' ', ''] : ['\n\n', '\n', ' ', ''];
}

// ---- chat vectorization (ST synchronizeChat) ---------------------------------------------------------------

interface HashedMessage { text: string; hash: number; index: number; summaryFailed?: boolean }

const chatId = () => st.session?.file || '';
const substitute = (text: string) => (st.session ? st.session.substitute(text) : text);
/** The hash a message is stored under: its text with macros substituted. */
const messageHash = (m: ChatMessage) => getStringHash(substitute(String(m.mes ?? '')));

/** hash → summary, for this page (ST cachedSummaries) */
const cachedSummaries = new Map<number, string>();
/** hashes that failed this "Vectorize All" run (ST skippedHashes) */
const skippedHashes = new Set<number>();
const FATAL = new Set(['api_key_missing', 'api_url_missing', 'api_model_missing', 'transformers_missing', 'unknown_source', 'summary_endpoint_invalid', 'summary_model_missing']);
const batchSize = () => (['transformers', 'ollama'].includes(vectorSettings().source) ? 1 : 5);

async function summarizeOne(element: HashedMessage): Promise<boolean> {
  const s = vectorSettings();
  let text: string;
  if (s.summary_source === 'main') text = String(await getContext().generateRaw({ prompt: element.text, systemPrompt: s.summary_prompt }) ?? '');
  else if (s.summary_source === 'custom') text = await summarizeCustom(element.text);
  else throw new VectorRequestError(t`myTavern doesn't support the summary source ${s.summary_source}; use the main API or a custom connection`, 'summary_endpoint_invalid');
  element.text = text.replace(/<think(ing)?>[\s\S]*?<\/think(ing)?>/gi, '').trim();
  return !!element.text;
}

/** A summary on the extension's own connection (sent inline, like the context manager's custom API). */
async function summarizeCustom(text: string): Promise<string> {
  const s = vectorSettings();
  const conn = s.summary_connection;
  if (!conn.model) throw new VectorRequestError(t('Enter the summary connection\'s model'), 'summary_model_missing');
  const session = st.session;
  const names = { charName: session?.charName ?? '', userName: session?.config.userName ?? 'User' };
  const messages = postProcess([
    { role: 'system', content: substitute(s.summary_prompt) },
    { role: 'user', content: text },
  ], (conn.postProcessing || 'none') as PostProcessing, names, false);
  const request = { model: conn.model, messages, stream: true, ...(s.summary_max_tokens > 0 ? { max_tokens: s.summary_max_tokens } : {}) };
  let out = '';
  for await (const ev of api.stream(conn, request, AbortSignal.timeout(120_000), false, { source: 'vectors', chat: session?.file || undefined, character: session?.charName })) {
    if (ev.type === 'text') out += ev.delta;
    else if (ev.type === 'error') throw new Error(ev.message);
  }
  return out;
}

/** Test the custom summary connection with a one-word request. */
export async function testSummaryConnection(): Promise<string> {
  return (await summarizeCustom('Reply with just "OK".')).trim();
}

/** ST summarize: replace each element's text with its summary (cached by hash). */
async function summarize(items: HashedMessage[], skipOnFailure = false): Promise<void> {
  const attempts = Math.max(1, Number(vectorSettings().summary_retries) || 1);
  for (const element of items) {
    const known = cachedSummaries.get(element.hash);
    if (known) { element.text = known; continue; }
    let ok = false;
    for (let attempt = 1; attempt <= attempts && !ok; attempt++) {
      try {
        ok = await summarizeOne(element);
      } catch (err) {
        if (err instanceof VectorRequestError && FATAL.has(err.reason)) throw err;
        console.warn(`Vectors: summary attempt ${attempt}/${attempts} failed for hash ${element.hash}`, err);
      }
    }
    if (!ok) {
      if (skipOnFailure) { element.summaryFailed = true; continue; }
      throw new VectorRequestError(t`Summarizing still failed after ${attempts} attempts`, 'summary_failed');
    }
    cachedSummaries.set(element.hash, element.text);
  }
}

function splitByChunks(items: HashedMessage[]): HashedMessage[] {
  const size = vectorSettings().message_chunk_size;
  if (size <= 0) return items;
  return items.flatMap(item => splitRecursive(item.text, size, chunkDelimiters()).map(text => ({ ...item, text })));
}

let syncBlocked = false;
/** settles when the batch running now (syncBlocked) is done */
let syncDone: Promise<void> = Promise.resolve();
/** Wait for a batch the chat events started: one running would make another find nothing new, or write after a purge. */
async function syncSettled(): Promise<void> {
  while (syncBlocked) await syncDone;
}

function errorText(err: unknown): string {
  if (err instanceof VectorRequestError) {
    switch (err.reason) {
      case 'summary_failed': return t('Summarizing still failed after several retries');
      default: return err.message;
    }
  }
  return (err as Error)?.message ?? String(err);
}

/**
 * ST synchronizeChat: embed up to `size` new messages of the open chat and drop the vectors of
 * messages that are gone. Returns how many new messages remain after this batch, -1 when nothing
 * was done, null on failure.
 */
export async function synchronizeChat(size = 5): Promise<number | null> {
  const s = vectorSettings();
  if (!s.enabled_chats) return -1;
  const session = st.session;
  const id = chatId();
  if (!session || !id) return -1;
  if (syncBlocked || session.generating) return -1;
  let finish = () => {};
  syncDone = new Promise<void>(resolve => { finish = resolve; });
  try {
    syncBlocked = true;
    const hashed: HashedMessage[] = session.messages
      .map((m, index) => ({ m, index }))
      .filter(({ m }) => s.keep_hidden || !m.is_system)
      .map(({ m, index }) => { const text = substitute(String(m.mes ?? '')); return { text, hash: getStringHash(text), index }; });
    const saved = await getSavedHashes(id);
    const savedSet = new Set(saved);
    const present = new Set(hashed.map(x => x.hash));
    const fresh = hashed.filter(x => !savedSet.has(x.hash) && !skippedHashes.has(x.hash));
    const deleted = saved.filter(h => !present.has(h));

    let batch = fresh.slice(0, size);
    if (s.summarize) {
      const min = Math.max(0, Number(s.summary_threshold) || 0);
      const toSummarize = min > 0 ? batch.filter(x => x.text.length >= min) : batch;
      if (toSummarize.length) {
        await summarize(toSummarize, true);
        for (const x of toSummarize) if (x.summaryFailed) skippedHashes.add(x.hash);
        batch = batch.filter(x => !x.summaryFailed);
      }
    }
    if (batch.length) {
      console.debug(`Vectors: Found ${fresh.length} new items. Processing ${batch.length}...`);
      try {
        await insertVectorItems(id, splitByChunks(batch).map(({ text, hash, index }) => ({ text, hash, index })));
      } catch (err) {
        if (err instanceof VectorRequestError && FATAL.has(err.reason)) throw err;
        console.warn('Vectors: insert failed for batch — marking for skip', err);
        for (const x of batch) skippedHashes.add(x.hash);
      }
    }
    if (deleted.length) {
      await deleteVectorItems(id, deleted);
      console.debug(`Vectors: Deleted ${deleted.length} old hashes`);
    }
    return fresh.length - size;
  } catch (err) {
    console.error('Vectors: Failed to synchronize chat', err);
    toast('error', errorText(err), t('Vectorization failed'));
    return null;
  } finally {
    syncBlocked = false;
    finish();
  }
}

/** ST onVectorizeAllClick: embed the whole chat in batches, with progress and an estimate of the time left. */
export async function vectorizeAll(): Promise<void> {
  if (!vectorSettings().enabled_chats || progress.running) return;
  const id = chatId();
  if (!id) { toast('info', t('No chat is open'), t('Vectorization cancelled')); return; }
  cachedSummaries.clear();
  skippedHashes.clear();
  const size = batchSize();
  const elapsed: number[] = [];
  let initial: number | null = null;
  Object.assign(progress, { running: true, percent: 0, eta: null });
  changed();
  try {
    for (;;) {
      if (st.session?.generating) { toast('info', t('A message is being generated'), t('Vectorization cancelled')); return; }
      await syncSettled();
      const start = Date.now();
      const remaining = await synchronizeChat(size);
      if (remaining === null) return;
      elapsed.push(Date.now() - start);
      initial ??= Math.max(0, remaining + size);
      const pending = Math.max(0, remaining);
      const last = elapsed.slice(-5);
      progress.percent = initial > 0 ? Math.min(100, Math.round(((initial - pending) / initial) * 100)) : 100;
      progress.eta = Math.round((last.reduce((a, b) => a + b, 0) / last.length / size) * pending / 1000);
      changed();
      if (id !== chatId()) throw new Error(t('The chat changed'));
      if (remaining <= 0) break;
    }
    if (skippedHashes.size) toast('warning', t`${skippedHashes.size} messages were skipped because of errors; click "Vectorize All" again to retry`, t('Partly done'));
    else toast('success', t('The whole chat is vectorized'));
  } catch (err) {
    console.error('Vectors: Failed to vectorize all', err);
  } finally {
    Object.assign(progress, { running: false, percent: 0, eta: null });
    changed();
  }
}

let syncTimer: ReturnType<typeof setTimeout> | undefined;
/** ST onChatEvent: a relaxed debounce, then one batch (the module worker). */
function onChatEvent(): void {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { if (!progress.running) void synchronizeChat(batchSize()); }, 1000);
}

// ---- prompt (ST rearrangeChat) ------------------------------------------------------------------------

/** ST getQueryText: the latest `query` messages, newest first. */
async function getQueryText(chat: ChatMessage[], initiator: 'file' | 'chat' | 'world-info'): Promise<string> {
  const s = vectorSettings();
  const hashed = chat
    .map((m, index) => { const text = substitute(String(m.mes ?? '').trim()); return { text, hash: getStringHash(text), index }; })
    .filter(x => x.text)
    .reverse()
    .slice(0, s.query);
  if (initiator === 'chat' && s.enabled_chats && s.summarize && s.summarize_sent) {
    const min = Math.max(0, Number(s.summary_threshold) || 0);
    const toSummarize = min > 0 ? hashed.filter(x => x.text.length >= min) : hashed;
    if (toSummarize.length) await summarize(toSummarize, true);
  }
  return collapseNewlines(hashed.map(x => x.text).join('\n')).trim();
}

/**
 * Queries are repeated for every request of a turn (tool steps, regenerations of the same input):
 * the same query of the same collection reuses the previous answer, so the prompt stays the same.
 */
const queryMemo = new Map<string, Promise<unknown>>();
function memoized<T>(key: string, run: () => Promise<T>): Promise<T> {
  const hit = queryMemo.get(key);
  if (hit) return hit as Promise<T>;
  const p = run().catch(err => { queryMemo.delete(key); throw err; });
  queryMemo.set(key, p);
  if (queryMemo.size > 20) queryMemo.delete(queryMemo.keys().next().value!);
  return p;
}
const settingsKey = () => { const s = vectorSettings(); return JSON.stringify([s.source, requestBody(), s.score_threshold, s.insert, s.max_entries, s.enabled_for_all]); };
function invalidateQueries(): void { queryMemo.clear(); }

function promptText(messages: ChatMessage[]): string {
  const text = messages.map(m => collapseNewlines(`${m.name}: ${m.mes}`).trim()).join('\n\n');
  console.debug('Vectors: relevant past messages found.\n', text);
  return substitute(vectorSettings().template.replace(/\{\{text\}\}/gi, () => text));
}

/** ST vectors_rearrangeChat: the generation interceptor. */
export async function rearrangeChat(chat: ChatMessage[], _contextSize: number, _abort: unknown, type: string): Promise<void> {
  const session = st.session;
  if (!session) return;
  try {
    if (type === 'quiet') return;
    const s = vectorSettings();
    session.setExtensionPrompt(EXTENSION_PROMPT_TAG, '', s.position, s.depth, s.include_wi, s.depth_role);
    session.setExtensionPrompt(EXTENSION_PROMPT_TAG_DB, '', s.file_position_db, s.file_depth_db, s.include_wi, s.file_depth_role_db);
    if (s.enabled_files) await processFiles(chat);
    if (s.enabled_world_info) await activateWorldInfo(chat);
    if (!s.enabled_chats) return;
    const id = chatId();
    if (!id || !Array.isArray(chat)) return;
    if (chat.length < s.protect) return;
    const queryText = await getQueryText(chat, 'chat');
    if (!queryText) return;

    const results = await memoized(`chat|${id}|${settingsKey()}|${queryText}`, () => queryCollection(id, queryText, s.insert));
    const queryHashes = results.hashes.filter(onlyUnique);
    const retain = new Set(chat.slice(-s.protect));
    const found: ChatMessage[] = [];
    const inserted = new Set<number>();
    const hashOf = new Map<ChatMessage, number>();
    for (const m of chat) {
      if (retain.has(m) || !m.mes) continue;
      const hash = messageHash(m);
      if (queryHashes.includes(hash) && !inserted.has(hash)) {
        found.push(m);
        hashOf.set(m, hash);
        inserted.add(hash);
      }
    }
    // the most relevant last, nearest the end of the prompt
    found.sort((a, b) => queryHashes.indexOf(hashOf.get(b)!) - queryHashes.indexOf(hashOf.get(a)!));
    for (const m of found) chat.splice(chat.indexOf(m), 1);
    if (!found.length) return;
    session.setExtensionPrompt(EXTENSION_PROMPT_TAG, promptText(found), s.position, s.depth, s.include_wi, s.depth_role);
  } catch (err) {
    toast('error', t`Generation interceptor error: ${errorText(err)}`);
    console.error('Vectors: Failed to rearrange chat', err);
  }
}

// ---- World Info (ST activateWorldInfo) ------------------------------------------------------------------

type BookEntry = WorldEntry & { world: string };

function worldEntries(): BookEntry[] {
  const books = st.session?.books ?? [];
  const seen = new Set<string>();
  const out: BookEntry[] = [];
  for (const b of books) {
    if (seen.has(b.name)) continue;
    seen.add(b.name);
    for (const e of b.entries) out.push({ ...e, world: b.name });
  }
  return out;
}

async function activateWorldInfo(chat: ChatMessage[]): Promise<void> {
  const s = vectorSettings();
  const entries = worldEntries();
  const grouped = new Map<string, BookEntry[]>();
  for (const e of entries) {
    if (!e.world || e.disable || !e.content) continue;
    if (!e.vectorized && !s.enabled_for_all) continue;
    grouped.set(e.world, [...(grouped.get(e.world) ?? []), e]);
  }
  if (!grouped.size) return;

  const collectionIds: string[] = [];
  for (const [world, list] of grouped) {
    const collectionId = `world_${getStringHash(world)}`;
    const saved = await getSavedHashes(collectionId);
    const savedSet = new Set(saved);
    const hashes = new Set(list.map(e => getStringHash(e.content)));
    const fresh = list.filter(e => !savedSet.has(getStringHash(e.content)));
    const deleted = saved.filter(h => !hashes.has(h));
    if (fresh.length) {
      console.debug(`Vectors: Found ${fresh.length} new WI entries for world ${world}`);
      await insertVectorItems(collectionId, fresh.map(e => ({ hash: getStringHash(e.content), text: e.content, index: e.uid })));
      invalidateQueries();
    }
    if (deleted.length) {
      await deleteVectorItems(collectionId, deleted);
      invalidateQueries();
    }
    collectionIds.push(collectionId);
  }

  const queryText = await getQueryText(chat, 'world-info');
  if (!queryText) return;
  const results = await memoized(`wi|${collectionIds.join(',')}|${settingsKey()}|${queryText}`, () => queryMultipleCollections(collectionIds, queryText, s.max_entries, s.score_threshold));
  const activated = new Set(Object.values(results).flatMap(x => x.hashes));
  const hits = entries.filter(e => activated.has(getStringHash(e.content)));
  if (!hits.length) return;
  console.debug(`Vectors: Activated ${hits.length} WI entries`, hits);
  await eventSource.emit(event_types.WORLDINFO_FORCE_ACTIVATE, hits);
}

// ---- files and the Data Bank (ST processFiles, ingestDataBankAttachments, vectorizeFile) ----------------

interface FileAttachment { url: string; name: string; size: number; text?: string; created?: number }

/** ST getFileCollectionId */
export const getFileCollectionId = (fileUrl: string) => `file_${getStringHash(fileUrl)}`;

/** ST processFiles: Data Bank chunks into the prompt, large message attachments replaced by their relevant chunks. */
async function processFiles(chat: ChatMessage[]): Promise<void> {
  try {
    const s = vectorSettings();
    if (!s.enabled_files) return;
    const dataBankCollectionIds = await ingestDataBankAttachments();
    if (dataBankCollectionIds.length) {
      const queryText = await getQueryText(chat, 'file');
      await injectDataBankChunks(queryText, dataBankCollectionIds);
    }
    for (let i = 0; i < chat.length; i++) {
      const message = chat[i];
      const files = (Array.isArray(message?.extra?.files) ? message.extra.files : []) as FileAttachment[];
      if (!files.length) continue;
      // the files' text goes before the message when the prompt is built (ST appendFileContent)
      const texts = await Promise.all(files.map(async f => (typeof f.text === 'string' ? f.text : f.url ? String(await getFileAttachment(f.url) ?? '') : '')));
      const allFileText = texts.filter(Boolean).join('\n\n').trim();
      // Convert kilobytes to string length
      if (allFileText.length < s.size_threshold * 1024) continue;

      const queryText = await getQueryText(chat, 'file');
      const retrieved: FileAttachment[] = [];
      for (const [k, file] of files.entries()) {
        const collectionId = getFileCollectionId(file.url);
        const hashesInCollection = await getSavedHashes(collectionId);
        let fileChunks = '';
        if (hashesInCollection.length || (texts[k] && await vectorizeFile(texts[k], file.name, collectionId, s.chunk_size, s.overlap_percent))) {
          fileChunks = await retrieveFileChunks(queryText, collectionId);
        }
        retrieved.push({ ...file, text: fileChunks });
      }
      // this prompt's copy of the message carries the chunks in place of the files' text
      chat[i] = { ...message, extra: { ...message.extra, files: retrieved } };
    }
  } catch (error) {
    console.error('Vectors: Failed to retrieve files', error);
  }
}

/** ST ingestDataBankAttachments: embed the enabled Data Bank files not embedded yet; returns their collection ids. */
export async function ingestDataBankAttachments(source?: string): Promise<string[]> {
  const s = vectorSettings();
  // Exclude disabled files
  const dataBank: FileAttachment[] = source ? getDataBankAttachmentsForSource(source, false) : getDataBankAttachments(false);
  const dataBankCollectionIds: string[] = [];
  for (const file of dataBank) {
    const collectionId = getFileCollectionId(file.url);
    const hashesInCollection = await getSavedHashes(collectionId);
    dataBankCollectionIds.push(collectionId);
    if (hashesInCollection.length) continue;
    const fileText = String(await getFileAttachment(file.url) ?? '');
    console.log(`Vectors: Retrieved file ${file.name} from Data Bank`);
    // Use chunk size from settings if file is larger than threshold
    const chunkSize = file.size > s.size_threshold_db * 1024 ? s.chunk_size_db : -1;
    await vectorizeFile(fileText, file.name, collectionId, chunkSize, s.overlap_percent_db);
  }
  return dataBankCollectionIds;
}

function collectionsText(queryResults: Record<string, QueryResult>): string {
  let textResult = '';
  for (const collectionId in queryResults) {
    const metadata = queryResults[collectionId].metadata?.filter(x => x.text)?.sort((a, b) => a.index - b.index)?.map(x => x.text)?.filter(onlyUnique) || [];
    textResult += metadata.join('\n') + '\n\n';
  }
  return textResult;
}

/** ST injectDataBankChunks */
async function injectDataBankChunks(queryText: string, collectionIds: string[]): Promise<void> {
  try {
    const s = vectorSettings();
    const queryResults = await memoized(`db|${collectionIds.join(',')}|${settingsKey()}|${s.chunk_count_db}|${queryText}`, () => queryMultipleCollections(collectionIds, queryText, s.chunk_count_db, s.score_threshold));
    console.debug(`Vectors: Retrieved ${collectionIds.length} Data Bank collections`, queryResults);
    const textResult = collectionsText(queryResults);
    if (!textResult) {
      console.debug('Vectors: No Data Bank chunks found');
      return;
    }
    const insertedText = substitute(s.file_template_db.replace(/\{\{text\}\}/gi, () => textResult));
    st.session?.setExtensionPrompt(EXTENSION_PROMPT_TAG_DB, insertedText, s.file_position_db, s.file_depth_db, s.include_wi, s.file_depth_role_db);
  } catch (error) {
    console.error('Vectors: Failed to insert Data Bank chunks', error);
  }
}

/** ST retrieveFileChunks */
async function retrieveFileChunks(queryText: string, collectionId: string): Promise<string> {
  const s = vectorSettings();
  const queryResults = await memoized(`file|${collectionId}|${settingsKey()}|${s.chunk_count}|${queryText}`, () => queryCollection(collectionId, queryText, s.chunk_count));
  console.debug(`Vectors: Retrieved ${queryResults.hashes.length} file chunks for collection ${collectionId}`, queryResults);
  return queryResults.metadata.filter(x => x.text).sort((a, b) => a.index - b.index).map(x => x.text).filter(onlyUnique).join('\n');
}

/** ST overlapChunks: each chunk with half the overlap from its neighbours, trimmed to sentence boundaries. */
function overlapChunks(chunk: string, index: number, chunks: string[], overlapSize: number): string {
  const halfOverlap = Math.floor(overlapSize / 2);
  const nextChunk = chunks[index + 1];
  const prevChunk = chunks[index - 1];
  const nextOverlap = (nextChunk ? trimToEndSentence(nextChunk.substring(0, halfOverlap)) : '') || '';
  const prevOverlap = (prevChunk ? trimToStartSentence(prevChunk.substring(prevChunk.length - halfOverlap)) : '') || '';
  return [prevOverlap, chunk, nextOverlap].filter(x => x).join(' ');
}

/** ST vectorizeFile: split a file into chunks (with overlap) and embed them into its collection. */
export async function vectorizeFile(fileText: string, fileName: string, collectionId: string, chunkSize: number, overlapPercent: number): Promise<boolean> {
  const toastr = (window as any).toastr;
  let notice: any = null;
  try {
    const s = vectorSettings();
    const translate = (globalThis as any).translate;
    if (s.translate_files && typeof translate === 'function') {
      console.log(`Vectors: Translating file ${fileName} to English...`);
      fileText = await translate(fileText, 'en');
    }
    const size = batchSize();
    const toastBody = $('<span>').text(t('This may take a while. Please wait...'));
    const escapedName = $('<span>').text(fileName).html();
    notice = toastr?.info(toastBody, t`Ingesting file ${escapedName}`, { closeButton: false, escapeHtml: false, timeOut: 0, extendedTimeOut: 0 });
    const overlapSize = Math.round(chunkSize * overlapPercent / 100);
    // Overlap should not be included in chunk size. It will be later compensated by overlapChunks
    chunkSize = overlapSize > 0 ? chunkSize - overlapSize : chunkSize;
    const applyOverlap = (x: string, y: number, z: string[]) => (overlapSize > 0 ? overlapChunks(x, y, z, overlapSize) : x);
    const chunks = s.only_custom_boundary && s.force_chunk_delimiter
      ? fileText.split(s.force_chunk_delimiter).map(applyOverlap)
      : splitRecursive(fileText, chunkSize, chunkDelimiters()).map(applyOverlap);
    console.debug(`Vectors: Split file ${fileName} into ${chunks.length} chunks with ${overlapPercent}% overlap`, chunks);
    const items = chunks.map((chunk, index) => ({ hash: getStringHash(chunk), text: chunk, index }));
    for (let i = 0; i < items.length; i += size) {
      toastBody.text(t`${i}/${items.length} (${Math.round((i / items.length) * 100)}%) chunks processed`);
      await insertVectorItems(collectionId, items.slice(i, i + size));
    }
    invalidateQueries();
    if (notice) toastr.clear(notice);
    console.log(`Vectors: Inserted ${chunks.length} vector items for file ${fileName} into ${collectionId}`);
    return true;
  } catch (error) {
    if (notice) toastr.clear(notice);
    toastr?.error(errorText(error), t('Failed to vectorize file'), { preventDuplicates: true });
    console.error('Vectors: Failed to vectorize file', error);
    return false;
  }
}

/** ST purgeFileVectorIndex */
export async function purgeFileVectorIndex(fileUrl: string): Promise<void> {
  try {
    if (!vectorSettings().enabled_files) return;
    console.log(`Vectors: Purging file vector index for ${fileUrl}`);
    const collectionId = getFileCollectionId(fileUrl);
    await purgeVectorIndex(collectionId);
    invalidateQueries();
    console.log(`Vectors: Purged vector index for collection ${collectionId}`);
  } catch (error) {
    console.error('Vectors: Failed to purge file', error);
  }
}

/** The Data Bank's files and the open chat's attached files. */
function allFiles(): { dataBank: FileAttachment[]; chatAttachments: FileAttachment[] } {
  const dataBank: FileAttachment[] = getDataBankAttachments();
  const chatAttachments: FileAttachment[] = (st.session?.messages ?? []).filter(x => Array.isArray(x.extra?.files)).flatMap(x => x.extra!.files as FileAttachment[]);
  return { dataBank, chatAttachments };
}

/** ST onVectorizeAllFilesClick */
export async function vectorizeAllFiles(): Promise<void> {
  try {
    const s = vectorSettings();
    const { dataBank, chatAttachments } = allFiles();
    const chunkSizeOf = (file: FileAttachment) => {
      if (chatAttachments.includes(file)) return file.size > s.size_threshold * 1024 ? s.chunk_size : -1;
      if (dataBank.includes(file)) return file.size > s.size_threshold_db * 1024 ? s.chunk_size_db : -1;
      return -1;
    };
    const overlapOf = (file: FileAttachment) => (chatAttachments.includes(file) ? s.overlap_percent : dataBank.includes(file) ? s.overlap_percent_db : 0);
    let allSuccess = true;
    for (const file of [...dataBank, ...chatAttachments]) {
      const text = String(await getFileAttachment(file.url) ?? '');
      const collectionId = getFileCollectionId(file.url);
      const hashes = await getSavedHashes(collectionId);
      if (hashes.length) {
        console.log(`Vectors: File ${file.name} is already vectorized`);
        continue;
      }
      if (!await vectorizeFile(text, file.name, collectionId, chunkSizeOf(file), overlapOf(file))) allSuccess = false;
    }
    if (allSuccess) toast('success', t('All files vectorized'), t('Vectorization successful'));
    else toast('warning', t('Some files failed to vectorize. Check browser console for more details.'));
  } catch (error) {
    console.error('Vectors: Failed to vectorize all files', error);
    toast('error', t('Failed to vectorize all files'), t('Vectorization failed'));
  }
}

/** ST onPurgeFilesClick */
export async function purgeAllFiles(): Promise<void> {
  try {
    const { dataBank, chatAttachments } = allFiles();
    for (const file of [...dataBank, ...chatAttachments]) await purgeFileVectorIndex(file.url);
    toast('success', t('All files purged'), t('Purge successful'));
  } catch (error) {
    console.error('Vectors: Failed to purge all files', error);
    toast('error', t('Failed to purge all files'), t('Purge failed'));
  }
}

// ---- stats & purge -----------------------------------------------------------------------------------

export async function purgeChat(): Promise<void> {
  const id = chatId();
  if (!id) { toast('info', t('No chat is open'), t('Purge cancelled')); return; }
  try {
    await syncSettled();
    await purgeVectorIndex(id);
    invalidateQueries();
    toast('success', t('Purged the current chat\'s vector index'), t('Purged'));
  } catch (err) {
    toast('error', errorText(err), t('Purge failed'));
  }
}

export async function purgeEverything(): Promise<void> {
  try {
    await purgeAllVectorIndexes();
    invalidateQueries();
    toast('success', t('Purged all vector indexes'), t('Purged'));
  } catch (err) {
    toast('error', errorText(err), t('Purge failed'));
  }
}

/** ST onViewStatsClick: counts, and a green dot on the messages that are in the collection. */
export async function viewStats(): Promise<void> {
  const id = chatId();
  if (!id || !st.session) { toast('info', t('No chat is open')); return; }
  try {
    const hashes = await getSavedHashes(id);
    const set = new Set(hashes);
    toast('info', t`Total entries: ${hashes.length}  Unique hashes: ${set.size}  Vectorized messages are marked with a green dot.`, t`Stats for chat ${id}`);
    document.querySelectorAll('#chat .mes.vectorized').forEach(el => el.classList.remove('vectorized'));
    st.session.messages.forEach((m, i) => {
      if (set.has(messageHash(m))) document.querySelector(`#chat .mes[mesid="${i}"]`)?.classList.add('vectorized');
    });
  } catch (err) {
    toast('error', errorText(err));
  }
}

// ---- slash commands (ST's) ---------------------------------------------------------------------------

function installSlashCommands(): void {
  const numberSetting = (name: string, key: 'score_threshold' | 'query' | 'max_entries', valid: (n: number) => boolean, warning: string) =>
    registerSlashCommand(name, (_args, value) => {
      const raw = String(value ?? '').trim();
      if (!raw) return String(vectorSettings()[key]);
      const n = Number(raw);
      if (!Number.isFinite(n) || !valid(n)) { toast('warning', warning); return ''; }
      saveVectorSettings({ [key]: n });
      return String(vectorSettings()[key]);
    });
  numberSetting('vector-threshold', 'score_threshold', n => n >= 0 && n <= 1, t('The score threshold must be a number from 0 to 1'));
  numberSetting('vector-query', 'query', n => n > 0, t('Query messages must be greater than 0'));
  numberSetting('vector-max-entries', 'max_entries', n => n > 0, t('Max entries must be greater than 0'));
  const boolSetting = (name: string, key: 'enabled_chats' | 'enabled_world_info' | 'enabled_files') =>
    registerSlashCommand(name, (_args, value) => {
      const raw = String(value ?? '').trim();
      if (raw) saveVectorSettings({ [key]: /^(true|on|yes|1)$/i.test(raw) });
      return String(vectorSettings()[key]);
    });
  boolSetting('vector-chats-state', 'enabled_chats');
  boolSetting('vector-worldinfo-state', 'enabled_world_info');
  boolSetting('vector-files-state', 'enabled_files');

  registerSlashCommand('db-ingest', async () => {
    await ingestDataBankAttachments();
    return '';
  }, ['databank-ingest', 'data-bank-ingest']);
  registerSlashCommand('db-purge', async () => {
    for (const file of getDataBankAttachments() as FileAttachment[]) await purgeFileVectorIndex(file.url);
    return '';
  }, ['databank-purge', 'data-bank-purge']);
  registerSlashCommand('db-search', async (args, query) => {
    const s = vectorSettings();
    const clampScore = (v: number) => (Number.isNaN(v) ? null : Math.min(1, Math.max(0, v)));
    const threshold = clampScore(Number(args?.threshold ?? s.score_threshold));
    const validateCount = (v: number) => (Number.isNaN(v) || !Number.isInteger(v) || v < 1 ? null : v);
    const count = validateCount(Number(args?.count)) ?? s.chunk_count_db;
    const source = String(args?.source ?? '');
    const attachments: FileAttachment[] = source ? getDataBankAttachmentsForSource(source, false) : getDataBankAttachments(false);
    const collectionIds = await ingestDataBankAttachments(String(source));
    const queryResults = await queryMultipleCollections(collectionIds, String(query), count, threshold as number);
    const urls = Object.keys(queryResults)
      .map(x => attachments.find(y => getFileCollectionId(y.url) === x))
      .filter((x): x is FileAttachment => !!x)
      .map(x => x.url);
    if (args.return === 'chunks') return collectionsText(queryResults);
    return slashCommandReturnHelper.doReturn(args.return ?? 'object', urls, { objectToStringFunc: (list: string[]) => list.join('\n') });
  }, ['databank-search', 'data-bank-search']);
}

// ---- install ---------------------------------------------------------------------------------------------

let installed = false;

export function installVectors(): void {
  if (installed) return;
  installed = true;
  vectorSettings();
  // ST's interceptor global, for extensions that call it directly
  (globalThis as any).vectors_rearrangeChat = rearrangeChat;
  for (const e of [event_types.MESSAGE_DELETED, event_types.MESSAGE_EDITED, event_types.MESSAGE_SENT, event_types.MESSAGE_RECEIVED, event_types.MESSAGE_SWIPED]) eventSource.on(e, onChatEvent);
  eventSource.on(event_types.CHAT_CHANGED, () => { invalidateQueries(); onChatEvent(); });
  eventSource.on(event_types.CHAT_DELETED, (name: string) => { if (vectorSettings().enabled_chats && name) void purgeVectorIndex(String(name)).catch(() => {}); });
  eventSource.on(event_types.GROUP_CHAT_DELETED, (name: string) => { if (vectorSettings().enabled_chats && name) void purgeVectorIndex(String(name)).catch(() => {}); });
  eventSource.on(event_types.FILE_ATTACHMENT_DELETED, (url: string) => purgeFileVectorIndex(String(url)));
  installSlashCommands();
}
