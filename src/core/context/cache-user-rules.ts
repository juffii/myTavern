/**
 * Cache rules the user adds or overrides (`AppSettings.cacheRules`), used by the request adapters
 * and the cache views alike.
 *
 * - A new rule is tried before every bundled one. It matches by route pattern, by a part of the
 *   endpoint URL (for proxies no service is recognized for), or both, and by a model pattern.
 * - An override replaces the capabilities of one bundled rule where it stands; which routes and
 *   models it applies to stay the bundled rule's.
 */
import { CONNECTION_SERVICES, parseRoute, routeMatches, type Route, type RoutePattern } from '../llm/connection-id';
import type { BreakpointStyle, CacheCapabilities, CacheMode } from './cache-rule-table';

export interface UserCacheRule {
  id: string;
  enabled: boolean;
  /** the bundled rule this one overrides; absent for a new rule */
  overrides?: string;
  /** which models it is for, as the tables show it */
  models: string;
  /** route patterns, `service[@protocol][>upstream]` (new rules) */
  routes: string[];
  /** a part of the endpoint URL (new rules) */
  endpoint: string;
  /** regex over the canonical model id; empty matches any (new rules) */
  match: string;
  mode: CacheMode;
  /** null: unpublished */
  minTokens: number | null;
  /** seconds; null: unknown */
  ttl: number | null;
  refreshOnRead: boolean | null;
  maxBreakpoints: number;
  breakpoints: BreakpointStyle;
  note: string;
}

export interface CompiledUserRule extends UserCacheRule { routePatterns: RoutePattern[]; re: RegExp }
export interface UserCacheRules {
  added: CompiledUserRule[];
  /** by the id of the bundled rule */
  overrides: Map<string, CompiledUserRule>;
  /** why a rule is not used, by its id */
  errors: Record<string, string>;
}

const MODES: readonly CacheMode[] = ['implicit', 'explicit', 'none', 'unknown'];
const STYLES: readonly BreakpointStyle[] = ['tail', 'last-safe', 'first-last'];

export const newUserRuleId = () => `user-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function blankUserRule(): UserCacheRule {
  return { id: newUserRuleId(), enabled: true, models: '', routes: [], endpoint: '', match: '', mode: 'implicit', minTokens: null, ttl: 300, refreshOnRead: true, maxBreakpoints: 0, breakpoints: 'tail', note: '' };
}

const count = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : null);
const text = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Stored rules with every field of the right type (anything else dropped). */
export function normalizeUserCacheRules(raw: unknown): UserCacheRule[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((r: any): UserCacheRule[] => {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || seen.has(r.id)) return [];
    seen.add(r.id);
    return [{
      id: r.id.slice(0, 80),
      enabled: r.enabled !== false,
      ...(typeof r.overrides === 'string' && r.overrides ? { overrides: r.overrides.slice(0, 120) } : {}),
      models: text(r.models, 200),
      routes: Array.isArray(r.routes) ? r.routes.filter((p: unknown): p is string => typeof p === 'string' && !!p.trim()).map((p: string) => p.trim().toLowerCase()).slice(0, 20) : [],
      endpoint: text(r.endpoint, 300).trim(),
      match: text(r.match, 500),
      mode: MODES.includes(r.mode) ? r.mode : 'unknown',
      minTokens: count(r.minTokens, 1_000_000),
      ttl: count(r.ttl, 30 * 86400),
      refreshOnRead: typeof r.refreshOnRead === 'boolean' ? r.refreshOnRead : null,
      maxBreakpoints: count(r.maxBreakpoints, 64) ?? 0,
      breakpoints: STYLES.includes(r.breakpoints) ? r.breakpoints : 'tail',
      note: text(r.note, 1000),
    }];
  });
}

/** Why a rule cannot be used, or null. */
export function userRuleError(rule: UserCacheRule, bundled: ReadonlySet<string>): string | null {
  if (rule.overrides) {
    if (!bundled.has(rule.overrides)) return `The built-in rule to override, ${rule.overrides}, no longer exists`;
  } else {
    if (!rule.routes.length && !rule.endpoint) return 'Fill in at least one API route or API URL';
    for (const p of rule.routes) {
      try {
        if (!CONNECTION_SERVICES[parseRoute(p).service]) return `Unknown API: ${p}`;
      } catch { return `Malformed route: ${p}`; }
    }
    try { new RegExp(rule.match); } catch (error) { return `The model match is not a valid regex: ${(error as Error).message}`; }
  }
  if (rule.mode === 'explicit' && !rule.maxBreakpoints) return 'Explicit breakpoints need at least 1 breakpoint';
  return null;
}

export function compileUserCacheRules(rules: readonly UserCacheRule[], bundled: ReadonlySet<string>): UserCacheRules {
  const out: UserCacheRules = { added: [], overrides: new Map(), errors: {} };
  for (const rule of rules) {
    const error = userRuleError(rule, bundled);
    if (error) { out.errors[rule.id] = error; continue; }
    if (!rule.enabled) continue;
    if (rule.overrides) {
      if (out.overrides.has(rule.overrides)) { out.errors[rule.id] = `Another rule already overrides ${rule.overrides}`; continue; }
      out.overrides.set(rule.overrides, { ...rule, routePatterns: [], re: /(?:)/ });
    } else {
      out.added.push({ ...rule, routePatterns: rule.routes.map(parseRoute), re: new RegExp(rule.match) });
    }
  }
  return out;
}

/** A new rule applies when every part it names matches: a route, the endpoint, the model. */
export function userRuleMatches(rule: CompiledUserRule, route: Route, baseUrl: string | undefined, model: string): boolean {
  if (rule.routePatterns.length && !rule.routePatterns.some(p => routeMatches(p, route))) return false;
  if (rule.endpoint && !(baseUrl ?? '').toLowerCase().includes(rule.endpoint.toLowerCase())) return false;
  return rule.re.test(model);
}

/** The capabilities a rule states (the token step stays the bundled rule's, or 1). */
export function userCapabilities(rule: UserCacheRule): Omit<CacheCapabilities, 'tokenStep'> {
  return {
    mode: rule.mode,
    minTokens: rule.minTokens,
    ttl: rule.ttl,
    ttlKind: rule.ttl === null ? 'unknown' : 'estimate',
    refreshOnRead: rule.refreshOnRead,
    maxBreakpoints: rule.mode === 'explicit' ? rule.maxBreakpoints : 0,
    breakpoints: rule.breakpoints,
  };
}
