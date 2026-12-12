import dns from 'node:dns';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import nodeFetch from 'node-fetch';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AddressFilter, PrivateAddressError, embeddedIPv4, filteringAgent, filteringDispatcher, isPrivateIp } from '../src/server/private-address';

const strict = () => new AddressFilter({ allowedRanges: [], allowUnresolvedHosts: false, logBlocked: false, logAllowed: false });
const loopbackOnly = () => new AddressFilter({ allowedRanges: ['127.0.0.1/32'], allowUnresolvedHosts: false, logBlocked: false, logAllowed: false });

describe('which addresses are private', () => {
  it('has ST\'s ranges, and the ones that also reach this computer or a private network', () => {
    for (const ip of ['127.0.0.1', '127.255.0.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', '0.0.0.0', '0.1.2.3', '100.64.0.1', '::']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '100.128.0.1', '198.18.0.1', '2606:4700::1111']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('reads IPv4 written inside IPv6 as the IPv4 address it connects to', () => {
    expect(embeddedIPv4('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(embeddedIPv4('::ffff:7f00:1')).toBe('127.0.0.1');
    expect(embeddedIPv4('0:0:0:0:0:ffff:7f00:0001')).toBe('127.0.0.1');
    expect(embeddedIPv4('::ffff:0:a00:1')).toBe('10.0.0.1');
    expect(embeddedIPv4('::127.0.0.1')).toBe('127.0.0.1');
    expect(embeddedIPv4('64:ff9b::c0a8:101')).toBe('192.168.1.1');
    expect(embeddedIPv4('::1')).toBeNull();
    expect(embeddedIPv4('::')).toBeNull();
    expect(embeddedIPv4('2001:db8::1')).toBeNull();
    for (const ip of ['::ffff:127.0.0.1', '::ffff:7f00:1', '[::ffff:10.0.0.1]', '::ffff:c0a8:101', '64:ff9b::7f00:1', 'fe80::1%eth0']) expect(isPrivateIp(ip), ip).toBe(true);
    expect(isPrivateIp('::ffff:8.8.8.8')).toBe(false);
  });

  it('refuses a private address unless the whitelist has it, matched after the IPv4 inside IPv6 is read', () => {
    const filter = loopbackOnly();
    expect(filter.check('127.0.0.1')).toBeNull();
    expect(filter.check('::ffff:127.0.0.1')).toBeNull();
    expect(filter.check('127.0.0.2')).toBeInstanceOf(PrivateAddressError);
    expect(filter.check('::1')?.message).toBe('Blocked request to private IP address: ::1');
    expect(filter.check('::ffff:a00:1')?.message).toBe('Blocked request to private IP address: 10.0.0.1');
    expect(filter.check('8.8.8.8')).toBeNull();
    // ST's warning for an entry it can't read, which is left out
    const odd = new AddressFilter({ allowedRanges: ['nonsense', '10.0.0.0/8'], allowUnresolvedHosts: false, logBlocked: false, logAllowed: false });
    expect(odd.allowed).toHaveLength(1);
    expect(odd.check('10.9.9.9')).toBeNull();
  });

  afterEach(() => vi.restoreAllMocks());

  it('looks a name up and refuses it when any of its addresses is private, and an unresolvable name as ST does', async () => {
    await expect(strict().resolve('localhost')).rejects.toThrow(/Blocked request to private IP address/);
    await expect(strict().resolve('[::1]')).rejects.toThrow('Blocked request to private IP address: ::1');
    // (the test machine's DNS may answer any name, so these answers are the test's own)
    const answers: Record<string, string[]> = { 'internal.example.com': ['93.184.216.34', '192.168.1.8'], 'public.example.com': ['93.184.216.34'] };
    vi.spyOn(dns.promises, 'lookup').mockImplementation((async (host: string) => {
      if (!answers[host]) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return answers[host].map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
    }) as never);
    await expect(strict().resolve('internal.example.com')).rejects.toThrow('Blocked request to private IP address: 192.168.1.8');
    expect(await strict().resolve('public.example.com')).toBe('93.184.216.34');
    await expect(strict().resolve('missing-host.local')).rejects.toThrow('Unable to resolve host: missing-host.local. Set privateAddressWhitelist.allowUnresolvedHosts to true to bypass this check.');
    const lenient = new AddressFilter({ allowedRanges: [], allowUnresolvedHosts: true, logBlocked: false, logAllowed: false });
    expect(await lenient.resolve('missing-host.local')).toBeNull();
  });
});

describe('connections through the filter', () => {
  let server: http.Server;
  let port = 0;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      // /hop?to=<url>: a redirect there; anything else: 'reached'
      const to = new URL(req.url ?? '/', 'http://x').searchParams.get('to');
      if (to) res.writeHead(302, { Location: to }).end();
      else res.end('reached');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

  const viaFetch = async (filter: AddressFilter, url: string) => {
    try {
      const res = await fetch(url, { dispatcher: filteringDispatcher(filter) } as RequestInit);
      return await res.text();
    } catch (err) {
      return `refused: ${((err as Error).cause as Error)?.message ?? (err as Error).message}`;
    }
  };

  it('refuses literal private addresses in every form a URL may write them', async () => {
    const forms = [`http://127.0.0.1:${port}/`, `http://2130706433:${port}/`, `http://0x7f000001:${port}/`, `http://0177.0.0.1:${port}/`, `http://127.1:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://[::1]:${port}/`];
    for (const url of forms) expect(await viaFetch(strict(), url), url).toMatch(/^refused: Blocked request to private IP address/);
    // the whitelist lets 127.0.0.1 through, whatever form it is written in
    for (const url of forms.slice(0, 6)) expect(await viaFetch(loopbackOnly(), url), url).toBe('reached');
  });

  it('refuses a name that resolves to a private address, and connects to what was checked', async () => {
    expect(await viaFetch(strict(), `http://localhost:${port}/`)).toMatch(/^refused: Blocked request to private IP address/);
    // a public-looking name whose answer is private: the socket asks the filter, never the system, for the address
    const real = dns.lookup;
    const spy = vi.spyOn(dns, 'lookup').mockImplementation(((host: string, options: any, callback: any) => {
      if (host !== 'rebind.example.com') return (real as any)(host, options, callback);
      callback(null, [{ address: '127.0.0.1', family: 4 }]);
    }) as never);
    expect(await viaFetch(strict(), `http://rebind.example.com:${port}/`)).toBe('refused: Blocked request to private IP address: 127.0.0.1');
    expect(await viaFetch(loopbackOnly(), `http://rebind.example.com:${port}/`)).toBe('reached');
    spy.mockRestore();
  });

  it('follows a redirect only through the same check', async () => {
    const allowed = loopbackOnly();
    expect(await viaFetch(allowed, `http://127.0.0.1:${port}/hop?to=${encodeURIComponent(`http://127.0.0.1:${port}/end`)}`)).toBe('reached');
    expect(await viaFetch(allowed, `http://127.0.0.1:${port}/hop?to=${encodeURIComponent(`http://[::1]:${port}/end`)}`)).toBe('refused: Blocked request to private IP address: ::1');
    expect(await viaFetch(allowed, `http://127.0.0.1:${port}/hop?to=${encodeURIComponent(`http://10.0.0.1:${port}/end`)}`)).toBe('refused: Blocked request to private IP address: 10.0.0.1');
  });

  it('checks node:http requests the same way (node-fetch, ST\'s image generation code)', async () => {
    const agent = filteringAgent(http.Agent, loopbackOnly());
    expect(await (await nodeFetch(`http://127.0.0.1:${port}/`, { agent })).text()).toBe('reached');
    await expect(nodeFetch(`http://localhost:${port}/`, { agent })).rejects.toThrow(/Blocked request to private IP address/);
    await expect(nodeFetch(`http://0x7f000002:${port}/`, { agent })).rejects.toThrow('Blocked request to private IP address: 127.0.0.2');
    await expect(nodeFetch(`http://127.0.0.1:${port}/hop?to=${encodeURIComponent(`http://[::ffff:a00:1]:${port}/`)}`, { agent })).rejects.toThrow('Blocked request to private IP address: 10.0.0.1');
  });
});
