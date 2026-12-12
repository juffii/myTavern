/**
 * SillyTavern APIs that extensions reach through getContext() (context.ts) and the shimmed modules
 * (st-modules.ts) and that need more than a one-line mapping: swipes, message media, world info
 * settings and editing, extension installs, content imports and assorted helpers. Each follows the
 * ST function of the same name.
 */
import { normalizeWorldBook } from '@core/st/card';
import { api, isAppRequest } from '../api';
import { eventSource, event_types } from './bus';
import { st, chat, chatMetadata, powerUser, charaFileName, name1 } from './state';
import { chatRenderer } from './chat-dom';
import { worldNames, saveWorldInfo, invalidateWorld, newWorldEntry, freeUid, refreshWorldNames } from './data';
import { callGenericPopup, POPUP_TYPE } from './popup';
import { getFileText } from './util';
import { deleteExtension as removeExtension, extensionRecords, installExtension as addExtension } from './extensions';
import { setChatLorebook } from './lorebook-binding';
import { offerEmbeddedImports } from './embedded';
import { userKey } from '../account';

const toast = (kind: 'info' | 'success' | 'warning' | 'error', text: string, title?: string) => (window as any).toastr?.[kind]?.(text, title);

// ---- swipes ---------------------------------------------------------------------------------------

export const SWIPE_STATE = { NONE: 'none', SWIPING: 'swiping', EDITING: 'editing' } as const;
export const swipeState = () => (st.session?.generating ? SWIPE_STATE.SWIPING : SWIPE_STATE.NONE);
export const isSwipingAllowed = () => !!st.session && chat().length > 0 && !chatRenderer.swipesHidden && !st.session.generating;
export const refreshSwipeButtons = () => chatRenderer.refreshSwipeButtons();
export function showSwipeButtons(): void {
  chatRenderer.swipesHidden = false;
  chatRenderer.refreshSwipeButtons();
}
export function hideSwipeButtons(): void {
  chatRenderer.swipesHidden = true;
  chatRenderer.refreshSwipeButtons();
}

/** ST swipe(event, direction, { message, forceMesId, forceSwipeId }): the last message unless told otherwise. */
export async function swipe(event: any, direction: 'left' | 'right', opts: { message?: unknown; forceMesId?: number; forceSwipeId?: number } = {}): Promise<void> {
  const s = st.session;
  const messages = chat();
  if (!s || !messages.length) return;
  const fromElement = event?.currentTarget?.closest?.('.mes')?.getAttribute?.('mesid');
  const byMessage = opts.message ? messages.indexOf(opts.message as any) : -1;
  const index = Number(opts.forceMesId ?? fromElement ?? (byMessage >= 0 ? byMessage : messages.length - 1));
  if (typeof opts.forceSwipeId === 'number') return s.setSwipe(index, opts.forceSwipeId);
  return s.swipe(index, direction);
}
export const swipe_left = (event?: any, opts: { message?: unknown } = {}) => swipe(event, 'left', opts);
export const swipe_right = (event?: any, opts: { message?: unknown } = {}) => swipe(event, 'right', opts);

/** ST deleteSwipe(swipeId): removes a swipe of the last message (the shown one by default). */
export async function deleteSwipe(swipeId: number | null = null): Promise<number | undefined> {
  const s = st.session;
  const index = chat().length - 1;
  const m = chat()[index];
  if (!s || !m || !Array.isArray(m.swipes) || m.swipes.length < 2) return undefined;
  const id = swipeId ?? m.swipe_id ?? 0;
  if (id < 0 || id >= m.swipes.length) return undefined;
  s.deleteSwipe(index, id);
  await s.flush();
  return m.swipe_id;
}

// ---- chats --------------------------------------------------------------------------------------------

/**
 * An extension saving the open chat through ST's /api/chats/save: the session takes the new content and
 * saves it itself, so its in-memory copy cannot later overwrite what the extension wrote. Other chats
 * go to the server as they are.
 */
