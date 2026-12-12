/**
 * Read/write access to a SillyTavern user data directory.
 * File layout and formats are ST's; nothing here invents new on-disk structures inside it.
 * Every overwrite of a user file (card, world, preset, chat) keeps a backup under myTavern's data dir.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { readCardFromPng, writeCardToPng } from './png';
import { convertWorldInfoToCharacterBook, normalizeCard, normalizeWorldBook } from '../core/st/card';
import { normalizeQuickReplySet, type QuickReplySet } from '../core/quick-reply';
import { normalizePreset } from '../core/st/preset';
import { stDefaultPreset } from './st';
import { parseChatJsonl, serializeChatJsonl } from '../core/st/chat';
import type { Character, CharacterSummary, ChatFile, ChatHeader, ChatMessage, ChatSummary, Persona, Preset, RegexScript, UsageStats, WorldBook } from '../core/st/types';

export class PathError extends Error {}

/** ST's own Default.json, read once: the prompts a preset without a prompt list is repaired to. */
let presetDefaults: Preset | null | undefined;
const presetDefault = (): Preset | null => {
  if (presetDefaults === undefined) {
    try {
      presetDefaults = stDefaultPreset();
    } catch {
      presetDefaults = null;
    }
  }
  return presetDefaults;
};

/** Join a user-supplied file name under `base`, refusing traversal. */
export function safeJoin(base: string, ...names: string[]): string {
  for (const n of names) {
    if (!n || n.includes('/') || n.includes('\\') || n === '.' || n === '..' || n.includes('\0')) throw new PathError(`invalid name: ${n}`);
  }
  const full = path.resolve(base, ...names);
  if (!full.startsWith(path.resolve(base) + path.sep)) throw new PathError('path escapes base directory');
  return full;
}

/** ST's sanitize for file names (characters, worlds, presets). */
export function sanitizeFileName(name: string): string {
  return String(name)
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 200) || 'untitled';
}

export interface STSettingsSummary {
  userName: string;
  userAvatar: string;
  personas: Persona[];
  wi: {
    depth: number;
    budgetPercent: number;
    budgetCap: number;
    recursive: boolean;
    caseSensitive: boolean;
    matchWholeWords: boolean;
    useGroupScoring: boolean;
    maxRecursionSteps: number;
    minActivations: number;
    minActivationsDepthMax: number;
    includeNames: boolean;
    characterStrategy: number;
    overflowAlert?: boolean;
    globalSelect: string[];
    charLore: Array<{ name: string; extraBooks: string[] }>;
  };
  regex: RegexScript[];
  characterAllowedRegex: string[];
  presetAllowedRegex: Record<string, string[]>;
  globalVariables: Record<string, any>;
  presetName: string;
  connection: {
    source: string;
    customUrl: string;
    customModel: string;
    model: string;
    postProcessing: string;
    reverseProxy: string;
    temperature?: number;
    maxContext?: number;
    maxTokens?: number;
  };
}

const MODEL_KEY: Record<string, string> = {
  openai: 'openai_model',
  claude: 'claude_model',
  openrouter: 'openrouter_model',
  deepseek: 'deepseek_model',
  makersuite: 'google_model',
  custom: 'custom_model',
  siliconflow: 'siliconflow_model',
  moonshot: 'moonshot_model',
  zai: 'zai_model',
  xai: 'xai_model',
};

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export const contentTypeFor = (file: string) => IMAGE_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
/** What the background gallery lists, and the only files an upload may add to it. */
export const BACKGROUND_FILE = /\.(png|jpe?g|webp|gif|bmp|mp4|webm)$/i;

/** Backups go to `<dataDir>/backups/<kind>/<sub>/<name>.<hour stamp><ext>` — one per hour per file. */
async function backupFile(full: string, backupRoot: string | undefined, kind: string, sub = ''): Promise<void> {
  if (!backupRoot || !fs.existsSync(full)) return;
  const dir = path.join(backupRoot, kind, sub);
  await fsp.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 13).replace(/[:T]/g, '-');
  const ext = path.extname(full);
  const target = path.join(dir, `${path.basename(full, ext)}.${stamp}${ext}`);
  if (!fs.existsSync(target)) await fsp.copyFile(full, target);
}

/**
 * Summaries of the chat files read, by path, with the time and size they were read at: a chat list reads only
 * the files written since (a long chat is MB, and a character can have hundreds).
 */
const chatSummaries = new Map<string, { mtimeMs: number; size: number; summary: ChatSummary }>();
/** Enough for every chat of a large library; the least recently listed go first. */
const MAX_CHAT_SUMMARIES = 20000;

/** Message count and last message of a chat file; an unreadable chat is still listed. */
export async function summarizeChat(full: string, stat: fs.Stats): Promise<ChatSummary> {
  const known = chatSummaries.get(full);
  if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) {
    // listed again: it moves to the end, the last the cap removes
    chatSummaries.delete(full);
    chatSummaries.set(full, known);
    return { ...known.summary };
  }
  const { summary, read } = await readChatSummary(full, stat);
  chatSummaries.delete(full);
  // a file that could not be read (locked while it is written) is read again next time
  if (read) chatSummaries.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
  if (chatSummaries.size > MAX_CHAT_SUMMARIES) chatSummaries.delete(chatSummaries.keys().next().value!);
  return { ...summary };
}

async function readChatSummary(full: string, stat: fs.Stats): Promise<{ summary: ChatSummary; read: boolean }> {
  let read = false;
  let messageCount = 0;
  let lastMessage = '';
  let cwd: string | undefined;
  try {
    const lines = (await fsp.readFile(full, 'utf8')).split('\n').filter(l => l.trim());
    read = true;
    messageCount = Math.max(0, lines.length - 1);
    // the folder the chat works in (web/st/files.ts), for the chat list
    try {
      const dir = JSON.parse(lines[0] ?? '{}')?.chat_metadata?.mytavern_cwd;
      if (typeof dir === 'string' && dir) cwd = dir;
    } catch { /* no header */ }
    // Tool loops end with hidden system tool results and often an empty reply, so preview the last visible text
    for (let i = lines.length - 1; i > 0 && !lastMessage; i--) {
      let msg: { mes?: unknown; is_system?: boolean } | null = null;
      try { msg = JSON.parse(lines[i]); } catch { continue; }
      if (msg?.is_system) continue;
      lastMessage = String(msg?.mes ?? '').replace(/<[^>]+>/g, '').trim().slice(0, 160);
    }
    if (!lastMessage && messageCount) lastMessage = '[The message is empty]';
  } catch { /* keep the defaults */ }
  return { summary: { file: path.basename(full).replace(/\.jsonl$/, ''), messageCount, lastMessage, lastDate: stat.mtimeMs, size: stat.size, ...(cwd ? { cwd } : {}) }, read };
}

