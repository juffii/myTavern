import { api } from '../../api';
import type { PricingFile } from '@core/context/pricing';
import { changed } from './core';

/** The server's pricing file, shared by the usage views. */
export const pricingStore = {
  data: null as PricingFile | null,
  path: '',
  error: '',
  loading: null as Promise<PricingFile | null> | null,
  load(force = false): Promise<PricingFile | null> {
    if (this.data && !force) return Promise.resolve(this.data);
    return (this.loading ??= api.pricing().then(r => { this.data = r.pricing; this.path = r.path; this.error = ''; return r.pricing; }, err => { this.error = (err as Error).message; return this.data; })
      .finally(() => { this.loading = null; changed(); }));
  },
  async save(next: PricingFile): Promise<PricingFile> {
    const r = await api.savePricing(next);
    this.adopt(r);
    return r.pricing;
  },
  adopt(r: { pricing: PricingFile; path: string }): void {
    this.data = r.pricing;
    this.path = r.path;
    changed();
  },
};
