/**
 * SillyTavern's character card import (src/endpoints/characters.js `/import` and its importers, src/charx.js,
 * src/byaf.js, sprites.js importRisuSprites): PNG and JSON cards (V1, V2/V3, Pygmalion's gradio JSON), YAML,
 * CHARX (a ZIP with card.json and its assets) and BYAF (Backyard AI's archive with its scenarios). What a file
 * carries besides the card lands where ST puts it, which is where myTavern keeps the same data: sprites in the
 * character's expression folder (`characters/<name>/`), CHARX backgrounds in `characters/<name>/backgrounds/`,
 * other CHARX images and BYAF chat backgrounds in `user/images/…`, BYAF scenarios as chats of the character.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import sanitizePackage from 'sanitize-filename';
import YAML from 'yaml';
import { unzipSync } from 'fflate';
import { humanizedDateTime } from '../core/st/chat';
import { normalizeCard } from '../core/st/card';
import type { Character } from '../core/st/types';
import { readCardFromPng } from './png';
import { buildCardJson, safeJoin, sanitizeFileName } from './stdata';
import { charaFormatData } from './st-characters';

/** The formats ST's /api/characters/import takes (`file_type`). */
export const CARD_FORMATS = ['png', 'json', 'yaml', 'yml', 'charx', 'byaf'] as const;

const isPng = (buf: Buffer) => buf.subarray(1, 4).toString('latin1') === 'PNG';

/** The format of an uploaded card file: its extension, as ST's client takes it, else PNG bytes. */
export function cardFormat(fileName: string, buf: Buffer): string {
  const ext = fileName.match(/\.(\w+)$/)?.[1]?.toLowerCase();
  if (ext && (CARD_FORMATS as readonly string[]).includes(ext)) return ext;
  return isPng(buf) ? 'png' : 'json';
}

/** A picture as PNG: ST's writeCharacterData reads any image (Jimp) and writes a PNG. */
async function asPng(image: Buffer): Promise<Buffer> {
  return isPng(image) ? image : sharp(image).png().toBuffer();
}

// ---- ZIP (ST util.js extractFileFromZipBuffer / extractFilesFromZipBuffer, over fflate) ---------------------

/** ST normalizeZipEntryPath: a ZIP entry path with forward slashes, no leading `./` or `/`; null when it leaves the archive. */
export function normalizeZipEntryPath(entryName: unknown): string | null {
  if (typeof entryName !== 'string') return null;
  let normalized = entryName.replace(/\\/g, '/').trim();
  if (!normalized) return null;
  normalized = path.posix.normalize(normalized.replace(/^\.\/+/g, ''));
  if (!normalized || normalized === '.' || normalized.startsWith('..')) return null;
  return normalized.startsWith('/') ? normalized.slice(1) : normalized;
}

/** ST charx.js findZipStart: self-extracting archives keep the ZIP after their program. */
function findZipStart(buf: Buffer): Buffer {
  const index = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  return index > 0 ? buf.subarray(index) : buf;
}

function unzip(buf: Buffer, wanted: (name: string) => boolean): Array<[string, Buffer]> {
  try {
    const files = unzipSync(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { filter: file => wanted(file.name) });
    return Object.entries(files).map(([name, data]) => [name, Buffer.from(data)]);
  } catch (err) {
    console.warn(`Error opening ZIP file: ${(err as Error).message}`);
    return [];
  }
}

/** ST extractFileFromZipBuffer: the first entry whose path ends with `suffix` (macOS metadata left out). */
export function extractFileFromZip(buf: Buffer, suffix: string): Buffer | null {
  return unzip(buf, name => name.endsWith(suffix) && !name.startsWith('__MACOSX'))[0]?.[1] ?? null;
}

/** ST extractFilesFromZipBuffer: the entries at these paths, by normalized path. */
export function extractFilesFromZip(buf: Buffer, names: string[]): Map<string, Buffer> {
  const targets = new Set(names.map(normalizeZipEntryPath).filter((n): n is string => !!n));
  const out = new Map<string, Buffer>();
  if (!targets.size) return out;
  for (const [name, data] of unzip(buf, entry => targets.has(normalizeZipEntryPath(entry) ?? ''))) {
    const key = normalizeZipEntryPath(name)!;
    if (!out.has(key)) out.set(key, data);
  }
  return out;
}