/**
 * Renames `tmp` over `full`. Windows refuses while anything has `full` open (a read of it by another request,
 * a virus scanner, a sync client), for as long as that lasts: tried again for about two seconds.
 */
async function renameOver(tmp: string, full: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await fsp.rename(tmp, full); } catch (err) {
      if (attempt >= 12 || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      await new Promise(resolve => setTimeout(resolve, 10 * 1.5 ** attempt));
    }
  }
}

const pendingWrites = new Map<string, Promise<void>>();
async function writeAtomic(full: string, data: string | Buffer): Promise<void> {
  const key = path.resolve(full).toLowerCase();
  const write = (pendingWrites.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const tmp = `${full}.${crypto.randomUUID()}.tmp`;
    try { await fsp.writeFile(tmp, data); await renameOver(tmp, full); }
    finally { await fsp.rm(tmp, { force: true }); }
  });
  pendingWrites.set(key, write);
  try { await write; } finally { if (pendingWrites.get(key) === write) pendingWrites.delete(key); }
}

/** Card JSON as ST writes it: V1 mirror fields at the top level plus `data`. Unknown top-level fields are kept. */
export function buildCardJson(character: Character, previous?: any): any {
  const d = character.data;
  const prev = previous && typeof previous === 'object' ? previous : {};
  return {
    ...prev,
    name: d.name,
    description: d.description,
    personality: d.personality,
    scenario: d.scenario,
    first_mes: d.first_mes,
    mes_example: d.mes_example,
    creatorcomment: d.creator_notes,
    avatar: 'none',
    chat: character.chat ?? prev.chat,
    talkativeness: d.extensions?.talkativeness ?? prev.talkativeness ?? '0.5',
    fav: d.extensions?.fav ?? prev.fav ?? false,
    tags: d.tags ?? [],
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: d,
    create_date: character.create_date ?? prev.create_date,
  };
}

/** ST calculateDataSize: the length of a card's data values as text. */
export function dataSize(data: object | undefined): number {
  return data && typeof data === 'object' ? Object.values(data).reduce((n, v) => n + String(v).length, 0) : 0;
}

/** ST toShallow (src/endpoints/characters.js): the fields a character list shows, of a processCharacter result. */
export function toShallow(character: Record<string, any>): Record<string, any> {
  const data = character.data ?? {};
  return {
    shallow: true,
    name: character.name,
    avatar: character.avatar,
    chat: character.chat,
    fav: character.fav,
    date_added: character.date_added,
    create_date: character.create_date,
    date_last_chat: character.date_last_chat,
    chat_size: character.chat_size,
    data_size: character.data_size,
    tags: character.tags,
    data: {
      name: data.name ?? '',
      character_version: data.character_version ?? '',
      creator: data.creator ?? '',
      creator_notes: data.creator_notes ?? '',
      tags: data.tags ?? [],
      extensions: {
        fav: data.extensions?.fav ?? false,
        world: data.extensions?.world ?? '',
      },
    },
  };
}

