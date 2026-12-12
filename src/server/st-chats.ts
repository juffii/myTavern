/**
 * SillyTavern's chat file helpers (src/endpoints/chats.js) for its own chat endpoints that extensions call:
 * the chat info lines of /api/chats/search and /group/info, and the integrity check of /save and /group/save.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';

/** ST's formatBytes (the `bytes` package): 512B, 1.5KB, 2MB. */
export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${Number(n.toFixed(2))}${units[i]}`;
}

const tryParse = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** ST's ChatInfo, as getChatInfo answers it. */
export interface STChatInfo {
  match: boolean;
  file_id?: string;
  file_name?: string;
  file_size?: string;
  chat_items?: number;
  mes?: string;
  last_mes?: number | string;
  chat_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * ST getChatInfo: a chat file's name, size, number of messages, last message and its date, read line by line;
 * `matcher` is given the messages' texts so far and says whether they match (ST's search). A file that is gone
 * is `{ match: false }`.
 */
export async function chatInfo(file: string, additional: Record<string, unknown> = {}, withMetadata = false, matcher: ((texts: string[]) => boolean) | null = null): Promise<STChatInfo> {
  const parsed = path.parse(file);
  const hasMatcher = typeof matcher === 'function';
  let stats: fs.Stats;
  try {
    stats = await fsp.stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { match: false };
    throw err;
  }
  const info: STChatInfo = { match: false, file_id: parsed.name, file_name: parsed.base, file_size: formatBytes(stats.size), chat_items: 0, mes: '[The chat is empty]', last_mes: stats.mtimeMs, ...additional };
  if (stats.size === 0) return info;
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(file);
    const gone = (err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? resolve({ match: false }) : reject(err));
    stream.on('error', gone);
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on('error', gone);
    let lastLine: string | undefined;
    let count = 0;
    let anyMatch = false;
    let buffer: string[] = [];
    rl.on('line', line => {
      if (withMetadata && count === 0) {
        const json = tryParse(line);
        if (json && typeof json.chat_metadata === 'object' && json.chat_metadata !== null) info.chat_metadata = json.chat_metadata;
      }
      if (hasMatcher && !anyMatch && count > 0) {
        const json = tryParse(line);
        if (json) {
          buffer.push(json.mes || '');
          if (matcher!(buffer)) { anyMatch = true; buffer = []; }
        }
      }
      count++;
      lastLine = line;
    });
    rl.on('close', () => {
      if (!lastLine) return resolve(info);
      const json = tryParse(lastLine);
      if (json && (json.name || json.character_name || json.chat_metadata)) {
        info.chat_items = count - 1;
        info.mes = json.mes || '[The message is empty]';
        info.last_mes = json.send_date || new Date(Math.round(stats.mtimeMs)).toISOString();
      } else {
        // a truncated or hand-edited last line: the chat is still listed, from what the file's stat says
        console.warn('Found an invalid or corrupted last line in a chat file:', file);
        info.chat_items = Math.max(count - 2, 0);
        info.mes = '[The message is empty]';
      }
      info.match = hasMatcher ? anyMatch : true;
      resolve(info);
    });
  });
}

/** ST getPreviewMessage: the last 400 characters of a message, with `...` before them when cut. */
export const previewMessage = (message?: string): string => (!message ? '' : message.length > 400 ? `...${message.substring(message.length - 400)}` : message);

/**
 * ST chatSearch (/api/chats/search) over `files`: each chat whose messages hold every word of `query`, or
 * whose name does, as { file_name, file_size, message_count, last_mes, preview_message }; every chat without a
 * query.
 */
export async function searchChats(files: string[], query: unknown): Promise<Array<Record<string, unknown>>> {
  const fragments = query ? String(query).trim().toLowerCase().split(/\s+/).filter(x => x) : [];
  const hasTextMatch = (texts: string[]) => fragments.length === 0 || fragments.every(fragment => texts.some(text => String(text ?? '').toLowerCase().includes(fragment)));
  const results: Array<Record<string, unknown>> = [];
  for (const file of files) {
    const info = await chatInfo(file, {}, false, query ? hasTextMatch : null);
    const hasMatch = info.match || hasTextMatch([info.file_id ?? '']);
    if (!info.file_name) continue;
    if (query && info.chat_items === 0 && !hasMatch) continue;
    if (!query || hasMatch) results.push({ file_name: info.file_id, file_size: info.file_size, message_count: info.chat_items, last_mes: info.last_mes, preview_message: previewMessage(info.mes) });
  }
  return results;
}

/**
 * ST checkChatIntegrity: whether a chat may be saved over `file` by a page that read the chat with integrity
 * id `slug`. A missing or empty file, or one whose header has no id, may; a file whose first line is no chat
 * header may not (it may be a broken file, overwritten only when the page insists).
 */
export async function chatIntact(file: string, slug: string): Promise<boolean> {
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(file);
  } catch {
    return true;
  }
  if (stat.size === 0) return true;
  const firstLine = await new Promise<string>((resolve, reject) => {
    const stream = fs.createReadStream(file, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let done = false;
    rl.on('line', line => { if (!done) { done = true; resolve(line); rl.close(); stream.destroy(); } });
    rl.on('close', () => { if (!done) resolve(''); });
    stream.on('error', reject);
  });
  const header = tryParse(firstLine.replace(/^﻿/, ''));
  if (typeof header !== 'object' || header === null || Array.isArray(header)) {
    console.warn(`File "${file}" is not empty, but its first line could not be parsed as a chat header. Overwriting it requires an explicit confirmation.`);
    return false;
  }
  const integrity = header?.chat_metadata?.integrity;
  return !integrity || integrity === slug;
}

/**
 * ST trySaveChat's check: null when `chat` (ST's lines, header first) may be saved over `file`, else the
 * answer ST gives, { error: 'integrity' } with 400. `force` (the page confirmed) skips it.
 */
export async function integrityRefusal(chat: unknown[], file: string, force: unknown): Promise<{ error: 'integrity' } | null> {
  if (force) return null;
  const slug = (chat?.[0] as { chat_metadata?: { integrity?: unknown } } | undefined)?.chat_metadata?.integrity;
  if (!slug || await chatIntact(file, String(slug))) return null;
  console.error(`Chat integrity check failed for "${file}". The expected integrity slug was "${slug}".`);
  return { error: 'integrity' };
}
