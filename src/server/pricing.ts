/**
 * The local pricing file (`data/model-pricing.json`) and models.dev sync. The file can be edited by
 * hand and reloaded. models.dev's catalog is cached in memory and in `data/models-dev.json`, so a
 * failed download falls back to the last good copy.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BUILTIN_CATALOG, defaultPricing, flattenCatalog, normalizePricing, syncPricing, upgradeBuiltinPricing, type CatalogModel, type PricingFile, type UsedModel } from '../core/context/pricing';

const CATALOG_URL = 'https://models.dev/api.json';
const CATALOG_TTL = 60 * 60 * 1000;
const SYNC_EVERY = 24 * 60 * 60 * 1000;

export class PricingStore {
  readonly file: string;
  private cacheFile: string;
  data: PricingFile;
  private catalog: { at: number; models: CatalogModel[] } | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'model-pricing.json');
    this.cacheFile = path.join(dir, 'models-dev.json');
    this.data = this.read();
  }

  private read(): PricingFile {
    if (!fs.existsSync(this.file)) {
      const fresh = defaultPricing();
      fs.writeFileSync(this.file, JSON.stringify(fresh, null, 2), 'utf8');
      return fresh;
    }
    try {
      const existing = normalizePricing(JSON.parse(fs.readFileSync(this.file, 'utf8')));
      const upgraded = upgradeBuiltinPricing(existing);
      if (upgraded !== existing) {
        const tmp = `${this.file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(upgraded, null, 2), 'utf8');
        fs.renameSync(tmp, this.file);
      }
      return upgraded;
    } catch (err) {
      throw new Error(`The pricing file is not valid JSON: ${(err as Error).message}`);
    }
  }

  reload(): PricingFile {
    this.data = this.read();
    return this.data;
  }

  async save(next: unknown): Promise<PricingFile> {
    const data = normalizePricing(next);
    const write = this.writing.catch(() => {}).then(async () => {
      const tmp = `${this.file}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
      await fsp.rename(tmp, this.file);
    });
    this.writing = write;
    await write;
    this.data = data;
    return data;
  }

  /** models.dev's priced models, from memory, the network or the cached copy. */
  async catalogModels(force = false): Promise<CatalogModel[]> {
    if (!force && this.catalog && Date.now() - this.catalog.at < CATALOG_TTL) return this.catalog.models;
    try {
      const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`models.dev ${res.status}`);
      const text = await res.text();
      const models = flattenCatalog(JSON.parse(text));
      if (!models.length) throw new Error('models.dev returned an empty catalog');
      this.catalog = { at: Date.now(), models };
      void fsp.writeFile(this.cacheFile, text, 'utf8').catch(() => {});
      return models;
    } catch (err) {
      if (this.catalog) return this.catalog.models;
      try {
        const models = flattenCatalog(JSON.parse(await fsp.readFile(this.cacheFile, 'utf8')));
        if (models.length) {
          this.catalog = { at: Date.now() - CATALOG_TTL + 5 * 60 * 1000, models };
          return models;
        }
      } catch { /* no cached copy */ }
      // The bundled catalog still makes model selection usable on the first offline launch.
      if (!force) return structuredClone(BUILTIN_CATALOG);
      throw new Error(`Could not get models.dev pricing: ${(err as Error).message}`);
    }
  }

  async sync(used: Array<string | UsedModel>): Promise<{ pricing: PricingFile; updated: number; added: number }> {
    try {
      const catalog = await this.catalogModels(true);
      const result = syncPricing(this.data, catalog, used);
      return { pricing: await this.save(result.file), updated: result.updated, added: result.added };
    } catch (err) {
      await this.save({ ...this.data, sync: { ...this.data.sync, lastError: (err as Error).message } }).catch(() => {});
      throw err;
    }
  }

  /** Sync at startup when due and check daily afterwards, while auto sync is on. */
  startAuto(used: () => Promise<Array<string | UsedModel>>): void {
    const run = async () => {
      const { auto, lastSync } = this.data.sync;
      if (!auto || (lastSync && Date.now() - lastSync < SYNC_EVERY)) return;
      try {
        const r = await this.sync(await used());
        console.log(`[pricing] synced models.dev: ${r.updated} updated, ${r.added} added`);
      } catch (err) {
        console.warn('[pricing]', (err as Error).message);
      }
    };
    setTimeout(() => void run(), 5000).unref?.();
    setInterval(() => void run(), 60 * 60 * 1000).unref?.();
  }

  /** Show the folder of the pricing file in the system file manager. */
  openFolder(): void {
    const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [this.dir]] : process.platform === 'darwin' ? ['open', [this.dir]] : ['xdg-open', [this.dir]];
    spawn(cmd, args as string[], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  }
}
