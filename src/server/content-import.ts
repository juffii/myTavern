/**
 * SillyTavern's "Import content from external URL" (src/endpoints/content-manager.js `/importURL` and
 * `/importUUID`): a character card or lorebook from Chub, JanitorAI (JannyAI), Pygmalion.chat,
 * AICharacterCards.com, RisuRealm or Perchance, by link or by ID, downloaded here and handed to the page
 * as a file, with `X-Custom-Content-Type: character | lorebook` saying which import takes it.
 *
 * ST takes a direct link from other sites only when its host is in `whitelistImportDomains`; myTavern takes a
 * direct link to a PNG or JSON card, or a JSON lorebook, from any site, as it did before these sources.
 */
import zlib from 'node:zlib';
import sharp from 'sharp';
import sanitize from 'sanitize-filename';
import { writeCardToPng } from './png';

const USER_AGENT = 'SillyTavern';
const TIMEOUT = 60_000;
const MAX_SIZE = 50 * 1024 * 1024;

export interface Downloaded {
  buffer: Buffer;
  fileName: string;
  fileType: string;
}
export type ContentType = 'character' | 'lorebook';

/** An error with the status the endpoint answers (ST answers 404 for a link it cannot use). */
export class ContentError extends Error {
  constructor(readonly status: 400 | 404 | 413 | 415 | 500 | 502, message: string) {
    super(message);
  }
}

const get = (url: string, init: RequestInit = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });

async function bytes(res: Response): Promise<Buffer> {
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_SIZE) throw new ContentError(413, 'File too large');
  return buf;
}

async function failed(res: Response, site: string, what: string): Promise<never> {
  console.error(`${site} returned error`, res.status, res.statusText, await res.text().catch(() => ''));
  throw new ContentError(502, what);
}

/** ST's write(): card JSON into a picture; the picture is made a PNG first (ST reads it with Jimp). */
async function cardPng(image: Buffer, card: object): Promise<Buffer> {
  const png = image.subarray(1, 4).toString('latin1') === 'PNG' ? image : await sharp(image).png().toBuffer();
  return writeCardToPng(png, card);
}

// ---- the sources ----------------------------------------------------------------------------------------

export async function downloadChubLorebook(id: string): Promise<Downloaded> {
  const [lorebooks, creatorName, projectName] = id.split('/');
  const result = await get(`https://api.chub.ai/api/${lorebooks}/${creatorName}/${projectName}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } });
  if (!result.ok) await failed(result, 'Chub', 'Failed to fetch lorebook metadata');
  const metadata: any = await result.json();
  const projectId = metadata.node?.id;
  if (!projectId) throw new ContentError(404, 'Project ID not found in lorebook metadata');
  const download = await get(`https://api.chub.ai/api/v4/projects/${projectId}/repository/files/raw%252Fsillytavern_raw.json/raw`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } });
  if (!download.ok) await failed(download, 'Chub', 'Failed to download lorebook');
  return { buffer: await bytes(download), fileName: `${sanitize(projectName ?? '')}.json`, fileType: download.headers.get('content-type') || 'application/json' };
}

export async function downloadChubCharacter(id: string, defaultAvatar: () => Promise<Buffer>): Promise<Downloaded> {
  const [creatorName, projectName] = id.split('/');
  const result = await get(`https://api.chub.ai/api/characters/${creatorName}/${projectName}?full=true`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } });
  if (!result.ok) await failed(result, 'Chub', 'Failed to fetch character metadata');
  const metadata: any = await result.json();
  const { definition, topics } = metadata.node;
  const card = {
    data: {
      name: definition.name,
      description: definition.personality,
      personality: definition.tavern_personality,
      scenario: definition.scenario,
      first_mes: definition.first_message,
      mes_example: definition.example_dialogs,
      creator_notes: definition.description,
      system_prompt: definition.system_prompt,
      post_history_instructions: definition.post_history_instructions,
      alternate_greetings: definition.alternate_greetings,
      tags: topics,
      creator: creatorName,
      character_version: '',
      character_book: definition.embedded_lorebook,
      extensions: definition.extensions,
    },
    spec: 'chara_card_v2',
    spec_version: '2.0',
  };
  let image = await defaultAvatar();
  const imageUrl = metadata.node?.max_res_url;
  if (imageUrl) {
    const picture = await get(imageUrl).catch(() => null);
    if (picture?.ok) image = await bytes(picture);
  }
  return { buffer: await cardPng(image, card), fileName: `${sanitize(String(card.data.name ?? ''))}.png`, fileType: 'image/png' };
}

export async function downloadPygmalionCharacter(id: string): Promise<Downloaded> {
  const result = await get(`https://server.pygmalion.chat/api/export/character/${id}/v2`);
  if (!result.ok) await failed(result, 'Pygsite', 'Failed to download character');
  const json: any = await result.json();
  const character = json?.character;
  if (!character || typeof character !== 'object') throw new ContentError(502, 'Failed to download character');
  try {
    const avatarUrl = character?.data?.avatar;
    if (!avatarUrl) throw new Error('Failed to download avatar');
    const avatar = await get(avatarUrl);
    return { buffer: await cardPng(await bytes(avatar), character), fileName: `${sanitize(id)}.png`, fileType: 'image/png' };
  } catch (err) {
    console.error('Failed to download avatar, using JSON instead', err);
    return { buffer: Buffer.from(JSON.stringify(json)), fileName: `${sanitize(id)}.json`, fileType: 'application/json' };
  }
}

