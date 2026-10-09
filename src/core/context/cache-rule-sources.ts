/** Human review dates describe the bundled rules, never an automatic document fetch. */
import raw from './cache-rules.json';
import type { SourceRow } from './cache-rule-table';

export const CACHE_SOURCE_REVIEW_DAYS: number = raw.reviewDays;
export type CacheSourceId = keyof typeof raw.sources;
export const CACHE_RULE_SOURCES = raw.sources as Readonly<Record<CacheSourceId, Readonly<SourceRow>>>;
export function cacheRuleReview(sourceIds: readonly string[], now = Date.now()) {
  const dates = sourceIds.flatMap(id => CACHE_RULE_SOURCES[id as CacheSourceId]?.verifiedAt ?? []).sort();
  const verifiedAt = dates[0] ?? null;
  return { verifiedAt, stale: !verifiedAt || now - Date.parse(`${verifiedAt}T00:00:00Z`) > CACHE_SOURCE_REVIEW_DAYS * 86400000 };
}
export interface CacheSourceCheck {
  checkedAt?: string;
  fingerprint?: string;
  /** Sticky until a human reviews it; subsequent identical fetches do not clear the alert. */
  changedAt?: string;
  error?: string;
}
export interface CacheSourceStatus { auto: boolean; sources: Partial<Record<CacheSourceId, CacheSourceCheck>> }