let chatSaveBridged = false;
export function installChatSaveBridge(): void {
  if (chatSaveBridged) return;
  chatSaveBridged = true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      // The app's own save (session.flush) must reach the server: bridging it here would flush again.
      if (isAppRequest(init)) return nativeFetch(input, init);
      const s = st.session;
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
      const method = String(init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (s?.file && !st.groupId && url.origin === location.origin && url.pathname === '/api/chats/save' && method === 'POST' && typeof init?.body === 'string') {
        const body = JSON.parse(init.body);
        if (body.avatar_url === s.character?.avatar && String(body.file_name).replace(/\.jsonl$/, '') === s.file && Array.isArray(body.chat) && body.chat.length) {
          const [header, ...messages] = body.chat;
          s.messages.splice(0, s.messages.length, ...messages);
          const metadata = s.header.chat_metadata as Record<string, unknown>;
          for (const key of Object.keys(metadata)) delete metadata[key];
          Object.assign(metadata, header?.chat_metadata ?? {});
          s.touch();
          await s.flush();
          chatRenderer.reloaded();
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
    } catch { /* not a save of the open chat: send it as it is */ }
    return nativeFetch(input, init);
  };
}

// ---- message media ----------------------------------------------------------------------------------

export { MEDIA_DISPLAY, ensureMessageMediaIsArray, getMediaDisplay, getMediaIndex } from './message-media';

/** Scroll to the bottom once the chat's images and videos have loaded (within a second). */
export function scrollOnMediaLoad(): void {
  const started = Date.now();
  const media = [...document.querySelectorAll<HTMLElement>('#chat .mes_block img, #chat .mes_block video, #chat .mes_block audio')];
  let loaded = 0;
  const check = () => {
    if (Date.now() - started > 1000) return;
    if (++loaded === media.length) chatRenderer.scrollToBottom(true);
  };
  for (const el of media) {
    if (el instanceof HTMLImageElement) {
      if (el.complete) check();
      else { el.addEventListener('load', check); el.addEventListener('error', check); }
    } else if (el instanceof HTMLMediaElement) {
      if (el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) check();
      else { el.addEventListener('loadeddata', check); el.addEventListener('error', check); }
    }
  }
}

// ---- characters -----------------------------------------------------------------------------------

export const systemUserName = 'SillyTavern System';
export const neutralCharacterName = 'Assistant';
export const formatCharacterAvatar = (avatar: string) => `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`;
export const getCharacterAvatar = (avatar: string) => formatCharacterAvatar(avatar);

/** Where a character came from (Chub, Pygmalion, GitHub, a URL, RisuRealm, Perchance), or ''. */
export function getCharacterSource(chId: number | string | undefined = st.thisChid): string {
  const ext = st.characters[Number(chId)]?.data?.extensions as any;
  if (!ext) return '';
  if (ext.chub?.full_path) return `https://chub.ai/characters/${ext.chub.full_path}`;
  if (ext.pygmalion_id) return `https://pygmalion.chat/${ext.pygmalion_id}`;
  if (ext.github_repo) return `https://github.com/${ext.github_repo}`;
  if (ext.source_url) return ext.source_url;
  const risu = ext.risuai?.source;
  if (Array.isArray(risu) && typeof risu[0] === 'string' && risu[0].startsWith('risurealm:')) return `https://realm.risuai.net/character/${risu[0].split(':')[1]}`;
  if (ext.perchance_data?.slug) return `https://perchance.org/ai-character-chat?data=${ext.perchance_data.slug}`;
  return '';
}

/** ST getPastCharacterChats: the chats of a character, newest first, in ST's shape. */
export async function getPastCharacterChats(chId: number | string | undefined = st.thisChid): Promise<any[]> {
  const c = st.characters[Number(chId)];
  if (!c) return [];
  const chats = await api.chats(c.avatar);
  return chats
    .map(x => ({ file_name: `${x.file}.jsonl`, file_size: `${(x.size / 1024).toFixed(2)}kb`, file_size_bytes: x.size, chat_items: x.messageCount, mes: x.lastMessage, last_mes: x.lastDate }))
    .sort((a, b) => b.last_mes - a.last_mes);
}

/** ST importTags: adds a card's own tags (data.tags) to the tag list and assigns them to the character. */
export async function importTags(character: any): Promise<boolean> {
  const names: string[] = (Array.isArray(character?.data?.tags) ? character.data.tags : Array.isArray(character?.tags) ? character.tags : []).map((t: unknown) => String(t).trim()).filter(Boolean);
  const s = st.settings;
  if (!s || !character?.avatar || !names.length) return false;
  const tags = [...(s.tags ?? [])];
  const tagMap = { ...(s.tagMap ?? {}) };
  const ids = new Set(tagMap[character.avatar] ?? []);
  for (const name of names) {
    let tag = tags.find(t => t.name.toLowerCase() === name.toLowerCase());
    if (!tag) tags.push((tag = { id: crypto.randomUUID(), name, color: '', color2: '', create_date: Date.now() }));
    ids.add(tag.id);
  }
  tagMap[character.avatar] = [...ids];
  await st.saveSettings({ tags, tagMap });
  toast('success', names.join(', '), 'Imported tags');
  return true;
}

/** ST processDroppedFiles: imports character cards (PNG, JSON, YAML, CHARX, BYAF) and offers what they carry. */
export async function processDroppedFiles(files: File[], extraData: Map<File, string> = new Map()): Promise<void> {
  for (const file of files) {
    try {
      const name = extraData.get(file) ?? file.name;
      const r = await api.importCharacter(file, /\.[a-z0-9]+$/i.test(name) ? name : `${name}${file.name.match(/\.[a-z0-9]+$/i)?.[0] ?? '.png'}`, name1());
      toast('success', r.name, 'Character Created');
      await offerEmbeddedImports(r);
    } catch (err) {
      toast('error', `${file.name}: ${(err as Error).message}`);
    }
  }
  await st.refreshCharacters();
}

// ---- world info -----------------------------------------------------------------------------------

/** ST's world_info_* settings and the myTavern worldInfo fields they live in */
export const WORLD_INFO_SETTINGS = {
  world_info_depth: 'depth',
  world_info_min_activations: 'minActivations',
  world_info_min_activations_depth_max: 'minActivationsDepthMax',
  world_info_budget: 'budgetPercent',
  world_info_include_names: 'includeNames',
  world_info_recursive: 'recursive',
  world_info_overflow_alert: 'overflowAlert',
  world_info_case_sensitive: 'caseSensitive',
  world_info_match_whole_words: 'matchWholeWords',
  world_info_character_strategy: 'characterStrategy',
  world_info_budget_cap: 'budgetCap',
  world_info_use_group_scoring: 'useGroupScoring',
  world_info_max_recursion_steps: 'maxRecursionSteps',
} as const;
export type WorldInfoSettingName = keyof typeof WORLD_INFO_SETTINGS;

export const worldInfoSetting = (name: WorldInfoSettingName) => (st.settings?.worldInfo as any)?.[WORLD_INFO_SETTINGS[name]];
/** ST's `world_info`: the global books and the extra books of characters, as the live arrays settings hold */
export const worldInfoObject = () => ({ globalSelect: st.settings?.globalLorebooks ?? [], charLore: st.settings?.charLore ?? [] });

export function getWorldInfoSettings(): Record<string, unknown> {
  return { world_info: worldInfoObject(), ...Object.fromEntries(Object.keys(WORLD_INFO_SETTINGS).map(k => [k, worldInfoSetting(k as WorldInfoSettingName)])) };
}
/** Apply ST-named world info settings (`world_info_depth` …, `world_info.globalSelect`/`charLore`). */
export async function setWorldInfoSettings(settings: Record<string, any>): Promise<void> {
  const s = st.settings;
  if (!s || !settings) return;
  const source = settings.world_info_settings ?? settings;
  const worldInfo: Record<string, unknown> = { ...s.worldInfo };
  for (const [name, field] of Object.entries(WORLD_INFO_SETTINGS)) if (source[name] !== undefined) worldInfo[field] = source[name];
  const patch: Record<string, unknown> = { worldInfo };
  if (Array.isArray(source.world_info?.globalSelect)) patch.globalLorebooks = source.world_info.globalSelect.filter((n: unknown) => typeof n === 'string');
  if (Array.isArray(source.world_info?.charLore)) patch.charLore = source.world_info.charLore;
  await st.saveSettings(patch as any, { reload: true });
}

export function getFreeWorldName(worldName: string | null = null, { stripIndex = true } = {}): string | undefined {
  let name = worldName ?? 'New World';
  if (stripIndex) name = name.replace(/\s*\(\d+\)$/, '');
  for (let index = 1; index < 100_000; index++) if (!worldNames.includes(`${name} (${index})`)) return `${name} (${index})`;
  return undefined;
}

/** ST deleteWorldInfoEntry: removes the entry from `data` (asking first unless silent); the caller saves. */
export async function deleteWorldInfoEntry(data: any, uid: number | string, { silent = false } = {}): Promise<boolean | undefined> {
  if (!data || !('entries' in data)) return undefined;
  const entry = data.entries[uid];
  if (!entry) return false;
  const preview = entry.comment?.trim() || String(entry.content ?? '').split(/\r?\n/).filter((l: string) => l.trim()).slice(0, 2).join('\n');
  if (!silent && !(await callGenericPopup(`<h3>Delete world info entry with UID: ${uid}?</h3>${preview ? `<strong>Entry:</strong><br>${String(preview).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!).replace(/\n/g, '<br>')}<br><br>` : ''}This action is irreversible!`, POPUP_TYPE.CONFIRM))) return false;
  delete data.entries[uid];
  return true;
}

