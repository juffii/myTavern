/**
 * Prompt-cache recognition over the data tables in `cache-rules.json` (see cache-rule-table.ts).
 * The connection itself — service, protocol, upstream, canonical model — comes from the connection
 * identity (core/llm/connection-id.ts); this module only decides what caches on it:
 *
 * 1. rule      the user's own rules first (cache-user-rules.ts), then the first bundled rule whose
 *              routes and model pattern match, with the user's override of it; nothing is guessed otherwise
 * 2. mode      the requested cache mode applied when the rule offers it
 */
import type { ConnectionProfile, LLMMessage, LLMRequest } from '../llm/types';
import { CONNECTION_SERVICES, identifyConnection, parseRoute, routeMatches, type CompiledService, type ConnectionIdentity, type Route } from '../llm/connection-id';
import { CACHE_TABLES, type CacheCapabilities, type CacheParam, type CompiledRule, type LongCache, type SelectableMode } from './cache-rule-table';
import { CACHE_RULE_SOURCES, cacheRuleReview, type CacheSourceId } from './cache-rule-sources';
import { compileUserCacheRules, normalizeUserCacheRules, userCapabilities, userRuleMatches, type CompiledUserRule, type UserCacheRules } from './cache-user-rules';

export { endpointService } from '../llm/connection-id';
export type { CacheMode, LongCache, BreakpointStyle } from './cache-rule-table';
export type CacheConnection = Partial<Pick<ConnectionProfile, 'provider' | 'source' | 'baseUrl' | 'model' | 'cacheMode' | 'extraBody' | 'excludeBody'>>;
export interface CacheRule extends CacheCapabilities {
  id: string;
  /** Who caches: the service, followed by the model family when the service is not its home. */
  service: string;
  vendor: string;
  models: string;
  /** Route patterns the rule applies to (table view). */
  routes: readonly string[];
  long?: LongCache;
  longTtl?: number;
  routing?: 'prompt_cache_key' | 'x-grok-conv-id';
  streamUsage?: boolean;
  param?: CacheParam;
  ttlOptions?: Readonly<Record<string, number>>;
  maxRetention?: number;
  docs?: string;
  sourceIds?: readonly string[];
  verifiedAt?: string | null;
  supportedModes?: readonly SelectableMode[];
  /** Documentation support does not imply that our request adapters can reach the service. */
  adapterSupported?: boolean;
  note: string;
  /** Caveat of the service itself (cloud transports, deployment aliases). */
  serviceNote?: string;
  /** added: a rule of the user's; override: a bundled rule with the user's capabilities */
  custom?: 'added' | 'override';
}

const T = CACHE_TABLES;
const LONG = T.file.longCaches;
export const LONG_CACHE_TTL = Object.fromEntries(Object.entries(LONG).map(([kind, l]) => [kind, l.retention])) as Record<LongCache, number>;
export const CACHE_RULES_VERIFIED_AT = T.file.verifiedAt;
const scopes = Object.fromEntries(Object.entries(CACHE_RULE_SOURCES).map(([id, s]) => [id, s.scope?.map(parseRoute)]));
const inScope = (id: string, route?: Route) => !route || !scopes[id] || scopes[id]!.some(p => routeMatches(p, route));
const docsOf = (ids: readonly string[]) => ids.length ? CACHE_RULE_SOURCES[ids[0] as CacheSourceId].url : undefined;
const serviceSource = (service: string) => T.file.services[service]?.source;

/** The table view of every rule, independent of any connection. */
export const CACHE_RULES: readonly CacheRule[] = T.rules.map(row => {
  const sourceIds = [...new Set([...row.sources, ...row.routePatterns.flatMap(p => serviceSource(p.service) ?? [])])];
  const long = row.longPatterns.find(([, kind]) => kind)?.[1] ?? undefined;
  return { ...capabilities(row), id: row.id, service: row.vendor, vendor: row.vendor, models: row.models, routes: row.routes, long, longTtl: long ? LONG[long].retention : undefined, param: row.param, ttlOptions: row.ttlOptions, maxRetention: row.maxRetention, supportedModes: row.supportedModes, sourceIds, docs: docsOf(sourceIds), verifiedAt: cacheRuleReview(sourceIds).verifiedAt, note: row.note };
});

