/**
 * SillyTavern's private request filter (ST's src/private-request-filter.js, config.yaml privateAddressWhitelist):
 * the server's own requests to a private address — loopback, the private networks, link-local — are refused unless
 * the address is in `allowedRanges`, so a page or a setting cannot make the server reach into its own computer or
 * network (server-side request forgery). As in ST the check is made where the connection is made: the name is
 * looked up, every address it has is checked, and the socket connects to the address that was checked, so a name
 * that resolves to a private address, a redirect to one, or a name that changes its answer between a check and the
 * connection get nowhere.
 *
 * ST swaps Node's global HTTP agents. myTavern's server mostly uses Node's built-in fetch, which ignores those
 * agents and goes through undici's global dispatcher, so both are swapped here: the dispatcher for fetch, the
 * agents for node-fetch and anything else on node:http (ST's image generation code, server plugins).
 *
 * Beyond ST: with user accounts on, a request made while serving a user who is not an admin always goes through the
 * filter. With the key on it uses the configured ranges, as everyone's requests do; with the key off it allows no
 * private address at all (ST's strict agent for untrusted addresses). An admin's requests, and the server's own,
 * follow the key as in ST. Which user a request is for is the request's (user-context.ts), so this needs no
 * change at the places that fetch.
 *
 * Also beyond ST's list: 0.0.0.0/8 and :: (which reach this computer), 100.64.0.0/10 (shared address space, where
 * Tailscale puts its machines), and IPv4 written inside IPv6 (::ffff:127.0.0.1, ::127.0.0.1, 64:ff9b::7f00:1) is
 * checked as the IPv4 address it is.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import ipMatching from 'ip-matching';
import { Agent, buildConnector, setGlobalDispatcher, type Dispatcher } from 'undici';
import type { PrivateAddressWhitelist } from './config';

const LOG_HEADER = '[Private Request Filter]';

/** ST's private ranges, and the ones it lacks (above). */
const PRIVATE_RANGES = [
  '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10',
  '0.0.0.0/8', '100.64.0.0/10', '::/128',
].map(range => ipMatching.getMatch(range));

/** A request the filter refused; fetch reports it as its cause. */
export class PrivateAddressError extends Error {
  readonly code = 'EPRIVATEADDRESS';
}

