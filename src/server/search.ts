// Adapted from SillyTavern src/endpoints/search.js (AGPL-3.0): the /api/search/* routes card scripts and
// extensions call (visit, searxng, tavily, serper, serpapi, zai), plus myTavern's own web search for AI
// tools: one route over the provider chosen in the settings, with results in one shape.
import dns from 'node:dns/promises';
import net from 'node:net';
import { decode } from 'html-entities';
import { untrustedDispatcher } from './private-address';

/** Cosplay as Chrome (ST) */
export const visitHeaders: Record<string, string> = {
  'Accept': 'text/html',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.5',
  'Cache-Control': 'no-cache',
  'Pragma': 'no-cache',
  'DNT': '1',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
};

export class SearchError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

// ---- visiting a page ----------------------------------------------------------------------------

/**
 * Whether an address is one a page on the internet cannot be: loopback, private, link-local and the like.
 * 198.18.0.0/15 is not among them: proxies that answer DNS with fake addresses (Clash and the like) use it.
 */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
  if (net.isIPv4(v4)) {
    const [a, b] = v4.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const x = ip.toLowerCase();
  return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff');
}

/**
 * ST's checks on a URL to visit — http(s), the standard port, a host name that is not an IP address or
 * localhost — and, after looking the name up, none of its addresses private: a page must not reach the
 * user's own network.
 */
export async function checkVisitUrl(raw: string): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new SearchError('Invalid URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SearchError('Only http and https URLs can be visited');
  if (url.port !== '') throw new SearchError('Only URLs on the standard port can be visited');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) throw new SearchError('An IP address cannot be visited: use the site\'s name');
  if (host === 'localhost' || host.endsWith('.localhost')) throw new SearchError('localhost cannot be visited');
  let addresses: Array<{ address: string }>;
  try { addresses = await dns.lookup(host, { all: true }); } catch { throw new SearchError(`${host} could not be found`, 502); }
  if (!addresses.length || addresses.some(a => isPrivateAddress(a.address))) throw new SearchError(`${host} is on a private network and cannot be visited`);
  return url;
}

const VISIT_MAX = 10 * 1024 * 1024;
/**
 * ST's untrusted request agent: the connection itself is checked too (private-address.ts), so a name that answers
 * one address to the check above and a private one to the connection gets nowhere.
 */
const untrusted = () => ({ dispatcher: untrustedDispatcher() }) as RequestInit;
const REDIRECTS = 5;

/** A page, following redirects (each one checked), at most VISIT_MAX bytes. */
export async function visit(raw: string, signal?: AbortSignal): Promise<{ url: string; status: number; contentType: string; body: Buffer }> {
  let url = await checkVisitUrl(raw);
  for (let hop = 0; ; hop++) {
    const res = await fetch(url, { headers: visitHeaders, redirect: 'manual', signal: signal ?? AbortSignal.timeout(30000), ...untrusted() });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      if (hop >= REDIRECTS) throw new SearchError('Too many redirects', 502);
      url = await checkVisitUrl(new URL(res.headers.get('location')!, url).href);
      continue;
    }
    if (!res.ok) throw new SearchError(`The site answered ${res.status} ${res.statusText}`.trim(), 502);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > VISIT_MAX) throw new SearchError(`The page is too large (${declared} bytes)`, 502);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > VISIT_MAX) throw new SearchError(`The page is larger than ${VISIT_MAX} bytes`, 502);
      chunks.push(Buffer.from(chunk));
    }
    return { url: url.href, status: res.status, contentType: res.headers.get('content-type') ?? '', body: Buffer.concat(chunks) };
  }
}

// ---- searching ----------------------------------------------------------------------------------

export const SEARCH_PROVIDERS = ['duckduckgo', 'searxng', 'tavily', 'serper', 'serpapi', 'zai'] as const;
export type SearchProvider = (typeof SEARCH_PROVIDERS)[number];
/** the secret each provider's key is kept under (ST's SECRET_KEYS) */
export const SEARCH_KEYS: Partial<Record<SearchProvider, string>> = { tavily: 'api_key_tavily', serper: 'api_key_serper', serpapi: 'api_key_serpapi', zai: 'api_key_zai' };