// ---- the user's rules --------------------------------------------------------------------------------

const BUNDLED_IDS: ReadonlySet<string> = new Set(T.rules.map(r => r.id));
export type { UserCacheRules } from './cache-user-rules';

/** The user's rules (`AppSettings.cacheRules`) ready to use; rules that cannot be used are left out and reported. */
export function compileCacheRules(rules: unknown): UserCacheRules {
  return compileUserCacheRules(normalizeUserCacheRules(rules), BUNDLED_IDS);
}
/** the page's rules: a page belongs to one user */
let USER: UserCacheRules = compileCacheRules([]);
/**
 * Where the functions below take the user's rules from: the page's own set, or on the server, which answers
 * several users, the rules of the user whose request it is (useUserCacheRules).
 */
let userRules = (): UserCacheRules => USER;

/** Apply the user's rules (`AppSettings.cacheRules`) for the page. */
export function setUserCacheRules(rules: unknown): void {
  USER = compileCacheRules(rules);
}
/** Take the user's rules from `source` instead of the page's set (the server: the requesting user's). */
export function useUserCacheRules(source: () => UserCacheRules): void {
  userRules = source;
}
/** Why a stored user rule is not used, by its id. */
export const userCacheRuleErrors = (): Readonly<Record<string, string>> => userRules().errors;
/** Bundled rules the user overrides (enabled overrides only). */
export const overriddenCacheRules = (): ReadonlySet<string> => new Set(userRules().overrides.keys());

function addedRule(rule: CompiledUserRule, svc: CompiledService | undefined, c: ConnectionIdentity): CacheRule {
  return {
    ...userCapabilities(rule), tokenStep: 1, ...connectionFields(c),
    id: rule.id, service: svc?.name ?? (c.host || 'Custom API'), vendor: 'Custom', models: rule.models || 'Custom rule', routes: rule.routes,
    supportedModes: rule.mode === 'implicit' || rule.mode === 'explicit' ? [rule.mode] : [],
    sourceIds: [], verifiedAt: null, note: rule.note || 'Custom rule', custom: 'added',
  };
}

function capabilities(row: CacheCapabilities): CacheCapabilities {
  const { mode, minTokens, tokenStep, ttl, ttlKind, refreshOnRead, maxBreakpoints, breakpoints } = row;
  return { mode, minTokens, tokenStep, ttl, ttlKind, refreshOnRead, maxBreakpoints, breakpoints };
}

export interface CacheRecognition {
  rule: CacheRule;
  /** The connection the rule was looked up for. */
  connection: ConnectionIdentity;
  service: string;
  matchedBy: ConnectionIdentity['matchedBy'];
  confidence: 'high' | 'inferred' | 'unknown';
  model: string;
  /** What the rule patterns were matched against (the canonical model). */
  normalizedModel: string;
  /** `service[@protocol][>upstream]` */
  route: string;
  upstream?: string;
  upstreamFixed?: boolean;
}

const connectionFields = (c: ConnectionIdentity): Pick<CacheRule, 'streamUsage' | 'adapterSupported' | 'serviceNote'> => ({ streamUsage: c.streamUsage, adapterSupported: c.adapterSupported, serviceNote: c.note });

function unknownRule(note: string, c?: ConnectionIdentity, sourceIds: readonly string[] = []): CacheRule {
  return {
    mode: 'unknown', minTokens: null, tokenStep: 1, ttl: null, ttlKind: 'unknown', refreshOnRead: null, maxBreakpoints: 0, breakpoints: 'tail',
    id: 'unknown', service: c ? c.name : 'Unknown API or model', vendor: '', models: 'Not registered', routes: [], note,
    ...(c ? connectionFields(c) : {}), sourceIds, docs: docsOf(sourceIds), verifiedAt: cacheRuleReview(sourceIds).verifiedAt,
  };
}

