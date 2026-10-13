/**
 * Vector Storage, as SillyTavern's /api/vector endpoints (src/endpoints/vectors.js) serve it:
 * collections of embedded texts keyed by a hash, queried by cosine similarity.
 *
 * Each collection is one index per embedding source and model, in myTavern's data folder
 * (`data/vectors/<source>/<collection>/<model>/index.json`), in vectra's file format, so an index
 * copied from ST's `vectors` folder reads the same. Embeddings come from the providers ST supports
 * through a URL and key, plus an OpenAI-compatible custom endpoint, and (with a local SillyTavern
 * install) ST's own transformers.js pipeline. API keys are kept on the server: the extension's own
 * key for a source, else the key a connection profile keeps for the matching completion source.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import YAML from 'yaml';
import type { Hono } from 'hono';
import type { SettingsStore } from './settings';
import type { ServerConfig } from './config';
import { sanitizeFileName } from './stdata';

// ---- sources ---------------------------------------------------------------------------------------

interface OpenAISource { url: string; model: string; completionSource?: string; headers?: Record<string, string> }

/** OpenAI-compatible `/embeddings` sources (ST openai-vectors.js), with the completion source whose key they may borrow. */
const OPENAI_SOURCES: Record<string, OpenAISource> = {
  openai: { url: 'https://api.openai.com/v1', model: 'text-embedding-3-small', completionSource: 'openai' },
  togetherai: { url: 'https://api.together.xyz/v1', model: 'togethercomputer/m2-bert-80M-32k-retrieval', completionSource: 'togetherai' },
  mistral: { url: 'https://api.mistral.ai/v1', model: 'mistral-embed', completionSource: 'mistralai' },
  electronhub: { url: 'https://api.electronhub.ai/v1', model: 'text-embedding-3-small', completionSource: 'electronhub' },
  openrouter: { url: 'https://openrouter.ai/api/v1', model: 'openai/text-embedding-3-large', completionSource: 'openrouter', headers: { 'HTTP-Referer': 'https://sillytavern.app', 'X-Title': 'SillyTavern' } },
  chutes: { url: 'https://{{MODEL}}.chutes.ai/v1', model: 'chutes-qwen-qwen3-embedding-8b', completionSource: 'chutes' },
  nanogpt: { url: 'https://nano-gpt.com/api/v1', model: 'text-embedding-3-small', completionSource: 'nanogpt' },
  siliconflow: { url: 'https://api.siliconflow.com/v1', model: 'Qwen/Qwen3-Embedding-0.6B', completionSource: 'siliconflow' },
  custom: { url: '', model: '', completionSource: 'custom' },
};

/** Key-based sources that are not OpenAI-compatible. */
const OTHER_KEYED: Record<string, string | undefined> = { cohere: 'cohere', nomicai: undefined, palm: 'makersuite' };
/** Local servers addressed by URL (ST takes these from its text completion settings). */
const URL_SOURCES = ['ollama', 'llamacpp', 'vllm'];

export const VECTOR_SOURCES = ['transformers', ...Object.keys(OPENAI_SOURCES), ...Object.keys(OTHER_KEYED), ...URL_SOURCES];
const KEYED_SOURCES = [...Object.keys(OPENAI_SOURCES), ...Object.keys(OTHER_KEYED)];

const completionSourceOf = (source: string) => OPENAI_SOURCES[source]?.completionSource ?? OTHER_KEYED[source];

/** What a request says about its source (ST getSourceSettings). */
export interface SourceSettings {
  model: string;
  apiUrl: string;
  keep: boolean;
}

function sourceSettings(source: string, body: any): SourceSettings {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  let model = str(body?.model);
  if (source === 'mistral') model = 'mistral-embed';
  if (source === 'nomicai') model = 'nomic-embed-text-v1.5';
  if (source === 'palm' && !model) model = 'gemini-embedding-001';
  if (!model && OPENAI_SOURCES[source]) model = OPENAI_SOURCES[source].model;
  let apiUrl = str(body?.apiUrl);
  if (source === 'siliconflow' && !apiUrl) apiUrl = body?.siliconflow_endpoint === 'cn' ? 'https://api.siliconflow.cn/v1' : '';
  return { model, apiUrl, keep: !!body?.keep };
}