/** Words of Latin-script text plus each CJK character (Chinese has no spaces to count words by). */
export function countWords(text: string): number {
  const cjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
  const chars = text.match(cjk)?.length ?? 0;
  const words = text.replace(cjk, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return chars + words;
}

export class STData {
  constructor(
    public readonly root: string,
    /** myTavern backup root (`<dataDir>/backups`) */
    public readonly backupRoot?: string,
  ) {}

  get available(): boolean {
    return !!this.root && fs.existsSync(path.join(this.root, 'characters'));
  }

  dir(name: string): string {
    return path.join(this.root, name);
  }

  async listGroups(): Promise<import('../core/st/types').ChatGroup[]> {
    const dir = this.dir('groups'); if (!fs.existsSync(dir)) return [];
    const groups = [];
    for (const file of await fsp.readdir(dir)) if (file.endsWith('.json')) {
      try {
        const g = JSON.parse(await fsp.readFile(safeJoin(dir, file), 'utf8'));
        groups.push({ ...g, id: String(g.id ?? file.slice(0, -5)), members: g.members ?? [], disabled_members: g.disabled_members ?? [], chat_id: String(g.chat_id ?? g.id), chats: (g.chats ?? [g.chat_id ?? g.id]).map(String), activation_strategy: Number(g.activation_strategy ?? 0), generation_mode: Number(g.generation_mode ?? 0) });
      } catch (error) { console.warn(`[st] skipping group ${file}:`, (error as Error).message); }
    }
    return groups;
  }

  /**
   * ST's /api/groups/all: each group file as it is written, with ST's date_added and create_date (the file's
   * birth time), chat_size (its chats' files together) and date_last_chat (the latest written of them).
   */
  async stGroups(): Promise<Record<string, any>[]> {
    const dir = this.dir('groups'); if (!fs.existsSync(dir)) return [];
    const chatsDir = this.dir('group chats');
    const chats = fs.existsSync(chatsDir) ? (await fsp.readdir(chatsDir)).filter(x => path.extname(x) === '.jsonl') : [];
    const groups = [];
    for (const file of (await fsp.readdir(dir)).filter(x => path.extname(x) === '.json')) {
      try {
        const full = safeJoin(dir, file), group = JSON.parse(await fsp.readFile(full, 'utf8')), stat = await fsp.stat(full);
        group.date_added = stat.birthtimeMs;
        group.create_date = new Date(stat.birthtimeMs).toISOString();
        let chatSize = 0, dateLastChat = 0;
        if (Array.isArray(group.chats)) for (const chat of chats) if (group.chats.includes(path.parse(chat).name)) {
          const chatStat = await fsp.stat(path.join(chatsDir, chat)); chatSize += chatStat.size; dateLastChat = Math.max(dateLastChat, chatStat.mtimeMs);
        }
        group.date_last_chat = dateLastChat;
        group.chat_size = chatSize;
        groups.push(group);
      } catch (error) { console.error(error); }
    }
    return groups;
  }

  async getGroup(id: string) {
    const group = (await this.listGroups()).find(g => g.id === String(id)); if (!group) throw new PathError(`group "${id}" not found`); return group;
  }

  async saveGroup(group: import('../core/st/types').ChatGroup): Promise<void> {
    if (!group.name?.trim() || !Array.isArray(group.members) || !Array.isArray(group.chats)) throw new PathError('Invalid group data');
    const dir = this.dir('groups'); await fsp.mkdir(dir, { recursive: true });
    const full = safeJoin(dir, `${group.id}.json`); await backupFile(full, this.backupRoot, 'groups');
    await writeAtomic(full, JSON.stringify(group, null, 4));
  }

  async deleteGroup(id: string, deleteChats = true): Promise<void> {
    const group = await this.getGroup(id), full = safeJoin(this.dir('groups'), `${id}.json`);
    await backupFile(full, this.backupRoot, 'groups-deleted'); await fsp.unlink(full);
    if (deleteChats) for (const file of group.chats) {
      const chat = safeJoin(this.dir('group chats'), `${file}.jsonl`); await backupFile(chat, this.backupRoot, 'group-chats-deleted'); await fsp.rm(chat, { force: true });
    }
  }

  async listGroupChats(id: string): Promise<ChatSummary[]> {
    const group = await this.getGroup(id), chats = [];
    for (const file of group.chats) {
      const full = safeJoin(this.dir('group chats'), `${file}.jsonl`);
      if (fs.existsSync(full)) chats.push(await summarizeChat(full, await fsp.stat(full)));
    }
    return chats;
  }

  /** The file of a group's chat. */
  groupChatFile(file: string): string {
    return safeJoin(this.dir('group chats'), `${file}.jsonl`);
  }

  async readGroupChat(id: string, file: string): Promise<ChatFile> {
    const group = await this.getGroup(id); if (!group.chats.includes(file)) throw new PathError('Chat does not belong to group');
    const chat = parseChatJsonl(await fsp.readFile(safeJoin(this.dir('group chats'), `${file}.jsonl`), 'utf8'));
    if (!Object.keys(chat.header.chat_metadata).length) chat.header.chat_metadata = { ...(group.past_metadata?.[file] ?? group.chat_metadata ?? {}) };
    return chat;
  }

  async writeGroupChat(id: string, file: string, header: ChatHeader, messages: ChatMessage[]): Promise<void> {
    const group = await this.getGroup(id), dir = this.dir('group chats'); await fsp.mkdir(dir, { recursive: true });
    const full = safeJoin(dir, `${file}.jsonl`); await backupFile(full, this.backupRoot, 'group-chats');
    await writeAtomic(full, serializeChatJsonl(header, messages));
    if (!group.chats.includes(file)) { group.chats.push(file); await this.saveGroup(group); }
  }

  /** A group chat file no group lists (ST's /api/chats/group/save writes one by its name alone). */
  async writeGroupChatFile(file: string, header: ChatHeader, messages: ChatMessage[]): Promise<void> {
    const dir = this.dir('group chats'); await fsp.mkdir(dir, { recursive: true });
    const full = safeJoin(dir, `${file}.jsonl`); await backupFile(full, this.backupRoot, 'group-chats');
    await writeAtomic(full, serializeChatJsonl(header, messages));
  }

  /** Delete a group chat file no group lists (kept with the backups like any deleted group chat). */
  async deleteGroupChatFile(file: string): Promise<void> {
    const full = safeJoin(this.dir('group chats'), `${file}.jsonl`); await backupFile(full, this.backupRoot, 'group-chats-deleted'); await fsp.rm(full, { force: true });
  }

  async renameGroupChat(id: string, from: string, to: string): Promise<string> {
    const group = await this.getGroup(id); if (!group.chats.includes(from)) throw new PathError('Chat does not belong to group');
    const name = sanitizeFileName(to), dir = this.dir('group chats'), dst = safeJoin(dir, `${name}.jsonl`);
    if (fs.existsSync(dst)) throw new PathError(`chat "${name}" already exists`);
    await fsp.rename(safeJoin(dir, `${from}.jsonl`), dst);
    group.chats = group.chats.map(file => file === from ? name : file); if (group.chat_id === from) group.chat_id = name;
    await this.saveGroup(group); return name;
  }

  async deleteGroupChat(id: string, file: string): Promise<void> {
    const group = await this.getGroup(id); if (!group.chats.includes(file)) throw new PathError('Chat does not belong to group');
    const full = safeJoin(this.dir('group chats'), `${file}.jsonl`); await backupFile(full, this.backupRoot, 'group-chats-deleted'); await fsp.rm(full, { force: true });
    group.chats = group.chats.filter(name => name !== file); if (group.chat_id === file) group.chat_id = group.chats.at(-1) ?? '';
    await this.saveGroup(group);
  }

  // ---- characters --------------------------------------------------------

  /** Card files (`*.png`) of the characters directory. */
  protected async characterFiles(): Promise<string[]> {
    const dir = this.dir('characters');
    if (!fs.existsSync(dir)) return [];
    return (await fsp.readdir(dir)).filter(f => f.toLowerCase().endsWith('.png'));
  }

  /** The card files (`*.png`) there are, SillyTavern's that show through included. */
  cardFileNames(): Promise<string[]> {
    return this.characterFiles();
  }

  /** Number of chats of a character, their total size (ST chat_size) and when the latest was written. */
  protected async chatStats(avatar: string): Promise<{ chatCount: number; chatSize: number; dateLastChat: number }> {
    const chatDir = this.chatDir(avatar);
    let chatCount = 0, chatSize = 0, dateLastChat = 0;
    if (fs.existsSync(chatDir)) {
      for (const cf of await fsp.readdir(chatDir)) {
        if (!cf.endsWith('.jsonl')) continue;
        chatCount++;
        const st = await fsp.stat(path.join(chatDir, cf));
        chatSize += st.size;
        dateLastChat = Math.max(dateLastChat, st.mtimeMs);
      }
    }
    return { chatCount, chatSize, dateLastChat };
  }

  /** Parsed cards by file, kept while the file's size and time are the same (ST's character data cache). */
  private cardCache = new Map<string, { mtimeMs: number; size: number; raw: any; character: Character }>();

  /** A card file's JSON as written and as myTavern reads it, parsed once per change of the file. */
  async readCard(avatar: string): Promise<{ raw: any; character: Character; stat: fs.Stats }> {
    const full = this.avatarPath(avatar);
    const stat = await fsp.stat(full);
    const hit = this.cardCache.get(full);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return { raw: hit.raw, character: hit.character, stat };
    const raw = readCardFromPng(await fsp.readFile(full));
    const character = normalizeCard(raw, avatar);
    this.cardCache.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, raw, character });
    return { raw, character, stat };
  }

  /**
   * Every character's list fields, without the cards: the page reads each card on its own (/api/characters/:avatar,
   * tagged, so a card that did not change costs a 304). `shallow` (config.json performance.lazyLoadCharacters, ST's
   * key) gives ST's toShallow notes, whole: then the page reads only the cards it opens.
   */
  async listCharacters({ shallow = false } = {}): Promise<CharacterSummary[]> {
    const out: CharacterSummary[] = [];
    for (const f of await this.characterFiles()) {
      try {
        const { character: c, stat } = await this.readCard(f);
        const { chatCount, chatSize, dateLastChat } = await this.chatStats(f);
        out.push({
          avatar: f,
          name: c.name,
          tags: c.data.tags ?? [],
          // the list shows the start; ST's shallow characters carry the notes whole
          creator_notes: shallow ? (c.data.creator_notes ?? '') : (c.data.creator_notes ?? '').slice(0, 400),
          fav: !!c.data.extensions?.fav && String(c.data.extensions.fav) !== 'false',
          dateLastChat,
          chatCount,
          chat_size: chatSize,
          creator: c.data.creator ?? '',
          version: c.data.character_version ?? '',
          create_date: c.create_date || new Date(Math.round(stat.ctimeMs)).toISOString(),
          date_added: stat.birthtimeMs || stat.ctimeMs,
          chat: c.chat ?? '',
          data_size: dataSize(c.data),
          world: typeof c.data.extensions?.world === 'string' ? c.data.extensions.world : '',
        } as CharacterSummary);
      } catch (err) {
        console.warn(`[st] skipping character ${f}:`, (err as Error).message);
      }
    }
    return out.sort((a, b) => b.dateLastChat - a.dateLastChat || a.name.localeCompare(b.name));
  }

  /**
   * ST processCharacter: a card as ST's /api/characters/all and /get send it, the card JSON with its avatar,
   * `json_data` and list fields.
   */
  async stCharacter(avatar: string): Promise<Record<string, any>> {
    const { character: c, stat } = await this.readCard(avatar);
    const { chatSize, dateLastChat } = await this.chatStats(avatar);
    const json = buildCardJson(c);
    return {
      ...json,
      avatar,
      json_data: JSON.stringify(json),
      date_added: stat.ctimeMs,
      create_date: c.create_date || new Date(Math.round(stat.ctimeMs)).toISOString(),
      chat_size: chatSize,
      date_last_chat: dateLastChat,
      data_size: dataSize(c.data),
    };
  }

  async readRawCard(avatar: string): Promise<any> {
    const buf = await fsp.readFile(this.avatarPath(avatar));
    return readCardFromPng(buf);
  }

  async getCharacter(avatar: string): Promise<Character> {
    return structuredClone((await this.readCard(avatar)).character);
  }

  /** ST's /api/characters/all: every card as stCharacter gives it, or as ST's toShallow when `shallow`. */
  async stCharacters({ shallow = false } = {}): Promise<Record<string, any>[]> {
    const out = await Promise.all((await this.characterFiles()).map(f => this.stCharacter(f).then(c => (shallow ? toShallow(c) : c)).catch(err => {
      console.error(`Could not process character: ${f}`, err);
      return null;
    })));
    return out.filter((c): c is Record<string, any> => !!c?.name);
  }

  avatarPath(avatar: string): string {
    return safeJoin(this.dir('characters'), avatar);
  }

  /**
   * ST charaFormatData: a card carries its linked world book as `character_book`, so the PNG works
   * on its own when shared. `data` is a card's data object; nothing changes when the book is missing.
   */
  async embedWorldBook(data: { extensions?: Record<string, any>; character_book?: unknown } | undefined): Promise<void> {
    const world = data?.extensions?.world;
    if (!world || typeof world !== 'string') return;
    const book = await this.getWorld(world).catch(() => null);
    if (book) data.character_book = convertWorldInfoToCharacterBook(world, book.entries);
  }

  /** Rewrite the card data inside an existing PNG (image untouched). `backup: false` skips the backup. */
  async saveCharacter(avatar: string, character: Character, { backup = true } = {}): Promise<void> {
    const full = this.avatarPath(avatar);
    const image = await fsp.readFile(full);
    let previous: any = {};
    try {
      previous = readCardFromPng(image);
    } catch { /* image without card data */ }
    const card = { ...character, data: { ...character.data } };
    await this.embedWorldBook(card.data);
    if (backup) await backupFile(full, this.backupRoot, 'characters');
    await writeAtomic(full, writeCardToPng(image, buildCardJson(card, previous)));
    this.cardCache.delete(full);
  }

  /** Create a new character file; returns the avatar file name actually used. */
  async createCharacter(character: Character, image?: Buffer): Promise<string> {
    const dir = this.dir('characters');
    await fsp.mkdir(dir, { recursive: true });
    const base = sanitizeFileName(character.data.name || 'character');
    let name = `${base}.png`;
    for (let i = 1; fs.existsSync(this.avatarPath(name)); i++) name = `${base}${i}.png`;
    const img = image ?? (await this.defaultAvatar());
    const card = { ...character, avatar: name, data: { ...character.data } };
    await this.embedWorldBook(card.data);
    await writeAtomic(path.join(dir, name), writeCardToPng(img, buildCardJson(card)));
    this.cardCache.delete(path.join(dir, name));
    return name;
  }

  /**
   * ST writeCharacterData: `card` (ST's card JSON, as it is) into `<name>.png`, over `image`, else the file's own
   * picture, else the default one. The card's linked world book is ST's to embed (charaFormatData).
   */
  async writeRawCard(name: string, card: any, image?: Buffer, { backup = true } = {}): Promise<string> {
    const dir = this.dir('characters');
    await fsp.mkdir(dir, { recursive: true });
    const file = `${sanitizeFileName(name)}.png`;
    const full = safeJoin(dir, file);
    // the card's picture where it is now (a library may show it from elsewhere)
    const current = this.avatarPath(file);
    const img = image ?? (fs.existsSync(current) ? await fsp.readFile(current) : await this.defaultAvatar());
    if (fs.existsSync(full) && backup) await backupFile(full, this.backupRoot, 'characters');
    await writeAtomic(full, writeCardToPng(img, card));
    this.cardCache.delete(full);
    await fsp.mkdir(this.chatDir(file), { recursive: true });
    return file;
  }

  /** ST getPngName: `name`, or `name1`, `name2`… when a card has that file name. */
  freeCardName(name: string): string {
    const base = sanitizeFileName(name);
    let next = base;
    for (let i = 1; fs.existsSync(this.avatarPath(`${next}.png`)); i++) next = `${base}${i}`;
    return next;
  }

  async replaceCharacterImage(avatar: string, image: Buffer, { backup = true } = {}): Promise<void> {
    const full = this.avatarPath(avatar);
    const card = await this.readRawCard(avatar);
    if (backup) await backupFile(full, this.backupRoot, 'characters');
    await writeAtomic(full, writeCardToPng(image, card));
    this.cardCache.delete(full);
  }

  async deleteCharacter(avatar: string, deleteChats: boolean): Promise<void> {
    const full = this.avatarPath(avatar);
    await backupFile(full, this.backupRoot, 'characters');
    await fsp.unlink(full);
    this.cardCache.delete(full);
    if (deleteChats) await this.deleteChats(avatar);
  }

  /** Delete all of a character's chats, each kept under `chats-deleted` like a chat deleted alone. */
  async deleteChats(avatar: string): Promise<void> {
    const dir = this.chatDir(avatar);
    if (!fs.existsSync(dir)) return;
    for (const f of await fsp.readdir(dir)) {
      if (f.endsWith('.jsonl')) await backupFile(path.join(dir, f), this.backupRoot, 'chats-deleted', path.basename(dir));
    }
    await fsp.rm(dir, { recursive: true, force: true });
  }

  async duplicateCharacter(avatar: string): Promise<string> {
    const image = await fsp.readFile(this.avatarPath(avatar));
    const character = normalizeCard(readCardFromPng(image), avatar);
    return this.createCharacter(character, image);
  }

  async renameCharacter(avatar: string, name: string, renameMessages = false): Promise<string> {
    const original = await this.getCharacter(avatar), source = this.avatarPath(avatar);
    const image = await fsp.readFile(source), raw = readCardFromPng(image);
    const base = sanitizeFileName(name.trim()); if (!base) throw new PathError('Character name required');
    let next = `${base}.png`;
    for (let i = 1; next !== avatar && (fs.existsSync(this.avatarPath(next)) || fs.existsSync(this.chatDir(next))); i++) next = `${base}${i}.png`;
    const card = { ...original, name: name.trim(), avatar: next, data: { ...original.data, name: name.trim() } };
    await backupFile(source, this.backupRoot, 'characters');
    await writeAtomic(this.avatarPath(next), writeCardToPng(image, buildCardJson(card, raw)));
    this.cardCache.delete(this.avatarPath(next));
    if (next !== avatar) {
      const from = this.chatDir(avatar), to = this.chatDir(next);
      if (fs.existsSync(from)) await fsp.rename(from, to);
      await fsp.unlink(source);
    }
    const updateMessages = (messages: ChatMessage[]) => {
      for (const message of messages) {
        if (renameMessages && !message.is_user && message.name === original.name) message.name = name.trim();
        if (message.original_avatar === avatar) { message.original_avatar = next; message.force_avatar = `/thumbnail?type=avatar&file=${encodeURIComponent(next)}`; }
      }
    };
    for (const chat of await this.listChats(next)) {
      const data = await this.readChat(next, chat.file); updateMessages(data.messages); data.header.character_name = name.trim();
      await this.writeChat(next, chat.file, data.header, data.messages);
    }
    for (const group of await this.listGroups()) if (group.members.includes(avatar)) {
      group.members = group.members.map(a => a === avatar ? next : a); group.disabled_members = group.disabled_members.map(a => a === avatar ? next : a);
      await this.saveGroup(group);
      for (const chat of await this.listGroupChats(group.id)) {
        const data = await this.readGroupChat(group.id, chat.file); updateMessages(data.messages); await this.writeGroupChat(group.id, chat.file, data.header, data.messages);
      }
    }
    return next;
  }

  /** SillyTavern's default avatar (public/img/ai4.png). */
  defaultAvatar(): Promise<Buffer> {
    return fsp.readFile(path.resolve(import.meta.dirname, '../../public/img/ai4.png'));
  }

  userAvatarPath(file: string): string {
    return safeJoin(this.dir('User Avatars'), file);
  }

  async listUserAvatars(): Promise<string[]> {
    const dir = this.dir('User Avatars');
    if (!fs.existsSync(dir)) return [];
    return (await fsp.readdir(dir)).filter(f => /\.(png|jpe?g|webp|gif)$/i.test(f)).sort();
  }

  async saveUserAvatar(file: string, data: Buffer): Promise<string> {
    const dir = this.dir('User Avatars');
    await fsp.mkdir(dir, { recursive: true });
    const name = sanitizeFileName(file);
    await writeAtomic(safeJoin(dir, name), data);
    return name;
  }

  async deleteUserAvatar(file: string): Promise<void> {
    const full = this.userAvatarPath(file);
    await backupFile(full, this.backupRoot, 'user-avatars');
    await fsp.unlink(full);
  }

  // ---- backgrounds ---------------------------------------------------------------

  async listBackgrounds(): Promise<string[]> {
    const dir = this.dir('backgrounds');
    if (!fs.existsSync(dir)) return [];
    return (await fsp.readdir(dir)).filter(f => BACKGROUND_FILE.test(f)).sort((a, b) => a.localeCompare(b));
  }

  /** Stores an uploaded background under its own (sanitized) name, replacing one of the same name, as ST does. */
  async saveBackground(file: string, data: Buffer): Promise<string> {
    const name = sanitizeFileName(file);
    if (!BACKGROUND_FILE.test(name)) throw new Error(`Not a background image or video: ${file}`);
    const dir = this.dir('backgrounds');
    await fsp.mkdir(dir, { recursive: true });
    await writeAtomic(safeJoin(dir, name), data);
    return name;
  }

  /** ST /api/backgrounds/delete: false when there is no such background. A copy is kept with the backups. */
  async deleteBackground(file: string): Promise<boolean> {
    const full = safeJoin(this.dir('backgrounds'), file);
    if (!fs.existsSync(full)) return false;
    await backupFile(full, this.backupRoot, 'backgrounds');
    await fsp.unlink(full);
    return true;
  }

  /** ST /api/backgrounds/rename: false when the background is missing or the new name is taken. */
  async renameBackground(from: string, to: string): Promise<boolean> {
    const dir = this.dir('backgrounds');
    const source = safeJoin(dir, from), target = safeJoin(dir, to);
    if (!fs.existsSync(source) || !BACKGROUND_FILE.test(to)) return false;
    // a different file of that name is not replaced; a change of case only renames the same file (Windows)
    if (fs.existsSync(target)) {
      const a = fs.statSync(source), b = fs.statSync(target);
      if (a.ino !== b.ino || a.dev !== b.dev) return false;
    }
    await fsp.rename(source, target);
    return true;
  }

  // ---- chats ----------------------------------------------------------------

  chatDir(avatar: string): string {
    return safeJoin(this.dir('chats'), avatar.replace(/\.png$/i, ''));
  }

  async listChats(avatar: string): Promise<ChatSummary[]> {
    const dir = this.chatDir(avatar);
    if (!fs.existsSync(dir)) return [];
    const out: ChatSummary[] = [];
    for (const f of await fsp.readdir(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const full = path.join(dir, f);
      out.push(await summarizeChat(full, await fsp.stat(full)));
    }
    return out.sort((a, b) => b.lastDate - a.lastDate);
  }

  /** The most recently written chats of all characters (ST welcome screen). */
  async recentChats(limit: number): Promise<Array<ChatSummary & { avatar: string }>> {
    const found: Array<{ avatar: string; full: string; stat: fs.Stats }> = [];
    for (const avatar of await this.characterFiles()) {
      const dir = this.chatDir(avatar);
      if (!fs.existsSync(dir)) continue;
      for (const f of await fsp.readdir(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const full = path.join(dir, f);
        found.push({ avatar, full, stat: await fsp.stat(full) });
      }
    }
    found.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    return Promise.all(found.slice(0, limit).map(async x => ({ avatar: x.avatar, ...(await summarizeChat(x.full, x.stat)) })));
  }

  /** The file a chat of `avatar` is kept in. */
  chatFile(avatar: string, file: string): string {
    return safeJoin(this.chatDir(avatar), `${file}.jsonl`);
  }

  async readChat(avatar: string, file: string): Promise<ChatFile> {
    const text = await fsp.readFile(this.chatFile(avatar, file), 'utf8');
    return parseChatJsonl(text);
  }

  async readChatRaw(avatar: string, file: string): Promise<string> {
    return fsp.readFile(safeJoin(this.chatDir(avatar), `${file}.jsonl`), 'utf8');
  }

  /** Write a chat, keeping a backup of the previous version under `backupDir`. */
  async writeChat(avatar: string, file: string, header: ChatHeader, messages: ChatMessage[], backupDir?: string): Promise<void> {
    const dir = this.chatDir(avatar);
    await fsp.mkdir(dir, { recursive: true });
    const full = safeJoin(dir, `${file}.jsonl`);
    if (backupDir && fs.existsSync(full)) {
      const bdir = path.join(backupDir, path.basename(dir));
      await fsp.mkdir(bdir, { recursive: true });
      const stamp = new Date().toISOString().slice(0, 13).replace(/[:T]/g, '-');
      const target = path.join(bdir, `${file}.${stamp}.jsonl`);
      if (!fs.existsSync(target)) await fsp.copyFile(full, target);
    }
    await writeAtomic(full, serializeChatJsonl(header, messages));
  }

  async renameChat(avatar: string, from: string, to: string): Promise<string> {
    const dir = this.chatDir(avatar);
    const name = sanitizeFileName(to);
    const src = safeJoin(dir, `${from}.jsonl`);
    const dst = safeJoin(dir, `${name}.jsonl`);
    if (fs.existsSync(dst)) throw new PathError(`chat "${name}" already exists`);
    await fsp.rename(src, dst);
    return name;
  }

  async deleteChat(avatar: string, file: string): Promise<void> {
    const full = safeJoin(this.chatDir(avatar), `${file}.jsonl`);
    await backupFile(full, this.backupRoot, 'chats-deleted', path.basename(this.chatDir(avatar)));
    await fsp.unlink(full);
  }

  /** ST's usage stats (Persona Management → Usage Stats) over every chat and group chat here. */
  async usageStats(): Promise<UsageStats> {
    const files: string[] = [];
    const collect = async (dir: string, depth: number) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && depth > 0) await collect(full, depth - 1);
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(full);
      }
    };
    await collect(this.dir('chats'), 1);
    await collect(this.dir('group chats'), 0);
    const stats: UsageStats = { total_gen_time: 0, user_msg_count: 0, non_user_msg_count: 0, user_word_count: 0, non_user_word_count: 0, total_swipe_count: 0, date_first_chat: 0, date_last_chat: 0 };
    const seen = (t: number) => {
      if (!Number.isFinite(t) || t <= 0) return;
      stats.date_first_chat = stats.date_first_chat ? Math.min(stats.date_first_chat, t) : t;
      stats.date_last_chat = Math.max(stats.date_last_chat, t);
    };
    for (const file of files) {
      let chat: ChatFile;
      try { chat = parseChatJsonl(await fsp.readFile(file, 'utf8')); } catch { continue; }
      for (const m of chat.messages) {
        if (m.is_system) continue;
        const words = countWords(m.mes ?? '');
        if (m.is_user) { stats.user_msg_count++; stats.user_word_count += words; }
        else {
          stats.non_user_msg_count++; stats.non_user_word_count += words;
          stats.total_swipe_count += Math.max(0, (m.swipes?.length ?? 1) - 1);
          const started = Date.parse(String(m.gen_started ?? '')), finished = Date.parse(String(m.gen_finished ?? ''));
          if (finished > started) stats.total_gen_time += finished - started;
        }
        seen(Date.parse(String(m.gen_started ?? m.send_date ?? '')));
      }
    }
    return stats;
  }

  // ---- world info ------------------------------------------------------------

  async listWorlds(): Promise<string[]> {
    const dir = this.dir('worlds');
    if (!fs.existsSync(dir)) return [];
    return (await fsp.readdir(dir)).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, '')).sort((a, b) => a.localeCompare(b));
  }

  async getWorld(name: string): Promise<WorldBook | null> {
    const full = safeJoin(this.dir('worlds'), `${name}.json`);
    if (!fs.existsSync(full)) return null;
    return normalizeWorldBook(JSON.parse(await fsp.readFile(full, 'utf8')), name);
  }

  /** `backup: false` skips the backup of the book it replaces. */
  async saveWorld(name: string, data: WorldBook, { backup = true } = {}): Promise<void> {
    const dir = this.dir('worlds');
    await fsp.mkdir(dir, { recursive: true });
    const full = safeJoin(dir, `${sanitizeFileName(name)}.json`);
    if (backup) await backupFile(full, this.backupRoot, 'worlds');
    const { name: _n, ...rest } = data as WorldBook & { name?: string };
    await writeAtomic(full, JSON.stringify({ ...rest, entries: data.entries ?? {} }, null, 4));
  }

  async renameWorld(from: string, to: string): Promise<string> {
    const dir = this.dir('worlds');
    const name = sanitizeFileName(to);
    const dst = safeJoin(dir, `${name}.json`);
    if (fs.existsSync(dst)) throw new PathError(`world "${name}" already exists`);
    await fsp.rename(safeJoin(dir, `${from}.json`), dst);
    return name;
  }

  async deleteWorld(name: string): Promise<void> {
    const full = safeJoin(this.dir('worlds'), `${name}.json`);
    await backupFile(full, this.backupRoot, 'worlds');
    await fsp.unlink(full);
  }

  // ---- presets ------------------------------------------------------------------

  async listPresets(): Promise<string[]> {
    const dir = this.dir('OpenAI Settings');
    if (!fs.existsSync(dir)) return [];
    return (await fsp.readdir(dir)).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, '')).sort((a, b) => a.localeCompare(b));
  }

  /** Every chat completion preset by name (ST's openai_settings); unreadable ones are left out. */
  async allPresets(): Promise<Record<string, Preset>> {
    const names = await this.listPresets();
    const out: Record<string, Preset> = {};
    for (const [i, preset] of (await Promise.all(names.map(n => this.getPreset(n)))).entries()) if (preset) out[names[i]] = preset;
    return out;
  }

  async getPreset(name: string): Promise<Preset | null> {
    const full = safeJoin(this.dir('OpenAI Settings'), `${name}.json`);
    if (!fs.existsSync(full)) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(await fsp.readFile(full, 'utf8'));
    } catch (err) {
      // a truncated or hand-broken file: it reads as "no such preset" instead of failing every caller
      console.warn(`[myTavern] preset "${name}" is not valid JSON, ignored: ${(err as Error).message}`);
      return null;
    }
    // preset files are user files; the editors read prompts / prompt_order straight through, so the shape is
    // completed here (as ST's prompt manager does when it loads one), with ST's Default.json as the fallback
    return normalizePreset(raw, presetDefault());
  }

  async savePreset(name: string, data: Preset): Promise<string> {
    // ST's /api/presets/save refuses an empty body and an unusable name, nothing else: whatever the file
    // holds is stored, and reading it back is what completes its shape
    if (!data) throw new PathError('no preset to save');
    const dir = this.dir('OpenAI Settings');
    await fsp.mkdir(dir, { recursive: true });
    const clean = sanitizeFileName(name);
    const full = safeJoin(dir, `${clean}.json`);
    await backupFile(full, this.backupRoot, 'presets');
    // written as it came, like ST's /api/presets/save: reading it back is what completes its shape
    await writeAtomic(full, JSON.stringify(data, null, 4));
    return clean;
  }

  async renamePreset(from: string, to: string): Promise<string> {
    const dir = this.dir('OpenAI Settings');
    const name = sanitizeFileName(to);
    const dst = safeJoin(dir, `${name}.json`);
    if (fs.existsSync(dst)) throw new PathError(`preset "${name}" already exists`);
    await fsp.rename(safeJoin(dir, `${from}.json`), dst);
    return name;
  }

  async deletePreset(name: string): Promise<void> {
    const full = safeJoin(this.dir('OpenAI Settings'), `${name}.json`);
    await backupFile(full, this.backupRoot, 'presets');
    await fsp.unlink(full);
  }

  // ---- themes / quick replies ----------------------------------------------------------

  async listJsonDir(sub: string): Promise<Array<{ name: string; data: any }>> {
    const dir = this.dir(sub);
    if (!fs.existsSync(dir)) return [];
    const out: Array<{ name: string; data: any }> = [];
    for (const f of await fsp.readdir(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        out.push({ name: f.replace(/\.json$/, ''), data: JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8')) });
      } catch { /* skip broken file */ }
    }
    return out;
  }

  // ---- settings & secrets --------------------------------------------------------

  async saveQuickReplySet(value: unknown, create = false): Promise<QuickReplySet> {
    let set: QuickReplySet;
    try { set = normalizeQuickReplySet(value); } catch (err) { throw new PathError((err as Error).message); }
    if (sanitizeFileName(set.name) !== set.name) throw new PathError('Set names can\'t contain file paths or special file characters');
    const dir = this.dir('QuickReplies');
    const full = safeJoin(dir, `${set.name}.json`);
    if (create && fs.existsSync(full)) throw new PathError(`The set "${set.name}" already exists`);
    await fsp.mkdir(dir, { recursive: true });
    await backupFile(full, this.backupRoot, 'quick-replies');
    await writeAtomic(full, JSON.stringify(set, null, 4));
    return set;
  }

  async renameQuickReplySet(from: string, to: string): Promise<QuickReplySet> {
    const source = safeJoin(this.dir('QuickReplies'), `${from}.json`);
    const data = JSON.parse(await fsp.readFile(source, 'utf8'));
    await backupFile(source, this.backupRoot, 'quick-replies');
    const saved = await this.saveQuickReplySet({ ...data, name: to }, true);
    await fsp.unlink(source);
    return saved;
  }

  async deleteQuickReplySet(name: string): Promise<void> {
    const full = safeJoin(this.dir('QuickReplies'), `${name}.json`);
    await backupFile(full, this.backupRoot, 'quick-replies');
    await fsp.unlink(full);
  }

  async rawSettings(): Promise<any> {
    const full = this.dir('settings.json');
    if (!fs.existsSync(full)) return {};
    return JSON.parse(await fsp.readFile(full, 'utf8'));
  }

  /** ST's secrets.json (API keys), read only when the user imports them; {} when there is none. */
  async rawSecrets(): Promise<any> {
    const full = this.dir('secrets.json');
    if (!fs.existsSync(full)) return {};
    return JSON.parse(await fsp.readFile(full, 'utf8'));
  }

  async settingsSummary(): Promise<STSettingsSummary> {
    return summarizeSTSettings(await this.rawSettings());
  }
}

/** The parts of an ST settings.json myTavern reads: personas, world info settings, regexes, the selected preset and connection. */
export function summarizeSTSettings(s: any): STSettingsSummary {
  s ??= {};
  const pu = s.power_user ?? {};
  const oai = s.oai_settings ?? {};
  const wi = s.world_info_settings ?? {};
  const ext = s.extension_settings ?? {};
  const personaNames: Record<string, string> = pu.personas ?? {};
  const personaDescs: Record<string, any> = pu.persona_descriptions ?? {};
  const userAvatar = s.user_avatar ?? 'user-default.png';
  const personas: Persona[] = Object.entries(personaNames).map(([avatar, name]) => {
    const d = personaDescs[avatar] ?? {};
    return {
      avatar,
      name: String(name),
      description: String(d.description ?? (avatar === userAvatar ? pu.persona_description ?? '' : '')),
      position: Number(d.position ?? pu.persona_description_position ?? 0),
      depth: Number(d.depth ?? pu.persona_description_depth ?? 2),
      role: Number(d.role ?? pu.persona_description_role ?? 0),
      lorebook: d.lorebook ?? '',
      ...(d.title ? { title: String(d.title) } : {}),
      ...(Array.isArray(d.connections) ? { connections: d.connections } : {}),
    };
  });
  const source = String(oai.chat_completion_source ?? 'openai');
  return {
    userName: String(personaNames[userAvatar] ?? s.username ?? 'User'),
    userAvatar,
    personas,
    wi: {
      depth: Number(wi.world_info_depth ?? 2),
      budgetPercent: Number(wi.world_info_budget ?? 25),
      budgetCap: Number(wi.world_info_budget_cap ?? 0),
      recursive: !!wi.world_info_recursive,
      caseSensitive: !!wi.world_info_case_sensitive,
      matchWholeWords: !!wi.world_info_match_whole_words,
      useGroupScoring: !!wi.world_info_use_group_scoring,
      maxRecursionSteps: Number(wi.world_info_max_recursion_steps ?? 0),
      minActivations: Number(wi.world_info_min_activations ?? 0),
      minActivationsDepthMax: Number(wi.world_info_min_activations_depth_max ?? 0),
      includeNames: wi.world_info_include_names ?? true,
      characterStrategy: Number(wi.world_info_character_strategy ?? 1),
      overflowAlert: !!wi.world_info_overflow_alert,
      globalSelect: wi.world_info?.globalSelect ?? [],
      charLore: wi.world_info?.charLore ?? [],
    },
    regex: Array.isArray(ext.regex) ? ext.regex : [],
    characterAllowedRegex: Array.isArray(ext.character_allowed_regex) ? ext.character_allowed_regex : [],
    presetAllowedRegex: ext.preset_allowed_regex ?? {},
    globalVariables: ext.variables?.global ?? {},
    presetName: String(oai.preset_settings_openai ?? 'Default'),
    connection: {
      source,
      customUrl: String(oai.custom_url ?? ''),
      customModel: String(oai.custom_model ?? ''),
      model: String(oai[MODEL_KEY[source] ?? 'openai_model'] ?? ''),
      postProcessing: String(oai.custom_prompt_post_processing ?? ''),
      reverseProxy: String(oai.reverse_proxy ?? ''),
      temperature: oai.temp_openai,
      maxContext: oai.openai_max_context,
      maxTokens: oai.openai_max_tokens,
    },
  };
}
