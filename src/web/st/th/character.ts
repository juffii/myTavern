/** Tavern Helper character, raw character, persona and tavern regex APIs. */
import { cloneDeep, debounce, defaultsDeep, omit } from 'lodash-es';
import type { Character, RegexScript } from '@core/st/types';
import { RegexPlacement } from '@core/st/types';
import { chatDepths } from '@core/st/history';
import { st, chat, name2, extensionSettings, charaFileName, type STCharacter } from '../state';
import { api } from '../../api';
import { getCharacterFull, saveCharacter, savePresetData, loadPresetData } from '../data';
import { eventSource, event_types } from '../bus';
import { replaceMacroLike } from './chat';
import { uuidv4 } from '../util';
import { t } from '../../i18n';

// ---- lookups -----------------------------------------------------------------------------

export function findCharacterIndex(name: string): number {
  if (!name || name === 'current') return st.thisChid ?? -1;
  const lower = name.toLowerCase();
  return st.characters.findIndex(c => c.name.toLowerCase() === lower || c.avatar.toLowerCase() === lower || c.avatar.toLowerCase() === `${lower}.png`);
}

export function findCharacter(name: string): STCharacter | null {
  const i = findCharacterIndex(name);
  return i === -1 ? null : st.characters[i] ?? null;
}

// ---- raw character (legacy) ---------------------------------------------------------------

export function getCharData(name = 'current'): STCharacter | null {
  return findCharacter(name || 'current');
}

export function getCharAvatarPath(name = 'current'): string | null {
  const c = findCharacter(name || 'current');
  return c ? `/characters/${c.avatar}` : null;
}

export async function getChatHistoryBrief(name = 'current'): Promise<any[] | null> {
  const c = findCharacter(name || 'current');
  if (!c) return null;
  const chats = await api.chats(c.avatar);
  return chats.map(x => ({ file_name: `${x.file}.jsonl`, file_size: `${(x.size / 1024).toFixed(2)}kb`, chat_items: x.messageCount, mes: x.lastMessage, last_mes: x.lastDate, ch_name: c.name, avatar_url: c.avatar }));
}

export async function getChatHistoryDetail(data: any[], _isGroup = false): Promise<Record<string, any>> {
  const out: Record<string, any> = {};
  for (const item of data ?? []) {
    const file = String(item?.file_name ?? '').replace(/\.jsonl$/, '');
    const avatar = item?.avatar_url ?? findCharacter(item?.ch_name ?? 'current')?.avatar;
    if (!file || !avatar) continue;
    try {
      const c = await api.chat(avatar, file);
      out[item.file_name] = c.messages;
    } catch { /* skip */ }
  }
  return out;
}

export class RawCharacter {
  constructor(private data: STCharacter) {}
  static find({ name }: { name: string }) {
    return findCharacter(name);
  }
  static findIndex(name: string) {
    return findCharacterIndex(name);
  }
  getCardData() {
    return this.data;
  }
  getAvatarId() {
    return this.data.avatar || '';
  }
  getRegexScripts() {
    return this.data.data?.extensions?.regex_scripts || [];
  }
  getCharacterBook() {
    return this.data.data?.character_book || null;
  }
  getWorldName() {
    return this.data.data?.extensions?.world || '';
  }
}

// ---- characters (new API) ------------------------------------------------------------------

export function getCharacterNames(): string[] {
  return st.characters.map(c => c.name);
}

export function getCharacterIds(): string[] {
  return st.characters.map(c => c.avatar);
}

export function getCurrentCharacterName(): string | null {
  return name2() === '' ? null : name2();
}

export function getCurrentCharacterId(): string | null {
  return st.character?.avatar ?? null;
}

function toTHCharacter(c: Character): any {
  const data = c.data;
  let extensions: any = cloneDeep(data.extensions ?? {});
  if (Array.isArray(extensions.regex_scripts)) extensions.regex_scripts = extensions.regex_scripts.map(toTavernRegex);
  if (extensions.tavern_helper !== undefined) extensions.tavern_helper = Array.isArray(extensions.tavern_helper) ? Object.fromEntries(extensions.tavern_helper) : extensions.tavern_helper;
  extensions = omit(extensions, ['TavernHelper_scripts', 'TavernHelper_characterScriptVariables', 'fav', 'talkativeness', 'world', 'depth_prompt', 'pygmalion_id', 'github_repo', 'source_url', 'chub', 'risuai', 'sd_character_prompt']);
  return {
    avatar: c.avatar,
    version: data.character_version ?? '',
    creator: data.creator ?? '',
    creator_notes: data.creator_notes ?? '',
    description: data.description ?? '',
    first_messages: [data.first_mes ?? '', ...(data.alternate_greetings ?? [])],
    worldbook: data.extensions?.world || null,
    extensions,
  };
}

