/**
 * Uses the same WASM libraries and tokenizer assets as SillyTavern. ST ships most tokenizer files with
 * its source; myTavern downloads them from the ST release it follows the first time a model needs one.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Tokenizer } from '@agnai/web-tokenizers';
import { SentencePieceProcessor } from '@agnai/sentencepiece-js';
import '../core/tiktoken';
import { encodeText, decodeText, getTokenizerModel, isTiktokenModel, registerTokenizer, SENTENCEPIECE_TOKENIZERS as sentencepiece } from '../core/tokens';
import type { ServerConfig } from './config';
import { stVersion } from './st';

const downloadable = new Set(['qwen2', 'command-r', 'command-a', 'nemo', 'deepseek']);

export class TokenizerService {
  private loading = new Map<string, Promise<void>>();
  private downloads = new Map<string, Promise<string>>();
  constructor(private config: Pick<ServerConfig, 'stDataDir' | 'dataDir'>) {}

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
    if (!downloadable.has(model)) return this.bundled(`${model}.${sentencepiece.has(model) ? 'model' : 'json'}`);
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
      console.warn(`[tokenizer] ${model} unavailable; using the llama3 tokenizer`, error);
      return this.bundled('llama3.json');
    }
  }

  /** A tokenizer file ST ships in src/tokenizers, downloaded once from that ST release. */
  private bundled(name: string): Promise<string> {
    let pending = this.downloads.get(name);
    if (!pending) {
      pending = this.download(name).catch(error => { this.downloads.delete(name); throw error; });
      this.downloads.set(name, pending);
    }
    return pending;
  }

  private async download(name: string): Promise<string> {
    const file = path.join(this.config.dataDir, '_cache', 'tokenizers', name);
    try { await fs.access(file); return file; } catch { /* not downloaded yet */ }
    const url = `https://raw.githubusercontent.com/SillyTavern/SillyTavern/${stVersion}/src/tokenizers/${name}`;
    console.log(`[tokenizer] downloading ${name} from SillyTavern ${stVersion}`);
    let bytes: Buffer;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = Buffer.from(await response.arrayBuffer());
      if (name.endsWith('.json')) JSON.parse(bytes.toString('utf8'));
      else if (!bytes.length) throw new Error('empty file');
    } catch (error) {
      throw new Error(`Could not download tokenizer ${name} (${url}): ${(error as Error).message}`);
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, bytes);
    await fs.rename(`${file}.tmp`, file);
    return file;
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

  /** The file a browser runs the tokenizer from: tokenizer.json (HF) or, with `sentencePiece`, the .model file. */
  async browserFile(model: string, sentencePiece: boolean): Promise<string | null> {
    const selected = getTokenizerModel(model);
    if (isTiktokenModel(selected) || sentencepiece.has(selected) !== sentencePiece) return null;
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