export function newWorldInfoEntryTemplate(): Record<string, unknown> {
  const { uid: _uid, ...template } = newWorldEntry(0) as any;
  return template;
}
export function createWorldInfoEntry(_name: string, data: { entries: Record<string, any> }) {
  const uid = freeUid(data.entries);
  return (data.entries[uid] = newWorldEntry(uid));
}
export function duplicateWorldInfoEntry(data: any, uid: number | string) {
  if (!data?.entries?.[uid]) return undefined;
  const { uid: _uid, ...original } = structuredClone(data.entries[uid]);
  return Object.assign(createWorldInfoEntry(data.name, data), original);
}

/** ST's worldInfoCache: myTavern keeps its own cache, so this only forwards invalidation. */
export const worldInfoCache = {
  get: () => undefined,
  set: () => {},
  has: () => false,
  delete: (name: string) => { invalidateWorld(name); return true; },
  clear: () => invalidateWorld(),
};

/** ST onWorldInfoChange({ state, silent }, names): turn global books on, off or toggle them; no names turns all off. */
export async function onWorldInfoChange(args: any, text = ''): Promise<void> {
  const s = st.settings;
  if (!s || args === '__notSlashCommand__') return;
  const silent = ['on', 'true', '1'].includes(String(args?.silent ?? '').toLowerCase());
  let selected = [...(s.globalLorebooks ?? [])];
  if (!String(text).trim()) {
    selected = [];
    if (!silent) toast('success', 'Deactivated all worlds');
  } else {
    for (const wanted of String(text).trim().toLowerCase().split(',')) {
      const name = worldNames.find(n => n.toLowerCase() === wanted.trim());
      if (!name) { if (!silent) toast('error', `No world found named: ${wanted}`); continue; }
      const active = selected.includes(name);
      if (args?.state === 'off' || (args?.state === 'toggle' && active)) {
        if (active) selected = selected.filter(n => n !== name);
        if (!silent) toast(active ? 'success' : 'error', `${active ? 'Deactivated' : 'World was not active'}: ${name}`);
      } else if (!active) {
        selected.push(name);
        if (!silent) toast('success', `Activated world: ${name}`);
      }
    }
  }
  await st.saveSettings({ globalLorebooks: selected }, { reload: true });
}