export async function getCharacter(name = 'current'): Promise<any> {
  const c = findCharacter(name);
  if (!c) throw Error(t`The character card '${name}' doesn't exist`);
  return cloneDeep(toTHCharacter(await getCharacterFull(c.avatar)));
}

function applyTHCharacter(base: Character, patch: any): Character {
  const next = cloneDeep(base);
  const d = next.data;
  if (patch.version !== undefined) d.character_version = patch.version;
  if (patch.creator !== undefined) d.creator = patch.creator;
  if (patch.creator_notes !== undefined) d.creator_notes = patch.creator_notes;
  if (patch.description !== undefined) d.description = patch.description;
  if (Array.isArray(patch.first_messages)) {
    d.first_mes = patch.first_messages[0] ?? '';
    d.alternate_greetings = patch.first_messages.slice(1);
  }
  if (patch.worldbook !== undefined) {
    d.extensions ??= {};
    if (patch.worldbook) d.extensions.world = patch.worldbook;
    else delete d.extensions.world;
  }
  if (patch.extensions) {
    const ext = { ...(d.extensions ?? {}), ...cloneDeep(patch.extensions) };
    if (Array.isArray(patch.extensions.regex_scripts)) ext.regex_scripts = patch.extensions.regex_scripts.map(fromTavernRegex);
    d.extensions = ext;
  }
  return next;
}

export async function createCharacter(name: string, character: any = {}): Promise<boolean> {
  if (name === 'current' || findCharacterIndex(name) !== -1) return false;
  const base: Character = {
    avatar: `${name}.png`,
    name,
    data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: { talkativeness: '0.5', fav: false, world: '', depth_prompt: { prompt: '', depth: 4, role: 'system' } } },
  };
  const avatar = character.avatar instanceof Blob ? character.avatar : undefined;
  await api.createCharacter(applyTHCharacter(base, character), avatar);
  await st.refreshCharacters();
  return true;
}

export async function replaceCharacter(name: string, character: any, _opts: { render?: string } = {}): Promise<void> {
  const target = findCharacter(name);
  if (!target) throw Error(t`The character card '${name}' doesn't exist`);
  const full = await getCharacterFull(target.avatar);
  if (character.avatar instanceof Blob) await api.replaceCharacterImage(target.avatar, character.avatar);
  await saveCharacter(applyTHCharacter(full, character));
  if (st.character?.avatar === target.avatar && character.extensions?.tavern_helper !== undefined) {
    const { runtime } = await import('./scripts');
    await runtime.reload(true);
  }
}

export async function createOrReplaceCharacter(name: string, character: any = {}, options: { render?: string } = {}): Promise<boolean> {
  if (findCharacterIndex(name) !== -1) {
    await replaceCharacter(name, character, options);
    return false;
  }
  await createCharacter(name, character);
  return true;
}

export async function deleteCharacter(name: string, opts: { delete_chats?: boolean } = {}): Promise<boolean> {
  const c = findCharacter(name);
  if (!c) return false;
  await api.deleteCharacter(c.avatar, opts.delete_chats ?? true);
  await eventSource.emit(event_types.CHARACTER_DELETED, { id: String(findCharacterIndex(name)), character: c });
  await st.refreshCharacters();
  return true;
}

export async function updateCharacterWith(name: string, updater: (c: any) => any): Promise<any> {
  const updated = await updater(await getCharacter(name));
  await replaceCharacter(name === 'current' ? st.character?.name ?? name : name, updated);
  return updated;
}

// ---- import raw ---------------------------------------------------------------------------------

