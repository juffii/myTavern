/** Uses the same WASM libraries and tokenizer assets as the installed SillyTavern. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Tokenizer } from '@agnai/web-tokenizers';
import { SentencePieceProcessor } from '@agnai/sentencepiece-js';
import { encodeText, decodeText, getTokenizerModel, isTiktokenModel, registerTokenizer } from '../core/tokens';
import type { ServerConfig } from './config';

const sentencepiece = new Set(['llama', 'nerdstash', 'nerdstash_v2', 'mistral', 'yi', 'gemma', 'jamba']);
const downloadable = new Set(['qwen2', 'command-r', 'command-a', 'nemo', 'deepseek']);

export class TokenizerService {
  private loading = new Map<string, Promise<void>>();
  constructor(private config: Pick<ServerConfig, 'stRootDir' | 'stDataDir' | 'dataDir'>) {}

  async load(model: string): Promise<void> {
    const selected = getTokenizerModel(model);
    if (isTiktokenModel(selected)) return;
    let pending = this.loading.get(selected);
    if (!pending) {
      pending = this.initialize(selected).catch(error => { this.loading.delete(selected); throw error; });
      this.loading.set(selected, pending);
    }
    return pending;
  }

  private async modelPath(model: string): Promise<string> {
    if (!downloadable.has(model)) {
      if (!this.config.stRootDir) throw new Error(`Tokenizer ${model} requires a SillyTavern installation (stRootDir)`);
      return path.join(this.config.stRootDir, 'src', 'tokenizers', `${model}.${sentencepiece.has(model) ? 'model' : 'json'}`);
    }
    // Read existing ST caches, but write downloaded assets only to myTavern's own data.
    const caches = [path.join(this.config.dataDir, '_cache'), ...(this.config.stDataDir ? [path.resolve(this.config.stDataDir, '..', '_cache')] : [])];
    for (const cache of caches) {
      const file = path.join(cache, `${model}.json`);
      try { await fs.access(file); return file; } catch { /* try compressed cache */ }
      try {
        const bytes = gunzipSync(await fs.readFile(`${file}.gz`));
        const ownFile = path.join(caches[0], `${model}.json`);
        await fs.mkdir(caches[0], { recursive: true });
        await fs.writeFile(ownFile, bytes);
        return ownFile;
      } catch { /* try next cache */ }
    }
    try {
      const response = await fetch(`https://raw.githubusercontent.com/SillyTavern/SillyTavern-Tokenizers/main/${model}.json.gz`, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = gunzipSync(Buffer.from(await response.arrayBuffer()));
      JSON.parse(bytes.toString('utf8'));
      await fs.mkdir(caches[0], { recursive: true });
      const file = path.join(caches[0], `${model}.json`);
      await fs.writeFile(file, bytes);
      return file;
    } catch (error) {
      // ST's downloadable tokenizers fall back to the bundled Llama 3 tokenizer.
      if (!this.config.stRootDir) throw error;
      console.warn(`[tokenizer] ${model} unavailable; using SillyTavern's llama3 tokenizer`, error);
      return path.join(this.config.stRootDir, 'src', 'tokenizers', 'llama3.json');
    }
  }

  private async initialize(model: string): Promise<void> {
    const file = await this.modelPath(model);
    if (sentencepiece.has(model)) {
      const instance = new SentencePieceProcessor();
      await instance.load(file);
      registerTokenizer(model, text => instance.encodeIds(text), ids => instance.decodeIds(ids));
    } else {
      const bytes = await fs.readFile(file);
      const instance = await Tokenizer.fromJSON(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      registerTokenizer(model, text => Array.from(instance.encode(text)), ids => instance.decode(Int32Array.from(ids)));
    }
  }

  /** The tokenizer.json a browser can run itself (HF tokenizers; SentencePiece models stay here). */
  async jsonPath(model: string): Promise<string | null> {
    const selected = getTokenizerModel(model);
    if (isTiktokenModel(selected) || sentencepiece.has(selected)) return null;
    return this.modelPath(selected);
  }

  async encode(text: string, model: string): Promise<number[]> {
    await this.load(model);
    return encodeText(text, model);
  }
  async decode(ids: number[], model: string): Promise<string> {
    await this.load(model);
    return decodeText(ids, model);
  }
}