// ---- where a card's files go ---------------------------------------------------------------------------

export interface ImportTarget {
  /** the card's file name, without `.png` */
  fileName: string;
  /** an existing card is being replaced (ST's preserved_name): BYAF brings no chats or pictures then */
  preserved: boolean;
  /** `characters`: cards, and each character's expression folder */
  charactersDir: string;
  /** `user/images` */
  userImagesDir: string;
  /** the chats folder of the card */
  chatDir: string;
  /** the persona name a BYAF chat's own messages get */
  userName: string;
}

export interface ParsedCard {
  /** the card JSON, as ST's importer has it before writing */
  raw: any;
  /** its picture (any image format); none: the default avatar */
  image?: Buffer;
  /** the name its card file is named after, when not the character's name */
  fileName?: string;
  /** writes what the file carried besides the card; may change `raw` (BYAF's first chat), so it runs before the card is written */
  extras?: (target: ImportTarget) => Promise<void>;
}

const writeFile = async (full: string, data: Buffer | string) => {
  await fsp.mkdir(path.dirname(full), { recursive: true });
  await fsp.writeFile(full, data);
};

/** ST getUniqueName: `base`, else `base (1)`, `base (2)`… */
function uniqueName(base: string, exists: (name: string) => boolean): string {
  for (let i = 0; i < 1000; i++) {
    const name = i === 0 ? base : `${base} (${i})`;
    if (!exists(name)) return name;
  }
  return `${base} (${Date.now()})`;
}

/** ST importRisuSprites: a RisuAI card's emotion images (base64 in its extensions) become the character's sprites. */
export async function importRisuSprites(charactersDir: string, card: any): Promise<number> {
  const name = card?.data?.name;
  const risu = card?.data?.extensions?.risuai;
  if (!risu || !name) return 0;
  const images: Array<[string, string]> = [...(Array.isArray(risu.additionalAssets) ? risu.additionalAssets : []), ...(Array.isArray(risu.emotions) ? risu.emotions : [])];
  if (!images.length) return 0;
  const folder = sanitizeFileName(String(name));
  const dir = safeJoin(charactersDir, folder);
  await fsp.mkdir(dir, { recursive: true });
  const existing = (await fsp.readdir(dir)).map(f => path.parse(f).name);
  let written = 0;
  for (const [label, base64] of images) {
    if (!label || typeof base64 !== 'string' || existing.includes(String(label))) continue;
    await fsp.writeFile(safeJoin(dir, sanitizeFileName(`${label}.png`)), Buffer.from(base64, 'base64'));
    written++;
  }
  // the pictures are in the sprites folder now, as in ST
  delete risu.additionalAssets;
  delete risu.emotions;
  return written;
}

/** ST unsetPrivateFields: a shared card does not bring its favorite mark or chat name. */
function unsetPrivateFields(card: any): void {
  card.fav = false;
  card.data ??= {};
  card.data.extensions ??= {};
  card.data.extensions.fav = false;
  delete card.chat;
}

/** ST convertToV2: a V1 card (top-level fields only) through the character form, as ST's own create does. */
async function convertToV2(char: Record<string, any>): Promise<any> {
  const result = await charaFormatData({
    json_data: JSON.stringify(char),
    ch_name: char.name, description: char.description, personality: char.personality, scenario: char.scenario,
    first_mes: char.first_mes, mes_example: char.mes_example, creator_notes: char.creatorcomment,
    talkativeness: char.talkativeness, fav: char.fav, creator: char.creator, tags: char.tags,
    depth_prompt_prompt: char.depth_prompt_prompt, depth_prompt_depth: char.depth_prompt_depth, depth_prompt_role: char.depth_prompt_role,
  }, async () => null);
  result.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;
  result.create_date = char.create_date;
  return result;
}

const stripNotesPlaceholder = (notes: unknown) => (typeof notes === 'string' ? notes.replace('Creator\'s notes go here.', '') : notes);

