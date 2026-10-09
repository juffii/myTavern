/**
 * The prompt-cache data tables (`cache-rules.json`), typed and checked once at load:
 *
 * - `sources`    official documents; `scope` limits a cloud/aggregator page to the routes it covers
 * - `longCaches` how a request asks for a longer lifetime and what that lifetime is
 * - `services`   cache-only facts of a connection service: its documentation, cache routing field
 * - `templates`  shared capability defaults that rules pull in with `use`
 * - `rules`      ordered, first match wins: which routes and models a capability set applies to
 *
 * Services and routes (`service[@protocol][>upstream]`) are those of the connection identity
 * (core/llm/connection-id.ts); this table only says what caches on them.
 */
import raw from './cache-rules.json';
import { CONNECTION_SERVICES, parseRoute, type RoutePattern } from '../llm/connection-id';

export type CacheMode = 'implicit' | 'explicit' | 'none' | 'unknown';
export type SelectableMode = 'implicit' | 'explicit';
export type LongCache = 'anthropic' | 'openrouter-anthropic' | 'openai' | 'moonshot';
/** tail: the last N marked messages (system first); last-safe: one marker before the newest turn; first-last: first 2 + last 50. */
export type BreakpointStyle = 'tail' | 'last-safe' | 'first-last';
export type CacheParam = 'prompt_cache_retention' | 'prompt_cache_options';

export interface CacheCapabilities {
  mode: CacheMode;
  /** Null means unpublished or dependent on request settings, never a universal 1024 floor. */
  minTokens: number | null;
  tokenStep: number;
  ttl: number | null;
  ttlKind: 'documented' | 'estimate' | 'unknown';
  refreshOnRead: boolean | null;
  maxBreakpoints: number;
  breakpoints: BreakpointStyle;
}
export interface SourceRow { name: string; url: string; verifiedAt: string; scope?: string[] }
export interface LongCacheRow {
  label: string; param: string; value: string; ttl: number; retention: number; estimated: boolean;
  /** Price of a write at this lifetime, times the model's input price; absent: billed like other writes. */
  writeMultiplier?: number;
}
export interface CacheServiceRow {
  /** Documentation of the service's own caching (clouds, aggregators) */
  source?: string;
  /** How requests are steered to warm caches. */
  routing?: 'prompt_cache_key' | 'x-grok-conv-id';
}
interface RuleFields extends Partial<CacheCapabilities> {
  /** Route pattern → long-cache kind; first matching key wins, null for none. */
  long?: Record<string, LongCache | null>;
  /** The body field that carries cache settings, so overrides and exclusions can be honored. */
  param?: CacheParam;
  /** Values of that field's ttl (or of prompt_cache_retention) → countdown seconds. */
  ttlOptions?: Record<string, number>;
  /** Longest the provider may keep the cache, shown separately from the countdown estimate. */
  maxRetention?: number;
  /** Selectable modes besides `mode`, with what changes in them. */
  modes?: Partial<Record<SelectableMode, Partial<CacheCapabilities>>>;
  sources?: string[];
  note?: string;
}
export interface RuleRow extends RuleFields {
  id: string;
  use?: string;
  vendor: string;
  models: string;
  routes: string[];
  /** Regex over the normalized (lowercase, vendor-prefix-free) model id; empty matches any. */
  match: string;
  note: string;
}
export interface CacheTablesFile {
  revision: number;
  verifiedAt: string;
  reviewDays: number;
  sources: Record<string, SourceRow>;
  longCaches: Record<LongCache, LongCacheRow>;
  services: Record<string, CacheServiceRow>;
  templates: Record<string, RuleFields>;
  rules: RuleRow[];
}

const DEFAULTS: CacheCapabilities = { mode: 'implicit', minTokens: null, tokenStep: 1, ttl: null, ttlKind: 'unknown', refreshOnRead: null, maxBreakpoints: 0, breakpoints: 'tail' };
const MODES: readonly CacheMode[] = ['implicit', 'explicit', 'none', 'unknown'];

