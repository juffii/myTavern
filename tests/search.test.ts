import { describe, expect, it } from 'vitest';
import { checkVisitUrl, isPrivateAddress, parseDuckDuckGo, parseSearxng, SearchError, webSearch } from '../src/server/search';
import { accessOfRequest, describeAccess } from '../src/core/agent/permissions';

describe('visiting pages', () => {
  it('tells private addresses from public ones', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.0.1']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700::1111', '::ffff:8.8.8.8', '198.18.0.68']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('refuses what ST refuses before looking a name up', async () => {
    for (const url of ['ftp://example.com/', 'http://example.com:8080/', 'http://127.0.0.1/', 'http://[::1]/', 'http://localhost/', 'http://app.localhost/', 'not a url']) {
      await expect(checkVisitUrl(url), url).rejects.toBeInstanceOf(SearchError);
    }
  });
});

describe('search results', () => {
  it('reads DuckDuckGo\'s HTML page, with its redirect links undone and ads left out', () => {
    const html = `
      <div class="result results_links results_links_deep web-result ">
        <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgenshin.fandom.com%2Fwiki%2FNahida&amp;rut=x">Nahida | Genshin <b>Impact</b> Wiki</a></h2>
        <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Nahida is a playable <b>Dendro</b> character &amp; the Archon.</a>
      </div>
      <div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>
      <div class="result results_links"><a class="result__a" href="https://example.org/">Example</a></div>`;
    expect(parseDuckDuckGo(html)).toEqual([
      { title: 'Nahida | Genshin Impact Wiki', url: 'https://genshin.fandom.com/wiki/Nahida', snippet: 'Nahida is a playable Dendro character & the Archon.' },
      { title: 'Example', url: 'https://example.org/', snippet: '' },
    ]);
  });

  it('reads a SearXNG results page', () => {
    const html = `<article class="result result-default category-general"><a href="https://a.example/" class="url_header"></a>
      <h3><a href="https://a.example/page" rel="noreferrer">A <span class="highlight">page</span></a></h3><p class="content">Its <span>summary</span></p></article>`;
    expect(parseSearxng(html)).toEqual([{ title: 'A page', url: 'https://a.example/page', snippet: 'Its summary' }]);
  });

  it('needs a key for the keyed providers and an address for SearXNG', async () => {
    await expect(webSearch('tavily', 'x')).rejects.toThrow('No API key for tavily');
    await expect(webSearch('searxng', 'x')).rejects.toThrow('No SearXNG address');
    await expect(webSearch('duckduckgo', '  ')).rejects.toThrow('empty');
  });
});

describe('permissions of the web', () => {
  it('asks for a page by its site and for searching once', () => {
    expect(accessOfRequest('POST', '/api/search/visit', JSON.stringify({ url: 'https://zh.wikipedia.org/wiki/x' }))).toEqual({ target: { kind: 'web', name: 'zh.wikipedia.org' }, access: 'read' });
    expect(accessOfRequest('POST', '/api/search/web', '{"query":"x"}')).toEqual({ target: { kind: 'web', name: '' }, access: 'read' });
    expect(accessOfRequest('POST', '/api/search/tavily', '{"query":"x"}')).toEqual({ target: { kind: 'web', name: '' }, access: 'read' });
    expect(describeAccess({ kind: 'web', name: 'zh.wikipedia.org' }, 'read')).toBe('read pages from zh.wikipedia.org');
    expect(describeAccess({ kind: 'web', name: '' }, 'read')).toBe('search the web');
  });
});