/** ST's V1 import fields: what a card without `spec` becomes. */
function v1Fields(json: any, name: string): Record<string, any> {
  return {
    name,
    description: json.description ?? '',
    creatorcomment: json.creatorcomment ?? stripNotesPlaceholder(json.creator_notes) ?? '',
    personality: json.personality ?? '',
    first_mes: json.first_mes ?? '',
    avatar: 'none',
    chat: `${name} - ${humanizedDateTime()}`,
    mes_example: json.mes_example ?? '',
    scenario: json.scenario ?? '',
    create_date: new Date().toISOString(),
    talkativeness: json.talkativeness ?? 0.5,
    creator: json.creator ?? '',
    tags: json.tags ?? '',
  };
}

/** A V2/V3 card (with `spec`) as ST's PNG and JSON importers take it. */
function specCard(json: any): ParsedCard['raw'] {
  if (json.data?.name) json.data.name = sanitizeFileName(json.data.name);
  json.name = sanitizeFileName(json.data?.name || json.name || '');
  unsetPrivateFields(json);
  delete json.json_data;
  json.create_date = new Date().toISOString();
  return json;
}

/** ST importFromJson / importFromPng: a card's JSON, of any version ST reads. */
async function cardFromJson(json: any): Promise<any> {
  if (!json || typeof json !== 'object') throw new Error('Unknown character card format');
  if (json.spec !== undefined) return specCard(json);
  if (json.name !== undefined) return convertToV2(v1Fields(json, sanitizeFileName(json.name)));
  if (json.char_name !== undefined) {
    // Pygmalion's gradio notepad
    const name = sanitizeFileName(json.char_name);
    return convertToV2({
      ...v1Fields({ ...json, description: json.char_persona, first_mes: json.char_greeting, mes_example: json.example_dialogue, scenario: json.world_scenario, personality: '' }, name),
    });
  }
  throw new Error('Unknown character card format');
}

const risuExtras = (raw: any): ParsedCard['extras'] => async target => {
  const written = await importRisuSprites(target.charactersDir, raw);
  if (written) console.info(`RisuAI: wrote ${written} sprites for ${raw.data.name}`);
};

// ---- CHARX (src/charx.js) ---------------------------------------------------------------------------------

// 'embeded://' is intentional: RisuAI exports use this misspelling
const CHARX_URI_PREFIXES = ['embeded://', 'embedded://', '__asset:'];
const CHARX_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'apng', 'avif', 'bmp', 'jfif']);

interface CharXAsset { type: string; name: string; ext: string; zipPath: string; order: number; storageCategory?: 'sprite' | 'background' | 'misc'; baseName?: string }

const extString = (ext: unknown) => (typeof ext === 'string' ? ext.trim().toLowerCase().replace(/^\./, '') : '');

function charxZipPath(uri: unknown): string | null {
  if (typeof uri !== 'string' || !uri.trim()) return null;
  const trimmed = uri.trim();
  const prefix = CHARX_URI_PREFIXES.find(p => trimmed.toLowerCase().startsWith(p));
  return prefix ? normalizeZipEntryPath(trimmed.slice(prefix.length)) : null;
}

/** ST getCharXAssetBaseName: lowercase, other characters collapsed to `_` (`-` for sprites, which ST's expression labels split on). */
function charxBaseName(name: string, fallback: string, hyphens: boolean): string {
  const sep = hyphens ? '-' : '_';
  const base = String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, sep).replace(new RegExp(`^${sep}|${sep}$`, 'g'), '');
  return (base ? sanitizePackage(base) || fallback : fallback).toLowerCase();
}