export interface SearchHit { title: string; url: string; snippet: string }
export interface SearchResults { provider: SearchProvider; results: SearchHit[]; answer?: string }

async function failed(res: Response, name: string): Promise<never> {
  const text = (await res.text().catch(() => '')).slice(0, 300);
  throw new SearchError(`${name} answered ${res.status}${text ? `: ${text}` : ''}`, 502);
}

const strip = (html: string) => decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** Results of DuckDuckGo's HTML page (no key). */
export function parseDuckDuckGo(html: string): SearchHit[] {
  const out: SearchHit[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/).slice(1);
  for (const b of blocks) {
    const link = b.match(/<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) ?? b.match(/<a[^>]+href="([^"]+)"[^>]+class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    let href = decode(link[1]);
    const redirect = href.match(/[?&]uddg=([^&]+)/);
    if (redirect) href = decodeURIComponent(redirect[1]);
    if (href.startsWith('//')) href = `https:${href}`;
    if (/duckduckgo\.com\/y\.js/.test(href)) continue; // an ad
    const snippet = b.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/);
    out.push({ title: strip(link[2]), url: href, snippet: snippet ? strip(snippet[1]) : '' });
  }
  return out;
}

/** Results of a SearXNG instance's HTML page (ST's /searxng returns that page). */
export function parseSearxng(html: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const b of html.split(/<article[^>]+class="[^"]*\bresult\b/).slice(1)) {
    const link = b.match(/<h3[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const snippet = b.match(/<p[^>]+class="[^"]*content[^"]*"[^>]*>([\s\S]*?)<\/p>/);
    out.push({ title: strip(link[2]), url: decode(link[1]), snippet: snippet ? strip(snippet[1]) : '' });
  }
  return out;
}

/** A GET for SearXNG: as it is for the user's own instance, else checked like a visit, redirects included. */
async function searxngGet(url: URL, trusted: boolean): Promise<Response> {
  if (trusted) return fetch(url, { headers: visitHeaders, signal: AbortSignal.timeout(30000) });
  let target = await checkVisitUrl(url.href);
  for (let hop = 0; ; hop++) {
    const res = await fetch(target, { headers: visitHeaders, redirect: 'manual', signal: AbortSignal.timeout(30000), ...untrusted() });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) return res;
    if (hop >= REDIRECTS) throw new SearchError('Too many redirects', 502);
    target = await checkVisitUrl(new URL(location, target).href);
  }
}

/**
 * ST's SearXNG request: the main page (and its client CSS) first, as a browser would, then the search.
 * `trusted` is for the instance the user saved (often on their own computer or network); any other
 * address must be a public site, so a caller cannot use this to read pages on the user's network.
 */
export async function searxngPage(baseUrl: string, query: string, preferences?: string, categories?: string, trusted = false): Promise<string> {
  let base: URL;
  try { base = new URL(baseUrl); } catch { throw new SearchError('Invalid SearXNG address'); }
  const main = await searxngGet(base, trusted);
  if (!main.ok) await failed(main, 'SearXNG');
  const clientHref = (await main.text()).match(/href="(\/client.+\.css)"/)?.[1];
  if (clientHref) await searxngGet(new URL(clientHref, base), trusted).catch(() => undefined);
  const searchUrl = new URL('/search', base);
  searchUrl.searchParams.append('q', query);
  if (preferences) searchUrl.searchParams.append('preferences', preferences);
  if (categories) searchUrl.searchParams.append('categories', categories);
  const res = await searxngGet(searchUrl, trusted);
  if (!res.ok) await failed(res, 'SearXNG');
  return res.text();
}

/** Whether `baseUrl` is the SearXNG instance the user saved (same origin). */
export function isSavedSearxng(baseUrl: string, saved: string | undefined): boolean {
  if (!saved) return false;
  try { return new URL(baseUrl).origin === new URL(saved).origin; } catch { return false; }
}