/** Error the browser shows as is (missing key, URL or model): ST's error causes. */
export class VectorError extends Error {
  constructor(message: string, public reason: string, public status = 400) { super(message); }
}

const trimV1 = (url: string) => url.replace(/\/+$/, '').replace(/\/v1$/, '');

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new VectorError(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 300)}` : ''}`, 'api_error', 502);
  }
  return res.json();
}

const byIndex = (data: any[]) => [...data].sort((a, b) => a.index - b.index).map(x => x.embedding as number[]);

// ---- transformers.js (SillyTavern's local pipeline) ----------------------------------------------------

let pipelinePromise: Promise<{ model: string; run: (text: string) => Promise<number[]> }> | null = null;

function transformersModel(config: ServerConfig): { model: string; autoDownload: boolean } {
  let model = '', autoDownload = true;
  try {
    const file = path.join(config.stRootDir, 'config.yaml');
    const yaml = fs.existsSync(file) ? YAML.parse(fs.readFileSync(file, 'utf8')) : null;
    model = String(yaml?.extensions?.models?.embedding ?? '');
    autoDownload = yaml?.extensions?.models?.autoDownload !== false;
  } catch { /* ST's defaults */ }
  return { model: model || 'Xenova/all-mpnet-base-v2', autoDownload };
}

function transformersPipeline(config: ServerConfig) {
  return (pipelinePromise ??= (async () => {
    if (!config.stRootDir) throw new VectorError('Local Transformers needs a SillyTavern install on this machine (stRootDir in config.json)', 'transformers_missing');
    const dist = path.join(config.stRootDir, 'node_modules', 'sillytavern-transformers');
    const entry = path.join(dist, 'src', 'transformers.js');
    if (!fs.existsSync(entry)) throw new VectorError('The SillyTavern install has no sillytavern-transformers; run npm install in the ST folder first', 'transformers_missing');
    const lib = await import(pathToFileURL(entry).href);
    lib.env.backends.onnx.wasm.numThreads = 1;
    lib.env.backends.onnx.wasm.wasmPaths = path.join(dist, 'dist') + path.sep;
    const { model, autoDownload } = transformersModel(config);
    // reuse a model ST already downloaded
    const stCache = config.stDataDir ? path.resolve(config.stDataDir, '..', '_cache') : '';
    const cacheDir = stCache && fs.existsSync(path.join(stCache, ...model.split('/'))) ? stCache : path.join(config.dataDir, '_cache');
    console.log(`[vectors] loading transformers.js embedding model ${model} (cache ${cacheDir})`);
    const pipe = await lib.pipeline('feature-extraction', model, { cache_dir: cacheDir, quantized: true, local_files_only: !autoDownload });
    return { model, run: async (text: string) => Array.from((await pipe(text, { pooling: 'mean', normalize: true })).data as ArrayLike<number>) };
  })().catch(err => { pipelinePromise = null; throw err; }));
}

// ---- embedding -------------------------------------------------------------------------------------------

export class Embedder {
  constructor(private settings: SettingsStore, private config: ServerConfig) {}

  private async key(source: string): Promise<string> {
    const { key } = await this.settings.vectorKey(source, completionSourceOf(source));
    if (!key) throw new VectorError(`No API key for ${source}: fill it in under Vector Storage, or save the provider's key in API Connections`, 'api_key_missing');
    return key;
  }

  /** Embeddings of `texts`, in order (ST getBatchVector: batches of 10). */
  async embed(source: string, s: SourceSettings, texts: string[], isQuery: boolean, signal?: AbortSignal): Promise<number[][]> {
    if (!VECTOR_SOURCES.includes(source)) throw new VectorError(`Unknown vector source ${source}`, 'unknown_source');
    const out: number[][] = [];
    const size = source === 'transformers' || source === 'ollama' ? 1 : 10;
    for (let i = 0; i < texts.length; i += size) out.push(...await this.batch(source, s, texts.slice(i, i + size), isQuery, signal));
    if (out.length !== texts.length || out.some(v => !Array.isArray(v) || !v.length)) throw new VectorError('The vector API returned the wrong number or format of embeddings', 'api_error', 502);
    return out;
  }