export async function importRawCharacter(name: string, content: Blob): Promise<Response> {
  name = name.replace(/\.(?:png|json)$/, '');
  const existing = findCharacter(name);
  if (existing) {
    // replace in place: keep the file name, overwrite card + image
    const res = await api.importCharacter(content, `${name}.png`);
    const imported = await api.character(res.avatar);
    await saveCharacter({ ...imported, avatar: existing.avatar });
    await api.replaceCharacterImage(existing.avatar, content);
    await api.deleteCharacter(res.avatar, false);
  } else {
    await api.importCharacter(content, `${name}.png`);
  }
  await st.refreshCharacters();
  if (st.character && findCharacter(name)?.avatar === st.character.avatar) await st.refreshSession();
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}

export async function importRawChat(name: string, content: string): Promise<Response> {
  const c = st.character;
  if (!c) throw Error(t('Could not import the chat file; select a character card first'));
  const lines = content.split('\n').filter(l => l.trim());
  const header = JSON.parse(lines[0]);
  const messages = lines.slice(1).map(l => JSON.parse(l));
  await api.saveChat(c.avatar, name.replace(/\.jsonl$/, ''), header, messages);
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}

export async function importRawPreset(name: string, content: string): Promise<boolean> {
  try {
    await savePresetData(name, JSON.parse(content));
    return true;
  } catch {
    return false;
  }
}

export async function importRawWorldbook(name: string, content: string): Promise<boolean> {
  try {
    const { saveWorldInfo } = await import('../data');
    const json = JSON.parse(content);
    await saveWorldInfo(name, { entries: json.entries ?? {} });
    return true;
  } catch {
    return false;
  }
}

export function importRawTavernRegex(name: string, content: string): boolean {
  const json = JSON.parse(content);
  if (!('findRegex' in json)) return false;
  json.id = uuidv4();
  json.scriptName = name;
  const regex = [...(st.settings?.regex ?? []), json];
  void st.saveSettings({ regex }, { reload: true });
  return true;
}

// ---- tavern regex -------------------------------------------------------------------------

export function toTavernRegex(r: RegexScript): any {
  const placement = r.placement ?? [];
  return {
    id: r.id,
    script_name: r.scriptName,
    enabled: !r.disabled,
    find_regex: r.findRegex,
    trim_strings: r.trimStrings || [],
    replace_string: r.replaceString,
    source: {
      user_input: placement.includes(RegexPlacement.USER_INPUT),
      ai_output: placement.includes(RegexPlacement.AI_OUTPUT),
      slash_command: placement.includes(RegexPlacement.SLASH_COMMAND),
      world_info: placement.includes(RegexPlacement.WORLD_INFO),
      reasoning: placement.includes(RegexPlacement.REASONING),
    },
    destination: { display: !!r.markdownOnly, prompt: !!r.promptOnly },
    run_on_edit: !!r.runOnEdit,
    min_depth: typeof r.minDepth === 'number' ? r.minDepth : null,
    max_depth: typeof r.maxDepth === 'number' ? r.maxDepth : null,
  };
}

export function fromTavernRegex(t: any): RegexScript {
  return {
    id: t.id ?? uuidv4(),
    scriptName: t.script_name ?? '',
    disabled: !t.enabled,
    runOnEdit: !!t.run_on_edit,
    findRegex: t.find_regex ?? '',
    trimStrings: t.trim_strings || [],
    replaceString: t.replace_string ?? '',
    placement: [
      ...(t.source?.user_input ? [RegexPlacement.USER_INPUT] : []),
      ...(t.source?.ai_output ? [RegexPlacement.AI_OUTPUT] : []),
      ...(t.source?.slash_command ? [RegexPlacement.SLASH_COMMAND] : []),
      ...(t.source?.world_info ? [RegexPlacement.WORLD_INFO] : []),
      ...(t.source?.reasoning ? [RegexPlacement.REASONING] : []),
    ],
    substituteRegex: 0,
    minDepth: t.min_depth ?? null,
    maxDepth: t.max_depth ?? null,
    markdownOnly: !!t.destination?.display,
    promptOnly: !!t.destination?.prompt,
  };
}