function ruleFor(row: CompiledRule, svc: CompiledService, c: ConnectionIdentity): CacheRule {
  const long = row.longPatterns.find(([p]) => routeMatches(p, c.route))?.[1] ?? undefined;
  const own = serviceSource(svc.id);
  const sourceIds = [...new Set([...(own ? [own] : []), ...row.sources])].filter(id => inScope(id, c.route));
  return {
    ...capabilities(row), ...connectionFields(c),
    id: row.id, service: svc.vendor === row.vendor ? svc.name : `${svc.name} / ${row.vendor}`, vendor: row.vendor, models: row.models, routes: row.routes,
    long, longTtl: long ? LONG[long].retention : undefined, routing: T.file.services[svc.id]?.routing,
    param: row.param, ttlOptions: row.ttlOptions, maxRetention: row.maxRetention, supportedModes: row.supportedModes,
    sourceIds, docs: docsOf(sourceIds), verifiedAt: cacheRuleReview(sourceIds).verifiedAt, note: row.note,
  };
}

/** The mode the request will ask for: the profile setting, unless the cache body field says otherwise. */
function requestedMode(profile: CacheConnection, row: CompiledRule): ConnectionProfile['cacheMode'] {
  if (row.param !== 'prompt_cache_options') return profile.cacheMode;
  if (profile.excludeBody?.includes(row.param)) return 'auto';
  const mode = (profile.extraBody?.prompt_cache_options as { mode?: unknown } | undefined)?.mode;
  return mode === 'implicit' || mode === 'explicit' ? mode : profile.cacheMode;
}

export function recognizeCacheRule(profile: CacheConnection, model = profile.model ?? ''): CacheRecognition {
  const c = identifyConnection(profile, model);
  const svc = CONNECTION_SERVICES[c.service] as CompiledService | undefined;
  const base = { connection: c, service: c.service, matchedBy: c.matchedBy, model, normalizedModel: c.canonicalModel, route: c.routeName, upstream: c.upstream, upstreamFixed: c.upstreamFixed };
  // the user's rules come first and may name endpoints no service is recognized for
  const user = userRules();
  const added = user.added.find(r => userRuleMatches(r, c.route, profile.baseUrl, c.canonicalModel));
  if (added) return { ...base, confidence: 'high', rule: addedRule(added, svc, c) };
  if (!svc) return { ...base, confidence: 'unknown', rule: unknownRule('A relay API\'s caching can\'t be inferred from the model name alone; you can fill in a lifetime for estimates.') };
  // A native protocol adapter cannot send another protocol's cache markers or routing fields.
  if (!c.protocolSupported) return { ...base, confidence: 'unknown', rule: unknownRule(`${svc.name}'s cache rules don't apply to this API protocol (${c.protocol}); no cache parameters are sent.`, c) };
  const row = T.rules.find(r => r.routePatterns.some(p => routeMatches(p, c.route)) && r.re.test(c.canonicalModel));
  if (!row) {
    const own = serviceSource(svc.id);
    return { ...base, confidence: 'unknown', rule: unknownRule('This service has no cache rule registered for the model; it can\'t be inferred from the model name alone, but you can fill in a lifetime for estimates.', c, own ? [own] : []) };
  }
  let rule = ruleFor(row, svc, c);
  const override = user.overrides.get(row.id);
  if (override) {
    rule = { ...rule, ...userCapabilities(override), note: override.note || rule.note, custom: 'override', supportedModes: override.mode === 'implicit' || override.mode === 'explicit' ? [override.mode] : [] };
    return { ...base, rule, confidence: rule.mode === 'unknown' ? 'unknown' : 'high' };
  }
  const requested = requestedMode(profile, row);
  if (requested && requested !== 'auto' && requested !== rule.mode && (rule.mode === 'implicit' || rule.mode === 'explicit')) {
    rule = row.supportedModes.includes(requested)
      ? { ...rule, ...row.modes?.[requested], mode: requested }
      : { ...unknownRule('The chosen cache mode is not registered for this model or protocol; unsupported cache parameters are not sent.', c, rule.sourceIds), service: rule.service, supportedModes: row.supportedModes };
  }
  const confidence = rule.mode === 'unknown' ? 'unknown'
    : rule.mode === 'none' || (c.matchedBy === 'endpoint' && row.match && !c.upstreamOpen) ? 'high'
    : 'inferred';
  return { ...base, rule, confidence };
}