/** JannyAI's download API (behind Cloudflare's bot protection: a server in a data centre may be refused). */
export async function downloadJannyCharacter(uuid: string): Promise<Downloaded> {
  const result = await get('https://api.jannyai.com/api/v1/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ characterId: uuid }) });
  if (result.ok) {
    const download: any = await result.json();
    if (download.status === 'ok') {
      const image = await get(download.downloadUrl);
      return { buffer: await bytes(image), fileName: `${sanitize(uuid)}.png`, fileType: image.headers.get('content-type') || 'image/png' };
    }
    console.error('Janny failed to download', download);
  } else {
    console.error('Janny returned error', result.statusText, await result.text().catch(() => ''));
  }
  throw new ContentError(502, 'Failed to download character');
}

export async function downloadAICCCharacter(id: string): Promise<Downloaded> {
  const response = await get(`https://aicharactercards.com/wp-json/pngapi/v1/image/${id}`);
  if (!response.ok) throw new ContentError(502, `Failed to download character: ${response.statusText}`);
  return { buffer: await bytes(response), fileName: `${sanitize(id)}.png`, fileType: response.headers.get('content-type') || 'image/png' };
}

export async function downloadRisuCharacter(uuid: string): Promise<Downloaded> {
  const result = await get(`https://realm.risuai.net/api/v1/download/png-v3/${uuid}?non_commercial=true`);
  if (!result.ok) await failed(result, 'RisuAI', 'Failed to download character');
  return { buffer: await bytes(result), fileName: `${sanitize(uuid)}.png`, fileType: 'image/png' };
}

export async function downloadPerchanceCharacter(slug: string, defaultAvatar: () => Promise<Buffer>): Promise<Downloaded> {
  const charUrl = `https://user.uploads.dev/file/${slug}`;
  const result = await get(charUrl, { headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT } });
  if (!result.ok) await failed(result, 'Perchance', 'Failed to download character');
  const unpacked = zlib.gunzipSync(await bytes(result));
  const perchance = unpacked.length ? JSON.parse(unpacked.toString())?.addCharacter : null;
  if (!perchance) throw new ContentError(502, 'Failed to download character: Invalid Perchance character data');
  const avatarUrl: string | undefined = perchance.avatar?.url;
  const isBase64 = !!avatarUrl?.startsWith('data:image/');
  const data = {
    name: perchance.name || 'Unnamed Perchance Character',
    first_mes: '',
    tags: [],
    description: perchance.roleInstruction || '',
    creator: perchance.metaTitle || '',
    creator_notes: perchance.metaDescription || '',
    alternate_greetings: [],
    character_version: '',
    mes_example: '',
    post_history_instructions: '',
    system_prompt: '',
    scenario: '',
    personality: perchance.reminderMessage || '',
    extensions: {
      perchance_data: {
        slug,
        char_url: charUrl,
        uuid: perchance.uuid || null,
        avatar_url: isBase64 ? null : (avatarUrl || null),
        folder_path: perchance.folderPath || null,
        folder_name: perchance.folderName || null,
        custom_data: perchance.customData || {},
      },
    },
  };
  let image = await defaultAvatar();
  if (isBase64) image = Buffer.from(avatarUrl!.split(',')[1] ?? '', 'base64');
  else if (avatarUrl && URL.canParse(avatarUrl)) {
    const avatar = await get(avatarUrl, { headers: { 'User-Agent': USER_AGENT } }).catch(() => null);
    if (avatar?.ok) image = await bytes(avatar);
    else console.warn('Failed to fetch Perchance avatar; download it by hand and assign it to the character:', avatarUrl);
  }
  return { buffer: await cardPng(image, { spec: 'chara_card_v2', spec_version: '2.0', data }), fileName: `${data.name}.png`, fileType: 'image/png' };
}

/** A direct link: a PNG or JSON character card, or a JSON lorebook (one with entries and no card spec). */
export async function downloadDirect(url: string): Promise<{ result: Downloaded; type: ContentType }> {
  const res = await get(url);
  if (!res.ok) throw new ContentError(502, `Download failed: HTTP ${res.status}`);
  const buffer = await bytes(res);
  const png = buffer.subarray(1, 4).toString('latin1') === 'PNG';
  let type: ContentType = 'character';
  if (!png) {
    try {
      const json = JSON.parse(buffer.toString('utf8'));
      if (json?.entries && !json?.spec) type = 'lorebook';
    } catch {
      throw new ContentError(415, 'The link is not a character card (PNG/JSON) or a lorebook (JSON)');
    }
  }
  const base = sanitize(decodeURIComponent(new URL(res.url || url).pathname.split('/').pop() || 'import').replace(/\.[^.]+$/, '')) || 'import';
  return { result: { buffer, fileName: `${base}.${png ? 'png' : 'json'}`, fileType: png ? 'image/png' : 'application/json' }, type };
}

