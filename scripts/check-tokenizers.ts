/**
 * Compare myTavern's tokenizers with those of a local SillyTavern installation (its tiktoken and
 * tokenizer files): npx tsx scripts/check-tokenizers.ts <SillyTavern folder>
 */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import { loadConfig } from '../src/server/config';
import { encodeText } from '../src/core/tokens';
import { TokenizerService } from '../src/server/tokenizers';

const config = loadConfig();
const root = process.argv[2];
if (!root) throw new Error('Usage: npx tsx scripts/check-tokenizers.ts <SillyTavern folder>');
const tiktoken = await import(pathToFileURL(path.join(root, 'node_modules', 'tiktoken', 'tiktoken.js')).href);
const samples = ['Hello, world!', '你好，世界！', '🧙‍♀️你好\n\t  ', '<|endoftext|>', 'x'.repeat(10000), 'Old'.repeat(4000), JSON.stringify({ name: 'read', parameters: { text: '你好' } })];
for (const model of ['gpt-3.5-turbo', 'gpt-4o', 'gpt2']) {
  const reference = tiktoken.encoding_for_model(model);
  try {
    for (const sample of samples) assert.deepEqual(encodeText(sample, model), Array.from(reference.encode(sample, [], [])), `${model}: ${sample.slice(0, 40)}`);
    console.log(`${model}: ${samples.length} token ID comparisons passed`);
  } finally { reference.free(); }
}
const service = new TokenizerService(config);
const { Tokenizer } = await import(pathToFileURL(path.join(root, 'node_modules', '@agnai', 'web-tokenizers', 'lib', 'index.js')).href);
for (const model of ['claude', 'llama3', 'deepseek']) {
  const file = model === 'deepseek' ? path.resolve(config.stDataDir, '..', '_cache', `${model}.json`) : path.join(root, 'src', 'tokenizers', `${model}.json`);
  try { await fs.access(file); } catch { continue; }
  const reference = await Tokenizer.fromJSON(await fs.readFile(file));
  try {
    for (const sample of samples) assert.deepEqual(await service.encode(sample, model), Array.from(reference.encode(sample)), model);
    console.log(`${model}: ${samples.length} token ID comparisons passed`);
  } finally { reference.dispose(); }
}
const { SentencePieceProcessor } = await import(pathToFileURL(path.join(root, 'node_modules', '@agnai', 'sentencepiece-js', 'dist', 'index.js')).href);
for (const model of ['llama', 'mistral', 'gemma']) {
  const reference = new SentencePieceProcessor();
  await reference.load(path.join(root, 'src', 'tokenizers', `${model}.model`));
  for (const sample of samples) assert.deepEqual(await service.encode(sample, model), reference.encodeIds(sample), model);
  console.log(`${model}: ${samples.length} token ID comparisons passed`);
}