/** ST CharXParser: card.json, its picture (the `icon` asset named main, else the first) and the assets to keep. */
export function parseCharX(data: Buffer): { card: any; icon: Buffer | null; assets: CharXAsset[]; buffers: Map<string, Buffer> } {
  const zip = findZipStart(data);
  const cardBuffer = extractFileFromZip(zip, 'card.json');
  if (!cardBuffer) throw new Error('Failed to extract card.json from CharX file');
  const card = JSON.parse(cardBuffer.toString());
  if (card.spec === undefined) throw new Error('Invalid CharX card file: missing spec field');
  const embedded: CharXAsset[] = (Array.isArray(card?.data?.assets) ? card.data.assets : []).map((asset: any, order: number) => {
    const zipPath = asset ? charxZipPath(asset.uri) : null;
    if (!zipPath) return null;
    return { type: typeof asset.type === 'string' ? asset.type.toLowerCase() : '', name: typeof asset.name === 'string' ? asset.name : '', ext: extString(asset.ext) || extString(path.extname(zipPath)), zipPath, order };
  }).filter(Boolean);
  const icons = embedded.filter(a => a.type === 'icon' && CHARX_IMAGE_EXTENSIONS.has(a.ext));
  const icon = icons.find(a => a.name?.toLowerCase() === 'main') ?? icons[0];
  const assets = embedded.filter(a => CHARX_IMAGE_EXTENSIONS.has(a.ext) && a.type !== 'icon' && a.type !== 'user_icon').map(a => {
    const storageCategory = ['emotion', 'expression'].includes(a.type) ? 'sprite' as const : a.type === 'background' ? 'background' as const : 'misc' as const;
    // a name that ends in an image extension loses it: "image.png" with ext png is "image", not "image.png.png"
    const known = [a.ext, ...CHARX_IMAGE_EXTENSIONS].find(ext => a.name.toLowerCase().endsWith(`.${ext}`));
    const name = known ? a.name.slice(0, -(known.length + 1)) : a.name;
    return { ...a, storageCategory, baseName: charxBaseName(name, `${storageCategory}-${a.order}`, storageCategory === 'sprite') };
  });
  const paths = [...new Set([icon?.zipPath, ...assets.map(a => a.zipPath)].filter((p): p is string => !!p))];
  const buffers = extractFilesFromZip(zip, paths);
  return { card, icon: icon ? buffers.get(icon.zipPath) ?? null : null, assets, buffers };
}

/** ST persistCharXAssets: sprites to the character's folder, backgrounds to its `backgrounds` folder, the rest to `user/images/<name>`. */
export async function persistCharXAssets(assets: CharXAsset[], buffers: Map<string, Buffer>, charactersDir: string, userImagesDir: string, characterFolder: string): Promise<{ sprites: number; backgrounds: number; misc: number }> {
  const summary = { sprites: 0, backgrounds: 0, misc: 0 };
  const folder = sanitizeFileName(characterFolder);
  // a file of the same name with another extension is replaced, as an uploaded sprite replaces one
  const replace = async (dir: string, base: string, data: Buffer, ext: string) => {
    await fsp.mkdir(dir, { recursive: true });
    for (const f of await fsp.readdir(dir, { withFileTypes: true })) if (f.isFile() && path.parse(f.name).name === base) await fsp.unlink(path.join(dir, f.name));
    await fsp.writeFile(safeJoin(dir, `${base}.${ext || 'png'}`), data);
  };
  for (const asset of assets) {
    const data = buffers.get(asset.zipPath);
    if (!data) { console.warn(`CharX: Asset ${asset.zipPath} missing or unsupported, skipping.`); continue; }
    try {
      if (asset.storageCategory === 'sprite') {
        await replace(safeJoin(charactersDir, folder), asset.baseName!, data, asset.ext);
        summary.sprites++;
      } else if (asset.storageCategory === 'background') {
        await replace(safeJoin(charactersDir, folder, 'backgrounds'), asset.baseName!, data, asset.ext);
        summary.backgrounds++;
      } else {
        await writeFile(safeJoin(userImagesDir, folder, `${asset.baseName}.${asset.ext || 'png'}`), data);
        summary.misc++;
      }
    } catch (err) {
      console.warn(`CharX: Failed to save asset "${asset.name}": ${(err as Error).message}`);
    }
  }
  return summary;
}

async function cardFromCharX(buf: Buffer): Promise<ParsedCard> {
  const { card, icon, assets, buffers } = parseCharX(buf);
  const raw = specCard(card);
  return {
    raw,
    image: icon ?? undefined,
    extras: async target => {
      if (!assets.length) return;
      // ST's sprites are found by the character's name, not its card's file name
      const summary = await persistCharXAssets(assets, buffers, target.charactersDir, target.userImagesDir, raw.name);
      if (summary.sprites || summary.backgrounds || summary.misc) console.log(`CharX: Imported ${summary.sprites} sprite(s), ${summary.backgrounds} background(s), ${summary.misc} misc asset(s) for ${raw.name}`);
    },
  };
}

// ---- BYAF (src/byaf.js) -------------------------------------------------------------------------------