/** The raw answers of the keyed providers, as ST's routes return them. */
export const providerRequests = {
  async tavily(key: string, query: string, includeImages = false): Promise<any> {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ query, api_key: key, search_depth: 'basic', topic: 'general', include_answer: true, include_raw_content: false, include_images: includeImages, include_image_descriptions: false, include_domains: [], max_results: 10 }),
    });
    return res.ok ? res.json() : failed(res, 'Tavily');
  },
  async serper(key: string, query: string, images = false): Promise<any> {
    const res = await fetch(images ? 'https://google.serper.dev/images' : 'https://google.serper.dev/search', {
      method: 'POST', headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(60000), body: JSON.stringify({ q: query }),
    });
    return res.ok ? res.json() : failed(res, 'Serper');
  },
  async serpapi(key: string, query: string): Promise<any> {
    const res = await fetch(`https://serpapi.com/search.json?q=${encodeURIComponent(query)}&api_key=${key}`, { signal: AbortSignal.timeout(60000) });
    return res.ok ? res.json() : failed(res, 'SerpApi');
  },
  async zai(key: string, query: string): Promise<any> {
    const res = await fetch('https://api.z.ai/api/paas/v4/web_search', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` }, signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ search_engine: 'search-prime', search_query: query }),
    });
    return res.ok ? res.json() : failed(res, 'Z.AI');
  },
};

const hit = (title: unknown, url: unknown, snippet: unknown): SearchHit => ({ title: String(title ?? '').trim(), url: String(url ?? ''), snippet: String(snippet ?? '').replace(/\s+/g, ' ').trim() });

/** One search with `provider`; `key` for the keyed ones, `searxngUrl` for SearXNG. */
export async function webSearch(provider: SearchProvider, query: string, opts: { key?: string; searxngUrl?: string } = {}): Promise<SearchResults> {
  if (!query.trim()) throw new SearchError('The query is empty');
  const needKey = SEARCH_KEYS[provider];
  if (needKey && !opts.key) throw new SearchError(`No API key for ${provider}: the author saves one in the Agent panel, under Web search`);
  switch (provider) {
    case 'duckduckgo': {
      // a GET: DuckDuckGo answers the form's POST from a program with a challenge
      const res = await fetch(`https://html.duckduckgo.com/html/?${new URLSearchParams({ q: query })}`, { headers: visitHeaders, signal: AbortSignal.timeout(30000) });
      if (!res.ok) await failed(res, 'DuckDuckGo');
      const html = await res.text();
      const results = parseDuckDuckGo(html);
      if (!results.length && (res.status === 202 || /anomaly-modal|captcha/i.test(html))) throw new SearchError('DuckDuckGo refused the search as automated; try again later, or choose another provider in the Agent panel', 502);
      return { provider, results };
    }
    case 'searxng': {
      if (!opts.searxngUrl) throw new SearchError('No SearXNG address: the author sets it in the Agent panel, under Web search');
      return { provider, results: parseSearxng(await searxngPage(opts.searxngUrl, query, undefined, undefined, true)) };
    }
    case 'tavily': {
      const d = await providerRequests.tavily(opts.key!, query);
      return { provider, answer: d.answer || undefined, results: (d.results ?? []).map((r: any) => hit(r.title, r.url, r.content)) };
    }
    case 'serper': {
      const d = await providerRequests.serper(opts.key!, query);
      return { provider, answer: d.answerBox?.answer ?? d.answerBox?.snippet ?? d.knowledgeGraph?.description, results: (d.organic ?? []).map((r: any) => hit(r.title, r.link, r.snippet)) };
    }
    case 'serpapi': {
      const d = await providerRequests.serpapi(opts.key!, query);
      return { provider, answer: d.answer_box?.answer ?? d.answer_box?.snippet ?? d.knowledge_graph?.description, results: (d.organic_results ?? []).map((r: any) => hit(r.title, r.link, r.snippet)) };
    }
    case 'zai': {
      const d = await providerRequests.zai(opts.key!, query);
      return { provider, results: (d.search_result ?? []).map((r: any) => hit(r.title, r.link, r.content)) };
    }
  }
  throw new SearchError(`Unknown search provider ${provider}`);
}
