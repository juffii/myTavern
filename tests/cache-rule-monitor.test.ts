import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CacheRuleMonitor, cacheDocumentFingerprint } from '../src/server/cache-rule-monitor';
import { CACHE_RULE_SOURCES, cacheRuleReview } from '../src/core/context/cache-rule-sources';

const directories: string[] = [];
const fixture = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-cache-rules-')); directories.push(dir); return dir; };
const document = (text = 'Caching preserves stable prompt prefixes and reports cached tokens. '.repeat(5)) => `<html><nav>Navigation</nav><main><h1>Prompt caching</h1><p>${text}</p></main><script>const build = 1;</script></html>`;
afterEach(() => { for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe('cache documentation checks', () => {
  it('ignores markup and build scripts, catches semantic edits, and rejects verification pages', () => {
    expect(cacheDocumentFingerprint(document())).toBe(cacheDocumentFingerprint(document().replace('const build = 1;', 'const build = 999;').replace('<p>', '<p class="new">')));
    expect(cacheDocumentFingerprint(document())).not.toBe(cacheDocumentFingerprint(document('Caching expires after five minutes. '.repeat(5))));
    expect(() => cacheDocumentFingerprint('Verify you are human')).toThrow();
  });
  it('deduplicates concurrent checks, persists baseline and sticky change alerts without advancing rule review dates', async () => {
    const dir = fixture(); let html = document();
    const fetcher = vi.fn(async () => new Response(html, { headers: { 'Content-Type': 'text/html' } })) as unknown as typeof fetch;
    const monitor = new CacheRuleMonitor(dir, fetcher);
    const first = monitor.check(); expect(monitor.check()).toBe(first);
    const baseline = await first;
    expect(fetcher).toHaveBeenCalledTimes(Object.keys(CACHE_RULE_SOURCES).length);
    expect(baseline.sources.openai).toHaveProperty('fingerprint');
    expect(baseline.sources.openai?.changedAt).toBeUndefined();
    const date = CACHE_RULE_SOURCES.openai.verifiedAt;
    html = document('Caching now expires after thirty minutes. '.repeat(5));
    const changed = await monitor.check();
    expect(changed.sources.openai?.changedAt).toBeTruthy();
    expect((await monitor.check()).sources.openai?.changedAt).toBe(changed.sources.openai?.changedAt);
    expect(CACHE_RULE_SOURCES.openai.verifiedAt).toBe(date);
    monitor.setAuto(true);
    const reopened = new CacheRuleMonitor(dir, fetcher);
    expect(reopened.status()).toEqual(monitor.status());
    const copy = reopened.status(); copy.sources.openai!.error = 'local mutation';
    expect(reopened.status().sources.openai?.error).toBeUndefined();
    reopened.acknowledgeReviewed(['openai']);
    expect(reopened.status().sources.openai?.changedAt).toBeUndefined();
    expect(reopened.status().sources.claude?.changedAt).toBeTruthy();
  });
  it('records per-source failures and preserves the last successful comparison', async () => {
    const dir = fixture(); let fail = false;
    const fetcher = (async (url: string | URL | Request) => {
      if (fail && String(url) === CACHE_RULE_SOURCES.openai.url) return new Response('unavailable', { status: 503 });
      return new Response(document());
    }) as typeof fetch;
    const monitor = new CacheRuleMonitor(dir, fetcher);
    const first = await monitor.check(); fail = true;
    const next = await monitor.check();
    expect(next.sources.openai).toMatchObject({ error: 'HTTP 503', fingerprint: first.sources.openai?.fingerprint });
    expect(next.sources.claude?.error).toBeUndefined();
    expect(() => monitor.acknowledgeReviewed(['openai'])).toThrow();
    fail = false; expect((await monitor.check()).sources.openai?.error).toBeUndefined();
  });
  it('marks stale human reviews independently of the time documents were fetched', () => {
    expect(cacheRuleReview(['openai'], Date.parse('2026-10-09T00:00:00Z')).stale).toBe(false);
    expect(cacheRuleReview(['openai'], Date.parse('2026-11-09T00:00:00Z')).stale).toBe(true);
    expect(cacheRuleReview([], Date.parse('2026-10-09T00:00:00Z'))).toEqual({ verifiedAt: null, stale: true });
  });
});
