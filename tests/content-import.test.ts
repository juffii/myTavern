import { afterEach, describe, expect, it, vi } from 'vitest';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { importFromUrl, importFromUuid, isPerchanceUUID, parseAICC, parseChubUrl, parsePerchanceSlug, parseRisuUrl, uuidFromUrl } from '../src/server/content-import';
import { readCardFromPng } from '../src/server/png';

const png = () => sharp({ create: { width: 2, height: 2, channels: 3, background: '#f00' } }).png().toBuffer();
const defaultAvatar = png;

/** fetch answered by URL; every request is recorded. */
function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(`${init?.method ?? 'GET'} ${url}`);
    const route = routes[url];
    if (!route) return new Response('nope', { status: 404 });
    const res = await route();
    Object.defineProperty(res, 'url', { value: url });
    return res;
  });
  return seen;
}
afterEach(() => vi.unstubAllGlobals());

describe('ST content import: links and IDs', () => {
  it('reads Chub, AICC, RisuRealm, Perchance and UUID links as ST does', () => {
    expect(parseChubUrl('https://chub.ai/characters/Anonymous/example-character')).toEqual({ id: 'Anonymous/example-character', type: 'character' });
    expect(parseChubUrl('https://www.characterhub.org/lorebooks/bartleby/example-lorebook')).toEqual({ id: 'lorebooks/bartleby/example-lorebook', type: 'lorebook' });
    expect(parseChubUrl('Anonymous/example-character')).toEqual({ id: 'Anonymous/example-character', type: 'character' });
    expect(parseChubUrl('https://chub.ai/')).toBeNull();
    expect(parseAICC('https://aicharactercards.com/character-cards/aicharcards/the-game-master/')).toBe('aicharcards/the-game-master');
    expect(parseRisuUrl('https://realm.risuai.net/character/3ca54c71-6efe-46a2-b9d0-4f62df23d712')).toBe('3ca54c71-6efe-46a2-b9d0-4f62df23d712');
    expect(parseRisuUrl('https://realm.risuai.net/other/3ca54c71')).toBeNull();
    expect(isPerchanceUUID('Loreena~cb3a1b531477378db7cad0148ba62d71.gz')).toBe(true);
    expect(parsePerchanceSlug('https://perchance.org/ai-character-chat?data=Loreena~cb3a1b531477378db7cad0148ba62d71.gz')).toBe('cb3a1b531477378db7cad0148ba62d71.gz');
    expect(uuidFromUrl('https://janitorai.com/characters/ddd1498a-a370-4136-b138-a8cd9461fdfe_character-aqua')).toBe('ddd1498a-a370-4136-b138-a8cd9461fdfe');
  });

  it('builds a Chub character into a PNG card with its picture', async () => {
    const picture = await png();
    stubFetch({
      'https://api.chub.ai/api/characters/Anonymous/aqua?full=true': () => Response.json({ node: { max_res_url: 'https://avatars.charhub.io/aqua.png', topics: ['comedy'], definition: { name: 'Aqua', personality: 'Goddess', first_message: 'Hi', description: 'notes', alternate_greetings: [], extensions: {} } } }),
      'https://avatars.charhub.io/aqua.png': () => new Response(new Uint8Array(picture)),
    });
    const { type, result } = await importFromUrl('https://chub.ai/characters/Anonymous/aqua', defaultAvatar);
    expect(type).toBe('character');
    expect(result).toMatchObject({ fileName: 'Aqua.png', fileType: 'image/png' });
    expect(readCardFromPng(result.buffer).data).toMatchObject({ name: 'Aqua', description: 'Goddess', first_mes: 'Hi', creator_notes: 'notes', creator: 'Anonymous', tags: ['comedy'] });
  });

  it('downloads a Chub lorebook by ID', async () => {
    const seen = stubFetch({
      'https://api.chub.ai/api/lorebooks/bartleby/book': () => Response.json({ node: { id: 42 } }),
      'https://api.chub.ai/api/v4/projects/42/repository/files/raw%252Fsillytavern_raw.json/raw': () => Response.json({ entries: {} }),
    });
    const { type, result } = await importFromUuid('lorebooks/bartleby/book', defaultAvatar);
    expect(type).toBe('lorebook');
    expect(result.fileName).toBe('book.json');
    expect(seen).toHaveLength(2);
  });

  it('takes JanitorAI, Pygmalion, AICC and Perchance IDs to their sites', async () => {
    const seen = stubFetch({
      'https://api.jannyai.com/api/v1/download': () => Response.json({ status: 'ok', downloadUrl: 'https://cdn.example/janny.png' }),
      'https://cdn.example/janny.png': async () => new Response(new Uint8Array(await png()), { headers: { 'content-type': 'image/png' } }),
      'https://aicharactercards.com/wp-json/pngapi/v1/image/aicharcards/the-game-master': async () => new Response(new Uint8Array(await png())),
      'https://user.uploads.dev/file/cb3a1b531477378db7cad0148ba62d71.gz': () => new Response(new Uint8Array(zlib.gzipSync(JSON.stringify({ addCharacter: { name: 'Loreena', roleInstruction: 'A bard' } })))),
    });
    expect((await importFromUuid('ddd1498a-a370-4136-b138-a8cd9461fdfe_character-aqua', defaultAvatar)).result.fileName).toBe('ddd1498a-a370-4136-b138-a8cd9461fdfe.png');
    expect((await importFromUuid('AICC/aicharcards/the-game-master', defaultAvatar)).result.fileName).toBe('aicharcardsthe-game-master.png');
    const perchance = await importFromUuid('Loreena~cb3a1b531477378db7cad0148ba62d71.gz', defaultAvatar);
    expect(readCardFromPng(perchance.result.buffer).data).toMatchObject({ name: 'Loreena', description: 'A bard' });
    expect(seen[0]).toBe('POST https://api.jannyai.com/api/v1/download');
  });

  it('takes a direct link from any site, as a card or a lorebook', async () => {
    stubFetch({
      'https://files.example/My%20Card.json': () => Response.json({ spec: 'chara_card_v2', data: { name: 'X' } }),
      'https://files.example/world.json': () => Response.json({ entries: { 0: {} } }),
      'https://files.example/page.html': () => new Response('<html>'),
    });
    expect(await importFromUrl('https://files.example/My%20Card.json', defaultAvatar)).toMatchObject({ type: 'character', result: { fileName: 'My Card.json' } });
    expect((await importFromUrl('https://files.example/world.json', defaultAvatar)).type).toBe('lorebook');
    await expect(importFromUrl('https://files.example/page.html', defaultAvatar)).rejects.toMatchObject({ status: 415 });
    await expect(importFromUrl('https://chub.ai/', defaultAvatar)).rejects.toMatchObject({ status: 404 });
  });
});