/** A rule with its template applied, its patterns compiled and its references resolved. */
export interface CompiledRule extends Omit<RuleRow, 'use' | keyof CacheCapabilities>, CacheCapabilities {
  routePatterns: RoutePattern[];
  re: RegExp;
  longPatterns: Array<[RoutePattern, LongCache | null]>;
  supportedModes: SelectableMode[];
  sources: string[];
}
export interface CacheTables {
  file: CacheTablesFile;
  rules: CompiledRule[];
}

/** Throws on anything that would otherwise fail silently at recognition time. */
export function compileCacheTables(file: CacheTablesFile): CacheTables {
  const errors: string[] = [];
  const regex = (where: string, source: string) => {
    try { return new RegExp(source); } catch (error) { errors.push(`${where}: ${(error as Error).message}`); return /$^/; }
  };
  const routes = (where: string, list: string[]) => list.flatMap(p => {
    try {
      const route = parseRoute(p);
      if (!CONNECTION_SERVICES[route.service]) errors.push(`${where}: unknown service in "${p}"`);
      return [route];
    } catch (error) { errors.push(`${where}: ${(error as Error).message}`); return []; }
  });
  for (const [id, s] of Object.entries(file.services)) {
    if (!CONNECTION_SERVICES[id]) errors.push(`service ${id}: not a connection service`);
    if (s.source && !file.sources[s.source]) errors.push(`service ${id}: unknown source ${s.source}`);
  }
  for (const [id, s] of Object.entries(file.sources)) routes(`source ${id} scope`, s.scope ?? []);
  for (const [id, l] of Object.entries(file.longCaches)) if (l.writeMultiplier !== undefined && !(l.writeMultiplier > 0)) errors.push(`long cache ${id}: invalid writeMultiplier`);
  const seen = new Set<string>();
  const rules = file.rules.map((row): CompiledRule => {
    const where = `rule ${row.id}`;
    if (seen.has(row.id)) errors.push(`${where}: duplicate id`);
    seen.add(row.id);
    const template = row.use ? file.templates[row.use] : {};
    if (!template) errors.push(`${where}: unknown template ${row.use}`);
    const { use: _use, ...own } = row;
    const merged = { ...DEFAULTS, ...template, ...own, modes: own.modes ?? template?.modes, sources: own.sources ?? template?.sources ?? [] };
    if (!MODES.includes(merged.mode)) errors.push(`${where}: invalid mode ${merged.mode}`);
    if (!merged.routes.length) errors.push(`${where}: no routes`);
    for (const source of merged.sources) if (!file.sources[source]) errors.push(`${where}: unknown source ${source}`);
    const long = Object.entries(merged.long ?? {});
    for (const [, kind] of long) if (kind !== null && !file.longCaches[kind]) errors.push(`${where}: unknown long cache ${kind}`);
    for (const option of Object.keys(merged.modes ?? {})) if (option !== 'implicit' && option !== 'explicit') errors.push(`${where}: invalid selectable mode ${option}`);
    if (merged.mode === 'explicit' && !merged.maxBreakpoints) errors.push(`${where}: explicit mode without breakpoints`);
    if (merged.modes?.explicit && !(merged.modes.explicit.maxBreakpoints ?? merged.maxBreakpoints)) errors.push(`${where}: explicit option without breakpoints`);
    const supportedModes = [...new Set([merged.mode, ...Object.keys(merged.modes ?? {})])].filter((m): m is SelectableMode => m === 'implicit' || m === 'explicit');
    return {
      ...merged,
      routePatterns: routes(where, merged.routes),
      re: regex(where, merged.match),
      longPatterns: long.flatMap(([pattern, kind]) => routes(`${where} long`, [pattern]).map(p => [p, kind] as [RoutePattern, LongCache | null])),
      supportedModes,
    };
  });
  if (errors.length) throw new Error(`cache-rules.json:\n${errors.join('\n')}`);
  return { file, rules };
}

export const CACHE_TABLES = compileCacheTables(raw as CacheTablesFile);

/** What a cache write at a long lifetime costs, as a multiple of input; null when it is billed like any write. */
export const longCacheWriteMultiplier = (kind: LongCache): number | null => CACHE_TABLES.file.longCaches[kind]?.writeMultiplier ?? null;