/** ST ByafParser.replaceMacros: Backyard's {user} / {character} placeholders as ST macros. */
export function byafMacros(str: unknown): string {
  return String(str || '')
    .replace(/#{user}:/gi, '{{user}}:')
    .replace(/#{character}:/gi, '{{char}}:')
    .replace(/{character}(?!})/gi, '{{char}}')
    .replace(/{user}(?!})/gi, '{{user}}');
}

function byafExamples(examples: unknown): string {
  if (!Array.isArray(examples)) return '';
  return examples.filter(e => e?.text).map(e => `<START>\n${byafMacros(e.text)}\n`).join('').trimEnd();
}

interface ByafBackground { name: string; data: Buffer; paths: string[] }

/** ST ByafParser.getChatFromScenario: a scenario's messages as an ST chat (JSONL). */
export function byafChat(scenario: any, userName: string, characterName: string, backgrounds: ByafBackground[]): string {
  const messages: any[] | undefined = scenario?.messages;
  const startDate = messages?.length === 0 ? new Date().toISOString() : messages?.filter(m => m && 'createdAt' in m)[0]?.createdAt;
  const background = backgrounds.find(bg => bg.paths.includes(scenario?.backgroundImage || ''))?.name || '';
  const chat: object[] = [{
    user_name: 'unused',
    character_name: 'unused',
    chat_metadata: {
      scenario: scenario?.narrative ?? '',
      mes_example: byafExamples(scenario?.exampleMessages),
      system_prompt: byafMacros(scenario?.formattingInstructions),
      mes_examples_optional: scenario?.canDeleteExampleMessages ?? false,
      byaf_model_settings: {
        model: scenario?.model ?? '', temperature: scenario?.temperature ?? 1.2, top_k: scenario?.topK ?? 40, top_p: scenario?.topP ?? 0.9,
        min_p: scenario?.minP ?? 0.1, min_p_enabled: scenario?.minPEnabled ?? true, repeat_penalty: scenario?.repeatPenalty ?? 1.05,
        repeat_penalty_tokens: scenario?.repeatLastN ?? 256, by_prompt_template: scenario?.promptTemplate ?? 'general', grammar: scenario?.grammar ?? null,
      },
      chat_backgrounds: background ? [background] : [],
      custom_background: background ? `url("${encodeURI(background)}")` : '',
    },
  }];
  const first = scenario?.firstMessages?.[0]?.text;
  if (first) chat.push({ name: characterName, is_user: false, send_date: startDate, mes: first });
  // the reply shown is the output last made active; the others are its swipes
  const newest = (m: any) => m.outputs.reduce((a: any, b: any) => (new Date(a.activeTimestamp) >= new Date(b.activeTimestamp) ? a : b));
  const swipes = (m: any) => m.outputs.map((o: any) => o.text);
  const user = (m: any) => ({ name: userName, is_user: true, send_date: Number(m?.createdAt), mes: m?.text });
  const ai = (m: any) => {
    const shown = newest(m), all = swipes(m);
    return { name: characterName, is_user: false, send_date: Number(shown.createdAt), mes: shown.text, swipes: all, swipe_id: all.findIndex((s: string) => s === shown.text) };
  };
  const humans = messages?.filter(m => m.type === 'human');
  const ais = messages?.filter(m => m.type === 'ai');
  if (humans && ais && humans.length === ais.length) {
    // older Backyard exports had the turns out of order: equal counts are interleaved, as ST does
    for (let i = 0; i < humans.length; i++) chat.push(user(humans[i]), ai(ais[i]));
  } else if (messages) {
    for (const m of messages) chat.push(m.type === 'human' ? user(m) : ai(m));
  } else {
    console.warn('Warning: BYAF scenario contained no messages property.');
  }
  return chat.map(x => JSON.stringify(x)).join('\n');
}

