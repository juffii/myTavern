/**
 * SillyTavern's character form and chat import formats (src/endpoints/characters.js charaFormatData,
 * src/endpoints/chats.js importers), for ST's own endpoints that extensions call: /api/characters/create,
 * /api/characters/edit and /api/chats/import.
 */
import { cloneDeep, get, isPlainObject, isUndefined, set, unset } from 'lodash-es';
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

// ---- validation, merge and export (ST characters.js, validator/TavernCardValidator.js) ----------------

/** ST middleware/validateFileName.js forbiddenRegExp (Windows' form, the stricter): a name with a path in it. */
export const FORBIDDEN_FILE_NAME = /[/\x00\\]/;

/**
 * ST getFileNameValidationFunction(field): whether the body's `field` names a file with a path in it, which ST
 * answers 400 before the route runs.
 */
export function forbiddenFileName(body: unknown, field: string): boolean {
  if (!body || typeof body !== 'object' || !(field in body)) return false;
  const value = (body as Record<string, unknown>)[field];
  return value != null && typeof (value as { toString?: unknown }).toString === 'function' && FORBIDDEN_FILE_NAME.test(String(value));
}

/**
 * ST TavernCardValidator.validate: null when the card is a V1, V2 or V3 card, else the field that failed
 * (lastValidationError: the last check that failed, as ST reports it).
 */
export function tavernCardError(card: any): string | null {
  let last: string | null = null;
  const has = (o: any, field: string, prefix = '') => {
    if (!o || !Object.hasOwn(o, field)) { last = `${prefix}${field}`; return false; }
    return true;
  };
  const v1 = () => ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'].every(f => has(card, f));
  const v2 = () => {
    if (card.spec !== 'chara_card_v2') { last = 'spec'; return false; }
    if (card.spec_version !== '2.0') { last = 'spec_version'; return false; }
    const data = card.data;
    if (!data) { last = 'No tavern card data found'; return false; }
    const fields = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions', 'alternate_greetings', 'tags', 'creator', 'character_version', 'extensions'];
    if (!(fields.every(f => has(data, f, 'data.')) && Array.isArray(data.alternate_greetings) && Array.isArray(data.tags) && typeof data.extensions === 'object')) return false;
    const book = data.character_book;
    if (!book) return true;
    return ['extensions', 'entries'].every(f => has(book, f, 'data.character_book.')) && Array.isArray(book.entries) && typeof book.extensions === 'object';
  };
  const v3 = () => {
    if (card.spec !== 'chara_card_v3') { last = 'spec'; return false; }
    if (Number(card.spec_version) < 3.0 || Number(card.spec_version) >= 4.0) { last = 'spec_version'; return false; }
    if (!card.data || typeof card.data !== 'object') { last = 'No tavern card data found'; return false; }
    return true;
  };
  return v1() || v2() || v3() ? null : last ?? 'Validation failed';
}

/** ST's UNSET_SENTINEL: a value of a merge-attributes update that removes the key instead of setting it. */
export const UNSET_SENTINEL = '__@@UNSET@@__';

/** ST processUnsetSentinels: every key the update sets to the sentinel is removed from the merged card. */
function processUnsetSentinels(target: any, source: any): void {
  for (const key of Object.keys(source)) {
    if (source[key] === UNSET_SENTINEL) unset(target, key);
    else if (isPlainObject(source[key]) && isPlainObject(target[key])) processUnsetSentinels(target[key], source[key]);
  }
}

/**
 * ST mergeCharacterUpdate without the file: the card with `update` merged in (deepMerge, then the sentinels
 * removed, `json_data` never), or the validation error of the result.
 */
export function mergeCard(card: any, update: unknown): { card: any; error?: undefined } | { card?: undefined; error: string } {
  const patch = cloneDeep(update) as Record<string, unknown>;
  unset(patch, 'json_data');
  const base = cloneDeep(card);
  unset(base, 'json_data');
  const merged = deepMerge(base, patch);
  processUnsetSentinels(merged, patch);
  const error = tavernCardError(merged);
  return error ? { error } : { card: merged };
}

/** ST readFromV2: the V1 fields of a V2/V3 card taken from its data. */
function readFromV2(char: any): any {
  if (isUndefined(char.data)) return char;
  unset(char, 'json_data');
  const fieldMappings: Record<string, string> = { name: 'name', description: 'description', personality: 'personality', scenario: 'scenario', first_mes: 'first_mes', mes_example: 'mes_example', talkativeness: 'extensions.talkativeness', fav: 'extensions.fav', tags: 'tags' };
  for (const [charField, v2Path] of Object.entries(fieldMappings)) {
    const v2Value = get(char.data, v2Path);
    if (isUndefined(v2Value)) {
      const defaultValue = v2Path === 'extensions.talkativeness' ? 0.5 : v2Path === 'extensions.fav' ? false : undefined;
      if (isUndefined(defaultValue)) continue;
      char[charField] = defaultValue;
    }
    char[charField] = v2Value;
  }
  char.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;
  return char;
}

/** ST getCharaCardV2: a card as V2 (a V1 card converted as ST's convertToV2 does, the others read from V2). */
export async function getCharaCardV2(card: any, readWorld: (name: string) => Promise<WorldBook | null>): Promise<any> {
  if (card.spec !== undefined) return readFromV2(card);
  const result = await charaFormatData({
    json_data: JSON.stringify(card), ch_name: card.name, description: card.description, personality: card.personality, scenario: card.scenario,
    first_mes: card.first_mes, mes_example: card.mes_example, creator_notes: card.creatorcomment, talkativeness: card.talkativeness, fav: card.fav,
    creator: card.creator, tags: card.tags, depth_prompt_prompt: card.depth_prompt_prompt, depth_prompt_depth: card.depth_prompt_depth, depth_prompt_role: card.depth_prompt_role,
  }, readWorld);
  result.chat = card.chat ?? `${card.name} - ${humanizedDateTime()}`;
  result.create_date = card.create_date || new Date().toISOString();
  return result;
}

/** ST unsetPrivateFields: what an exported card does not carry (its favorite mark, its current chat). */
export function unsetPrivateFields(card: any): void {
  set(card, 'fav', false);
  set(card, 'data.extensions.fav', false);
  unset(card, 'chat');
}

/**
 * ST's name for a copy of the card `avatar` (characters.js /duplicate): `name_1.png`, or the number after a
 * trailing `_<n>` raised by one, the first such name no card has.
 */
export function duplicateCardName(avatar: string, exists: (file: string) => boolean): string {
  const ext = avatar.includes('.') ? avatar.slice(avatar.lastIndexOf('.')) : '';
  const parts = avatar.slice(0, avatar.length - ext.length).split('_');
  const last = parts[parts.length - 1];
  let suffix = 1;
  let baseName: string;
  if (!isNaN(Number(last)) && parts.length > 1) {
    suffix = parseInt(last) + 1;
    baseName = parts.slice(0, -1).join('_');
  } else {
    baseName = parts.join('_');
  }
  while (exists(`${baseName}_${suffix}${ext}`)) suffix++;
  return `${baseName}_${suffix}${ext}`;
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
