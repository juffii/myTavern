import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { zipSync } from 'fflate';
import { Hono } from 'hono';
import { SpriteStore, spriteRoutes } from '../src/server/sprites';
import { PathError } from '../src/server/stdata';
import { chooseSprite, parseExpression, spriteLabel } from '../src/core/expressions';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('mytavern-sprites-')) throw new Error('Unsafe fixture cleanup');
    await fs.rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mytavern-sprites-')); roots.push(root);
  const source = path.join(root, 'st');
  await fs.mkdir(path.join(source, 'Alice'), { recursive: true });
  const png = await sharp({ create: { width: 8, height: 12, channels: 4, background: '#f09' } }).png().toBuffer();
  await fs.writeFile(path.join(source, 'Alice', 'joy.png'), png);
  return { root, source, png, store: new SpriteStore(path.join(root, 'own'), source) };
}

describe('expression images', () => {
  it('reads ST images and keeps source unchanged after replace, delete and reload', async () => {
    const { store, root, source, png } = await fixture();
    expect(await store.list('Alice')).toMatchObject([{ label: 'joy', fileName: 'joy.png' }]);
    const webp = await sharp(png).webp().toBuffer();
    await store.upload('Alice', 'joy.webp', webp);
    expect((await store.list('Alice')).map(s => s.fileName)).toEqual(['joy.webp']);
    await store.remove('Alice', 'joy');
    expect(await new SpriteStore(path.join(root, 'own'), source).list('Alice')).toEqual([]);
    expect(await fs.readFile(path.join(source, 'Alice', 'joy.png'))).toEqual(png);
    await store.upload('Alice/casual', 'neutral.png', png);
    expect((await store.list('Alice/casual'))[0].label).toBe('neutral');
  });
  it('imports flat ZIP images with variants; rejects malformed packs before writing', async () => {
    const { store, png } = await fixture();
    expect(await store.importZip('Alice', zipSync({ 'joy-1.png': png, 'sadness.soft.png': png, 'nested/anger.png': png, 'readme.txt': new Uint8Array([1]) }))).toBe(2);
    expect((await store.list('Alice')).map(s => s.label)).toEqual(['joy', 'joy', 'sadness']);
    await expect(store.importZip('Alice', zipSync({ 'neutral.png': png, 'anger.png': new Uint8Array([1]) }))).rejects.toThrow('Invalid image');
    expect((await store.list('Alice')).some(s => s.label === 'neutral')).toBe(false);
    await expect(store.importZip('Alice', zipSync({ 'huge.png': new Uint8Array(21 * 1024 * 1024) }))).rejects.toThrow('over 100 MB');
  });
  it('keeps the source base set visible when only a child outfit is edited, including concurrent uploads', async () => {
    const { store, png } = await fixture();
    await store.upload('Alice/casual', 'neutral.png', png);
    expect((await store.list('Alice')).map(s => s.fileName)).toEqual(['joy.png']);
    await Promise.all([store.upload('Alice', 'anger.png', png), store.upload('Alice', 'sadness.png', png)]);
    expect((await store.list('Alice')).map(s => s.fileName)).toEqual(['anger.png', 'joy.png', 'sadness.png']);
  });
  it('rejects traversal, absolute paths, invalid image bytes and redirected directories', async () => {
    const { store, root, png } = await fixture();
    for (const folder of ['../Alice', '/Alice', 'Alice/../Other', 'C:/Windows', 'Alice\\Other', 'CON', 'Alice/']) await expect(store.list(folder)).rejects.toBeInstanceOf(PathError);
    await expect(store.upload('Alice', '../outside.png', png)).rejects.toBeInstanceOf(PathError);
    await expect(store.image('Alice', '../outside.png')).rejects.toBeInstanceOf(PathError);
    await expect(store.upload('Alice', 'anger.png', new Uint8Array([1]))).rejects.toBeInstanceOf(PathError);
    await fs.mkdir(store.root, { recursive: true });
    await fs.symlink(path.join(root, 'st', 'Alice'), path.join(store.root, 'redirect'), 'junction');
    await expect(store.upload('redirect', 'anger.png', png)).rejects.toBeInstanceOf(PathError);
  });
  it('serves the ST-shaped API with the original image bytes and actionable errors', async () => {
    const { store, png } = await fixture();
    const app = new Hono();
    app.onError((err, c) => c.json({ error: err.message }, err instanceof PathError ? 400 : 500));
    app.route('/api/sprites', spriteRoutes(store));
    const data = new FormData(); data.set('name', 'Alice'); data.set('label', 'anger'); data.set('avatar', new File([png], 'upload.png'));
    expect((await app.request('/api/sprites/upload', { method: 'POST', body: data })).status).toBe(200);
    const sprites = await (await app.request('/api/sprites/get?name=Alice')).json();
    const response = await app.request(sprites.find((s: any) => s.label === 'anger').path);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(png));
    expect((await app.request('/api/sprites/get?name=..%2FAlice')).status).toBe(400);
  });
});

describe('expression choice', () => {
  it('parses labels without mistaking substrings or ambiguous replies for classifications', () => {
    expect(spriteLabel('Joy.expressive.webp')).toBe('joy');
    expect(spriteLabel('sadness-2.gif')).toBe('sadness');
    for (const text of ['joy', '"joy"', '{"emotion":"joy"}', '<think>sadness?</think> joy', 'Emotion: joy.']) expect(parseExpression(text, ['joy', 'sadness'])).toBe('joy');
    expect(parseExpression('enjoy', ['joy'])).toBeUndefined();
    expect(parseExpression('joy or sadness', ['joy', 'sadness'])).toBeUndefined();
  });
  it('uses fallbacks and avoids repeating a sprite when rerolling', () => {
    const sprites = ['joy.png', 'joy-2.png'].map(fileName => ({ fileName, path: fileName, label: 'joy' }));
    expect(chooseSprite(sprites, 'sadness', 'joy', false, false)?.fileName).toBe('joy.png');
    expect(chooseSprite(sprites, 'sadness', '#none', true, false)).toBeUndefined();
    expect(chooseSprite(sprites, 'joy', 'joy', true, false, 'joy-2.png')?.fileName).toBe('joy-2.png');
    expect(chooseSprite(sprites, 'joy', 'joy', true, true, 'joy-2.png')?.fileName).toBe('joy.png');
  });
});
