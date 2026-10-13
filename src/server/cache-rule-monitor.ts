import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { decode } from 'html-entities';
import { CACHE_RULE_SOURCES, type CacheSourceCheck, type CacheSourceId, type CacheSourceStatus } from '../core/context/cache-rule-sources';

/** Ignore scripts, styles and markup so build hashes do not masquerade as documentation edits. */
export function cacheDocumentFingerprint(html: string): string {
  const cleaned = html.replace(/<(script|style|nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleaned)?.[1] ?? cleaned;
  const text = decode(main.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (text.length < 100 || !/(?:cach|缓存)/i.test(text) || /(?:just a moment|verify you are human)/i.test(text)) throw new Error('The document is too short or was replaced by a verification page');
  return createHash('sha256').update(text).digest('hex');
}

/** Checks fixed official URLs only. It cannot update semantic rules or their human review dates. */
export class CacheRuleMonitor {
  private data: CacheSourceStatus = { auto: false, sources: {} };
  private pending?: Promise<CacheSourceStatus>;
  private timer?: ReturnType<typeof setInterval>;
  readonly file: string;
  constructor(dataDir: string, private fetcher: typeof fetch = fetch) {
    this.file = path.join(dataDir, 'cache-rule-checks.json');
    try {
      const loaded = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data.auto = loaded.auto === true;
      for (const id of Object.keys(CACHE_RULE_SOURCES) as CacheSourceId[]) {
        const check = loaded.sources?.[id];
        if (check && typeof check === 'object') this.data.sources[id] = check;
      }
    } catch { /* first run or damaged status: all sources are unchecked */ }
  }
  status(): CacheSourceStatus { return structuredClone(this.data); }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2));
    fs.renameSync(temporary, this.file);
  }
  setAuto(enabled: boolean) { this.data.auto = enabled; this.save(); return this.status(); }
  /** Maintenance-only acknowledgement after reviewing/updating the bundled rules and tests. */
  acknowledgeReviewed(ids: CacheSourceId[]) {
    for (const id of ids) {
      const check = this.data.sources[id];
      if (!Object.hasOwn(CACHE_RULE_SOURCES, id) || !check?.fingerprint || check.error) throw new Error(`Source ${id} has no successful check yet, so the review can't be confirmed`);
    }
    for (const id of ids) delete this.data.sources[id]!.changedAt;
    this.save(); return this.status();
  }
  startAuto() {
    if (this.timer) return;
    const tick = () => {
      const last = Object.values(this.data.sources).map(s => Date.parse(s?.checkedAt ?? '') || 0);
      if (this.data.auto && (last.length < Object.keys(CACHE_RULE_SOURCES).length || Math.min(...last) < Date.now() - 86400000)) void this.check().catch(err => console.error('[cache rules]', err));
    };
    tick(); this.timer = setInterval(tick, 3600000); this.timer.unref();
  }
  stopAuto() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  check(): Promise<CacheSourceStatus> {
    if (this.pending) return this.pending;
    this.pending = this.run().finally(() => { this.pending = undefined; });
    return this.pending;
  }
  private async run() {
    const queue = Object.keys(CACHE_RULE_SOURCES) as CacheSourceId[];
    // Three bounded workers, rather than one vendor outage blocking every other source.
    await Promise.all(Array.from({ length: 3 }, async () => {
      let id: CacheSourceId | undefined;
      while ((id = queue.shift())) {
        const previous = this.data.sources[id] ?? {};
        const checkedAt = new Date().toISOString();
        let next: CacheSourceCheck;
        try {
          const response = await this.fetcher(CACHE_RULE_SOURCES[id].url, { signal: AbortSignal.timeout(15000), headers: { Accept: 'text/html, text/plain' } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const reader = response.body?.getReader();
          if (!reader) throw new Error('The document response is empty');
          const decoder = new TextDecoder(); let html = '', bytes = 0;
          try {
            for (;;) {
              const { value, done } = await reader.read(); if (done) break;
              bytes += value.byteLength;
              if (bytes > 4 * 1024 * 1024) throw new Error('The document is over the 4 MB limit');
              html += decoder.decode(value, { stream: true });
            }
            html += decoder.decode();
          } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
          const fingerprint = cacheDocumentFingerprint(html);
          next = { checkedAt, fingerprint, changedAt: previous.changedAt ?? (previous.fingerprint && previous.fingerprint !== fingerprint ? checkedAt : undefined) };
        } catch (error) { next = { ...previous, checkedAt, error: error instanceof Error ? error.message : String(error) }; }
        this.data.sources[id] = next;
      }
    }));
    this.save(); return this.status();
  }
}