  private async batch(source: string, s: SourceSettings, texts: string[], isQuery: boolean, signal?: AbortSignal): Promise<number[][]> {
    const openai = OPENAI_SOURCES[source];
    if (openai) {
      const base = source === 'custom' || (source === 'siliconflow' && s.apiUrl) ? s.apiUrl : openai.url.replace('{{MODEL}}', s.model);
      if (!base) throw new VectorError('Fill in the custom API URL', 'api_url_missing');
      if (!s.model) throw new VectorError('Fill in the vectorization model', 'api_model_missing');
      const body: Record<string, unknown> = { input: texts, model: s.model };
      if (source === 'chutes') body.model = null;
      // a custom endpoint may run without a key (a local server)
      const key = source === 'custom' ? (await this.settings.vectorKey(source)).key : await this.key(source);
      const data = await postJson(`${base.replace(/\/+$/, '')}/embeddings`, body, { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...openai.headers }, signal);
      if (!Array.isArray(data?.data)) throw new VectorError('The vector API returned no data array', 'api_error', 502);
      return byIndex(data.data);
    }
    switch (source) {
      case 'transformers': {
        const pipe = await transformersPipeline(this.config);
        const out: number[][] = [];
        for (const text of texts) out.push(await pipe.run(text));
        return out;
      }
      case 'cohere': {
        const data = await postJson('https://api.cohere.ai/v2/embed', { texts, model: s.model || 'embed-english-v3.0', embedding_types: ['float'], input_type: isQuery ? 'search_query' : 'search_document', truncate: 'END' }, { Authorization: `Bearer ${await this.key(source)}` }, signal);
        if (!Array.isArray(data?.embeddings?.float)) throw new VectorError('Cohere returned no embeddings array', 'api_error', 502);
        return data.embeddings.float;
      }
      case 'nomicai': {
        const data = await postJson('https://api-atlas.nomic.ai/v1/embedding/text', { texts, model: s.model }, { Authorization: `Bearer ${await this.key(source)}` }, signal);
        if (!Array.isArray(data?.embeddings)) throw new VectorError('Nomic AI returned no embeddings array', 'api_error', 502);
        return data.embeddings;
      }
      case 'palm': {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}:batchEmbedContents`;
        const data = await postJson(url, { requests: texts.map(text => ({ model: `models/${s.model}`, content: { parts: [{ text }] } })) }, { 'x-goog-api-key': await this.key(source) }, signal);
        if (!Array.isArray(data?.embeddings)) throw new VectorError('Google AI Studio returned no embeddings array', 'api_error', 502);
        return data.embeddings.map((e: any) => e.values);
      }
      case 'ollama': {
        if (!s.apiUrl) throw new VectorError('Fill in the Ollama URL', 'api_url_missing');
        if (!s.model) throw new VectorError('Fill in the Ollama vectorization model', 'api_model_missing');
        const url = new URL(s.apiUrl); url.pathname = '/api/embed';
        const data = await postJson(url.href, { input: texts, model: s.model, keep_alive: s.keep ? -1 : undefined, truncate: true }, {}, signal);
        if (!Array.isArray(data?.embeddings)) throw new VectorError('Ollama returned no embeddings array', 'api_error', 502);
        return data.embeddings;
      }
      case 'llamacpp':
      case 'vllm': {
        if (!s.apiUrl) throw new VectorError(`Fill in the ${source === 'vllm' ? 'vLLM' : 'llama.cpp'} URL`, 'api_url_missing');
        if (source === 'vllm' && !s.model) throw new VectorError('Fill in the vLLM vectorization model', 'api_model_missing');
        const data = await postJson(`${trimV1(s.apiUrl)}/v1/embeddings`, source === 'vllm' ? { input: texts, model: s.model } : { input: texts }, {}, signal);
        if (!Array.isArray(data?.data)) throw new VectorError('The API returned no data array', 'api_error', 502);
        return byIndex(data.data);
      }
    }
    throw new VectorError(`Unknown vector source ${source}`, 'unknown_source');
  }

  /** Model the index of a source is kept under (ST getModelScope). */
  async modelScope(source: string, s: SourceSettings): Promise<string> {
    if (source === 'transformers') return transformersModel(this.config).model;
    if (source === 'custom') return s.model ? `${s.model}@${s.apiUrl}` : '';
    return s.model;
  }
}

// ---- index (vectra's LocalIndex format) -------------------------------------------------------------------

export interface VectorMetadata { hash: number; text: string; index: number; [key: string]: unknown }
interface IndexItem { id: string; metadata: VectorMetadata; vector: number[]; norm: number }
interface IndexFile { version: number; metadata_config: Record<string, unknown>; items: IndexItem[] }

const norm = (v: number[]) => Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
function similarity(a: number[], an: number, b: number[], bn: number): number {
  if (!an || !bn || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot / (an * bn);
}

const safe = (part: string) => sanitizeFileName(part) || '_';

export class VectorIndexes {
  private cache = new Map<string, IndexFile>();
  private locks = new Map<string, Promise<unknown>>();
  /** folders being removed: what comes after waits for them */
  private removals = new Map<string, Promise<void>>();

  constructor(public readonly root: string) {}

  folder(source: string, collection: string, model: string): string {
    return path.join(this.root, safe(source), safe(collection), safe(model));
  }

  private async read(folder: string): Promise<IndexFile> {
    const cached = this.cache.get(folder);
    if (cached) return cached;
    let data: IndexFile = { version: 1, metadata_config: {}, items: [] };
    try {
      const parsed = JSON.parse(await fsp.readFile(path.join(folder, 'index.json'), 'utf8'));
      if (Array.isArray(parsed?.items)) data = parsed;
    } catch (err) {
      // a corrupted index is rebuilt, as ST regenerates it
      if (!(err as NodeJS.ErrnoException).code) console.warn(`[vectors] corrupted index ${folder}, starting over`);
    }
    this.cache.set(folder, data);
    return data;
  }

  /** Run `fn` with the index, one change at a time per index; `write` saves it afterwards. */
  private with<T>(folder: string, write: boolean, fn: (data: IndexFile) => T | Promise<T>): Promise<T> {
    const removing = [...this.removals].filter(([dir]) => folder === dir || folder.startsWith(dir + path.sep)).map(([, p]) => p);
    const prev = Promise.all([this.locks.get(folder) ?? Promise.resolve(), ...removing]);
    const next = prev.catch(() => {}).then(async () => {
      const data = await this.read(folder);
      const result = await fn(data);
      if (write) {
        await fsp.mkdir(folder, { recursive: true });
        const file = path.join(folder, 'index.json');
        await fsp.writeFile(`${file}.tmp`, JSON.stringify(data));
        await fsp.rename(`${file}.tmp`, file);
      }
      return result;
    });
    this.locks.set(folder, next);
    return next;
  }

  hashes(folder: string): Promise<number[]> {
    return this.with(folder, false, data => data.items.map(x => Number(x.metadata.hash)));
  }

  items(folder: string): Promise<VectorMetadata[]> {
    return this.with(folder, false, data => data.items.map(x => x.metadata));
  }

  insert(folder: string, items: Array<{ metadata: VectorMetadata; vector: number[] }>): Promise<void> {
    return this.with(folder, true, data => {
      for (const item of items) data.items.push({ id: randomUUID(), metadata: item.metadata, vector: item.vector, norm: norm(item.vector) });
    });
  }

  delete(folder: string, hashes: number[]): Promise<void> {
    const set = new Set(hashes.map(Number));
    return this.with(folder, true, data => { data.items = data.items.filter(x => !set.has(Number(x.metadata.hash))); });
  }

  query(folder: string, vector: number[], topK: number): Promise<Array<{ score: number; metadata: VectorMetadata }>> {
    const vn = norm(vector);
    return this.with(folder, false, data => data.items
      .map(x => ({ score: similarity(vector, vn, x.vector, x.norm), metadata: x.metadata }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK));
  }

  /**
   * Remove folders (a collection of every source, or everything) and forget the indexes cached under
   * them. Reads and writes already under way finish first (one would cache or save the old index
   * again); those that come later wait for the removal.
   */
  async remove(dirs: string[]): Promise<void> {
    for (const dir of dirs) {
      const inside = (key: string) => key === dir || key.startsWith(dir + path.sep);
      const pending = [...this.locks].filter(([key]) => inside(key)).map(([, p]) => p.catch(() => {}));
      const removal = Promise.all(pending).then(async () => {
        for (const key of [...this.cache.keys()]) if (inside(key)) this.cache.delete(key);
        await fsp.rm(dir, { recursive: true, force: true });
      });
      this.removals.set(dir, removal);
      try {
        await removal;
      } finally {
        if (this.removals.get(dir) === removal) this.removals.delete(dir);
      }
    }
  }
}

// ---- routes (ST's /api/vector/*) ---------------------------------------------------------------------------

export function registerVectorRoutes(app: Hono, settings: SettingsStore, config: ServerConfig): void {
  const indexes = new VectorIndexes(path.join(config.dataDir, 'vectors'));
  const embedder = new Embedder(settings, config);

  const context = async (body: any) => {
    const source = String(body?.source || 'transformers');
    if (!VECTOR_SOURCES.includes(source)) throw new VectorError(`myTavern doesn't support the vector source ${source}`, 'unknown_source');
    const s = sourceSettings(source, body);
    const model = await embedder.modelScope(source, s);
    return { source, s, folder: (collection: string) => indexes.folder(source, collection, model) };
  };
  const fail = (c: any, err: unknown) => {
    if (err instanceof VectorError) return c.json({ error: err.message, cause: err.reason }, err.status);
    console.error('[vectors]', err);
    return c.json({ error: (err as Error).message, cause: 'server_error' }, 500);
  };

  app.post('/api/vector/list', async c => {
    try {
      const body = await c.req.json();
      if (!body.collectionId) return c.json({ error: 'collectionId required' }, 400);
      const { folder } = await context(body);
      return c.json(await indexes.hashes(folder(String(body.collectionId))));
    } catch (err) { return fail(c, err); }
  });

  app.post('/api/vector/insert', async c => {
    try {
      const body = await c.req.json();
      if (!Array.isArray(body.items) || !body.collectionId) return c.json({ error: 'items and collectionId required' }, 400);
      const { source, s, folder } = await context(body);
      const items = body.items.map((x: any) => ({ hash: Number(x.hash), text: String(x.text ?? ''), index: Number(x.index ?? 0) }));
      const vectors = await embedder.embed(source, s, items.map((x: VectorMetadata) => x.text), false, c.req.raw.signal);
      await indexes.insert(folder(String(body.collectionId)), items.map((metadata: VectorMetadata, i: number) => ({ metadata, vector: vectors[i] })));
      return c.json({ ok: true });
    } catch (err) { return fail(c, err); }
  });

  app.post('/api/vector/delete', async c => {
    try {
      const body = await c.req.json();
      if (!Array.isArray(body.hashes) || !body.collectionId) return c.json({ error: 'hashes and collectionId required' }, 400);
      const { folder } = await context(body);
      await indexes.delete(folder(String(body.collectionId)), body.hashes);
      return c.json({ ok: true });
    } catch (err) { return fail(c, err); }
  });

  app.post('/api/vector/query', async c => {
    try {
      const body = await c.req.json();
      if (!body.collectionId || !body.searchText) return c.json({ error: 'collectionId and searchText required' }, 400);
      const { source, s, folder } = await context(body);
      const topK = Number(body.topK) || 10, threshold = Number(body.threshold) || 0;
      const [vector] = await embedder.embed(source, s, [String(body.searchText)], true, c.req.raw.signal);
      const result = await indexes.query(folder(String(body.collectionId)), vector, topK);
      return c.json({
        metadata: result.filter(x => x.score >= threshold).map(x => ({ ...x.metadata, score: x.score })),
        hashes: result.map(x => Number(x.metadata.hash)),
      });
    } catch (err) { return fail(c, err); }
  });

  app.post('/api/vector/query-multi', async c => {
    try {
      const body = await c.req.json();
      if (!Array.isArray(body.collectionIds) || !body.searchText) return c.json({ error: 'collectionIds and searchText required' }, 400);
      const { source, s, folder } = await context(body);
      const topK = Number(body.topK) || 10, threshold = Number(body.threshold) || 0;
      const [vector] = await embedder.embed(source, s, [String(body.searchText)], true, c.req.raw.signal);
      const all: Array<{ collectionId: string; score: number; metadata: VectorMetadata }> = [];
      for (const id of body.collectionIds.map(String)) all.push(...(await indexes.query(folder(id), vector, topK)).map(r => ({ collectionId: id, ...r })));
      const grouped: Record<string, { hashes: number[]; metadata: VectorMetadata[] }> = {};
      for (const r of all.sort((a, b) => b.score - a.score).filter(x => x.score >= threshold).slice(0, topK)) {
        const g = grouped[r.collectionId] ??= { hashes: [], metadata: [] };
        g.hashes.push(Number(r.metadata.hash));
        g.metadata.push({ ...r.metadata, score: r.score });
      }
      return c.json(grouped);
    } catch (err) { return fail(c, err); }
  });

  app.post('/api/vector/purge', async c => {
    const body = await c.req.json();
    if (!body.collectionId) return c.json({ error: 'collectionId required' }, 400);
    await indexes.remove(VECTOR_SOURCES.map(source => path.join(indexes.root, safe(source), safe(String(body.collectionId)))));
    return c.json({ ok: true });
  });

  app.post('/api/vector/purge-all', async c => {
    await indexes.remove(VECTOR_SOURCES.map(source => path.join(indexes.root, safe(source))));
    return c.json({ ok: true });
  });

  /** Which sources have a key, and where it comes from (never the key itself). */
  app.get('/api/vector/keys', async c => {
    const out: Record<string, 'vectors' | 'connection' | null> = {};
    for (const source of KEYED_SOURCES) out[source] = (await settings.vectorKey(source, completionSourceOf(source))).from;
    return c.json(out);
  });

  app.post('/api/vector/keys/:source', async c => {
    const source = c.req.param('source');
    if (!KEYED_SOURCES.includes(source)) return c.json({ error: `${source} doesn't need an API key` }, 400);
    const { key } = await c.req.json<{ key?: string }>();
    settings.setVectorKey(source, String(key ?? '').trim());
    return c.json({ ok: true, from: (await settings.vectorKey(source, completionSourceOf(source))).from });
  });

  /** Embedding models an OpenAI-compatible source lists (best effort: not every provider marks them). */
  app.post('/api/vector/models', async c => {
    try {
      const body = await c.req.json();
      const source = String(body?.source ?? '');
      const openai = OPENAI_SOURCES[source];
      if (!openai) return c.json([]);
      const s = sourceSettings(source, body);
      const base = source === 'custom' || (source === 'siliconflow' && s.apiUrl) ? s.apiUrl : openai.url;
      if (!base || base.includes('{{MODEL}}')) return c.json([]);
      const key = (await settings.vectorKey(source, completionSourceOf(source))).key;
      const res = await fetch(`${base.replace(/\/+$/, '')}/models${source === 'siliconflow' ? '?sub_type=embedding' : ''}`, { headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...openai.headers }, signal: c.req.raw.signal });
      if (!res.ok) throw new VectorError(`${res.status} ${res.statusText}`, 'api_error', 502);
      const data = await res.json() as any;
      const ids: string[] = (Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : []).map((m: any) => String(m?.id ?? '')).filter(Boolean);
      const embedding = ids.filter(id => /embed|bge|e5|gte|m3|retriev/i.test(id));
      return c.json(embedding.length ? embedding : ids);
    } catch (err) { return fail(c, err); }
  });
}
