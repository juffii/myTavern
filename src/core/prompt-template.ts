/** Prompt Template 1.17 settings and compiled-function cache. Results are never cached. */
export const DEFAULT_TEMPLATE_FEATURES = {
  enabled: true, generate_enabled: true, generate_loader_enabled: true,
  render_enabled: true, render_loader_enabled: true, with_context_disabled: false,
  debug_enabled: false, autosave_enabled: false, preload_worldinfo_enabled: true,
  code_blocks_enabled: false, raw_message_evaluation_enabled: true,
  filter_message_enabled: true, cache_enabled: 0, cache_size: 64,
  cache_hasher: 'h32ToString', inject_loader_enabled: false, invert_enabled: true,
  depth_limit: -1, compile_workers: false, sandbox: false, code_editor: false,
  preload_only: true,
};

export type TemplateFeatures = typeof DEFAULT_TEMPLATE_FEATURES;

/** Preserve the object held by scripts and the settings panel, including unknown extension fields. */
export function templateFeatures(ext: Record<string, any>): TemplateFeatures {
  if (!ext.EjsTemplate || typeof ext.EjsTemplate !== 'object' || Array.isArray(ext.EjsTemplate)) ext.EjsTemplate = {};
  for (const [key, value] of Object.entries(DEFAULT_TEMPLATE_FEATURES)) ext.EjsTemplate[key] ??= value;
  return ext.EjsTemplate;
}

export class TemplateCompileCache<T> {
  private entries = new Map<string, T>();
  private identities = new WeakMap<object, number>();
  private nextIdentity = 0;

  private key(content: string, options: Record<string, unknown>): string {
    // EJS compilation depends on options and destructured local names. Exact source avoids hash collisions.
    return JSON.stringify([content, Object.entries(options).sort(([a], [b]) => a.localeCompare(b))], (_k, value) => {
      if (typeof value !== 'function') return value;
      if (!this.identities.has(value)) this.identities.set(value, ++this.nextIdentity);
      return { functionIdentity: this.identities.get(value) };
    });
  }

  getOrCompile(content: string, options: Record<string, unknown>, enabled: boolean, size: number, compile: () => T): T {
    if (!enabled) return compile();
    const limit = Math.max(0, Math.floor(Number.isFinite(size) ? size : 64));
    while (limit > 0 && this.entries.size > limit) this.entries.delete(this.entries.keys().next().value!);
    const key = this.key(content, options);
    if (this.entries.has(key)) {
      const value = this.entries.get(key)!;
      this.entries.delete(key);
      this.entries.set(key, value);
      return value;
    }
    const value = compile(); // Failed compilation must not poison the cache.
    this.entries.set(key, value);
    while (limit > 0 && this.entries.size > limit) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }

  clear(): void { this.entries.clear(); }
}
