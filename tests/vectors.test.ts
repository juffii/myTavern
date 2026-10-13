/**
 * Vector Storage server: the vectra-format index and ST's /api/vector routes, embedding through a
 * custom OpenAI-compatible endpoint (a local stand-in that embeds letter counts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Hono } from 'hono';
import { VectorIndexes, registerVectorRoutes } from '../src/server/vectors';

const letters = 'abcdefghijklmnopqrstuvwxyz';
const embed = (text: string) => [...letters].map(ch => [...text.toLowerCase()].filter(c => c === ch).length + 0.01);

let server: http.Server;
let url = '';
const seen: Array<{ auth?: string; body: any }> = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-vectors-'));

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      seen.push({ auth: req.headers.authorization, body });
      res.setHeader('Content-Type', 'application/json');
      // out of order on purpose: the server sorts by index
      res.end(JSON.stringify({ data: body.input.map((t: string, index: number) => ({ index, embedding: embed(t) })).reverse() }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as any).port}/v1`;
});
afterAll(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function app() {
  const keys: Record<string, string> = {};
  const settings = {
    vectorKey: async (source: string) => (keys[source] ? { key: keys[source], from: 'vectors' } : { key: null, from: null }),
    setVectorKey: (source: string, key: string) => { if (key) keys[source] = key; else delete keys[source]; },
  };
  const a = new Hono();
  registerVectorRoutes(a, settings as any, { dataDir: tmp, stRootDir: '', stDataDir: '' } as any);
  const call = async (route: string, body: unknown) => {
    const res = await a.request(`/api/vector/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  return { call };
}

describe('VectorIndexes', () => {
  it('stores items in vectra format and ranks by cosine similarity', async () => {
    const idx = new VectorIndexes(path.join(tmp, 'unit'));
    const folder = idx.folder('custom', 'chat', 'model/x');
    await idx.insert(folder, [
      { metadata: { hash: 1, text: 'a', index: 0 }, vector: [1, 0] },
      { metadata: { hash: 2, text: 'b', index: 1 }, vector: [0, 1] },
      { metadata: { hash: 3, text: 'ab', index: 2 }, vector: [1, 1] },
    ]);
    const file = JSON.parse(fs.readFileSync(path.join(folder, 'index.json'), 'utf8'));
    expect(file.version).toBe(1);
    expect(file.items[0]).toMatchObject({ metadata: { hash: 1 }, vector: [1, 0], norm: 1 });
    expect((await idx.query(folder, [1, 0.1], 2)).map(r => r.metadata.hash)).toEqual([1, 3]);
    await idx.delete(folder, [1]);
    expect(await idx.hashes(folder)).toEqual([2, 3]);
    // a fresh instance reads the file
    expect(await new VectorIndexes(path.join(tmp, 'unit')).hashes(folder)).toEqual([2, 3]);
  });

  it('keeps a purge: a read under way neither caches nor saves the old index again', async () => {
    const root = path.join(tmp, 'purge');
    const seed = new VectorIndexes(root);
    await seed.insert(seed.folder('custom', 'chat', 'm'), [{ metadata: { hash: 1, text: 'old', index: 0 }, vector: [1, 0] }]);
    // nothing cached yet: the first read goes to the file, and is still on its way when the purge starts
    const idx = new VectorIndexes(root);
    const folder = idx.folder('custom', 'chat', 'm');
    const reading = idx.hashes(folder);
    const purge = idx.remove([path.join(root, 'custom', 'chat')]);
    const inserting = idx.insert(folder, [{ metadata: { hash: 2, text: 'new', index: 1 }, vector: [0, 1] }]);
    await Promise.all([purge, inserting]);
    expect(await reading).toEqual([1]);
    expect(await idx.hashes(folder)).toEqual([2]);
    expect(await new VectorIndexes(root).hashes(folder)).toEqual([2]);
  });
});

describe('/api/vector', () => {
  it('inserts, lists, queries, deletes and purges through a custom endpoint', async () => {
    const { call } = app();
    const base = { source: 'custom', apiUrl: url, model: 'letters' };
    const items = [
      { hash: 11, text: 'apple apple banana', index: 0 },
      { hash: 12, text: 'zebra zoo', index: 1 },
      { hash: 13, text: 'quiet queen', index: 2 },
    ];
    expect((await call('insert', { ...base, collectionId: 'chat1', items })).status).toBe(200);
    expect((await call('list', { ...base, collectionId: 'chat1' })).json).toEqual([11, 12, 13]);
    expect(seen.at(-1)).toMatchObject({ auth: undefined, body: { model: 'letters', input: items.map(i => i.text) } });

    const q = await call('query', { ...base, collectionId: 'chat1', searchText: 'zoo zebra', topK: 2, threshold: 0 });
    expect(q.json.hashes[0]).toBe(12);
    expect(q.json.metadata[0]).toMatchObject({ hash: 12, text: 'zebra zoo', index: 1 });

    // a threshold filters metadata, the hashes stay (ST's behavior)
    const strict = await call('query', { ...base, collectionId: 'chat1', searchText: 'zoo zebra', topK: 3, threshold: 0.99 });
    expect(strict.json.hashes).toHaveLength(3);
    expect(strict.json.metadata.map((m: any) => m.hash)).toEqual([12]);

    await call('insert', { ...base, collectionId: 'world_1', items: [{ hash: 21, text: 'queen castle', index: 5 }] });
    const multi = await call('query-multi', { ...base, collectionIds: ['chat1', 'world_1'], searchText: 'queen', topK: 2, threshold: 0 });
    expect(Object.values(multi.json).flatMap((g: any) => g.hashes).sort()).toEqual([13, 21]);

    await call('delete', { ...base, collectionId: 'chat1', hashes: [11] });
    expect((await call('list', { ...base, collectionId: 'chat1' })).json).toEqual([12, 13]);
    // another model is another index
    expect((await call('list', { ...base, model: 'other', collectionId: 'chat1' })).json).toEqual([]);

    await call('purge', { collectionId: 'chat1' });
    expect((await call('list', { ...base, collectionId: 'chat1' })).json).toEqual([]);
    expect((await call('list', { ...base, collectionId: 'world_1' })).json).toEqual([21]);
    await call('purge-all', {});
    expect((await call('list', { ...base, collectionId: 'world_1' })).json).toEqual([]);
  });

  it('reports missing keys, URLs and unknown sources with ST error causes', async () => {
    const { call } = app();
    expect((await call('insert', { source: 'openai', collectionId: 'c', items: [{ hash: 1, text: 'x', index: 0 }] })).json.cause).toBe('api_key_missing');
    expect((await call('insert', { source: 'custom', model: 'm', collectionId: 'c', items: [{ hash: 1, text: 'x', index: 0 }] })).json.cause).toBe('api_url_missing');
    expect((await call('list', { source: 'webllm', collectionId: 'c' })).json.cause).toBe('unknown_source');
  });
});