export interface CachePolicy extends CacheRecognition {
  seconds: number;
  /** request: what the request asks for; builtin: the bundled rule; rule: the user's rule; manual: entered for the connection */
  from: 'request' | 'builtin' | 'rule' | 'manual';
  settable: boolean;
  estimated: boolean;
  refreshOnRead: boolean | null;
  predictable: boolean;
  /** Requested upper bound, separate from the conservative countdown estimate. */
  maxRetentionSeconds?: number;
  renewable: boolean;
}
/** Account for body overrides/exclusions in exactly the order used by the request adapter. */
export function resolveCachePolicy(profile: CacheConnection, request: Pick<LLMRequest, 'model' | 'cache_retention'> = {}, manualTtl?: number): CachePolicy {
  const extra = profile.extraBody ?? {};
  const model = typeof extra.model === 'string' ? extra.model : request.model || profile.model || '';
  const found = recognizeCacheRule(profile, model);
  const rule = found.rule;
  const long = rule.long ? LONG[rule.long] : undefined;
  const predictable = !['messages', 'system', 'tools', 'model'].some(field => (field !== 'model' && Object.hasOwn(extra, field)) || profile.excludeBody?.includes(field));
  // an open router upstream (OpenRouter without a pinned provider) routes a repeated cached request to the
  // same provider (sticky routing); a renewal that lands elsewhere reads nothing and stops renewing
  const renewable = rule.adapterSupported !== false;
  const policy: CachePolicy = { ...found, seconds: rule.ttl ?? 0, from: long ? 'request' : rule.custom ? 'rule' : 'builtin', settable: !!long, estimated: rule.ttlKind !== 'documented', refreshOnRead: rule.refreshOnRead, predictable, renewable };
  if (rule.maxRetention) policy.maxRetentionSeconds = rule.maxRetention;
  if (rule.mode === 'none') return policy;
  if (request.cache_retention === 'long' && long) {
    policy.seconds = long.ttl; policy.estimated = long.estimated;
    policy.maxRetentionSeconds = long.retention !== long.ttl ? long.retention : undefined;
  }
  const field = rule.param ?? (rule.mode === 'explicit' ? 'messages' : undefined);
  if (field && profile.excludeBody?.includes(field)) { policy.seconds = rule.ttl ?? 0; policy.from = rule.custom ? 'rule' : 'builtin'; policy.settable = false; policy.estimated = rule.ttlKind !== 'documented'; }
  else if (field && Object.hasOwn(extra, field)) {
    const value = extra[field];
    if (field === 'prompt_cache_retention') {
      const requested = Object.values(LONG).find(l => l.param === field && l.value === value);
      policy.seconds = rule.ttlOptions?.[String(value)] ?? 0;
      policy.maxRetentionSeconds = requested && requested.retention !== policy.seconds ? requested.retention : undefined;
      policy.estimated = true;
    } else if (field === 'prompt_cache_options') {
      const options = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      const modeOk = !options.mode || (rule.supportedModes ?? []).includes(options.mode as SelectableMode);
      policy.seconds = !modeOk ? 0 : options.ttl === undefined ? rule.ttl ?? 0 : rule.ttlOptions?.[String(options.ttl)] ?? 0;
      policy.estimated = false;
    } else { policy.seconds = 0; policy.estimated = true; }
    policy.from = 'request'; policy.settable = false;
  }
  if (!policy.settable && manualTtl && Number.isFinite(manualTtl) && manualTtl >= 30) {
    policy.seconds = manualTtl; policy.from = 'manual'; policy.estimated = true;
  }
  if (rule.adapterSupported === false) { policy.seconds = 0; policy.settable = false; policy.predictable = false; }
  return policy;
}
/** OpenRouter emits only these message breakpoints; use the same selection in diagnostics. */
/**
 * Claude through OpenRouter: a top-level `cache_control` puts one breakpoint on the last cacheable block,
 * which reaches the tool results ending an agent step (an explicit one cannot be placed on those).
 */