/** Open the World Info panel at a book. */
export function openWorldInfoEditor(worldName: string): void {
  if (!worldNames.includes(worldName)) return;
  try { localStorage.setItem(userKey('mytavern:wiSelected'), JSON.stringify(worldName)); } catch { /* storage unavailable */ }
  window.dispatchEvent(new CustomEvent('mt-world-select', { detail: worldName }));
  void import('../ui/shell').then(m => m.openDrawerById('WorldInfo'));
}

/** ST assignLorebookToChat: opens the chat's book, or (shift/alt, or none set) asks which book to bind. */
export async function assignLorebookToChat({ shiftKey = false, altKey = false }: { shiftKey?: boolean; altKey?: boolean } = {}): Promise<void> {
  const current = chatMetadata().world_info as string | undefined;
  if (current && !shiftKey && !altKey) return openWorldInfoEditor(current);
  const wrap = document.createElement('div');
  wrap.innerHTML = '<h3>Chat Lorebook</h3>';
  const select = document.createElement('select');
  select.className = 'text_pole';
  select.append(new Option('--- None ---', ''), ...worldNames.map(name => new Option(name, name, false, name === current)));
  select.addEventListener('change', () => void setChatLorebook(select.value || null));
  wrap.append(select);
  await callGenericPopup(wrap, POPUP_TYPE.TEXT);
}

/** ST charUpdatePrimaryWorld: binds the main book of the card in ST's character form ('' unbinds it). */
export { charUpdatePrimaryWorld } from './character-form';

