/**
 * SillyTavern's character form and chat import formats (src/endpoints/characters.js charaFormatData,
 * src/endpoints/chats.js importers), for ST's own endpoints that extensions call: /api/characters/create,
 * /api/characters/edit and /api/chats/import.
 */
import { humanizedDateTime } from '../core/st/chat';
import { convertWorldInfoToCharacterBook } from '../core/st/card';
import type { WorldBook } from '../core/st/types';

type Form = Record<string, unknown>;

const tryParse = (text: unknown): any => {
  try {
    return JSON.parse(String(text));
  } catch {
    return undefined;
  }
};
const isObject = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);

/** ST util.js deepMerge. */
export function deepMerge(target: any, source: any): any {
  const output = Object.assign({}, target);
  if (isObject(target) && isObject(source)) {
    for (const key of Object.keys(source)) {
      if (isObject(source[key])) {
        if (!(key in target)) Object.assign(output, { [key]: source[key] });
        else output[key] = deepMerge(target[key], source[key]);
      } else {
        Object.assign(output, { [key]: source[key] });
      }
    }
  }
  return output;
}

/**
 * A multipart body as ST's multer and body parser read it: `key[]` and `key[0]` (object-to-formdata, which
 * extensions use) and repeated keys are arrays, `a[b]` nests.
 */
export function formFields(body: Record<string, unknown>): Form {
  const out: Form = {};
  const set = (keys: string[], value: unknown) => {
    let at: any = out;
    keys.forEach((key, i) => {
      const last = i === keys.length - 1;
      const next = keys[i + 1];
      if (key === '') {
        // `key[]`: append
        if (last) at.push(...(Array.isArray(value) ? value : [value]));
        else at.push(at = next === '' || /^\d+$/.test(next) ? [] : {});
        return;
      }
      if (last) {
        if (at[key] !== undefined && !Array.isArray(at)) at[key] = [...(Array.isArray(at[key]) ? at[key] : [at[key]]), ...(Array.isArray(value) ? value : [value])];
        else at[key] = value;
        return;
      }
      at[key] ??= next === '' || /^\d+$/.test(next) ? [] : {};
      at = at[key];
    });
  };
  for (const [name, value] of Object.entries(body)) {
    const m = name.match(/^([^[\]]+)((?:\[[^[\]]*\])*)$/);
    if (!m) { out[name] = value; continue; }
    const keys = [m[1], ...[...m[2].matchAll(/\[([^[\]]*)\]/g)].map(x => x[1])];
    set(keys, value);
  }
  return out;
}

/**
 * ST charaFormatData: the card a character form describes. `json_data` keeps the keys ST does not edit;
 * `extensions` (JSON) is merged into the card's extensions; a linked world book is embedded.
 */
export async function charaFormatData(data: Form, readWorld: (name: string) => Promise<WorldBook | null>): Promise<Record<string, any>> {
  const char: Record<string, any> = tryParse(data.json_data) || {};
  delete char.json_data;
  const text = (key: string) => (data[key] ? String(data[key]) : '');
  const alternateGreetings = Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(String) : typeof data.alternate_greetings === 'string' ? [data.alternate_greetings] : [];
  const tags = typeof data.tags === 'string' ? data.tags.split(',').map(x => x.trim()).filter(x => x) : Array.isArray(data.tags) ? data.tags : [];
  const name = String(data.ch_name ?? '');

  // Spec V1 fields
  Object.assign(char, {
    name, description: text('description'), personality: text('personality'), scenario: text('scenario'), first_mes: text('first_mes'), mes_example: text('mes_example'),
    // old ST extension fields
    creatorcomment: text('creator_notes'), avatar: 'none', chat: `${name} - ${humanizedDateTime()}`,
    talkativeness: data.talkativeness || 0.5, fav: data.fav == 'true', tags,
    spec: 'chara_card_v2', spec_version: '2.0',
  });
  char.data = isObject(char.data) ? char.data : {};
  Object.assign(char.data, {
    name, description: text('description'), personality: text('personality'), scenario: text('scenario'), first_mes: text('first_mes'), mes_example: text('mes_example'),
    creator_notes: text('creator_notes'), system_prompt: text('system_prompt'), post_history_instructions: text('post_history_instructions'),
    tags, creator: text('creator'), character_version: text('character_version'), alternate_greetings: alternateGreetings,
  });
  char.data.extensions = isObject(char.data.extensions) ? char.data.extensions : {};
  Object.assign(char.data.extensions, { talkativeness: data.talkativeness || 0.5, fav: data.fav == 'true', world: text('world') });
  const depth = Number(data.depth_prompt_depth);
  char.data.extensions.depth_prompt = {
    ...(isObject(char.data.extensions.depth_prompt) ? char.data.extensions.depth_prompt : {}),
    prompt: data.depth_prompt_prompt ?? '',
    depth: data.depth_prompt_depth !== undefined && !isNaN(depth) ? depth : 4,
    role: data.depth_prompt_role ?? 'system',
  };
  if (data.world) {
    const book = await readWorld(String(data.world)).catch(() => null);
    if (book) char.data.character_book = convertWorldInfoToCharacterBook(String(data.world), book.entries);
    else console.warn(`Failed to read world info file: ${data.world}. Character book will not be available.`);
  }
  if (data.extensions) {
    const extensions = tryParse(data.extensions);
    if (extensions !== undefined) char.data.extensions = deepMerge(char.data.extensions, extensions);
    else console.warn(`Failed to parse extensions JSON: ${data.extensions}`);
  }
  return char;
}

