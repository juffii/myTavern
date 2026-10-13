/**
 * What an API connection is: which service it reaches, over which protocol, through which upstream,
 * for which model. Cache rules, pricing and the request adapters all build on this; none of them
 * re-derive it. The services table is `connection-services.json`.
 *
 * 1. service   endpoint host → ST source alias (proxy, inferred) → protocol default
 * 2. route     service + protocol + the upstream fixed with OpenRouter's provider.only
 * 3. model     the canonical id (model-id.ts)
 *
 * A route is written `service[@protocol][>upstream]`, e.g. `anthropic`, `minimax@anthropic`,
 * `openrouter>amazon bedrock`. In patterns, omitted parts match anything.
 */
import type { ConnectionProfile } from './types';
import { canonicalModel } from './model-id';
import { openRouterRouting } from './connections';
import raw from './connection-services.json';

export type Protocol = 'openai' | 'anthropic' | 'gemini' | 'mock';
export interface ServiceRow {
  name: string;
  /** The model family this service is the home of. */
  vendor: string;
  hosts?: string[];
  hostSuffixes?: string[];
  hostPatterns?: string[];
  /** ST `chat_completion_source` values that imply this service behind a proxy */
  aliases?: string[];
  protocols: Protocol[];
  /** Assume this service when nothing but the protocol is known. */
  protocolDefault?: boolean;
  /** OpenRouter: what serves a request depends on the upstream fixed with provider.only. */
  upstreamRouting?: boolean;
  /** false: our adapters cannot talk to it; { path }: only endpoints whose path matches. */
  adapter?: boolean | { path: string };
  /** Reports usage in streams when asked with stream_options. */
  streamUsage?: boolean;
  /** models.dev providers whose prices this service charges, preferred first */
  catalog?: string[];
  /** Hosts of a regional platform with its own price list */
  catalogHosts?: Record<string, string[]>;
  note?: string;
}
export interface ConnectionServicesFile { services: Record<string, ServiceRow> }
export interface CompiledService extends ServiceRow { id: string; hostRes: RegExp[]; adapterRe?: RegExp }

export interface Route { service: string; protocol: string; upstream?: string }
export interface RoutePattern { service: string; protocol?: string; upstream?: string }
const ROUTE = /^([a-z0-9-]+)(?:@([a-z]+))?(?:>([^>@]+))?$/;
export function parseRoute(pattern: string): RoutePattern {
  const m = ROUTE.exec(pattern);
  if (!m) throw new Error(`invalid route pattern "${pattern}"`);
  return { service: m[1], protocol: m[2], upstream: m[3] };
}
export const routeMatches = (p: RoutePattern, r: Route) => p.service === r.service && (!p.protocol || p.protocol === r.protocol) && (!p.upstream || p.upstream === r.upstream);
export const routeName = (r: Route) => `${r.service}${r.protocol === 'openai' || r.protocol === 'mock' ? '' : `@${r.protocol}`}${r.upstream ? `>${r.upstream}` : ''}`;

/** Throws on patterns that do not compile and aliases claimed twice. */
export function compileConnectionServices(file: ConnectionServicesFile): { services: Record<string, CompiledService>; aliases: Record<string, string> } {
  const errors: string[] = [];
  const regex = (where: string, source: string) => {
    try { return new RegExp(source); } catch (error) { errors.push(`${where}: ${(error as Error).message}`); return /$^/; }
  };
  const services: Record<string, CompiledService> = {};
  const aliases: Record<string, string> = {};
  for (const [id, s] of Object.entries(file.services)) {
    if (!s.protocols.length) errors.push(`service ${id}: no protocols`);
    for (const host of Object.keys(s.catalogHosts ?? {})) if (!s.hosts?.includes(host)) errors.push(`service ${id}: catalogHosts names ${host}, not one of its hosts`);
    for (const alias of s.aliases ?? []) {
      if (aliases[alias]) errors.push(`service ${id}: alias ${alias} already belongs to ${aliases[alias]}`);
      aliases[alias] = id;
    }
    services[id] = {
      ...s, id,
      hostRes: (s.hostPatterns ?? []).map(p => regex(`service ${id} host`, p)),
      adapterRe: typeof s.adapter === 'object' ? regex(`service ${id} adapter`, s.adapter.path) : undefined,
    };
  }
  if (errors.length) throw new Error(`connection-services.json:\n${errors.join('\n')}`);
  return { services, aliases };
}

const compiled = compileConnectionServices(raw as ConnectionServicesFile);
export const CONNECTION_SERVICES: Readonly<Record<string, CompiledService>> = compiled.services;

export function endpointService(baseUrl?: string): string | null {
  try {
    const url = new URL(baseUrl ?? '');
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    const host = url.hostname.toLowerCase();
    return Object.values(compiled.services).find(s => s.hosts?.includes(host) || s.hostSuffixes?.some(x => host.endsWith(x)) || s.hostRes.some(re => re.test(host)))?.id ?? null;
  } catch { return null; }
}