export function formatAsTavernRegexedString(text: string, source: string, destination: string, { depth, character_name }: { depth?: number; character_name?: string } = {}): string {
  const s = st.session;
  if (!s) return text;
  const placement = ({ user_input: RegexPlacement.USER_INPUT, ai_output: RegexPlacement.AI_OUTPUT, slash_command: RegexPlacement.SLASH_COMMAND, world_info: RegexPlacement.WORLD_INFO, reasoning: RegexPlacement.REASONING } as Record<string, number>)[source];
  let result = s.regexed(text, placement, { characterOverride: character_name, isMarkdown: destination === 'display', isPrompt: destination === 'prompt', depth });
  result = s.substitute(result, character_name ? { char: character_name } : {});
  const role = ({ user_input: 'user', ai_output: 'assistant' } as Record<string, any>)[source] ?? 'system';
  return replaceMacroLike(result, { role, message_id: depth !== undefined ? chatDepths(chat(), { completed: destination === 'prompt' }).indexAt(depth) : undefined });
}

export function isCharacterTavernRegexesEnabled(): boolean {
  const c = st.character;
  return !!c && (st.settings?.allowedRegex ?? []).includes(c.avatar);
}

async function presetRegexSource(name: string): Promise<any | null> {
  if (name === 'in_use') return st.preset;
  return loadPresetData(name);
}

export function getTavernRegexes(option?: any): any[] {
  if (option?.type === undefined) {
    const { scope = 'all', enable_state = 'all' } = option ?? {};
    let out: any[] = [];
    if (scope === 'all' || scope === 'global') out.push(...(st.settings?.regex ?? []).map(r => ({ ...toTavernRegex(r), scope: 'global' })));
    if (scope === 'all' || scope === 'character') out.push(...((st.character?.data.extensions?.regex_scripts as RegexScript[]) ?? []).map(r => ({ ...toTavernRegex(r), scope: 'character' })));
    if (enable_state !== 'all') out = out.filter(r => r.enabled === (enable_state === 'enabled'));
    return cloneDeep(out);
  }
  switch (option.type) {
    case 'global':
      return cloneDeep((st.settings?.regex ?? []).map(toTavernRegex));
    case 'character': {
      const c = findCharacter(option.name ?? 'current');
      return cloneDeep(((c?.data?.extensions?.regex_scripts as RegexScript[]) ?? []).map(toTavernRegex));
    }
    case 'preset': {
      const p = (option.name ?? 'in_use') === 'in_use' ? st.preset : null;
      return cloneDeep((((p?.extensions as any)?.regex_scripts as RegexScript[]) ?? []).map(toTavernRegex));
    }
  }
  return [];
}

const rerenderRegexes = debounce(async () => {
  await st.refreshSession();
  await st.reloadChat();
}, 600);

export async function replaceTavernRegexes(regexes: any[], option?: any): Promise<void> {
  for (const r of regexes) if (!r.script_name) r.script_name = t`Untitled-${r.id}`;
  if (option?.type === undefined) {
    const { scope = 'all' } = option ?? {};
    const globals = regexes.filter(r => r.scope === 'global').map(fromTavernRegex);
    const chars = regexes.filter(r => r.scope !== 'global').map(fromTavernRegex);
    if (scope === 'all' || scope === 'global') await st.saveSettings({ regex: globals });
    if ((scope === 'all' || scope === 'character') && st.character) {
      st.character.data.extensions.regex_scripts = chars;
      await saveCharacter(st.character);
    }
    void rerenderRegexes();
    return;
  }
  const converted = regexes.map(fromTavernRegex);
  switch (option.type) {
    case 'global':
      await st.saveSettings({ regex: converted });
      break;
    case 'preset': {
      const name = option.name ?? 'in_use';
      const p = name === 'in_use' ? st.preset : await presetRegexSource(name);
      if (!p) return;
      p.extensions = { ...(p.extensions ?? {}), regex_scripts: converted };
      await savePresetData(name === 'in_use' ? st.presetName : name, p);
      break;
    }
    case 'character': {
      const c = findCharacter(option.name ?? 'current');
      if (!c) throw Error(t`Character '${option.name ?? 'current'}' not found`);
      const full = await getCharacterFull(c.avatar);
      full.data.extensions = { ...(full.data.extensions ?? {}), regex_scripts: converted };
      await saveCharacter(full);
      break;
    }
  }
  void rerenderRegexes();
}

export async function updateTavernRegexesWith(updater: (r: any[]) => any, option?: any): Promise<any[]> {
  let regexes = getTavernRegexes(option);
  regexes = await updater(regexes);
  await replaceTavernRegexes(regexes, option);
  return regexes;
}

