import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { unzipSync } from 'fflate';
import { PathError, contentTypeFor, safeJoin, sanitizeFileName } from './stdata';
import { spriteLabel, spriteStem, type Sprite } from '../core/expressions';

const IMAGE = /\.(png|jpe?g|webp|gif|avif)$/i;
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_PACK = 100 * 1024 * 1024;
const OWNED = '.mytavern-sprites';
const exists = async (file: string) => fs.stat(file).then(() => true, err => { if (err.code === 'ENOENT') return false; throw err; });

/** On first edit copy the ST set. All subsequent mutations stay inside myTavern. */
export class SpriteStore {
  private mutations = new Map<string, Promise<unknown>>();
  constructor(readonly root: string, readonly source?: string) {}

  private async mutate<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const key = name.toLowerCase();
    const previous = this.mutations.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    this.mutations.set(key, next);
    try { return await next; } finally { if (this.mutations.get(key) === next) this.mutations.delete(key); }
  }

  private async owns(dir: string): Promise<boolean> {
    return await exists(path.join(dir, OWNED)) || (await this.files(dir)).length > 0;
  }

  private async folder(base: string, name: string): Promise<string> {
    const parts = name.split('/');
    if (!parts.length || parts.length > 8 || parts.some(p => sanitizeFileName(p) !== p || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) throw new PathError('Invalid expression folder');
    let dir = path.resolve(base);
    for (const part of parts) {
      dir = safeJoin(dir, part);
      const stat = await fs.lstat(dir).catch(err => { if (err.code === 'ENOENT') return null; throw err; });
      if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new PathError('The expression path must be a plain folder');
    }
    return dir;
  }

  private async readDir(name: string): Promise<string> {
    const own = await this.folder(this.root, name);
    if (await this.owns(own) || !this.source) return own;
    return this.folder(this.source, name);
  }

  private async files(dir: string): Promise<string[]> {
    return (await fs.readdir(dir, { withFileTypes: true }).catch(err => { if (err.code === 'ENOENT') return []; throw err; }))
      .filter(f => f.isFile() && IMAGE.test(f.name)).map(f => f.name).sort();
  }

  private async adopt(name: string): Promise<string> {
    const own = await this.folder(this.root, name);
    const adopted = await this.owns(own);
    const source = await this.readDir(name);
    await fs.mkdir(own, { recursive: true });
    if (!adopted && source !== own) for (const file of await this.files(source)) await fs.copyFile(safeJoin(source, file), safeJoin(own, file));
    // Distinguishes a deliberately empty set from a directory created just to hold an outfit.
    await fs.writeFile(path.join(own, OWNED), '', { flag: 'wx' }).catch(err => { if (err.code !== 'EEXIST') throw err; });
    return own;
  }

  async list(name: string): Promise<Sprite[]> {
    const dir = await this.readDir(name);
    return Promise.all((await this.files(dir)).map(async fileName => ({ label: spriteLabel(fileName), fileName,
      path: `/api/sprites/image?name=${encodeURIComponent(name)}&file=${encodeURIComponent(fileName)}&v=${(await fs.stat(safeJoin(dir, fileName))).mtimeMs}` })));
  }

  async image(name: string, file: string): Promise<Buffer> {
    if (!IMAGE.test(file)) throw new PathError('Unsupported image format');
    const full = safeJoin(await this.readDir(name), file);
    if (!(await fs.lstat(full)).isFile()) throw new PathError('Invalid image file');
    return fs.readFile(full);
  }

  async upload(name: string, file: string, bytes: Uint8Array): Promise<void> {
    if (!IMAGE.test(file) || sanitizeFileName(file) !== file || !spriteLabel(file) || bytes.length > MAX_IMAGE) throw new PathError('Invalid image name, format or size (20 MB at most)');
    try { await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata(); } catch { throw new PathError('Could not read the image'); }
    return this.mutate(name, async () => {
      const dir = await this.adopt(name);
      // Write before removing the previous format, so a failed write preserves the old sprite.
      const full = safeJoin(dir, file);
      const stat = await fs.lstat(full).catch(err => { if (err.code === 'ENOENT') return null; throw err; });
      if (stat && !stat.isFile()) throw new PathError('Invalid image file');
      await fs.writeFile(full, bytes);
      for (const old of await this.files(dir)) if (old !== file && spriteStem(old) === spriteStem(file)) await fs.unlink(safeJoin(dir, old));
    });
  }

  async remove(name: string, stem: string): Promise<void> {
    safeJoin(this.root, stem);
    return this.mutate(name, async () => {
      const dir = await this.adopt(name);
      for (const file of await this.files(dir)) if (spriteStem(file) === stem.toLowerCase()) await fs.unlink(safeJoin(dir, file));
    });
  }

  async importZip(name: string, bytes: Uint8Array): Promise<number> {
    let size = 0, count = 0;
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(bytes, { filter: entry => {
        if (!IMAGE.test(entry.name) || /[\\/]/.test(entry.name)) return false;
        size += entry.originalSize; count++;
        if (entry.originalSize > MAX_IMAGE || size > MAX_PACK || count > 300) throw new Error('The sprite pack is too large');
        return true;
      } });
    } catch { throw new PathError('Could not read the ZIP, or it unpacks to over 100 MB / 300 images'); }
    if (!Object.keys(files).length) throw new PathError('The ZIP must have PNG, JPEG, WebP, GIF or AVIF images at its root');
    // Validate every entry before changing the set.
    for (const [file, data] of Object.entries(files)) {
      if (sanitizeFileName(file) !== file || !spriteLabel(file)) throw new PathError('The ZIP has invalid file names');
      try { await sharp(data, { limitInputPixels: 40_000_000 }).metadata(); } catch { throw new PathError(`Invalid image: ${file}`); }
    }
    for (const [file, data] of Object.entries(files)) await this.upload(name, file, data);
    return Object.keys(files).length;
  }
}

export function spriteRoutes(store: SpriteStore): Hono {
  const app = new Hono();
  app.use('*', bodyLimit({ maxSize: MAX_PACK, onError: c => c.json({ error: 'The upload is over 100 MB' }, 413) }));
  app.get('/get', async c => c.json(await store.list(c.req.query('name') ?? '')));
  app.get('/image', async c => c.body(new Uint8Array(await store.image(c.req.query('name') ?? '', c.req.query('file') ?? '')), 200, { 'Content-Type': /\.avif$/i.test(c.req.query('file') ?? '') ? 'image/avif' : contentTypeFor(c.req.query('file') ?? ''), 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }));
  app.post('/delete', async c => { const b = await c.req.json(); await store.remove(String(b.name ?? ''), String(b.spriteName || b.label || '')); return c.json({ ok: true }); });
  for (const endpoint of ['upload', 'upload-zip']) app.post(`/${endpoint}`, async c => {
    const b = await c.req.parseBody();
    const file = b.avatar ?? b.file;
    if (!file || typeof file === 'string' || Array.isArray(file)) throw new PathError('Choose an image or ZIP file');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const name = String(b.name ?? '');
    if (endpoint === 'upload-zip') return c.json({ ok: true, count: await store.importZip(name, bytes) });
    const stem = String(b.spriteName || b.label || spriteStem(file.name));
    await store.upload(name, stem + path.extname(file.name).toLowerCase(), bytes);
    return c.json({ ok: true });
  });
  return app;
}
