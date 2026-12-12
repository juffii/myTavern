import { describe, expect, it } from 'vitest';
import { stLibBundle } from '../src/server/st';

describe("ST's /lib.js", () => {
  it('takes the libraries the page has from the page, and bundles every one only when asked', async () => {
    const [shared, standalone] = await Promise.all([stLibBundle(), stLibBundle(true)]);
    // the page's copies, with the complete bundle for a document that has no app page
    expect(shared).toContain('__myTavernPageLibs');
    expect(shared).toContain('import("/lib.js?standalone")');
    expect(standalone).not.toContain('__myTavernPageLibs');
    expect(standalone).not.toContain('/lib.js?standalone');
    // lodash, moment, showdown, Handlebars, yaml and highlight.js's common languages are not in it twice
    expect(standalone.length - shared.length).toBeGreaterThan(500_000);
    // a language of the whole highlight.js that the page's common set lacks (GML) is still there; one of the
    // common set (Python) comes with the page's instance
    expect(shared).toContain('phy_particle_data_flag_typeflags');
    expect(standalone).toContain('phy_particle_data_flag_typeflags');
    expect(shared).not.toContain('__debug__');
    expect(standalone).toContain('__debug__');
    for (const name of ['lodash', 'Fuse', 'DOMPurify', 'hljs', 'Handlebars', 'Popper', 'Readability', 'isProbablyReaderable', 'yaml', 'chevrotain', 'initLibraryShims']) {
      expect(shared).toMatch(new RegExp(`\\bas ${name}\\b`));
    }
  }, 60_000);

  it('builds each form once', () => {
    expect(stLibBundle()).toBe(stLibBundle());
    expect(stLibBundle(true)).toBe(stLibBundle(true));
    expect(stLibBundle()).not.toBe(stLibBundle(true));
  });
});
