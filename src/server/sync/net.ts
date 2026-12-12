/**
 * The sync's outgoing requests (to another myTavern, to a bucket), over node:http/https with agents of their own:
 * the address a host name resolves to is checked where the connection is made (private-address.ts's filter with
 * no range allowed), so a user who may not reach private addresses cannot get there through a name that resolves
 * to one, now or at the next lookup.
 *
 * Who may reach private and loopback addresses (privateAllowed): everyone with accounts off; with accounts on,
 * admins, and other users only when config.json says `sync.allowPrivateAddressesForUsers: true`. The sync's
 * requests carry their own agent because that rule is the sync's: the global agents route by the user of the
 * request being served, and a timer's run serves none.
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { AddressFilter, filteringAgent, isPrivateIp } from '../private-address';

/** Agents for a user who may not reach private addresses, and for one who may. */
const strictFilter = new AddressFilter({ allowedRanges: [], allowUnresolvedHosts: false, logBlocked: false, logAllowed: false });
const agents = {
  strict: { 'http:': filteringAgent(http.Agent, strictFilter), 'https:': filteringAgent(https.Agent, strictFilter) },
  direct: { 'http:': new http.Agent({ keepAlive: true }), 'https:': new https.Agent({ keepAlive: true }) },
};

/** Whether an IP address is private, loopback or link-local (private-address.ts, ST's ranges and more). */
export const isPrivateAddress = (ip: string): boolean => isPrivateIp(ip);

export class PrivateAddressError extends Error {
  constructor(host: string) {
    super(`${host} is a private or local address. With user accounts on, only an admin may sync with such an address, unless the server's owner sets "sync": { "allowPrivateAddressesForUsers": true } in config.json.`);
  }
}

/** Rules the deployment sets (index.ts configureSync gives them). */
export interface AddressRules {
  accounts: boolean;
  allowPrivateAddressesForUsers: boolean;
}

/** Whether a user may reach private and loopback addresses. */
export function privateAllowed(rules: AddressRules, admin: boolean): boolean {
  return !rules.accounts || admin || rules.allowPrivateAddressesForUsers;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  /** false: a host that resolves to a private address is refused (PrivateAddressError) */
  allowPrivate: boolean;
  timeoutMs?: number;
}

/** One request; the whole answer in memory (a sync moves files in batches of a few MB). */
export function httpRequest(url: string, opts: HttpOptions): Promise<HttpResponse> {
  const target = new URL(url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return Promise.reject(new Error(`Not an http(s) address: ${url}`));
  const host = target.hostname.replace(/^\[|\]$/g, '');
  if (!opts.allowPrivate && net.isIP(host) && isPrivateAddress(host)) return Promise.reject(new PrivateAddressError(host));
  const body = opts.body === undefined ? undefined : Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body);
  return new Promise((resolve, reject) => {
    const req = (target.protocol === 'https:' ? https : http).request(target, {
      method: opts.method ?? 'GET',
      headers: { ...(opts.headers ?? {}), ...(body ? { 'content-length': String(body.length) } : {}) },
      agent: agents[opts.allowPrivate ? 'direct' : 'strict'][target.protocol as 'http:' | 'https:'],
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
        resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) });
      });
      res.on('error', reject);
    });
    req.setTimeout(opts.timeoutMs ?? 120_000, () => req.destroy(new Error(`No answer from ${target.host} in time`)));
    // the filter's refusal (EPRIVATEADDRESS) says which address; this says what to do about it
    req.on('error', err => reject((err as { code?: string }).code === 'EPRIVATEADDRESS' ? new PrivateAddressError(host) : err));
    if (body) req.end(body);
    else req.end();
  });
}

/** Whether an address's host is private or loopback, resolving a name (for the check when a remote is added). */
export async function hostIsPrivate(url: string): Promise<boolean> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return isPrivateAddress(host);
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  try {
    const list = await dns.promises.lookup(host, { all: true });
    return list.some(a => isPrivateAddress(a.address));
  } catch {
    return false;
  }
}