/** ST ByafParser.parse: the card, the character's pictures, its scenarios and their backgrounds. */
export function parseByaf(data: Buffer, defaultAvatar: Buffer): { card: any; images: Array<{ filename: string; image: Buffer; label: string }>; scenarios: any[]; backgrounds: ByafBackground[]; character: any } {
  const readJson = (file: string, what: string) => {
    const buf = extractFileFromZip(data, file);
    if (!buf) return null;
    try { return JSON.parse(buf.toString()); } catch { throw new Error(`Invalid BYAF file: ${what} is not a valid JSON`); }
  };
  const manifest = readJson('manifest.json', 'manifest');
  if (!manifest || typeof manifest !== 'object') throw new Error('Failed to extract manifest.json from BYAF file');
  const list = manifest.characters;
  if (!Array.isArray(list)) throw new Error('Invalid BYAF file: missing characters array');
  if (!list.length) throw new Error('Invalid BYAF file: characters array is empty');
  if (list.length > 1) console.warn('Warning: BYAF manifest contains more than one character, only the first one will be imported');
  const characterPath = list[0];
  if (!characterPath) throw new Error('Invalid BYAF file: missing character path');
  const character = readJson(characterPath, 'character');
  if (!character) throw new Error('Invalid BYAF file: failed to extract character JSON');
  let scenarios: any[] = [];
  for (const file of Array.isArray(manifest.scenarios) ? manifest.scenarios : []) {
    try {
      const scenario = readJson(file, 'scenario');
      if (scenario) scenarios.push(scenario);
      else console.warn('Warning: failed to extract BYAF scenario JSON');
    } catch (err) {
      console.warn('Warning: BYAF scenario is not a valid JSON', err);
    }
  }
  if (!scenarios.length) scenarios = [{}];
  const images: Array<{ filename: string; image: Buffer; label: string }> = [];
  for (const image of Array.isArray(character.images) ? character.images : []) {
    if (!image?.path) continue;
    const buf = extractFileFromZip(data, path.posix.join(path.posix.dirname(characterPath), image.path));
    if (buf) images.push({ filename: path.posix.basename(image.path), image: buf, label: image.label || '' });
  }
  if (!images.length) images.push({ filename: '', image: defaultAvatar, label: '' });
  const firstGreeting = scenarios[0]?.firstMessages?.[0]?.text;
  const greetings = [...new Set(scenarios.slice(1).map(s => s?.firstMessages?.[0]?.text).filter(text => text && text !== firstGreeting).map(byafMacros))];
  const items = Array.isArray(character.loreItems) && character.loreItems.length ? character.loreItems : null;
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: character.name || character.displayName || '',
      description: byafMacros(character.persona),
      personality: '',
      scenario: byafMacros(scenarios[0]?.narrative),
      first_mes: byafMacros(firstGreeting),
      mes_example: byafExamples(scenarios[0]?.exampleMessages),
      // the link to the author's page is kept here, as ST does
      creator_notes: manifest.author?.backyardURL || '',
      system_prompt: byafMacros(scenarios[0]?.formattingInstructions),
      post_history_instructions: '',
      alternate_greetings: scenarios.length > 1 ? greetings : [],
      character_book: items ? { entries: items.filter(Boolean).map((item: any, index: number) => ({ keys: byafMacros(item.key).split(',').map(k => k.trim()).filter(Boolean), content: byafMacros(item.value), extensions: {}, enabled: true, insertion_order: index })), extensions: {} } : undefined,
      // BYAF has no tags: its NSFW flag is kept as one
      tags: character.isNSFW ? ['nsfw'] : [],
      creator: manifest.author?.name || '',
      character_version: '',
      extensions: character.displayName ? { display_name: character.displayName } : {},
    },
    create_date: new Date().toISOString(),
  };
  const backgrounds: ByafBackground[] = [];
  let i = 1;
  for (const scenario of scenarios) {
    if (!scenario?.backgroundImage) continue;
    const bg = extractFileFromZip(data, scenario.backgroundImage);
    if (!bg) continue;
    const same = backgrounds.find(b => b.data.equals(bg));
    if (same) same.paths.push(scenario.backgroundImage);
    else backgrounds.push({ name: `${character.name} bg ${i++}`, data: bg, paths: [scenario.backgroundImage] });
  }
  return { card, images, scenarios, backgrounds, character };
}