/** The eight 16-bit words of an IPv6 address (a trailing dotted quad included), or null when it is not one. */
function ipv6Words(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  const quad = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (quad) {
    const [a, b, c, d] = quad.slice(2).map(Number);
    if ([a, b, c, d].some(n => n > 255)) return null;
    text = `${quad[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : null;
  const parts = tail === null ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  if (parts.length !== 8 || parts.some(p => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map(p => parseInt(p, 16));
}

/**
 * The IPv4 address an IPv6 address carries and connects to: IPv4-mapped (::ffff:a.b.c.d), IPv4-translated
 * (::ffff:0:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d); null for any other.
 */
export function embeddedIPv4(ip: string): string | null {
  const w = ipv6Words(ip);
  if (!w) return null;
  const zero = (from: number, to: number) => w.slice(from, to).every(x => x === 0);
  const v4 = () => `${w[6] >> 8}.${w[6] & 255}.${w[7] >> 8}.${w[7] & 255}`;
  if (zero(0, 5) && w[5] === 0xffff) return v4();
  if (zero(0, 4) && w[4] === 0xffff && w[5] === 0) return v4();
  if (w[0] === 0x64 && w[1] === 0xff9b && zero(2, 6)) return v4();
  // :: and ::1 are themselves, not IPv4
  if (zero(0, 6) && !(w[6] === 0 && w[7] <= 1)) return v4();
  return null;
}

/** The address as the ranges are matched against: IPv4 for IPv4 inside IPv6, without brackets or a zone. */
function plainAddress(ip: string): string {
  const bare = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  return net.isIPv6(bare) ? embeddedIPv4(bare) ?? bare : bare;
}

/** ST's #isPrivateIp, with the ranges above. */
export function isPrivateIp(ip: string): boolean {
  const address = plainAddress(ip);
  return net.isIP(address) !== 0 && PRIVATE_RANGES.some(range => range.matches(address));
}

/** ST's filterValidIpPatterns for the whitelist: the entries ip-matching reads, with ST's warning for the others. */
function validRanges(entries: unknown): ReturnType<typeof ipMatching.getMatch>[] {
  if (!Array.isArray(entries)) return [];
  const out: ReturnType<typeof ipMatching.getMatch>[] = [];
  for (const entry of entries.map(String)) {
    try {
      out.push(ipMatching.getMatch(entry));
    } catch (err) {
      console.warn(`Warning: Ignoring invalid private whitelist entry ${entry} - ${(err as Error).message}`);
    }
  }
  return out;
}

export interface FilterOptions {
  allowedRanges: string[];
  allowUnresolvedHosts: boolean;
  logBlocked: boolean;
  logAllowed: boolean;
}

/** ST's PrivateRequestAgent's checks, for any connection (a socket of undici or node:http, a Git remote). */
export class AddressFilter {
  readonly allowed: ReturnType<typeof ipMatching.getMatch>[];

  constructor(readonly options: FilterOptions) {
    this.allowed = validRanges(options.allowedRanges);
  }

  private refuse(message: string): PrivateAddressError {
    if (this.options.logBlocked) console.error(LOG_HEADER, message);
    return new PrivateAddressError(message);
  }

  /** Why a connection to `ip` is refused, or null when it may be made (ST's validateIpAddress). */
  check(ip: string): PrivateAddressError | null {
    if (!isPrivateIp(ip)) return null;
    const address = plainAddress(ip);
    if (this.allowed.some(match => match.matches(address))) {
      if (this.options.logAllowed) console.info(LOG_HEADER, 'Allowed request to private IP address:', address);
      return null;
    }
    return this.refuse(`Blocked request to private IP address: ${address}`);
  }

  /** The refusal of a name that cannot be looked up (ST's message), or null when allowUnresolvedHosts lets it be. */
  unresolved(host: string): PrivateAddressError | null {
    return this.options.allowUnresolvedHosts ? null : this.refuse(`Unable to resolve host: ${host}. Set privateAddressWhitelist.allowUnresolvedHosts to true to bypass this check.`);
  }

  /**
   * A `lookup` for net.connect and tls.connect: the name's addresses, all of them checked, handed to the socket,
   * which then connects to one of them and looks nothing up itself.
   */
  readonly lookup: net.LookupFunction = (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err || !addresses.length) {
        const refused = this.unresolved(hostname);
        return (callback as (e: Error | null) => void)(refused ?? err ?? new Error(`Unable to resolve host: ${hostname}`));
      }
      for (const { address } of addresses) {
        const refused = this.check(address);
        if (refused) return (callback as (e: Error | null) => void)(refused);
      }
      if ((options as { all?: boolean }).all) (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };

  /**
   * The address a connection to `host` may go to, all its addresses checked (for a program that connects by
   * itself, Git): throws the refusal.
   */
  async resolve(host: string): Promise<string | null> {
    const bare = host.replace(/^\[|\]$/g, '');
    if (net.isIP(bare)) {
      const refused = this.check(bare);
      if (refused) throw refused;
      return bare;
    }
    let addresses: dns.LookupAddress[];
    try {
      addresses = await dns.promises.lookup(bare, { all: true });
    } catch {
      addresses = [];
    }
    if (!addresses.length) {
      const refused = this.unresolved(bare);
      if (refused) throw refused;
      return null;
    }
    for (const { address } of addresses) {
      const refused = this.check(address);
      if (refused) throw refused;
    }
    return addresses[0].address;
  }
}

/** An IP address a socket is asked to connect to, which no lookup will see: checked here. */
const literal = (host: unknown): string | null => {
  const bare = String(host ?? '').replace(/^\[|\]$/g, '');
  return net.isIP(bare) ? bare : null;
};

/** An undici agent whose sockets connect only where `filter` lets them. */
export function filteringDispatcher(filter: AddressFilter): Agent {
  const connector = buildConnector({ lookup: filter.lookup } as buildConnector.BuildOptions);
  return new Agent({
    connect: (options, callback) => {
      const ip = literal(options.hostname);
      const refused = ip ? filter.check(ip) : null;
      if (refused) {
        callback(refused, null);
        return;
      }
      return connector(options, callback);
    },
  });
}

/** A node:http(s) agent whose sockets connect only where `filter` lets them (ST's PrivateRequestAgent). */
export function filteringAgent<T extends typeof http.Agent | typeof https.Agent>(Base: T, filter: AddressFilter): InstanceType<T> {
  class FilteringAgent extends (Base as typeof http.Agent) {
    override createConnection(options: any, callback: any): any {
      const ip = literal(options?.host);
      const refused = ip ? filter.check(ip) : null;
      if (refused) {
        process.nextTick(() => callback?.(refused));
        return undefined;
      }
      return (Base.prototype as any).createConnection.call(this, { ...options, lookup: filter.lookup }, callback);
    }
  }
  return new FilteringAgent({ keepAlive: true }) as InstanceType<T>;
}

/** A node:http(s) agent that hands each request to the agent `pick` names for it. */
function routingAgent<T extends typeof http.Agent | typeof https.Agent>(Base: T, pick: () => http.Agent): InstanceType<T> {
  class RoutingAgent extends (Base as typeof http.Agent) {
    addRequest(req: http.ClientRequest, options: unknown): void {
      (pick() as unknown as { addRequest(req: http.ClientRequest, options: unknown): void }).addRequest(req, options);
    }
  }
  return new RoutingAgent() as InstanceType<T>;
}

/** How a request is checked: not at all, against the configured ranges, or with no private address allowed. */
export type FilterMode = 'direct' | 'filtered' | 'strict';

interface Installed {
  config: PrivateAddressWhitelist;
  restricted: () => boolean;
  filters: Record<Exclude<FilterMode, 'direct'>, AddressFilter>;
  dispatchers: Record<FilterMode, Dispatcher>;
}
let installed: Installed | null = null;
let strictFallback: { filter: AddressFilter; dispatcher: Dispatcher } | null = null;

const strictOptions = (): FilterOptions => ({ allowedRanges: [], allowUnresolvedHosts: false, logBlocked: true, logAllowed: false });

/** The mode of a request made now: the request's user and the key decide. */
export function requestMode(): FilterMode {
  if (!installed) return 'direct';
  if (installed.restricted()) return installed.config.enabled ? 'filtered' : 'strict';
  return installed.config.enabled ? 'filtered' : 'direct';
}

/**
 * ST's getUntrustedRequestAgent, as a dispatcher for fetch: for an address anyone may have typed (/api/search/visit),
 * the configured filter when the key is on, else one that allows no private address, whoever asks.
 */
export function untrustedDispatcher(): Dispatcher {
  if (installed) return installed.dispatchers[installed.config.enabled ? 'filtered' : 'strict'];
  strictFallback ??= (() => { const filter = new AddressFilter(strictOptions()); return { filter, dispatcher: filteringDispatcher(filter) }; })();
  return strictFallback.dispatcher;
}

/**
 * For a request to an address no user chose (a sign-in provider, a preview of a port on this computer, which only
 * admins open): the key decides, not the user being served. Undefined: fetch's own default.
 */
export function serverDispatcher(): Dispatcher | undefined {
  return installed ? installed.dispatchers[installed.config.enabled ? 'filtered' : 'direct'] : undefined;
}

/** For the preview of a port on this computer (admins only), which exists to reach this computer. */
export function directDispatcher(): Dispatcher | undefined {
  return installed?.dispatchers.direct;
}

/** Whether the request being served is for a user who is not an admin (with accounts on). */
export const restrictedRequest = (): boolean => !!installed?.restricted();

/**
 * For a program that connects by itself (Git, which ST does not filter): when the request being served is for a
 * user who is not an admin, the address `url` may be reached at, its host's addresses checked as a socket's would
 * be, for the program to be pinned to; null when nothing is checked (an admin, the server). Throws the refusal.
 */
export async function checkedAddress(url: URL): Promise<string | null> {
  if (!installed?.restricted()) return null;
  return installed.filters[installed.config.enabled ? 'filtered' : 'strict'].resolve(url.hostname);
}

/**
 * Put the filter in front of the server's outbound requests (index.ts, once, before anything is fetched): when the
 * key is on, or accounts are (`restricted` says whether the request being served is for a user who is not an
 * admin). With neither, nothing changes. `listen`: ST's warning for a server others reach without the filter.
 */
export function initPrivateAddressFilter(o: { config: PrivateAddressWhitelist; accounts: boolean; listen: boolean; restricted: () => boolean }): void {
  const { config } = o;
  if (!config.enabled && o.listen) {
    console.warn();
    console.warn('Warning: listen is enabled but private request filter is disabled. This may expose your server to SSRF attacks.');
    console.warn('To enable, provide trusted addresses in privateAddressWhitelist.allowedRanges and set privateAddressWhitelist.enabled to true in config.json and restart the server.');
    if (o.accounts) console.warn('Requests made for users who are not admins are filtered anyway.');
  }
  if (!config.enabled && !o.accounts) return;
  const filtered = new AddressFilter({ allowedRanges: config.allowedRanges, allowUnresolvedHosts: config.allowUnresolvedHosts, logBlocked: config.log.blockedRequests, logAllowed: config.log.allowedRequests });
  const strict = new AddressFilter({ ...strictOptions(), logBlocked: config.log.blockedRequests });
  const dispatchers: Record<FilterMode, Dispatcher> = { direct: new Agent(), filtered: filteringDispatcher(filtered), strict: filteringDispatcher(strict) };
  installed = { config, restricted: o.restricted, filters: { filtered, strict }, dispatchers };

  // fetch: each request goes through the dispatcher of its mode (a plain object is all setGlobalDispatcher needs)
  setGlobalDispatcher({
    dispatch: (options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => dispatchers[requestMode()].dispatch(options, handler),
    close: async () => { await Promise.all(Object.values(dispatchers).map(d => d.close())); },
    destroy: async () => { await Promise.all(Object.values(dispatchers).map(d => d.destroy())); },
  } as unknown as Dispatcher);
  // node:http and node:https (node-fetch, server plugins): the same, through the global agents
  const httpAgents = { direct: http.globalAgent, filtered: filteringAgent(http.Agent, filtered), strict: filteringAgent(http.Agent, strict) };
  const httpsAgents = { direct: https.globalAgent, filtered: filteringAgent(https.Agent, filtered), strict: filteringAgent(https.Agent, strict) };
  http.globalAgent = routingAgent(http.Agent, () => httpAgents[requestMode()]);
  https.globalAgent = routingAgent(https.Agent, () => httpsAgents[requestMode()]);
  // fetch reports any failed connection as "fetch failed": a refusal says what it refused
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    try {
      return await nativeFetch(input, init);
    } catch (err) {
      const cause = (err as { cause?: unknown })?.cause;
      if (cause instanceof PrivateAddressError) throw Object.assign(new TypeError(`fetch failed: ${cause.message}`), { cause });
      throw err;
    }
  }) as typeof fetch;

  if (config.enabled) {
    console.info();
    console.info(LOG_HEADER, 'Enabled');
    if (filtered.allowed.length) console.info(LOG_HEADER, 'Allowed private addresses:', filtered.allowed.join(', '));
    console.info();
  }
}