async function updateAuxBooks(fileName: string, update: (books: string[]) => string[]): Promise<void> {
  const charLore = structuredClone(st.settings?.charLore ?? []);
  const index = charLore.findIndex(e => e.name === fileName);
  const books = [...new Set(update(index >= 0 ? charLore[index].extraBooks : []))];
  if (index >= 0 && !books.length) charLore.splice(index, 1);
  else if (index >= 0) charLore[index].extraBooks = books;
  else if (books.length) charLore.push({ name: fileName, extraBooks: books });
  await st.saveSettings({ charLore }, { reload: true });
}
export const charSetAuxWorlds = (fileName: string, books: string[]) => updateAuxBooks(fileName, () => (Array.isArray(books) ? books : []));
export const charUpdateAddAuxWorld = (characterKey: string, nameOrNames: string | string[]) => updateAuxBooks(charaFileName(characterKey), current => [...current, ...(Array.isArray(nameOrNames) ? nameOrNames : [nameOrNames])]);

/** ST importWorldInfo: a world JSON (or .lorebook) file becomes a book named after the file. */
export async function importWorldInfo(file: File): Promise<void> {
  if (!file) return;
  try {
    const data = JSON.parse(await getFileText(file));
    const name = file.name.replace(/\.(json|lorebook)$/i, '');
    if (worldNames.includes(name) && !(await callGenericPopup(`World Info "${name}" already exists. Overwrite?`, POPUP_TYPE.CONFIRM))) return;
    await saveWorldInfo(name, normalizeWorldBook(data.entries ? data : { entries: data }, name) as any);
    await refreshWorldNames();
    toast('success', `World Info "${name}" imported successfully!`);
  } catch (err) {
    toast('error', `${file.name}: ${(err as Error).message}`);
  }
}