async function cardFromByaf(buf: Buffer, defaultAvatar: Buffer): Promise<ParsedCard> {
  const { card, images, scenarios, backgrounds, character } = parseByaf(buf, defaultAvatar);
  const raw = card as any;
  return {
    raw,
    image: images[0].image,
    fileName: character.displayName || undefined,
    extras: async target => {
      // a card replaced or updated keeps its chats and pictures
      if (target.preserved) return;
      const name = raw.data.name;
      // the chats' backgrounds, as files of the image gallery the chats point at
      const bgDir = safeJoin(target.userImagesDir, target.fileName);
      for (const bg of backgrounds) {
        const ext = path.extname(bg.paths[0] ?? '') || '.png';
        const file = `${uniqueName(`${target.fileName}_bg`, n => fs.existsSync(path.join(bgDir, `${n}${ext}`)))}${ext}`;
        await writeFile(safeJoin(bgDir, file), bg.data);
        bg.name = `/user/images/${target.fileName}/${file}`;
      }
      const chats: string[] = [];
      for (const scenario of scenarios) {
        const file = sanitizeFileName(`${scenario.title || name} - ${humanizedDateTime()} imported.jsonl`);
        await writeFile(safeJoin(target.chatDir, file), byafChat(scenario, target.userName, name, backgrounds));
        chats.push(file);
      }
      // the character opens on its first imported chat instead of a new one
      if (chats.length) raw.chat = chats[0].replace(/\.jsonl$/, '');
      // the other pictures of the character, in its folder to pick from by hand (BYAF has no expressions)
      const altDir = safeJoin(target.charactersDir, sanitizeFileName(name));
      for (const icon of images.slice(1)) {
        const ext = path.extname(icon.filename) || '.png';
        const file = uniqueName(sanitizeFileName(icon.label || 'alt'), n => fs.existsSync(path.join(altDir, `${n}${ext}`)));
        await writeFile(safeJoin(altDir, `${file}${ext}`), icon.image);
      }
    },
  };
}

// ---- the importer ---------------------------------------------------------------------------------------

/** What `format` makes of a card file, as ST's importer for it does. */
export async function parseCardFile(buf: Buffer, format: string, defaultAvatar: () => Promise<Buffer>): Promise<ParsedCard> {
  switch (format) {
    case 'png': {
      const raw = await cardFromJson(readCardFromPng(buf));
      return { raw, image: buf, extras: risuExtras(raw) };
    }
    case 'json': {
      const raw = await cardFromJson(JSON.parse(buf.toString('utf8')));
      return { raw, extras: risuExtras(raw) };
    }
    case 'yaml':
    case 'yml': {
      // Oobabooga's character YAML
      const yaml = YAML.parse(buf.toString('utf8')) ?? {};
      const name = sanitizeFileName(yaml.name ?? '');
      return { raw: await convertToV2({ ...v1Fields({}, name), description: yaml.context ?? '', first_mes: yaml.greeting ?? '', tags: '' }) };
    }
    case 'charx':
      return cardFromCharX(buf);
    case 'byaf':
      return cardFromByaf(buf, await defaultAvatar());
    default:
      throw new Error(`Unsupported format: ${format}`);
  }
}

/** The parts of the library an import writes to. */
export interface CardLibrary {
  dir(name: string): string;
  chatDir(avatar: string): string;
  freeCardName(name: string): string;
  writeRawCard(name: string, card: any, image?: Buffer): Promise<string>;
  defaultAvatar(): Promise<Buffer>;
}

/**
 * ST's /api/characters/import: the card written as `<name>.png` (a free name after the character, or
 * `preservedName` to write over that card), with what the file carried besides it.
 */
export async function importCardFile(library: CardLibrary, buf: Buffer, format: string, { preservedName = '', userName = 'User' } = {}): Promise<{ avatar: string; character: Character }> {
  const parsed = await parseCardFile(buf, format, () => library.defaultAvatar());
  const raw = parsed.raw;
  // ST getPreservedName: the card's file name without its extension
  if (preservedName) preservedName = path.parse(preservedName).name;
  const name = preservedName ? sanitizeFileName(preservedName) : library.freeCardName(parsed.fileName || raw.data?.name || raw.name || 'character');
  await parsed.extras?.({
    fileName: name,
    preserved: !!preservedName,
    charactersDir: library.dir('characters'),
    userImagesDir: library.dir(path.join('user', 'images')),
    chatDir: library.chatDir(`${name}.png`),
    userName: sanitizeFileName(userName) || 'User',
  });
  const character = normalizeCard(raw, `${name}.png`);
  const image = parsed.image ? await asPng(parsed.image) : await library.defaultAvatar();
  const avatar = await library.writeRawCard(name, buildCardJson({ ...character, create_date: raw.create_date ?? new Date().toISOString() }), image);
  return { avatar, character: { ...character, avatar } };
}