export const routerAutoCache = (rule: CacheRule) =>
  rule.mode === 'explicit' && rule.long === 'openrouter-anthropic' && rule.maxBreakpoints > 1 && rule.adapterSupported !== false;
/** Explicit breakpoints for a router; automatic caching takes one of them and covers the last message. */
export function routerCacheBreakpoints(rule: CacheRule, messages: LLMMessage[]): number[] {
  if (rule.mode !== 'explicit' || !rule.maxBreakpoints || rule.adapterSupported === false) return [];
  if (routerAutoCache(rule)) {
    rule = { ...rule, maxBreakpoints: rule.maxBreakpoints - 1 };
    messages = messages.slice(0, -1);
  }
  if (rule.breakpoints === 'first-last') return openaiCacheBreakpoints(rule, messages);
  const lastTurn = messages.findLastIndex(m => m.role !== 'system');
  const lastSafeOnly = rule.breakpoints === 'last-safe';
  const previousTurn = messages.findLastIndex((m, i) => i < lastTurn && (m.role === 'user' || m.role === 'assistant'));
  const lastSafe = lastSafeOnly ? previousTurn >= 0 ? previousTurn : messages[0]?.role === 'system' ? 0 : -1 : Infinity;
  return [...new Set(messages.flatMap((m, i) => m.cache ? [i > lastSafe ? lastSafe : i] : []))]
    .filter(i => i >= 0 && messages[i].role !== 'tool' && (!lastSafeOnly || messages[i].role !== 'system' || i === 0))
    .slice(-rule.maxBreakpoints);
}
export function nativeCacheBreakpoints(rule: CacheRule, messages: LLMMessage[]): number[] {
  if (rule.mode !== 'explicit' || !rule.maxBreakpoints || rule.adapterSupported === false) return [];
  if (rule.breakpoints === 'first-last') return openaiCacheBreakpoints(rule, messages);
  const systemEnd = messages.findIndex(m => m.role !== 'system');
  const end = systemEnd < 0 ? messages.length : systemEnd;
  const system = messages.flatMap((m, i) => i < end && m.cache && m.content ? [i] : []).slice(-rule.maxBreakpoints);
  const budget = rule.maxBreakpoints - system.length;
  const rest = budget ? messages.flatMap((m, i) => i >= end && m.cache && (m.content || m.blocks?.length || m.tool_calls?.length || m.role === 'tool') ? [i] : []).slice(-budget) : [];
  return [...system, ...rest];
}
/** Modern OpenAI retains the first two and the latest fifty explicit read boundaries. */
function openaiCacheBreakpoints(rule: CacheRule, messages: LLMMessage[]): number[] {
  if (rule.adapterSupported === false) return [];
  const marked = messages.flatMap((m, i) => m.cache && (m.blocks ? m.blocks.some(b => b.type === 'text' && b.text) : m.content) ? [i] : []);
  return [...new Set([...marked.slice(0, 2), ...marked.slice(-50)])];
}
export function cacheablePrefixTokens(tokens: number, rule: CacheRule): number {
  if (rule.mode === 'none' || rule.mode === 'unknown' || (rule.minTokens !== null && tokens < rule.minTokens)) return 0;
  return Math.floor(Math.max(0, tokens) / rule.tokenStep) * rule.tokenStep;
}