/** ST importFromExternalUrl: downloads a character card or a lorebook (by link, or by a site's ID) through the server and imports it. */
export async function importFromExternalUrl(url: string, { preserveFileName = null }: { preserveFileName?: string | null } = {}): Promise<void> {
  const endpoint = URL.canParse(url) ? '/api/content/importURL' : '/api/content/importUUID';
  const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
  if (!response.ok) {
    toast('info', (await response.text()) || response.statusText, 'Custom content import failed');
    return;
  }
  const blob = await response.blob();
  const fileName = preserveFileName ?? (response.headers.get('Content-Disposition')?.split('filename=')[1]?.replace(/"/g, '') || 'import');
  let name = fileName;
  try { name = decodeURIComponent(fileName); } catch { /* not encoded */ }
  const file = new File([blob], name, { type: blob.type });
  const kind = response.headers.get('X-Custom-Content-Type');
  if (kind === 'character') await processDroppedFiles([file]);
  else if (kind === 'lorebook') await importWorldInfo(file);
  else toast('warning', 'Unknown content type');
}

// ---- extensions -----------------------------------------------------------------------------------

export const EMPTY_AUTHOR = Object.freeze({ name: '', url: '' });
export function getAuthorFromUrl(url: string): { name: string; url: string } {
  const result: { name: string; url: string } = { ...EMPTY_AUTHOR };
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (parsed.host === 'github.com' && segments.length >= 2) {
      result.name = segments[0];
      result.url = `${parsed.protocol}//${parsed.hostname}/${result.name}`;
    }
  } catch { /* not a URL */ }
  return result;
}

/** ST installExtension(url, global, branch): true once installed. */
export async function installExtension(url: string, _global = false, branch = ''): Promise<boolean> {
  try {
    if (!['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('Invalid URL protocol');
  } catch {
    toast('error', 'Only valid HTTP and HTTPS URLs are allowed.', 'Invalid URL');
    return false;
  }
  toast('info', 'Please wait...', 'Installing extension');
  try {
    const record = await addExtension(url, branch);
    toast('success', `Extension '${record.manifest?.display_name ?? record.name}' has been installed successfully!`, 'Extension installation successful');
    return true;
  } catch (err) {
    toast('warning', (err as Error).message, 'Extension installation failed');
    return false;
  }
}

/** ST openThirdPartyExtensionMenu: asks for a repository URL (prefilled) and installs it. */
export async function openThirdPartyExtensionMenu(suggestUrl = ''): Promise<void> {
  const input = await callGenericPopup('<h3>Install extension</h3>Enter the Git URL of the extension to install', POPUP_TYPE.INPUT, suggestUrl ?? '');
  if (!input || typeof input !== 'string') return;
  await installExtension(input.trim());
}

/** ST deleteExtension(name): removes a third-party extension and reloads the page. */
export async function deleteExtension(extensionName: string): Promise<void> {
  const bare = String(extensionName).replace(/^third-party\/?/, '');
  const record = extensionRecords().find(r => r.folder === bare || r.name === extensionName || r.name === `third-party/${bare}`);
  if (!record) {
    toast('error', `Extension ${extensionName} not found`);
    return;
  }
  await removeExtension(record);
  toast('success', `Extension ${extensionName} deleted`);
  setTimeout(() => location.reload(), 1000);
}

// ---- moving UI ------------------------------------------------------------------------------------

const isMobile = () => window.innerWidth < 1000;

/** ST loadMovingUIState: restore the saved positions of draggable panels. */
export function loadMovingUIState(): void {
  const pu = powerUser();
  if (isMobile() || !pu.movingUIState || pu.movingUI !== true) return;
  for (const [id, state] of Object.entries(pu.movingUIState as Record<string, Record<string, unknown>>)) {
    const el = document.getElementById(id);
    if (el) (window as any).jQuery(el).css(state);
  }
}
export function resetMovableStyles(): void {
  for (const id of Object.keys(powerUser().movingUIState ?? {})) document.getElementById(id)?.removeAttribute('style');
  powerUser().movingUIState = {};
  void st.saveSettings({ powerUser: powerUser() });
  void eventSource.emit(event_types.MOVABLE_PANELS_RESET);
}

/** ST dragElement($el): drag a panel by `#<id>header` (or its .drag-grabber), remembering where it was left. */
export function dragElement($el: any): void {
  const el: HTMLElement | undefined = $el?.[0] ?? ($el instanceof HTMLElement ? $el : undefined);
  if (!el?.id) return;
  const grabber = document.getElementById(`${el.id}header`) ?? el.querySelector<HTMLElement>('.drag-grabber');
  if (!grabber) return;
  grabber.addEventListener('pointerdown', down => {
    if (isMobile() || down.button !== 0) return;
    down.preventDefault();
    const rect = el.getBoundingClientRect();
    const dx = down.clientX - rect.left, dy = down.clientY - rect.top;
    const move = (ev: PointerEvent) => {
      const left = Math.min(Math.max(0, ev.clientX - dx), window.innerWidth - rect.width);
      const top = Math.min(Math.max(0, ev.clientY - dy), window.innerHeight - rect.height);
      Object.assign(el.style, { left: `${left}px`, top: `${top}px`, right: 'unset', bottom: 'unset', margin: 'unset' });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const pu = powerUser();
      pu.movingUIState ??= {};
      pu.movingUIState[el.id] = { ...pu.movingUIState[el.id], top: parseInt(el.style.top), left: parseInt(el.style.left), right: 'unset', bottom: 'unset', margin: 'unset' };
      void st.saveSettings({ powerUser: pu });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
}

// ---- reasoning, text ------------------------------------------------------------------------------

export const ReasoningType = { Model: 'model', Parsed: 'parsed', Manual: 'manual', Edited: 'edited' } as const;
/** myTavern has one reasoning template, the one in use. */
export const reasoningTemplates = () => [{ name: 'Current', ...powerUser().reasoning }];
export function getReasoningTemplateByName(name: string): Record<string, unknown> {
  const template = reasoningTemplates().find(t => t.name === name || (powerUser().reasoning?.name && powerUser().reasoning.name === name));
  if (!template) throw new Error(`Unknown reasoning template name: "${name}"`);
  return template;
}
export function removeReasoningFromString(str: string, parse: (s: string) => { content: string } | null): string {
  if (!powerUser().reasoning?.auto_parse) return str;
  return parse(str)?.content ?? str;
}

export const collapseNewlines = (x: string) => String(x).replaceAll(/\n+/g, '\n');

/** ST splitRecursive: split text into chunks of at most `length`, at the coarsest delimiter possible. */
export function splitRecursive(input: string, length: number, delimiters = ['\n\n', '\n', ' ', '']): string[] {
  if (length <= 0) return [input];
  const delim = delimiters[0] ?? '';
  const flat = input.split(delim).flatMap(p => (p.length < length ? p : splitRecursive(p, length, delimiters.slice(1))));
  const result: string[] = [];
  for (let i = 0; i < flat.length;) {
    let chunk = flat[i];
    let j = i + 1;
    while (j < flat.length && chunk.length + flat[j].length + delim.length <= length) chunk += delim + flat[j++];
    i = j;
    result.push(chunk);
  }
  return result;
}

/** ST saveBase64AsFile: stores an image under user/images/<subFolder>/ and returns its path. */
export async function saveBase64AsFile(base64Data: string, subFolder: string, fileName: string, extension: string): Promise<string> {
  const response = await fetch('/api/images/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: base64Data, format: extension, ch_name: subFolder, filename: String(fileName).replace(/\./g, '_') }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Failed to upload the image to the server');
  return data.path;
}