// ---- reading links and IDs --------------------------------------------------------------------------------

/** ST parseChubUrl: `characters/<creator>/<name>`, `lorebooks/<creator>/<name>` or `<creator>/<name>`, with or without the site. */
export function parseChubUrl(str: string): { id: string; type: ContentType } | null {
  const parts = str.split('/');
  let domainIndex = -1;
  parts.forEach((part, index) => {
    if (['www.chub.ai', 'chub.ai', 'www.characterhub.org', 'characterhub.org'].includes(part)) domainIndex = index;
  });
  const clean = domainIndex !== -1 ? parts.slice(domainIndex + 1) : parts;
  if (clean.length < 2) return null;
  const first = clean[0].toLowerCase();
  if (first === 'characters' || first === 'lorebooks') {
    const type = first === 'characters' ? 'character' : 'lorebook';
    return { id: type === 'character' ? clean.slice(1).join('/') : clean.join('/'), type };
  }
  return clean.length === 2 ? { id: clean.join('/'), type: 'character' } : null;
}

/** ST parseAICC: the last two path segments (author/character). */
export function parseAICC(url: string): string | null {
  const parts = (URL.canParse(url) ? new URL(url).pathname : url).split('/').filter(Boolean);
  return parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : null;
}

/** ST parseRisuUrl: https://realm.risuai.net/character/<uuid> */
export function parseRisuUrl(url: string): string | null {
  return url.match(/^https?:\/\/realm\.risuai\.net\/character\/([a-f0-9-]+)\/?$/i)?.[1] ?? null;
}

/** ST parsePerchanceSlug: the part after `~` (`<hash>.gz`). */
export const parsePerchanceSlug = (url: string): string => url?.split('~')[1] || '';
/** ST isPerchanceUUID: `Name~<32 hex>.gz` */
export const isPerchanceUUID = (uuid: string): boolean => /^\w+~[a-f0-9]{32}\.gz$/.test(uuid ?? '');
/** ST getUuidFromUrl */
export const uuidFromUrl = (url: string): string | null => url.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/)?.[0] ?? null;

const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname : '');

/** ST /api/content/importURL: which source a link is, and its download. */
export async function importFromUrl(url: string, defaultAvatar: () => Promise<Buffer>): Promise<{ result: Downloaded; type: ContentType }> {
  const host = hostOf(url);
  if (!host) throw new ContentError(400, 'Invalid URL');
  const needed = <T>(value: T | null | ''): T => {
    if (!value) throw new ContentError(404, 'Not Found');
    return value;
  };
  if (host.includes('pygmalion.chat')) return { type: 'character', result: await downloadPygmalionCharacter(needed(uuidFromUrl(url))) };
  if (host.includes('janitorai')) return { type: 'character', result: await downloadJannyCharacter(needed(uuidFromUrl(url))) };
  if (host.includes('aicharactercards.com')) return { type: 'character', result: await downloadAICCCharacter(needed(parseAICC(url))) };
  if (host.includes('chub.ai') || host.includes('characterhub.org')) {
    const chub = needed(parseChubUrl(url));
    console.info(`Downloading chub ${chub.type}:`, chub.id);
    return { type: chub.type, result: chub.type === 'character' ? await downloadChubCharacter(chub.id, defaultAvatar) : await downloadChubLorebook(chub.id) };
  }
  if (host.includes('realm.risuai.net')) return { type: 'character', result: await downloadRisuCharacter(needed(parseRisuUrl(url))) };
  if (host.includes('perchance.org')) return { type: 'character', result: await downloadPerchanceCharacter(needed(parsePerchanceSlug(url)), defaultAvatar) };
  if (!['http:', 'https:'].includes(new URL(url).protocol)) throw new ContentError(400, 'Only HTTP and HTTPS URLs are allowed');
  return downloadDirect(url);
}

/** ST /api/content/importUUID: an ID of JanitorAI, Pygmalion, AICC (`AICC/<author>/<card>`), Perchance or Chub. */
export async function importFromUuid(uuid: string, defaultAvatar: () => Promise<Buffer>): Promise<{ result: Downloaded; type: ContentType }> {
  const isJanny = uuid.includes('_character');
  const type: ContentType = uuid.includes('lorebook') ? 'lorebook' : 'character';
  if (!isJanny && uuid.length === 36) return { type, result: await downloadPygmalionCharacter(uuid) };
  if (isJanny) return { type, result: await downloadJannyCharacter(uuid.split('_')[0]) };
  if (uuid.startsWith('AICC/')) {
    const [, author, card] = uuid.split('/');
    return { type, result: await downloadAICCCharacter(`${author}/${card}`) };
  }
  if (isPerchanceUUID(uuid)) return { type, result: await downloadPerchanceCharacter(parsePerchanceSlug(uuid), defaultAvatar) };
  return { type, result: type === 'character' ? await downloadChubCharacter(uuid, defaultAvatar) : await downloadChubLorebook(uuid) };
}