// ---- personas ---------------------------------------------------------------------------------

export function getPersonaNames(): string[] {
  return (st.settings?.personas ?? []).map(p => p.name);
}

export function getPersonaIds(): string[] {
  return (st.settings?.personas ?? []).map(p => p.avatar);
}

export function getCurrentPersonaName(): string | null {
  const s = st.settings;
  return s?.personas.find(p => p.avatar === s.personaAvatar)?.name ?? null;
}

export function getCurrentPersonaId(): string | null {
  return st.settings?.personaAvatar || null;
}

export function getPersonaAvatarPath(id = 'current'): string | null {
  const avatar = id === 'current' ? st.settings?.personaAvatar : findPersona(id)?.avatar;
  return avatar ? `/User Avatars/${avatar}` : null;
}

function findPersona(id: string) {
  const list = st.settings?.personas ?? [];
  if (!id || id === 'current') return list.find(p => p.avatar === st.settings?.personaAvatar) ?? null;
  return list.find(p => p.avatar === id) ?? (list.filter(p => p.name.toLowerCase() === id.toLowerCase()).length === 1 ? list.find(p => p.name.toLowerCase() === id.toLowerCase())! : null);
}

function toTHPersona(p: any): any {
  return {
    avatar_id: p.avatar,
    avatar: p.avatar,
    name: p.name,
    title: p.title ?? '',
    description: p.description ?? '',
    position: p.position ?? 0,
    depth: p.depth ?? 2,
    role: p.role ?? 0,
    lorebook: p.lorebook ?? '',
    connections: cloneDeep(p.connections ?? []),
    is_default: st.settings?.powerUser?.default_persona === p.avatar,
  };
}

export function getPersona(id = 'current'): any {
  const p = findPersona(id);
  if (!p) throw Error(t`Persona '${id}' not found`);
  return toTHPersona(p);
}

async function writePersonas(personas: any[]): Promise<void> {
  await st.saveSettings({ personas }, { reload: true });
}

export async function createPersona(name: string, persona: any = {}): Promise<string> {
  const safe = name.replace(/[^a-zA-Z0-9]/g, '') || 'persona';
  let avatar = `${Date.now()}-${safe}.png`;
  const image = persona.avatar instanceof Blob ? persona.avatar : await fetch('/img/ai4.png').then(r => { if (!r.ok) throw new Error('Default persona avatar unavailable'); return r.blob(); });
  avatar = (await api.uploadUserAvatar(image, avatar)).file;
  const next = { avatar, name, description: persona.description ?? '', position: persona.position ?? 0, depth: persona.depth ?? 2, role: persona.role ?? 0, lorebook: persona.lorebook ?? '', title: persona.title ?? '', connections: persona.connections ?? [] };
  await writePersonas([...(st.settings?.personas ?? []), next]);
  await eventSource.emit(event_types.PERSONA_CREATED, avatar);
  return avatar;
}

export async function replacePersona(id: string, persona: any): Promise<void> {
  const p = findPersona(id);
  if (!p) throw Error(t`Persona '${id}' not found`);
  const list = (st.settings?.personas ?? []).map(x => (x.avatar === p.avatar ? { ...x, ...defaultsDeep(omit(persona, ['avatar', 'avatar_id', 'is_default']), {}) } : x));
  if (persona.avatar instanceof Blob) await api.uploadUserAvatar(persona.avatar, p.avatar);
  await writePersonas(list);
  await eventSource.emit(event_types.PERSONA_UPDATED, p.avatar);
}

export async function createOrReplacePersona(id: string, persona: any = {}): Promise<boolean> {
  if (findPersona(id)) {
    await replacePersona(id, persona);
    return false;
  }
  await createPersona(persona.name ?? id, persona);
  return true;
}

export async function deletePersona(id: string): Promise<boolean> {
  const p = findPersona(id);
  if (!p) return false;
  await writePersonas((st.settings?.personas ?? []).filter(x => x.avatar !== p.avatar));
  await eventSource.emit(event_types.PERSONA_DELETED, p.avatar);
  return true;
}

export async function updatePersonaWith(id: string, updater: (p: any) => any): Promise<any> {
  const updated = await updater(getPersona(id));
  await replacePersona(id, updated);
  return updated;
}

export { extensionSettings, charaFileName };