// ---- chat import (ST chats.js) ---------------------------------------------------------------------

const header = () => ({ chat_metadata: {}, user_name: 'unused', character_name: 'unused' });
const lines = (chat: object[]) => chat.map(x => JSON.stringify(x)).join('\n');
const message = (name: string, isUser: boolean, mes: unknown, date = new Date()) => ({ name, is_user: isUser, send_date: date.toISOString(), mes, extra: {} });

function importOobaChat(userName: string, characterName: string, json: any): string {
  const chat: object[] = [header()];
  for (const arr of json.data_visible) {
    if (arr[0]) chat.push(message(userName, true, arr[0]));
    if (arr[1]) chat.push(message(characterName, false, arr[1]));
  }
  return lines(chat);
}

function importAgnaiChat(userName: string, characterName: string, json: any): string {
  return lines([header(), ...json.messages.map((m: any) => message(m.userId ? userName : characterName, !!m.userId, m.msg))]);
}

function importCAIChat(userName: string, characterName: string, json: any): string[] {
  return (json.histories.histories ?? []).map((history: any) => lines([header(), ...history.msgs.map((m: any) => message(m.src.is_human ? userName : characterName, m.src.is_human, m.text))]));
}

function importKoboldLiteChat(_userName: string, _characterName: string, data: any): string {
  const inputToken = '{{[INPUT]}}', outputToken = '{{[OUTPUT]}}';
  const userName = String(data.savedsettings.chatname);
  const characterName = String(data.savedsettings.chatopponent).split('||$||')[0];
  const convert = (msg: string) => {
    const isUser = msg.includes(inputToken);
    return { name: isUser ? userName : characterName, is_user: isUser, mes: msg.replaceAll(inputToken, '').replaceAll(outputToken, '').trim(), send_date: new Date().toISOString(), extra: {} };
  };
  const messages = data.actions.map(convert);
  if (data.prompt) messages.unshift(convert(data.prompt));
  return lines([header(), ...messages]);
}

function importRisuChat(userName: string, characterName: string, json: any): string {
  return lines([header(), ...json.data.message.map((m: any) => {
    const isUser = m.role === 'user';
    return message(m.name ?? (isUser ? userName : characterName), isUser, m.data ?? '', new Date(Number(m.time ?? Date.now())));
  })]);
}

/** ST flattenChubChat: Chub's `mes.message` and swipe objects as plain text. */
export function flattenChubChat(rows: string[]): string {
  return rows.map(line => {
    const row = tryParse(line);
    if (!row) return line;
    if (row.mes && row.mes.message) row.mes = row.mes.message;
    if (Array.isArray(row.swipes)) row.swipes = row.swipes.map((s: any) => (s.message ? s.message : s));
    return JSON.stringify(row);
  }).join('\n');
}

/** A .json chat of another frontend as ST JSONL texts, or null for an unknown format. */
export function importJsonChat(userName: string, characterName: string, json: any): string[] | null {
  const importer = json.savedsettings !== undefined ? importKoboldLiteChat
    : json.histories !== undefined ? importCAIChat
    : Array.isArray(json.data_visible) ? importOobaChat
    : Array.isArray(json.messages) ? importAgnaiChat
    : json.type === 'risuChat' ? importRisuChat
    : null;
  if (!importer) return null;
  const chat = importer(userName, characterName, json);
  return Array.isArray(chat) ? chat : [chat];
}

/** Whether a .jsonl chat's first line is an ST chat header. */
export function isChatHeader(line: string): boolean {
  const json = JSON.parse(line);
  return json.user_name !== undefined || json.name !== undefined || json.chat_metadata !== undefined;
}