const hostOf = (baseUrl?: string) => { try { return new URL(baseUrl ?? '').hostname.toLowerCase(); } catch { return ''; } };

/** The service an ST source alias names (`deepseek`, `makersuite`, …), or undefined. */
export const serviceOfSource = (source?: string): string | undefined => (source && compiled.aliases[source]) || undefined;

/** The models.dev providers whose prices a service charges at a host, preferred first. */
export function priceProviders(service?: string, host?: string): string[] {
  const svc = service ? compiled.services[service] : undefined;
  return (host && svc?.catalogHosts?.[host]) || svc?.catalog || [];
}

export type ConnectionInput = Partial<Pick<ConnectionProfile, 'provider' | 'source' | 'baseUrl' | 'model' | 'extraBody' | 'excludeBody' | 'openrouterUseFallback' | 'openrouterProviders' | 'openrouterAllowFallbacks' | 'openrouterQuantizations'>>;
export interface ConnectionIdentity {
  /** service id, or 'unknown' */
  service: string;
  /** display name */
  name: string;
  matchedBy: 'endpoint' | 'source' | 'protocol' | 'none';
  protocol: string;
  /** The service speaks this protocol (a native adapter cannot reach it otherwise). */
  protocolSupported: boolean;
  /** Our request adapters can reach this endpoint. */
  adapterSupported: boolean;
  /** As written in provider.only, when exactly one is fixed. */
  upstream?: string;
  upstreamFixed: boolean;
  /** The service decides where requests go and no upstream is fixed. */
  upstreamOpen: boolean;
  /** endpoint hostname, '' when there is none */
  host: string;
  /** models.dev providers whose prices apply, preferred first */
  priceProviders: string[];
  route: Route;
  /** `service[@protocol][>upstream]` */
  routeName: string;
  model: string;
  canonicalModel: string;
  streamUsage: boolean;
  note?: string;
}

function identifyService(profile: ConnectionInput, protocol: string): Pick<ConnectionIdentity, 'service' | 'matchedBy'> {
  const alias = compiled.aliases[profile.source ?? ''];
  // the offline mock wins over any endpoint left in the profile
  if (protocol === 'mock' || alias === 'mock') return { service: 'mock', matchedBy: 'protocol' };
  const endpoint = endpointService(profile.baseUrl);
  if (endpoint) return { service: endpoint, matchedBy: 'endpoint' };
  if (alias) return { service: alias, matchedBy: 'source' };
  const fallback = Object.values(compiled.services).find(s => s.protocolDefault && s.protocols.includes(protocol as Protocol));
  return fallback ? { service: fallback.id, matchedBy: 'protocol' } : { service: 'unknown', matchedBy: 'none' };
}

/**
 * OpenRouter routes to one upstream only with a single provider.only (or provider.order) entry and no
 * fallbacks. The provider and route are the request's: Additional Parameters, else the panel's routing.
 */
function fixedUpstream(profile: ConnectionInput): string | undefined {
  const routing = openRouterRouting(profile);
  const provider = profile.excludeBody?.includes('provider') ? undefined : (profile.extraBody?.provider ?? routing.provider) as { only?: unknown; order?: unknown; allow_fallbacks?: unknown } | undefined;
  const only = provider?.only ?? provider?.order;
  const route = profile.excludeBody?.includes('route') ? undefined : profile.extraBody?.route ?? routing.route;
  return Array.isArray(only) && only.length === 1 && typeof only[0] === 'string' && provider!.allow_fallbacks === false && !profile.extraBody?.models && !route ? only[0] : undefined;
}

/** The model is the request's when given, else the profile's. API transport (`provider`) is not the model vendor. */
export function identifyConnection(profile: ConnectionInput, model = profile.model ?? ''): ConnectionIdentity {
  const protocol = profile.provider ?? 'openai';
  const { service, matchedBy } = identifyService(profile, protocol);
  const svc = compiled.services[service] as CompiledService | undefined;
  const upstream = svc?.upstreamRouting ? fixedUpstream(profile) : undefined;
  const route: Route = { service, protocol, upstream: upstream?.toLowerCase().split('/')[0] };
  const protocolSupported = !!svc?.protocols.includes(protocol as Protocol);
  const host = hostOf(profile.baseUrl);
  return {
    service, name: svc?.name ?? 'Unknown API', matchedBy, protocol, protocolSupported,
    adapterSupported: !svc || (svc.adapter === false ? false : svc.adapterRe ? svc.adapterRe.test(profile.baseUrl ?? '') : true),
    upstream, upstreamFixed: !!upstream, upstreamOpen: !!svc?.upstreamRouting && !upstream,
    host, priceProviders: priceProviders(service, host), route, routeName: routeName(route), model, canonicalModel: canonicalModel(model),
    streamUsage: !!svc?.streamUsage && protocolSupported, note: svc?.note,
  };
}
