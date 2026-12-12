/**
 * The SillyTavern modules third-party extensions import by path (`script.js`,
 * `scripts/extensions.js`, `scripts/popup.js` …), backed by myTavern.
 *
 * The server answers those imports with modules that export the installed ST's names and take
 * their values from here (src/server/extensions.ts). Getters are live: ST keeps `chat`,
 * `this_chid`, `name2` … in `let` bindings that importers see change, so their values are re-read
 * before every event. Names without an entry link to stubs that warn when called.
 */
import lodash from 'lodash';
import Fuse from 'fuse.js';
import DOMPurify from 'dompurify';
import showdown from 'showdown';
import Handlebars from 'handlebars';
import YAML from 'yaml';
import { RegexPlacement } from '@core/st/types';
import { runRegexScript } from '@core/regex';
import { tokenizers, countTokens, tokenizerModelForType } from '@core/tokens';
import { trimToEndSentence, trimToStartSentence } from '@core/stscript-values';
import { parseMesExamples } from '@core/prompt/assemble';
import { ensureSwipes, syncSwipe } from '@core/st/chat';
import { ARGUMENT_TYPE, enumTypes, SlashCommand, SlashCommandArgument, SlashCommandEnumValue, SlashCommandNamedArgument } from '@core/stscript-command';
import { PARSER_FLAG } from '@core/stscript-model';
import { versionAtLeast } from '@core/st/extensions';
import { addLocaleData, applyLocale, currentLanguage, translate, translateTemplate } from '../i18n';
import { promptState as st, chat, chatMetadata, extensionSettings, powerUser, name1, name2, userAvatar, charaFileName, setOpenCharacter } from './state';
import { eventSource, event_types, onBeforeEmit } from './bus';
import { getContext, chatCompletionSettings, ToolManager, ModuleWorkerWrapper, SimpleMutex, reloadChatMutex } from './context';
import { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup } from './popup';
import { Closure, Scope, SlashCommandAbortController, SlashCommandClosureResult, SlashCommandParser, executeGuardedSlashCommands, registerSlashCommand } from './slash';
import { worldNames, presetNames, openaiSettings, openaiSettingNames, loadWorldInfo, saveWorldInfo, saveWorldInfoKeepingSettings, createNewWorldInfo, deleteWorldInfo, freeUid, writeExtensionField } from './data';
import { renderTemplate, renderTemplateAsync } from './templates';
import { fillCharacterForm } from './character-form';
import { getTextTokens, encodeTextAsync, decodeTextAsync, activeTokenizerModel } from './tokenizers';
import { countTokensAsync } from './token-counts';
import { hljs } from './format';
import { chatRenderer } from './chat-dom';
import { showFontAwesomePicker } from './icon-picker';
import { copyText, delay, download, escapeHtml, escapeRegex, getBase64Async, getFileText, getStringHash, humanizedDateTime, parseRegexFromString, uuidv4, supportedImageMimeTypes, calculateThumbnailSize, createThumbnail, convertImageFile, ensureImageFormatSupported } from './util';
import { extensionApi, generationInterceptors } from './extensions';
import { fixMarkdown } from './format';
import { MessageFormatter, formatting_stage, hook_order } from './message-formatter';
import { loader, ActionLoaderHandle, ActionLoaderToastMode, showActionLoader, hideActionLoader, getLoaderHandleById } from './action-loader';
import * as compat from './st-compat';
import { streamingProcessor } from './streaming-processor';
import { compressRequest, setRequestCompressionConfig } from './request-compression';
import { installParityExports } from './st-parity';
import * as openaiPrompt from './openai-prompt';
import * as chatCompletion from './chat-completion';
import { backgroundSettings, isCustomBackgroundUrl, loadBackgroundSettings, refreshBackgrounds } from './backgrounds';
import * as user from './user';

type Impl = Record<string, unknown>;
const registry = new Map<string, Impl>();
const syncers: Array<() => void> = [];
const warned = new Set<string>();

function stub(key: string, name: string, kind: string | undefined): unknown {
  const warn = () => {
    if (warned.has(`${key}:${name}`)) return;
    warned.add(`${key}:${name}`);
    console.warn(`[myTavern] SillyTavern's ${name} (${key}) is not available in myTavern`);
  };
  // Diagnostic surface: which ST module exports myTavern does not implement.
  const missing = ((globalThis as any).__myTavernMissingExports ??= {}) as Record<string, string[]>;
  if (!missing[key]) missing[key] = [];
  if (!missing[key].includes(name)) missing[key].push(name);
  if (kind === 'c') return class { constructor() { warn(); } };
  if (kind === 'f') return Object.defineProperty(function (this: unknown) { warn(); return undefined; }, 'name', { value: name });
  return undefined;
}

/** Called by each served module: initial values for its exports; live ones are kept up to date through `setters`. */
function bind(key: string, setters: Record<string, (value: unknown) => void>, kinds: Record<string, string> = {}): Record<string, unknown> {
  const impl = registry.get(key) ?? {};
  const values: Record<string, unknown> = {};
  const live: string[] = [];
  for (const name of new Set([...Object.keys(setters), ...(kinds.default ? ['default'] : [])])) {
    if (!(name in impl)) { values[name] = stub(key, name, kinds[name]); continue; }
    values[name] = impl[name];
    if (Object.getOwnPropertyDescriptor(impl, name)?.get && setters[name]) live.push(name);
  }
  if (live.length) syncers.push(() => { for (const name of live) setters[name](impl[name]); });
  return values;
}

/** Re-read the live bindings (also done before every event). */
export function syncModuleBindings(): void {
  for (const sync of syncers) {
    try { sync(); } catch (err) { console.error('[myTavern] module binding sync failed', err); }
  }
}

const fold = (v: unknown) => String(v ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(target: any, source: any): any {
  const out = { ...target };
  if (isObject(target) && isObject(source)) for (const key of Object.keys(source)) out[key] = isObject(source[key]) && key in target ? deepMerge(target[key], source[key]) : source[key];
  return out;
}
const animationDuration = () => (powerUser().reduced_motion ? 0 : 125);
const isMobile = () => window.innerWidth < 1000;
const debounce_timeout = { quick: 100, short: 200, standard: 300, relaxed: 1000, extended: 5000 };

function waitUntilCondition(condition: () => unknown, timeout = 1000, interval = 100, options: { rejectOnTimeout?: boolean } = {}): Promise<void> {
  const { rejectOnTimeout = true } = options;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { clearInterval(poll); (rejectOnTimeout ? reject : resolve)(new Error('Timed out waiting for condition to be true') as any); }, timeout);
    const poll = setInterval(() => { if (condition()) { clearTimeout(timer); clearInterval(poll); resolve(); } }, interval);
  });
}

function resetScrollHeight(element: unknown): void {
  const el = (window as any).jQuery(element);
  if (!el.length) return;
  el.css('height', '0px');
  el.css('height', `${el.prop('scrollHeight') + 3}px`);
}

const enumIcons: Record<string, unknown> = {
  default: '◊', variable: '𝑥', localVariable: 'L', globalVariable: 'G', scopeVariable: 'S', character: '👤', group: '🧑‍🤝‍🧑', persona: '🧙‍♂️', qr: 'QR', closure: '𝑓', macro: '{{', tag: '🏷️', world: '🌐', preset: '⚙️', file: '📄', message: '💬', reasoning: '💡',
  true: '✔️', false: '❌', null: '🚫', undefined: '❓', boolean: '🔲', string: '📝', number: '1️⃣', array: '[]', enum: '📚', dictionary: '{}', system: '⚙️', user: '👤', assistant: '🤖', constant: '🔵', normal: '🟢', disabled: '❌',
  getStateIcon: (state: boolean) => (state ? '✔️' : '❌'),
};
const enumValue = (value: string, description: string | null, type: string, icon: string) => new SlashCommandEnumValue(value, description, type as any, icon);
/** The providers extensions use most; the rest offer no completions. */
const commonEnumProviders: Record<string, unknown> = new Proxy({
  boolean: (mode = 'trueFalse') => () => (mode === 'onOff' ? ['on', 'off'] : mode === 'onOffToggle' ? ['on', 'off', 'toggle'] : ['true', 'false']).map(v => enumValue(v, null, 'boolean', '🔲')),
  characters: () => () => st.characters.map(c => enumValue(c.name, null, 'name', '👤')),
  personas: () => (st.settings?.personas ?? []).map(p => enumValue(p.name, null, 'name', '🧙‍♂️')),
  worlds: () => worldNames.map(name => enumValue(name, null, 'name', '🌐')),
  messages: () => chat().map((m: any, i: number) => enumValue(String(i), `${m.name}: ${String(m.mes ?? '').slice(0, 60)}`, 'number', m.is_user ? '👤' : '🤖')),
}, { get: (target: Record<string, unknown>, key: string) => target[key] ?? (() => () => []) });

/** ST utils.js Stopwatch: `tick(action)` runs the action when `interval` ms have passed since it last ran. */
class Stopwatch {
  interval: number;
  lastAction: number;
  constructor(interval: number) {
    if (Number.isNaN(interval) || !Number.isFinite(interval) || interval <= 0) {
      console.warn('Invalid interval for Stopwatch, setting to 1');
      interval = 1;
    }
    this.interval = interval;
    this.lastAction = Date.now();
  }
  async tick(action: () => unknown): Promise<void> {
    if (Date.now() - this.lastAction < this.interval) return;
    await action();
    this.lastAction = Date.now();
  }
}

/** ST utils.js RateLimiter: `waitForResolve()` resolves at most once per `interval` ms. */
class RateLimiter {
  interval: number;
  lastResolveTime = 0;
  pendingResolve: Promise<void> = Promise.resolve();
  constructor(interval: number) {
    this.interval = interval;
  }
  _waitRemainingTime(abortSignal?: AbortSignal): Promise<void> {
    const remainingTime = Math.max(0, this.interval - (Date.now() - this.lastResolveTime));
    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => resolve(), remainingTime);
      abortSignal?.addEventListener('abort', () => { clearTimeout(timeoutId); reject(new Error('Aborted')); });
    });
  }
  async waitForResolve(abortSignal?: AbortSignal): Promise<void> {
    await this.pendingResolve;
    this.pendingResolve = this._waitRemainingTime(abortSignal);
    this.lastResolveTime = Date.now() + this.interval;
  }
}

function debouncedThrottleFn(func: (...a: any[]) => unknown, limit = 300) {
  let last = 0;
  const deferred = lodash.debounce(function (this: unknown, ...args: any[]) {
    last = Date.now();
    func.apply(this, args);
  }, limit);
  return function (this: unknown, ...args: any[]) {
    if (!last || Date.now() < last + limit) deferred.apply(this, args);
    else { last = Date.now(); func.apply(this, args); }
  };
}

function stringToRange(input: unknown, min = 0, max = Infinity): [number, number] | null {
  const text = String(input ?? '').trim();
  const m = text.match(/^(-?\d*)\s*-\s*(-?\d*)$/);
  let start: number, end: number;
  if (m) { start = m[1] ? Number(m[1]) : NaN; end = m[2] ? Number(m[2]) : NaN; }
  else { start = end = Number(text); }
  if (!Number.isFinite(start)) start = min;
  if (!Number.isFinite(end)) end = start;
  start = Math.max(min, Math.min(start, max));
  end = Math.max(min, Math.min(end, max));
  if (start > end) [start, end] = [end, start];
  return [start, end];
}

function convertValueType(value: unknown, type: unknown): unknown {
  if (typeof type !== 'string') return value;
  switch (type.trim().toLowerCase()) {
    case 'string': case 'str': return value === null || value === undefined ? '' : String(value);
    case 'null': return null;
    case 'number': case 'num': return Number(value);
    case 'boolean': case 'bool': return ['true', 'on', '1', 'yes'].includes(String(value ?? '').trim().toLowerCase());
    case 'array': try { const parsed = JSON.parse(String(value ?? '[]')); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    case 'object': try { const parsed = JSON.parse(String(value ?? '{}')); return isObject(parsed) ? parsed : {}; } catch { return {}; }
    default: return value;
  }
}

/** ST variables.js returns numbers for numeric-looking strings. */
const coerceVariable = (value: unknown) => (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value)) ? Number(value) : (value ?? ''));

/** ST tags.js storage: settings.tags (definitions) + settings.tagMap (key → tag ids). */
const tagState = () => {
  const s = st.settings!;
  s.tags ??= [];
  s.tagMap ??= {};
  return { tags: s.tags, map: s.tagMap };
};

function getTagKeyForEntity(entity?: unknown): string | null {
  if (entity === undefined || entity === null) return st.groupId ?? st.character?.avatar ?? null;
  if (typeof entity === 'string') return entity;
  if (typeof entity === 'object') {
    const any = entity as any;
    if (typeof any.avatar === 'string') return any.avatar;
    if (typeof any.id === 'string') return any.id;
  }
  return null;
}

function getTagKeyForEntityElement(element: unknown): string | null {
  let el = (window as any).jQuery(element as any);
  while (el?.length && el.parent().length) {
    const grid = el.attr('data-grid');
    if (grid) return grid;
    const chid = el.attr('data-chid');
    if (chid !== undefined) return st.characters[Number(chid)]?.avatar ?? null;
    el = el.parent();
  }
  return null;
}

function searchCharByName(charName: string, _opts: { suppressLogging?: boolean } = {}): string | null {
  const name = String(charName ?? '');
  const character = name ? st.characters.find(c => fold(c.name) === fold(name)) : st.characters[st.thisChid ?? -1];
  const group = character ? null : st.groups.find(g => fold(g.name) === fold(name));
  return getTagKeyForEntity(character ?? group ?? null);
}

function compareTagsForSort(a: any, b: any, counts: Map<string, number> | null = null): number {
  const mode = powerUser().tag_sort_mode;
  if (mode === 'by_entries' && counts instanceof Map) {
    const diff = (counts.get(b.id) || 0) - (counts.get(a.id) || 0);
    if (diff) return diff;
  }
  if (mode === 'manual') {
    const diff = Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
    if (diff) return diff;
  }
  return fold(a?.name ?? a?.id).localeCompare(fold(b?.name ?? b?.id));
}

function sortTags(tags: any[], counts: Map<string, number> | null = null): any[] {
  return (tags ?? []).slice().sort((a, b) => compareTagsForSort(a, b, counts));
}

function getTagsList(key: string | null | undefined, sort = true): any[] {
  if (key === null || key === undefined) return [];
  const { tags, map } = tagState();
  if (!Array.isArray(map[key])) map[key] = [];
  const list = map[key].map((id: string) => tags.find(t => t.id === id)).filter(Boolean);
  return sort ? sortTags(list) : list;
}

function addTagsToEntity(tag: any, entityId: unknown): boolean {
  const { tags, map } = tagState();
  const list = (Array.isArray(tag) ? tag : [tag]).filter(Boolean);
  const ids = (Array.isArray(entityId) ? entityId : [entityId]).map(getTagKeyForEntity);
  let changed = false;
  for (const key of ids) {
    if (!key) continue;
    map[key] ??= [];
    for (const item of list) {
      const byName = typeof item === 'string' ? tags.find(t => t.id === item || fold(t.name) === fold(item)) : undefined;
      const id = typeof item === 'string' ? byName?.id : item.id;
      if (!id) continue;
      // a tag object that is not in the definitions yet (an extension passing its own) is registered too
      if (typeof item === 'object' && item.name && !tags.some(t => t.id === id)) tags.push({ id, name: String(item.name) });
      if (!map[key].includes(id)) { map[key].push(id); changed = true; }
    }
  }
  if (changed) void st.saveSettings({ tags, tagMap: map });
  return changed;
}

function removeTagFromEntity(tag: any, entityId: unknown): boolean {
  const { map } = tagState();
  const list = (Array.isArray(tag) ? tag : [tag]).filter(Boolean);
  const keys = (Array.isArray(entityId) ? entityId : [entityId]).map(getTagKeyForEntity);
  let changed = false;
  for (const key of keys) {
    if (!key || !Array.isArray(map[key])) continue;
    for (const item of list) {
      const id = typeof item === 'string' ? item : item.id;
      const at = map[key].indexOf(id);
      if (at >= 0) { map[key].splice(at, 1); changed = true; }
    }
  }
  if (changed) void st.saveSettings({ tagMap: map });
  return changed;
}

function removeTagFromMap(tagId: string, entityId?: unknown): boolean {
  const { map } = tagState();
  const key = getTagKeyForEntity(entityId);
  if (!key || !Array.isArray(map[key])) return false;
  const at = map[key].indexOf(String(tagId));
  if (at < 0) return false;
  map[key].splice(at, 1);
  void st.saveSettings({ tagMap: map });
  return true;
}

function renameTagKey(oldKey: string, newKey: string): void {
  const { map } = tagState();
  map[newKey] = map[oldKey] ?? [];
  delete map[oldKey];
  void st.saveSettings({ tagMap: map });
}

function appendTagToList(listElement: unknown, tag: any, _opts: Record<string, unknown> = {}): void {
  const el = (window as any).jQuery(listElement as any);
  if (!el?.length || !tag?.id) return;
  if (el.find(`.tag[id="${String(tag.id).replace(/"/g, '\\"')}"]`).length) return;
  el.append(`<div class="tag" id="${escapeHtml(String(tag.id))}">${escapeHtml(String(tag.name ?? tag.id))}</div>`);
}

function createTagMapFromList(listElement: unknown, key: string): void {
  const { map } = tagState();
  const el = (window as any).jQuery(listElement as any);
  map[key] = el.find('.tag').map((_i: number, node: any) => (window as any).jQuery(node).attr('id')).get();
  void st.saveSettings({ tagMap: map });
}

/** ST power-user fuzzy search: Fuse over the given keys, plain case-insensitive filtering when empty. */
function performFuzzySearch<T>(list: T[], search: string, keys: string[] = ['name']): T[] {
  const items = Array.isArray(list) ? list : [];
  const query = String(search ?? '').trim();
  if (!query) return items.slice();
  try {
    const fuse = new Fuse(items as any[], { keys, threshold: 0.4, ignoreLocation: true });
    return fuse.search(query).map(result => result.item as T);
  } catch {
    return items.filter(item => keys.some(key => fold((item as any)?.[key]).includes(fold(query))));
  }
}
const fuzzySearchCharacters = (search: string) => performFuzzySearch(st.characters, search, ['name', 'avatar']);
const fuzzySearchGroups = (search: string) => performFuzzySearch(st.groups, search, ['name']);
const fuzzySearchPersonas = (search: string) => performFuzzySearch(st.settings?.personas ?? [], search, ['name', 'description', 'avatar']);
const fuzzySearchTags = (search: string) => performFuzzySearch(st.settings?.tags ?? [], search, ['name']);
const fuzzySearchWorldInfo = (search: string) => performFuzzySearch(worldNames.map(name => ({ name })), search, ['name']).map(item => item.name);
function sortEntitiesList(list: any[], sort: string = 'name'): any[] {
  return (Array.isArray(list) ? list.slice() : []).sort((a, b) => fold(a?.[sort] ?? a?.name).localeCompare(fold(b?.[sort] ?? b?.name)));
}

/** ST chat hide/show helpers. */
async function hideMessageAt(index: number, hidden: boolean): Promise<boolean> {
  const session = st.session;
  const message = session?.messages[Number(index)];
  if (!session || !message) return false;
  message.is_system = hidden;
  session.touch();
  session.ui?.updated(Number(index));
  await session.flush();
  return true;
}

function define(key: string, impl: Impl): void {
  registry.set(key, impl);
}

/** Adds exports to a module (or replaces some), keeping its getters live. */
function extend(key: string, impl: Impl): void {
  const base = registry.get(key) ?? {};
  Object.defineProperties(base, Object.getOwnPropertyDescriptors(impl));
  registry.set(key, base);
}

let installed = false;
/**
 * One secrets.js change through the server, as /secret-* does: the page's settings are saved first and
 * the server's answer (which may move a connection's key) adopted after, so neither overwrites the
 * other. Resolves to the server's value, null when the request failed.
 */
async function scriptSecret(body: { key: string; action: string; value?: string; id?: string; label?: string; empty?: boolean }): Promise<string | null> {
  try {
    const { persistSettings, adoptSettings } = await import('../store');
    await persistSettings();
    const response = await fetch('/api/secrets/stscript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.settings) await adoptSettings(data.settings);
    return String(data?.value ?? '');
  } catch (error) {
    console.error(`Could not ${body.action} secret: ${body.key}`, error);
    return null;
  }
}

/** ST's variables.js setLocalVariable / setGlobalVariable: `args.index` sets one key or array slot of a JSON value. */
function setStVariable(scope: 'local' | 'global', name: string, value: unknown, args: any = {}): unknown {
  if (!name) throw new Error('Variable name cannot be empty or undefined.');
  const vars = st.session?.vars.macroVariables();
  if (!vars) return value;
  const get = (k: string) => (scope === 'local' ? vars.getLocal(k) : vars.getGlobal(k));
  const set = (k: string, v: unknown) => (scope === 'local' ? vars.setLocal(k, v) : vars.setGlobal(k, v));
  if (args.index !== undefined) {
    try {
      const current = get(name);
      let variable = typeof current === 'string' ? JSON.parse(current) : (current ?? null);
      const numIndex = Number(args.index);
      if (Number.isNaN(numIndex)) {
        variable ??= {};
        variable[args.index] = convertValueType(value, args.as);
      } else {
        variable ??= [];
        variable[numIndex] = convertValueType(value, args.as);
      }
      set(name, JSON.stringify(variable));
    } catch { /* as in ST: a value that is not JSON is left alone */ }
  } else set(name, value);
  return value;
}

/** ST's addLocalVariable / addGlobalVariable: push onto a JSON array, add numbers, else append text. */
function addStVariable(scope: 'local' | 'global', name: string, value: unknown): unknown {
  const vars = st.session?.vars.macroVariables();
  const current = (scope === 'local' ? vars?.getLocal(name) : vars?.getGlobal(name)) || 0;
  try {
    const parsed = typeof current === 'string' ? JSON.parse(current) : current;
    if (Array.isArray(parsed)) {
      parsed.push(value);
      setStVariable(scope, name, JSON.stringify(parsed));
      return parsed;
    }
  } catch { /* not an array */ }
  const increment = Number(value);
  if (Number.isNaN(increment) || Number.isNaN(Number(current))) {
    const text = String(current || '') + value;
    setStVariable(scope, name, text);
    return text;
  }
  const next = Number(current) + increment;
  if (Number.isNaN(next)) return '';
  setStVariable(scope, name, next);
  return next;
}

/**
 * ST's world-info.js sortWorldInfoEntries: sorts the array of entries in place and returns it. What
 * `customSort` leaves out comes from ST's sort dropdown, whose default is priority (constant, normal,
 * disabled); ties go by order descending, then uid.
 */
function sortWorldInfoEntries<T extends Record<string, any>>(data: T[], { customSort = null }: { customSort?: { sortField?: string; sortOrder?: string; sortRule?: string } | null } = {}): T[] {
  if (!Array.isArray(data) || !data.length) return data;
  const sortField = customSort?.sortField ?? 'order';
  const orderSign = (customSort?.sortOrder ?? 'desc') === 'asc' ? 1 : -1;
  const sortRule = customSort?.sortRule ?? 'priority';
  let primary: (a: T, b: T) => number;
  if (sortRule === 'custom') primary = (a, b) => Number(a.displayIndex) - Number(b.displayIndex);
  else if (sortRule === 'priority') {
    const rank = (e: T) => (e.disable ? 2 : e.constant ? 0 : 1);
    primary = (a, b) => rank(a) - rank(b);
  } else {
    primary = (a, b) => {
      const av = a[sortField], bv = b[sortField];
      if (typeof av === 'string' && typeof bv === 'string') return orderSign * (sortRule === 'length' ? av.length - bv.length : av.localeCompare(bv));
      return orderSign * (Number(av) - Number(bv));
    };
  }
  return data.sort((a, b) => primary(a, b) || Number(b.order) - Number(a.order) || Number(a.uid) - Number(b.uid));
}

// ---- ST's PromptManager (openai.js `promptManager`) -------------------------------------------------

/** ST PromptManager.js `DEFAULT_ORDER` / `INJECTION_POSITION` */
const PROMPT_DEFAULT_ORDER = 100;
const INJECTION_POSITION = { RELATIVE: 0, ABSOLUTE: 1 } as const;

/** ST PromptManager.js `Prompt` */
export class Prompt {
  enabled?: boolean; identifier: any; role: any; content: any; name: any; system_prompt: any; position: any;
  injection_position: any; injection_depth: any; injection_order: any; forbid_overrides: any; extension: any; injection_trigger: any; marker?: boolean;
  constructor({ identifier, role, content, name, system_prompt, position, injection_depth, injection_position, forbid_overrides, extension, injection_order, injection_trigger }: Record<string, any> = {}) {
    this.identifier = identifier;
    this.role = role;
    this.content = content;
    this.name = name;
    this.system_prompt = system_prompt;
    this.position = position;
    this.injection_depth = injection_depth;
    this.injection_position = injection_position;
    this.forbid_overrides = forbid_overrides;
    this.extension = extension ?? false;
    this.injection_order = injection_order ?? PROMPT_DEFAULT_ORDER;
    this.injection_trigger = injection_trigger ?? [];
  }
}

/** ST PromptManager.js `PromptCollection` */
export class PromptCollection {
  collection: Prompt[] = [];
  overriddenPrompts: string[] = [];
  constructor(...prompts: Prompt[]) { this.add(...prompts); }
  checkPromptInstance(...prompts: unknown[]): void {
    for (const prompt of prompts) if (!(prompt instanceof Prompt)) throw new Error('Only Prompt instances can be added to PromptCollection');
  }
  add(...prompts: Prompt[]): void { this.checkPromptInstance(...prompts); this.collection.push(...prompts); }
  set(prompt: Prompt, position: number): void { this.checkPromptInstance(prompt); this.collection[position] = prompt; }
  get(identifier: string): Prompt | undefined { return this.collection.find(prompt => prompt.identifier === identifier); }
  index(identifier: string): number { return this.collection.findIndex(prompt => prompt.identifier === identifier); }
  has(identifier: string): boolean { return this.index(identifier) !== -1; }
  override(prompt: Prompt, position: number): void { this.set(prompt, position); this.overriddenPrompts.push(prompt.identifier); }
}

/** The collection a request is built from: the preset's prompts, then what extensions that wrap
 *  `getPromptCollection` add (`added`), which reach the request as extension prompts. */
export class STPromptCollection extends PromptCollection {
  /** set once the preset's prompts are in (PromptCollection's constructor already calls `add`) */
  declare private sealed?: boolean;
  declare added: Prompt[];
  seal(): this { this.sealed = true; this.added = []; return this; }
  override add(...prompts: Prompt[]): void {
    super.add(...prompts);
    if (this.sealed) this.added.push(...prompts);
  }
}

let stPromptManagerInstance: Record<string, any> | null = null;
const promptManagerInjectionKeys = new Set<string>();
let persistTimer: ReturnType<typeof setTimeout> | undefined;
/** ST saveServiceSettings: changes made through the prompt manager are saved to the preset file. */
function persistServiceSettings(): void {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const preset = st.preset, name = st.presetName;
    // prompts an extension rebuilt from ST's fields (Tavern Helper) keep myTavern's settings of theirs
    if (preset && name) void import('./data').then(({ savePresetKeepingSettings }) => savePresetKeepingSettings(name, preset)).catch(err => console.error('[myTavern] saving the preset failed', err));
  }, 1000);
}

/**
 * ST's `promptManager` singleton (openai.js), with its global prompt order (`dummyId` 100001): the active
 * preset as `serviceSettings`, prompt lookups and edits, and `getPromptCollection`, which extensions wrap
 * to add their prompts to a request. Changes through it are saved to the preset file.
 */
export function stPromptManager(): Record<string, any> {
  return stPromptManagerInstance ??= {
    configuration: { prefix: 'completion_', containerIdentifier: 'completion_prompt_manager', listIdentifier: 'completion_prompt_manager_list', toggleDisabled: [], sortableDelay: 30, warningTokenThreshold: 1500, dangerTokenThreshold: 500, defaultPrompts: { main: '', nsfw: '', jailbreak: '', enhanceDefinitions: '' }, promptOrder: { strategy: 'global', dummyId: 100001 } },
    get activeCharacter() { return { id: 100001 }; },
    get serviceSettings() { return st.preset ?? { prompts: [], prompt_order: [] }; },
    error: null,
    getActiveGroupCharacters() { return []; },
    preparePrompt(prompt: Record<string, any>, original: string | null = null) {
      const prepared = new Prompt(prompt);
      const session = st.session;
      const content = String(prompt.content ?? '');
      prepared.content = session ? session.substitute(content, typeof original === 'string' ? { original } as any : {}) : content;
      return prepared;
    },
    getPromptById(identifier: string) { return (this.serviceSettings.prompts ?? []).find((item: any) => item && item.identifier === identifier) ?? null; },
    getPromptIndexById(identifier: string) { return (this.serviceSettings.prompts ?? []).findIndex((item: any) => item.identifier === identifier) ?? null; },
    getPromptOrderForCharacter(character: { id?: unknown } | null) {
      return !character ? [] : ((this.serviceSettings.prompt_order ?? []).find((list: any) => String(list.character_id) === String(character.id))?.order ?? []);
    },
    getPromptOrderEntry(character: { id?: unknown } | null, identifier: string) { return this.getPromptOrderForCharacter(character).find((entry: any) => entry.identifier === identifier) ?? null; },
    addPrompt(prompt: Record<string, any>, identifier: string) {
      if (typeof prompt !== 'object' || prompt === null) throw new Error('Object is not a prompt');
      (this.serviceSettings.prompts ??= []).push({ identifier, system_prompt: false, enabled: false, marker: false, ...prompt });
    },
    shouldTrigger(prompt: any, generationType: string) {
      if (!Array.isArray(prompt?.injection_trigger)) return true;
      if (!prompt.injection_trigger.length) return true;
      return prompt.injection_trigger.includes(generationType);
    },
    sanitizeName: (name: string) => name.replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 64),
    isValidName: (name: string) => /^[a-zA-Z0-9_]{1,64}$/.test(name),
    isPromptToggleAllowed(prompt: any) {
      const forceTogglePrompts = ['charDescription', 'charPersonality', 'scenario', 'personaDescription', 'worldInfoBefore', 'worldInfoAfter', 'main', 'chatHistory', 'dialogueExamples'];
      return prompt.marker && !forceTogglePrompts.includes(prompt.identifier) ? false : !this.configuration.toggleDisabled.includes(prompt.identifier);
    },
    getPromptCollection(generationType?: string) {
      const type = String(generationType || 'normal').toLowerCase().trim();
      const promptCollection = new STPromptCollection();
      for (const entry of this.getPromptOrderForCharacter(this.activeCharacter)) {
        const prompt = this.getPromptById(entry.identifier);
        const allowedTrigger = entry.enabled && this.shouldTrigger(prompt, type);
        if (!prompt) continue;
        if (allowedTrigger) promptCollection.add(this.preparePrompt(prompt));
        // some extensions require the main prompt to be present for relative inserts
        else if (entry.identifier === 'main') promptCollection.add(this.preparePrompt({ ...structuredClone(prompt), content: '' }));
      }
      return promptCollection.seal();
    },
    saveServiceSettings() { persistServiceSettings(); return Promise.resolve(); },
    /** ST render: the prompt manager list follows the preset, and the change is saved */
    render() { persistServiceSettings(); void import('../store').then(m => m.applyLiveEdits()); },
    renderDebounced() { this.render(); },
  };
}

/**
 * ST's prepareOpenAIMessages step that asks `promptManager.getPromptCollection(type)` for the prompts a
 * request is built from: extensions that wrapped it contribute their injections there. myTavern assembles
 * prompts itself, so this bridge drains the collection once per generation — after the generation
 * interceptors ran (a wrap only adds when its own interceptor marked the run ready) — and publishes the
 * additions as extension prompts, the mechanism the assembler already reads. The previous generation's
 * injection keys go out first, as ST's collection is per request.
 */
export function collectPromptManagerInjections(type = 'normal'): void {
  const session = st.session;
  if (!session) return;
  if (promptManagerInjectionKeys.size) session.uninject([...promptManagerInjectionKeys]);
  promptManagerInjectionKeys.clear();
  let collection: unknown;
  try { collection = (stPromptManager() as any).getPromptCollection(type); } catch (err) {
    console.error('[myTavern] prompt manager getPromptCollection failed', err);
    return;
  }
  if (!(collection instanceof STPromptCollection)) return;
  for (const prompt of (collection.added ?? []) as Array<Record<string, any>>) {
    const key = String(prompt?.identifier || `__prompt_manager_${promptManagerInjectionKeys.size}`);
    const role = ({ system: 0, user: 1, assistant: 2 } as Record<string, number>)[String(prompt?.role ?? 'system')] ?? 0;
    const rawDepth = Number(prompt?.injection_depth);
    const depth = Number.isFinite(rawDepth) ? Math.max(0, rawDepth) : 0;
    session.setExtensionPrompt(key, String(prompt?.content ?? ''), 1, depth, false, role);
    promptManagerInjectionKeys.add(key);
  }
}

export function installSTModules(): void {
  if (installed) return;
  installed = true;
  (globalThis as any).__myTavernModules = { bind };
  onBeforeEmit(event => { if (event !== event_types.STREAM_TOKEN_RECEIVED) syncModuleBindings(); });
  const ctx = getContext();

  define('script.js', {
    get chat() { return chat(); },
    get chat_metadata() { return chatMetadata(); },
    get characters() { return st.characters; },
    get this_chid() { return st.thisChid; },
    get name1() { return name1(); },
    get name2() { return name2(); },
    get user_avatar() { return userAvatar(); },
    get online_status() { return st.onlineStatus; },
    get is_send_press() { return !!st.session?.generating; },
    get max_context() { return st.session?.config.maxContext ?? 0; },
    get amount_gen() { return st.session?.config.maxTokens ?? 0; },
    get extension_prompts() { return ctx.extensionPrompts; },
    get menu_type() { return ctx.menuType; },
    get animation_duration() { return animationDuration(); },
    get CLIENT_VERSION() { return extensionApi.clientVersion(); },
    main_api: 'openai',
    token: 'disabled',
    streamingProcessor,
    animation_easing: 'ease-in-out',
    ANIMATION_DURATION_DEFAULT: 125,
    MAX_INJECTION_DEPTH: 10000,
    DEFAULT_SAVE_EDIT_TIMEOUT: debounce_timeout.relaxed,
    DEFAULT_PRINT_TIMEOUT: debounce_timeout.quick,
    talkativeness_default: 0.5,
    depth_prompt_depth_default: 4,
    depth_prompt_role_default: 'system',
    default_avatar: 'img/ai4.png',
    system_avatar: 'img/five.png',
    comment_avatar: 'img/quill.png',
    default_user_avatar: 'img/user-default.png',
    system_message_types: { HELP: 'help', WELCOME: 'welcome', EMPTY: 'empty', GENERIC: 'generic', NARRATOR: 'narrator', COMMENT: 'comment', SLASH_COMMANDS: 'slash_commands', FORMATTING: 'formatting', HOTKEYS: 'hotkeys', MACROS: 'macros', WELCOME_PROMPT: 'welcome_prompt', ASSISTANT_NOTE: 'assistant_note', ASSISTANT_MESSAGE: 'assistant_message' },
    extension_prompt_types: { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },
    extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
    CONNECT_API_MAP: ctx.CONNECT_API_MAP,
    eventSource: ctx.eventSource,
    event_types,
    converter: ctx.libs.converter,
    getRequestHeaders: ctx.getRequestHeaders,
    saveSettingsDebounced: ctx.saveSettingsDebounced,
    saveSettings: ctx.saveSettings,
    reloadCurrentChat: ctx.reloadCurrentChat,
    reloadChatMutex,
    renameChat: ctx.renameChat,
    getCurrentChatId: ctx.getCurrentChatId,
    substituteParams: ctx.substituteParams,
    substituteParamsExtended: ctx.substituteParamsExtended,
    generateQuietPrompt: ctx.generateQuietPrompt,
    generateRaw: ctx.generateRaw,
    Generate: ctx.generate,
    stopGeneration: ctx.stopGeneration,
    isGenerating: () => !!st.session?.generating,
    sendSystemMessage: ctx.sendSystemMessage,
    sendMessageAsUser: async (text: string, _bias?: string, insertAt?: number) => st.session?.sendUserMessage(String(text ?? ''), { insertAt }),
    addOneMessage: ctx.addOneMessage,
    deleteLastMessage: ctx.deleteLastMessage,
    deleteMessage: ctx.deleteMessage,
    deleteSwipe: compat.deleteSwipe,
    get swipeState() { return compat.swipeState(); },
    get swipesHidden() { return chatRenderer.swipesHidden; },
    get chatElement() { return (window as any).jQuery('#chat'); },
    swipe: compat.swipe,
    swipe_left: compat.swipe_left,
    swipe_right: compat.swipe_right,
    isSwipingAllowed: compat.isSwipingAllowed,
    showSwipeButtons: compat.showSwipeButtons,
    hideSwipeButtons: compat.hideSwipeButtons,
    refreshSwipeButtons: compat.refreshSwipeButtons,
    ensureMessageMediaIsArray: compat.ensureMessageMediaIsArray,
    getMediaDisplay: compat.getMediaDisplay,
    getMediaIndex: compat.getMediaIndex,
    scrollOnMediaLoad: compat.scrollOnMediaLoad,
    generateRawData: ctx.generateRawData,
    getCharacterSource: compat.getCharacterSource,
    getPastCharacterChats: compat.getPastCharacterChats,
    getCharacterAvatar: compat.getCharacterAvatar,
    formatCharacterAvatar: compat.formatCharacterAvatar,
    neutralCharacterName: compat.neutralCharacterName,
    systemUserName: compat.systemUserName,
    processDroppedFiles: compat.processDroppedFiles,
    doNewChat: async () => (await import('../store')).newChat(),
    closeCurrentChat: async () => { await (await import('../store')).closeChat(); return true; },
    getChat: () => st.reloadChat(),
    substituteParamsLegacy: ctx.substituteParams,
    getExtensionPromptByName: async (name: string) => {
      const prompt = name ? ctx.extensionPrompts[name] : undefined;
      if (!prompt) return '';
      if (typeof prompt.filter === 'function' && !(await prompt.filter())) return '';
      return ctx.substituteParams(String(prompt.value ?? ''));
    },
    // ST getExtensionPrompt: the extension prompts of a position (and depth and role, when given) joined in the
    // order of their names, those a filter turns off left out
    getExtensionPrompt: async (position = 0, depth?: number, separator = '\n', role?: number, wrap = true) => {
      const prompts: any[] = [];
      for (const name of Object.keys(ctx.extensionPrompts).sort()) {
        const prompt: any = ctx.extensionPrompts[name];
        if (!(prompt.position == position && prompt.value)) continue;
        if (!(depth === undefined || prompt.depth === undefined || prompt.depth === depth)) continue;
        if (!(role === undefined || prompt.role === undefined || prompt.role === role)) continue;
        if (typeof prompt.filter === 'function' && !(await prompt.filter())) continue;
        prompts.push(prompt);
      }
      let values = prompts.map(prompt => String(prompt.value).trim()).join(separator);
      if (wrap && values.length && !values.startsWith(separator)) values = separator + values;
      if (wrap && values.length && !values.endsWith(separator)) values = values + separator;
      return values.length ? ctx.substituteParams(values) : values;
    },
    // ST: the deepest in-chat injection there can be (MAX_INJECTION_DEPTH)
    getExtensionPromptMaxDepth: () => 10000,
    getExtensionPromptRoleByName: (role: unknown) => (typeof role === 'number' && [0, 1, 2].includes(role) ? role : role === 'user' ? 1 : role === 'assistant' ? 2 : 0),
    isStreamingEnabled: () => !!chatCompletionSettings().stream_openai,
    saveReply: ctx.saveReply,
    saveChat: ctx.saveChat,
    saveChatConditional: ctx.saveChatConditional,
    saveChatDebounced: () => st.session?.touch(),
    saveMetadata: ctx.saveMetadata,
    updateChatMetadata: ctx.updateChatMetadata,
    openCharacterChat: ctx.openCharacterChat,
    selectCharacterById: ctx.selectCharacterById,
    getCharacters: ctx.getCharacters,
    // ST: redraws the character list; myTavern's list is drawn from the server's
    printCharacters: async (_fullRefresh = false) => { await st.refreshCharacters(); },
    getOneCharacter: ctx.getOneCharacter,
    unshallowCharacter: ctx.unshallowCharacter,
    getCharacterCardFields: ctx.getCharacterCardFields,
    callPopup: ctx.callPopup,
    messageFormatting: ctx.messageFormatting,
    updateMessageBlock: ctx.updateMessageBlock,
    appendMediaToMessage: ctx.appendMediaToMessage,
    printMessages: ctx.printMessages,
    clearChat: ctx.clearChat,
    scrollChatToBottom: () => chatRenderer.scrollToBottom(true),
    setExtensionPrompt: ctx.setExtensionPrompt,
    getThumbnailUrl: ctx.getThumbnailUrl,
    getUserAvatar: (avatar: string) => `User Avatars/${avatar}`,
    activateSendButtons: ctx.activateSendButtons,
    deactivateSendButtons: ctx.deactivateSendButtons,
    sendStreamingRequest: ctx.sendStreamingRequest,
    sendGenerationRequest: ctx.sendGenerationRequest,
    extractMessageFromData: ctx.extractMessageFromData,
    getMaxContextSize: (responseLength?: number) => (st.session?.config.maxContext ?? 0) - (responseLength ?? st.session?.config.maxTokens ?? 0),
    getMaxPromptTokens: () => (st.session?.config.maxContext ?? 0) - (st.session?.config.maxTokens ?? 0),
    ensureSwipes,
    syncMesToSwipe: (m: any) => { syncSwipe(m); return true; },
    isOdd: (n: number) => n % 2 === 1,
    countOccurrences: (text: string, part: string) => (String(text).match(new RegExp(escapeRegex(String(part)), 'g')) ?? []).length,
    get settings() { return st.settings; },
    settingsReady: Promise.resolve(true),
    get active_character() { return st.character; },
    get active_group() { return st.groups.find(g => g.id === st.groupId) ?? null; },
    getSettings: () => st.settings,
    getSystemMessageByType: (type: string) => chat().find((m: any) => m?.extra?.type === type) ?? null,
    getStoppingStrings: () => { try { const list = JSON.parse(String(st.settings?.powerUser?.custom_stopping_strings ?? '[]')); return Array.isArray(list) ? list.map(String) : []; } catch { return []; } },
    getMaxContextTokens: () => st.session?.config.maxContext ?? 0,
    getMaxResponseTokens: () => st.session?.config.maxTokens ?? 0,
    getGeneratingApi: () => st.session?.config.api ?? '',
    getGeneratingModel: () => st.session?.config.model ?? '',
    getGenerateUrl: () => (st.settings?.profiles.find(p => p.id === st.settings?.activeProfile)?.baseUrl ?? ''),
    getCurrentChatDetails: () => ({ chatId: st.session?.file ?? null, characterId: st.thisChid ?? null, groupId: st.groupId ?? null }),
    setUserName: async (name: string) => {
      const s = st.settings;
      if (!s) return;
      const persona = s.personas.find(x => x.avatar === s.personaAvatar);
      if (!persona) return;
      persona.name = String(name ?? '');
      await st.saveSettings({ personas: s.personas });
    },
    parseMesExamples: (examples: string) => parseMesExamples(String(examples ?? '')),
    baseChatReplace: (value: unknown, userName?: string, charName?: string) => String(value ?? '')
      .replace(/\{\{user\}\}/gi, String(userName ?? name1()))
      .replace(/\{\{char\}\}/gi, String(charName ?? name2()))
      .replace(/\{\{description\}\}/gi, String(st.character?.data.description ?? ''))
      .replace(/\{\{personality\}\}/gi, String(st.character?.data.personality ?? ''))
      .replace(/\{\{scenario\}\}/gi, String(st.character?.data.scenario ?? '')),
    mesForShowdownParse: (mes: unknown) => String(mes ?? ''),
    setCharacterId: (id: number) => { st.thisChid = Number.isFinite(Number(id)) ? Number(id) : undefined; },
    setCharacterName: async (name: string) => {
      const character = st.character;
      if (!character) return;
      character.data.name = String(name ?? '');
      character.name = character.data.name;
      const { saveCharacterDebounced } = await import('./data');
      saveCharacterDebounced();
    },
    setActiveCharacter: (character: any) => { if (!character) return false; setOpenCharacter(character); return true; },
    setActiveGroup: (group: any) => { st.groupId = group?.id ? String(group.id) : null; return st.groupId; },
    // ST: puts the card in the character form (extensions then edit it there) and, with switchMenu, shows its
    // editor; the chat stays. myTavern's editor edits the open card, so showing another one opens it.
    select_selected_character: (chid: number | string, { switchMenu = true }: { switchMenu?: boolean } = {}) => {
      const character = st.characters[Number(chid)];
      if (!character) return;
      fillCharacterForm(Number(chid));
      if (switchMenu) {
        void import('../store').then(async ({ selectCharacter, useApp }) => {
          if (st.character?.avatar !== character.avatar) await selectCharacter(character.avatar);
          useApp.setState({ editing: character.avatar });
        });
      }
      void eventSource.emit(event_types.CHARACTER_EDITOR_OPENED, chid);
    },
    select_rm_info: () => {},
    setUserAvatar: async (avatar: string) => { const { selectPersona } = await import('../store'); await selectPersona(String(avatar)); },
    getNextMessageId: () => st.session?.messages.length ?? 0,
    getFirstDisplayedMessageId: () => 0,
    isMessageSwipeable: () => !!st.session && compat.isSwipingAllowed(),
    updateMessageElement: (id: number, message: any) => {
      const session = st.session;
      if (!session || !message) return false;
      session.messages[Number(id)] = message;
      session.touch();
      session.ui?.updated(Number(id));
      return true;
    },
    syncSwipeToMes: (message: any) => { syncSwipe(message); return true; },
    messageEdit: () => {},
    closeMessageEditor: () => {},
    setEditedMessageId: () => {},
    setSendButtonState: (enabled: boolean) => (enabled ? ctx.activateSendButtons() : ctx.deactivateSendButtons()),
    pingServer: async () => { try { const res = await fetch('/api/ping', { method: 'POST' }); return res.ok; } catch { return false; } },
    duplicateCharacter: async (character?: any) => {
      const avatar = character?.avatar ?? st.character?.avatar;
      if (!avatar) return null;
      const { api } = await import('../api');
      const result = await api.duplicateCharacter(avatar);
      const { refreshCharacters } = await import('../store');
      await refreshCharacters();
      return result.avatar;
    },
    renameCharacter: async (character: any, newName: string) => {
      const target = character ?? st.character;
      if (!target) return false;
      target.data.name = String(newName ?? '');
      target.name = target.data.name;
      const { saveCharacterDebounced } = await import('./data');
      saveCharacterDebounced();
      return true;
    },
    deleteCharacter: async () => false,
    charDragDropHandler: () => {},
    chatDragDropHandler: () => {},
    setScenarioOverride: () => {},
    shouldAutoContinue: () => false,
    renderTemplate,
    renderTemplateAsync,
  });

  define('scripts/extensions.js', {
    get extension_settings() { return extensionSettings(); },
    get extensionNames() { return extensionApi.names(); },
    get extensionTypes() { return extensionApi.types(); },
    modules: [],
    getContext,
    getApiUrl: () => extensionSettings().apiUrl ?? '',
    doExtrasFetch: (endpoint: string | URL, args: RequestInit = {}) => fetch(endpoint, { ...args, headers: { 'Bypass-Tunnel-Reminder': 'bypass', ...(extensionSettings().apiKey ? { Authorization: `Bearer ${extensionSettings().apiKey}` } : {}), ...(args.headers as any) } }),
    renderExtensionTemplate: ctx.renderExtensionTemplate,
    renderExtensionTemplateAsync: ctx.renderExtensionTemplateAsync,
    ModuleWorkerWrapper,
    saveMetadataDebounced: ctx.saveMetadataDebounced,
    cancelDebouncedMetadataSave: () => {},
    writeExtensionField,
    writeExtensionFieldBulk: ctx.writeExtensionFieldBulk,
    openThirdPartyExtensionMenu: compat.openThirdPartyExtensionMenu,
    installExtension: compat.installExtension,
    deleteExtension: compat.deleteExtension,
    getAuthorFromUrl: compat.getAuthorFromUrl,
    EMPTY_AUTHOR: compat.EMPTY_AUTHOR,
    findExtension: extensionApi.find,
    getExtensionManifest: extensionApi.manifest,
    enableExtension: (name: string, reload = true) => extensionApi.setEnabled(name, true, reload),
    disableExtension: (name: string, reload = true) => extensionApi.setEnabled(name, false, reload),
    runGenerationInterceptors: async (coreChat: any[], contextSize: number, type: string) => {
      let aborted = false;
      for (const fn of generationInterceptors()) {
        let stop = false;
        try { await fn(coreChat, contextSize, (immediately?: boolean) => { aborted = true; stop = !!immediately; }, type); } catch (err) { console.error(err); }
        if (stop) break;
      }
      return aborted;
    },
    isOfficialExtension: (url: string) => /^https:\/\/github\.com\/SillyTavern\//i.test(String(url)),
    UNSET_VALUE: '__@@UNSET@@__',
    loadExtensionSettings: async () => {},
    doDailyExtensionUpdatesCheck: () => {},
    initExtensions: async () => {},
  });

  define('scripts/st-context.js', { getContext, default: getContext });
  define('scripts/events.js', { eventSource: ctx.eventSource, event_types });
  define('scripts/popup.js', { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup, fixToastrForDialogs: () => {}, getTopmostModalLayer: () => document.querySelector('dialog[open]:last-of-type') ?? document.body });
  define('scripts/templates.js', { renderTemplate, renderTemplateAsync });
  define('scripts/backgrounds.js', {
    background_settings: backgroundSettings,
    loadBackgroundSettings,
    getBackgroundPath: (file: string) => `backgrounds/${encodeURIComponent(file)}`,
    getBackgrounds: async () => { await refreshBackgrounds(); },
    isCustomBackgroundUrl,
    getActiveBackgroundTab: () => 0,
    initBackgrounds: async () => { await refreshBackgrounds(); },
  });
  define('scripts/constants.js', { debounce_timeout, IGNORE_SYMBOL: Symbol.for('ignore') });
  define('scripts/i18n.js', { t: translateTemplate, translate, applyLocale, addLocaleData, getCurrentLocale: currentLanguage, initLocales: async () => {} });
  define('scripts/tool-calling.js', { ToolManager });
  define('scripts/macros.js', {
    MacrosParser: { registerMacro: ctx.registerMacro, unregisterMacro: ctx.unregisterMacro },
    evaluateMacros: (content: string, env: Record<string, unknown> = {}) => ctx.substituteParamsExtended(content, env),
    getLastMessageId: () => chat().length - 1,
    initMacros: () => {},
  });
  define('scripts/power-user.js', {
    get power_user() { return powerUser(); },
    registerDebugFunction: () => {},
    persona_description_positions: { IN_PROMPT: 0, AFTER_CHAR: 1, TOP_AN: 2, BOTTOM_AN: 3, AT_DEPTH: 4, NONE: 9 },
    send_on_enter_options: { DISABLED: -1, AUTO: 0, ENABLED: 1 },
    MAX_CONTEXT_DEFAULT: 8192,
    MAX_RESPONSE_DEFAULT: 2048,
    loadMovingUIState: compat.loadMovingUIState,
    resetMovableStyles: compat.resetMovableStyles,
    collapseNewlines: compat.collapseNewlines,
    fixMarkdown,
    get chat_styles() { return powerUser().chat_styles ?? []; },
    get context_presets() { return powerUser().context_presets ?? []; },
    toastPositionClasses: {},
    getContextSettings: () => ({ max_context: st.session?.config.maxContext ?? 0, max_tokens: st.session?.config.maxTokens ?? 0 }),
    getCustomStoppingStrings: () => {
      const ephemeral = [...(((globalThis as any).__mtEphemeralStops ?? new Set()) as Set<string>)];
      try { const list = JSON.parse(String(powerUser().custom_stopping_strings ?? '[]')); return [...(Array.isArray(list) ? list.map(String) : []), ...ephemeral]; } catch { return ephemeral; }
    },
    addEphemeralStoppingString: (value: string) => { const set = ((globalThis as any).__mtEphemeralStops ??= new Set<string>()); set.add(String(value ?? '')); return true; },
    flushEphemeralStoppingStrings: () => { ((globalThis as any).__mtEphemeralStops as Set<string> | undefined)?.clear(); },
    performFuzzySearch,
    fuzzySearchCharacters,
    fuzzySearchGroups,
    fuzzySearchPersonas,
    fuzzySearchTags,
    fuzzySearchWorldInfo,
    sortEntitiesList,
    playMessageSound: () => {},
    getThemeObject: () => null,
    applyPowerUserSettings: () => {},
    applyStylePins: () => {},
    loadPowerUserSettings: () => {},
    forceCharacterEditorTokenize: () => {},
    generatedTextFiltered: (text: unknown) => String(text ?? ''),
    renderStoryString: () => '',
  });
  define('scripts/world-info.js', {
    get world_names() { return worldNames; },
    METADATA_KEY: 'world_info',
    DEFAULT_DEPTH: 4,
    DEFAULT_WEIGHT: 100,
    MAX_SCAN_DEPTH: 1000,
    world_info_position: { before: 0, after: 1, ANTop: 2, ANBottom: 3, atDepth: 4, EMTop: 5, EMBottom: 6, outlet: 7 },
    wi_anchor_position: { before: 0, after: 1 },
    loadWorldInfo,
    // extensions that import it rebuild entries from ST's fields: myTavern's own entry settings stay
    saveWorldInfo: saveWorldInfoKeepingSettings,
    createNewWorldInfo,
    deleteWorldInfo,
    createWorldInfoEntry: compat.createWorldInfoEntry,
    get world_info() { return compat.worldInfoObject(); },
    get selected_world_info() { return st.settings?.globalLorebooks ?? []; },
    get world_info_depth() { return compat.worldInfoSetting('world_info_depth'); },
    get world_info_min_activations() { return compat.worldInfoSetting('world_info_min_activations'); },
    get world_info_min_activations_depth_max() { return compat.worldInfoSetting('world_info_min_activations_depth_max'); },
    get world_info_budget() { return compat.worldInfoSetting('world_info_budget'); },
    get world_info_include_names() { return compat.worldInfoSetting('world_info_include_names'); },
    get world_info_recursive() { return compat.worldInfoSetting('world_info_recursive'); },
    get world_info_overflow_alert() { return compat.worldInfoSetting('world_info_overflow_alert'); },
    get world_info_case_sensitive() { return compat.worldInfoSetting('world_info_case_sensitive'); },
    get world_info_match_whole_words() { return compat.worldInfoSetting('world_info_match_whole_words'); },
    get world_info_character_strategy() { return compat.worldInfoSetting('world_info_character_strategy'); },
    get world_info_budget_cap() { return compat.worldInfoSetting('world_info_budget_cap'); },
    get world_info_use_group_scoring() { return compat.worldInfoSetting('world_info_use_group_scoring'); },
    get world_info_max_recursion_steps() { return compat.worldInfoSetting('world_info_max_recursion_steps'); },
    world_info_logic: { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 },
    world_info_insertion_strategy: { evenly: 0, character_first: 1, global_first: 2 },
    scan_state: { NONE: 0, INITIAL: 1, RECURSION: 2, MIN_ACTIVATIONS: 3 },
    SORT_ORDER_KEY: 'world_info_sort_order',
    get newWorldInfoEntryTemplate() { return compat.newWorldInfoEntryTemplate(); },
    get newWorldInfoEntryDefinition() { return Object.fromEntries(Object.entries(compat.newWorldInfoEntryTemplate()).map(([key, value]) => [key, { default: value, type: Array.isArray(value) ? 'array' : typeof value }])); },
    getWorldInfoSettings: compat.getWorldInfoSettings,
    setWorldInfoSettings: compat.setWorldInfoSettings,
    getFreeWorldName: compat.getFreeWorldName,
    deleteWorldInfoEntry: compat.deleteWorldInfoEntry,
    duplicateWorldInfoEntry: compat.duplicateWorldInfoEntry,
    worldInfoCache: compat.worldInfoCache,
    onWorldInfoChange: compat.onWorldInfoChange,
    openWorldInfoEditor: compat.openWorldInfoEditor,
    showWorldEditor: async (name: string) => { if (name) compat.openWorldInfoEditor(name); },
    assignLorebookToChat: compat.assignLorebookToChat,
    charUpdatePrimaryWorld: compat.charUpdatePrimaryWorld,
    charSetAuxWorlds: compat.charSetAuxWorlds,
    charUpdateAddAuxWorld: compat.charUpdateAddAuxWorld,
    importWorldInfo: compat.importWorldInfo,
    parseRegexFromString,
    getFreeWorldEntryUid: (data: { entries: Record<string, any> }) => freeUid(data.entries),
    getWorldInfoPrompt: ctx.getWorldInfoPrompt,
    convertCharacterBook: ctx.convertCharacterBook,
    updateWorldInfoList: ctx.updateWorldInfoList,
    getWorldEntry: async (name: string, uid: string | number) => {
      const world = await loadWorldInfo(String(name));
      const entries = (world as any)?.entries ?? {};
      return entries[String(uid)] ?? entries[Number(uid)] ?? null;
    },
    getSortedEntries: (entries: any) => {
      const list = Array.isArray(entries) ? entries : Object.values(entries ?? {});
      return list.slice().sort((a: any, b: any) => Number(b.order ?? 0) - Number(a.order ?? 0) || Number(a.uid ?? 0) - Number(b.uid ?? 0));
    },
    sortWorldInfoEntries: sortWorldInfoEntries,
    splitKeywordsAndRegexes: (input: string) => {
      const text = String(input ?? '');
      const out: string[] = [];
      let buffer = '', inRegex = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inRegex && ch === '\\') { buffer += ch + (text[++i] ?? ''); continue; }
        if (ch === '/' && !inRegex && buffer.trim() === '') { inRegex = true; buffer += ch; continue; }
        if (ch === '/' && inRegex) {
          inRegex = false; buffer += ch;
          while (/[gimsuy]/.test(text[i + 1] ?? '')) buffer += text[++i];
          out.push(buffer.trim()); buffer = '';
          continue;
        }
        if (ch === ',' && !inRegex) { if (buffer.trim()) out.push(buffer.trim()); buffer = ''; continue; }
        buffer += ch;
      }
      if (buffer.trim()) out.push(buffer.trim());
      return out.filter(Boolean);
    },
    originalWIDataKeyMap: {
      displayIndex: 'extensions.display_index', excludeRecursion: 'extensions.exclude_recursion', preventRecursion: 'extensions.prevent_recursion',
      delayUntilRecursion: 'extensions.delay_until_recursion', selectiveLogic: 'selectiveLogic', comment: 'comment', constant: 'constant',
      order: 'insertion_order', depth: 'extensions.depth', probability: 'extensions.probability', position: 'extensions.position',
      role: 'extensions.role', content: 'content', enabled: 'enabled',
    },
    setWIOriginalDataValue: (data: any, uid: string | number, key: string, value: unknown) => {
      const entry = data?.entries?.[String(uid)];
      if (!entry) return false;
      entry.originalData ??= {};
      entry.originalData[key] = value;
      return true;
    },
    deleteWIOriginalDataValue: (data: any, uid: string | number, key: string) => {
      const entry = data?.entries?.[String(uid)];
      if (entry?.originalData) delete entry.originalData[key];
      return true;
    },
    initWorldInfo: () => {},
    updateWorldInfoSettings: () => {},
    worldInfoFilter: () => {},
    setWorldInfoButtonClass: () => {},
    checkEmbeddedWorld: () => false,
    importEmbeddedWorldInfo: () => false,
    reloadEditor: () => {},
  });
  const openaiPromptManager = stPromptManager();
  define('scripts/openai.js', {
    oai_settings: openaiPrompt.oaiSettings,
    openai_setting_names: openaiSettingNames,
    chat_completion_sources: { OPENAI: 'openai', CLAUDE: 'claude', OPENROUTER: 'openrouter', AI21: 'ai21', MAKERSUITE: 'makersuite', VERTEXAI: 'vertexai', MISTRALAI: 'mistralai', CUSTOM: 'custom', COHERE: 'cohere', PERPLEXITY: 'perplexity', GROQ: 'groq', ELECTRONHUB: 'electronhub', CHUTES: 'chutes', NANOGPT: 'nanogpt', DEEPSEEK: 'deepseek', AIMLAPI: 'aimlapi', XAI: 'xai', POLLINATIONS: 'pollinations', MOONSHOT: 'moonshot', FIREWORKS: 'fireworks', COMETAPI: 'cometapi', AZURE_OPENAI: 'azure_openai', ZAI: 'zai', SILICONFLOW: 'siliconflow', WORKERS_AI: 'workers_ai', MINIMAX: 'minimax' },
    custom_prompt_post_processing_types: { NONE: '', CLAUDE: 'claude', MERGE: 'merge', MERGE_TOOLS: 'merge_tools', SEMI: 'semi', SEMI_TOOLS: 'semi_tools', STRICT: 'strict', STRICT_TOOLS: 'strict_tools', SINGLE: 'single' },
    getChatCompletionModel: ctx.getChatCompletionModel,
    MINIMAX_ENDPOINT: { GLOBAL: 'global', CN: 'cn' },
    SILICONFLOW_ENDPOINT: { GLOBAL: 'global', CN: 'cn' },
    POLLINATIONS_ENDPOINT: { AUTHENTICATED: 'authenticated', ANONYMOUS: 'anonymous' },
    ZAI_ENDPOINT: { COMMON: 'common', CODING: 'coding' },
    reasoning_effort_types: { auto: 'auto', low: 'low', medium: 'medium', high: 'high', min: 'min', max: 'max' },
    verbosity_levels: { auto: 'auto', low: 'low', medium: 'medium', high: 'high' },
    tool_reasoning_modes: { DISABLED: 'disabled', SINCE_LAST_USER: 'since_last_user', ACTIVE_CHAIN: 'active_chain' },
    openai_settings: openaiSettings,
    get model_list() { return (st.settings?.profiles ?? []).map(p => p.model).filter(Boolean); },
    get proxies() { return st.settings?.proxyPresets ?? []; },
    get selected_proxy() {
      const settings = st.settings;
      const profile = settings?.profiles.find(p => p.id === settings.activeProfile);
      return (settings?.proxyPresets ?? []).find(proxy => proxy.id === profile?.proxyPresetId) ?? null;
    },
    getChatCompletionPreset: () => st.preset,
    getPresetApplicationPromise: () => Promise.resolve(),
    getPromptPosition: (identifier: string) => {
      const prompt = ((st.preset as any)?.prompts ?? []).find((p: any) => p.identifier === identifier);
      return Number(prompt?.injection_position ?? 0);
    },
    getPromptRole: (identifier: string) => {
      const prompt = ((st.preset as any)?.prompts ?? []).find((p: any) => p.identifier === identifier);
      return prompt?.role ?? 'system';
    },
    formatWorldInfo: (entries: any) => (Array.isArray(entries) ? entries.map((entry: any) => String(entry?.content ?? '')).filter(Boolean).join('\n') : ''),
    parseExampleIntoIndividual: (examples: string) => String(examples ?? '').split(/<START>/i).map(part => part.trim()).filter(Boolean),
    prepareOpenAIMessages: openaiPrompt.prepareOpenAIMessages,
    get openai_messages_count() { return openaiPrompt.openai_messages_count; },
    createGenerationParameters: openaiPrompt.createGenerationParameters,
    settingsToUpdate: {},
    promptManager: openaiPromptManager,
    isImageInliningSupported: () => true,
    isVideoInliningSupported: () => false,
    isAudioInliningSupported: () => false,
    isReasoningSignatureSupported: () => /claude|gemini/i.test(String(st.session?.config.model ?? '')),
    tryParseStreamingError: (data: string) => {
      try { const parsed = JSON.parse(String(data ?? '')); const message = parsed?.error?.message ?? parsed?.message; return message ? { message: String(message) } : null; } catch { return null; }
    },
    sendOpenAIRequest: openaiPrompt.sendOpenAIRequest,
    getStreamingReply: openaiPrompt.getStreamingReply,
    initOpenAI: () => {},
    loadOpenAISettings: () => {},
    loadProxyPresets: () => {},
    setOpenAIMessages: openaiPrompt.setOpenAIMessages,
    setOpenAIMessageExamples: openaiPrompt.setOpenAIMessageExamples,
    // ST: the prompt manager, set up once
    setupChatCompletionPromptManager: () => openaiPromptManager,
    Message: chatCompletion.Message,
    MessageCollection: chatCompletion.MessageCollection,
    ChatCompletion: chatCompletion.ChatCompletion,
    TokenHandler: class TokenHandler {},
    IdentifierNotFoundError: chatCompletion.IdentifierNotFoundError,
  });
  define('scripts/group-chats.js', {
    get selected_group() { return st.groupId; },
    get groups() { return st.groups; },
    get is_group_generating() { return !!st.session?.groupBusy; },
    openGroupChat: ctx.openGroupChat,
    unshallowGroupMembers: ctx.unshallowGroupMembers,
    getGroupMembers: (groupId = st.groupId) => (st.groups.find(g => g.id === groupId)?.members ?? []).map(avatar => st.characters.find(c => c.avatar === avatar)).filter(Boolean),
    group_activation_strategy: { NATURAL: 0, LIST: 1, MANUAL: 2, POOLED: 3 },
    group_generation_mode: { SWAP: 0, APPEND: 1, APPEND_DISABLED: 2 },
    DEFAULT_AUTO_MODE_DELAY: 5,
    getGroups: () => st.groups,
    getGroupNames: () => st.groups.map(g => g.name),
    openGroupById: async (id: string) => ctx.openGroupChat(String(id)),
    getGroupChat: async (id: string, chatId?: string) => {
      const { api } = await import('../api');
      const group = st.groups.find(g => g.id === String(id));
      const file = chatId || group?.chat_id;
      if (!group || !file) return [];
      try {
        const chat = await api.groupChat(group.id, file);
        return chat?.messages ?? [];
      } catch {
        return [];
      }
    },
    getGroupChatNames: async (id: string) => {
      const { api } = await import('../api');
      return (await api.groupChats(String(id))).map(c => c.file);
    },
    deleteGroupChat: async (id: string, chatId: string) => { const { api } = await import('../api'); await api.deleteGroupChat(String(id), String(chatId)); return true; },
    deleteGroupChatByName: async (groupName: string, chatName: string) => {
      const { api } = await import('../api');
      const group = st.groups.find(g => g.name === groupName);
      if (!group) return false;
      const chat = (await api.groupChats(group.id)).find(c => c.file === chatName);
      if (!chat) return false;
      await api.deleteGroupChat(group.id, chat.file);
      return true;
    },
    getGroupAvatar: (groupOrId: any) => {
      const group = typeof groupOrId === 'string' ? st.groups.find(g => g.id === groupOrId) : groupOrId;
      const avatar = group?.avatar ?? group?.members?.find((a: string) => st.characters.some(c => c.avatar === a));
      return avatar ? `/characters/${encodeURIComponent(avatar)}` : '';
    },
    getGroupPastChats: async (groupId: string) => { const { api } = await import('../api'); return api.groupChats(String(groupId)); },
    getGroupCharacterCards: async (groupId: string) => {
      const group = st.groups.find(g => g.id === String(groupId));
      if (!group) return [];
      const { getCharacterFull } = await import('./data');
      return Promise.all(group.members.filter(a => st.characters.some(c => c.avatar === a)).map(avatar => getCharacterFull(avatar)));
    },
    getGroupCharacterCardsLazy: (groupId: string) => {
      const group = st.groups.find(g => g.id === String(groupId));
      return (group?.members ?? []).map(avatar => st.characters.find(c => c.avatar === avatar)).filter(Boolean);
    },
    getGroupDepthPrompts: (groupId: string) => {
      const group = st.groups.find(g => g.id === String(groupId));
      const cards = (group?.members ?? []).map(avatar => st.characters.find(c => c.avatar === avatar)).filter(Boolean);
      return cards.flatMap((card: any) => {
        const note = card?.data?.extensions?.depth_prompt;
        return note?.prompt?.trim() ? [{ prompt: String(note.prompt).trim(), depth: Number(note.depth ?? 4), role: note.role ?? 'system' }] : [];
      });
    },
    groupCandidatesFilter: (list: any[], query = '') => (Array.isArray(list) ? list : []).filter(character => fold(character?.name).includes(fold(query))),
    groupMembersFilter: (list: any[], query = '') => (Array.isArray(list) ? list : []).filter(character => fold(character?.name).includes(fold(query))),
    get group_generation_id() { return st.session?.config.generationId ?? null; },
    is_group_automode_enabled: () => !!st.groups.find(g => g.id === st.groupId)?.auto_mode,
    findGroupMemberId: (groupId: string, memberAvatar: string) => (st.groups.find(g => g.id === String(groupId))?.members ?? []).indexOf(String(memberAvatar)),
    resetSelectedGroup: () => { st.groupId = null; },
    openGroupId: async (id: string) => ctx.openGroupChat(String(id)),
    createNewGroupChat: async (groupId: string) => ctx.openGroupChat(String(groupId)),
    deleteGroup: async (id: string, deleteChats = false) => { const { api } = await import('../api'); await api.deleteGroup(String(id), !!deleteChats); return true; },
    editGroup: async (id: string, group: any) => { const { api } = await import('../api'); await api.saveGroup({ ...group, id: String(id) }); return true; },
    renameGroupChat: async (groupId: string, chatId: string, name: string) => { const { api } = await import('../api'); return (await api.renameGroupChat(String(groupId), String(chatId), String(name))).file; },
    saveGroupChat: async (groupId: string, chatId: string, header?: any, messages?: any[]) => {
      const session = st.session;
      if (session && session.file === chatId && st.groupId === String(groupId)) { await session.flush(); return true; }
      if (!header || !Array.isArray(messages)) return false;
      const { api } = await import('../api');
      await api.saveGroupChat(String(groupId), String(chatId), header, messages);
      return true;
    },
    saveGroupBookmarkChat: async (groupId: string, chatId: string, header?: any, messages?: any[]) => {
      const session = st.session;
      if (session && st.groupId === String(groupId)) { await session.flush(); return true; }
      if (!header || !Array.isArray(messages)) return false;
      const { api } = await import('../api');
      await api.saveGroupChat(String(groupId), String(chatId), header, messages);
      return true;
    },
    importGroupChat: async (groupId: string, file: string) => ctx.openGroupChat(String(groupId), String(file)),
    regenerateGroup: async () => { await st.session?.generate('regenerate'); },
    renameGroupMember: async (groupId: string, avatar: string, name: string) => {
      const character = st.characters.find(c => c.avatar === avatar);
      if (!character) return false;
      character.name = String(name ?? '');
      if (character.data) character.data.name = character.name;
      const { saveCharacterDebounced } = await import('./data');
      saveCharacterDebounced();
      return true;
    },
    hideMutedSprites: () => {},
    select_group_chats: () => {},
    generateGroupWrapper: async () => '',
  });
  define('scripts/tokenizers.js', {
    tokenizers,
    getTextTokens,
    getTokenCount: ctx.getTokenCount,
    getTokenCountAsync: ctx.getTokenCountAsync,
    BYTES_PER_TOKEN: {},
    CHARACTERS_PER_TOKEN_RATIO: { OPENAI: 4, CLAUDE: 4, LLAMA: 3.5 },
    TEXTGEN_TOKENIZERS: [],
    ENCODE_TOKENIZERS: [],
    TOKENIZER_SUPPORTED_KEY: 'tokenizer_supported',
    TOKENIZER_WARNING_KEY: 'tokenizer_warning',
    decodeTextTokens: async (tokenizer: number | string, ids: number[]) => decodeTextAsync(ids, tokenizerModelForType(Number(tokenizer), activeTokenizerModel())),
    getAvailableTokenizers: () => Object.keys(tokenizers),
    getFriendlyTokenizerName: (tokenizer: string) => String(tokenizer ?? ''),
    getTokenizerBestMatch: (model: string) => activeTokenizerModel(),
    selectTokenizer: () => {},
    saveTokenCache: () => {},
    initTokenizers: () => {},
    countTokensOpenAI: (messages: any, full = false) => (Array.isArray(messages) ? messages : [messages]).reduce((sum: number, m: any) => sum + countTokens(typeof m === 'string' ? m : `${m.role ?? ''}\n${m.content ?? ''}`), full ? 3 : 0),
    countTokensOpenAIAsync: async (messages: any) => (await Promise.all((Array.isArray(messages) ? messages : [messages]).map(async (m: any) => (await countTokensAsync(typeof m === 'string' ? m : `${m.role ?? ''}\n${m.content ?? ''}`))))).reduce((a, b) => a + b, 0),
    getTokenizerModel: activeTokenizerModel,
    guesstimate: (text: string) => Math.ceil(String(text).length / 3.35),
  });
  define('scripts/RossAscends-mods.js', {
    // ST: redraws the favourite characters bar, drawn in myTavern from the character list
    favsToHotswap: () => { void st.refreshCharacters(); },
    isMobile, humanizedDateTime, shouldSendOnEnter: ctx.shouldSendOnEnter, getMessageTimeStamp: () => new Date().toLocaleString(), dragElement: compat.dragElement });
  define('scripts/utils.js', {
    debounce: (fn: (...a: any[]) => unknown, timeout = debounce_timeout.standard) => lodash.debounce(fn, timeout),
    debounceAsync: (fn: (...a: any[]) => unknown, timeout = debounce_timeout.standard) => lodash.debounce(fn, timeout),
    throttle: (fn: (...a: any[]) => unknown, limit = 300) => lodash.throttle(fn, limit),
    cancelDebounce: (fn: any) => fn?.cancel?.(),
    delay, getStringHash, uuidv4, escapeRegex, escapeHtml, copyText, download, getBase64Async, getFileText,
    parseJsonFile: async (file: File) => JSON.parse(await getFileText(file)),
    isTrueBoolean: (arg: unknown) => ['on', 'true', '1'].includes(String(arg ?? '').trim().toLowerCase()),
    isFalseBoolean: (arg: unknown) => ['off', 'false', '0'].includes(String(arg ?? '').trim().toLowerCase()),
    onlyUnique: (value: unknown, index: number, array: unknown[]) => array.indexOf(value) === index,
    onlyUniqueJson: (value: unknown, index: number, array: unknown[]) => array.map(v => JSON.stringify(v)).indexOf(JSON.stringify(value)) === index,
    waitUntilCondition,
    isValidUrl: (value: string) => { try { new URL(value); return true; } catch { return false; } },
    isUuid: (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
    isObject, deepMerge,
    isOdd: (n: number) => n % 2 === 1,
    clamp: (value: number, min: number, max: number) => Math.min(Math.max(value, min), max),
    arraysEqual: (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]),
    getSortableDelay: () => (isMobile() ? 750 : 50),
    stringFormat: (format: string, ...args: unknown[]) => String(format).replace(/{(\d+)}/g, (match, i) => (args[Number(i)] === undefined ? match : String(args[Number(i)]))),
    trimToEndSentence, trimToStartSentence,
    equalsIgnoreCaseAndAccents: (a: unknown, b: unknown) => fold(a) === fold(b),
    includesIgnoreCaseAndAccents: (text: unknown, part: unknown) => fold(text).includes(fold(part)),
    compareIgnoreCaseAndAccents: (a: unknown, b: unknown) => fold(a).localeCompare(fold(b)),
    regexFromString: parseRegexFromString,
    getCharaFilename: (chid?: number | string | null, opts: { manualAvatarKey?: string | null } = {}) => (opts.manualAvatarKey ?? st.characters[Number(chid ?? st.thisChid)]?.avatar) ? charaFileName(opts.manualAvatarKey ?? st.characters[Number(chid ?? st.thisChid)]?.avatar) : null,
    timestampToMoment: ctx.timestampToMoment,
    humanizedDateTime,
    setValueByPath: (obj: object, path: string, value: unknown) => lodash.set(obj, path, value),
    deleteValueByPath: (obj: object, path: string) => lodash.unset(obj, path),
    versionCompare: (version: string, minimum: string) => versionAtLeast(version, minimum),
    isSubsetOf: (a: unknown[], b: unknown[]) => Array.isArray(a) && Array.isArray(b) && b.every(v => a.includes(v)),
    sanitizeSelector: (s: unknown, replacement = '_') => String(s).replace(/[^a-z0-9_-]/gi, replacement),
    getFileExtension: (file: { name: string }) => file.name.split('.').pop()?.toLowerCase() ?? '',
    getSanitizedFilename: (name: string) => String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim(),
    resetScrollHeight,
    initScrollHeight: async (element: unknown) => resetScrollHeight(element),
    flashHighlight: (element: unknown, timespan = 2000) => { const el = (window as any).jQuery(element); el.addClass('flash animated'); setTimeout(() => el.removeClass('flash animated'), timespan); },
    shuffle: lodash.shuffle,
    removeFromArray: (array: unknown[], item: unknown) => { const i = array.indexOf(item); if (i < 0) return false; array.splice(i, 1); return true; },
    showFontAwesomePicker,
    extractTextFromHTML: (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '',
    collapseSpaces: (s: string) => String(s).replace(/\s+/g, ' ').trim(),
    splitRecursive: compat.splitRecursive,
    saveBase64AsFile: compat.saveBase64AsFile,
    countOccurrences: (text: string, part: string) => (String(text).match(new RegExp(escapeRegex(String(part)), 'g')) ?? []).length,
    isDataURL: (s: unknown) => typeof s === 'string' && /^data:[^,]*,/i.test(s.trim()),
    isDigitsOnly: (s: unknown) => /^\d+$/.test(String(s)),
    getUniqueName: (name: string, exists: (n: string) => boolean) => { let next = name; for (let i = 1; exists(next); i++) next = `${name} (${i})`; return next; },
    humanFileSize: (bytes: number, si = false, dp = 1) => {
      const thresh = si ? 1000 : 1024;
      if (Math.abs(bytes) < thresh) return `${bytes} B`;
      const units = si ? ['kB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'] : ['KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB', 'YiB'];
      let u = -1;
      const r = 10 ** dp;
      do { bytes /= thresh; ++u; } while (Math.round(Math.abs(bytes) * r) / r >= thresh && u < units.length - 1);
      return `${bytes.toFixed(dp)} ${units[u]}`;
    },
    PAGINATION_TEMPLATE: '<%= rangeStart %>-<%= rangeEnd %> .. <%= totalNumber %>',
    navigation_option: { none: -2000, previous: -1000 },
    ensurePlainObject: (obj: unknown) => (isObject(obj) ? obj : {}),
    normalizeArray: (arr: unknown) => [...new Set((Array.isArray(arr) ? arr : []).map(v => (typeof v === 'string' ? v.trim() : v)).filter(Boolean))],
    parseStringArray: (value: unknown) => {
      if (!value || typeof value !== 'string') return [];
      try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return value.split(',').map(v => v.trim()).filter(Boolean); }
    },
    incrementString: (str: unknown) => { const text = String(str ?? ''); const m = text.match(/\d*$/)!; return text.substring(0, m.index) + (Number(m[0]) + 1); },
    extractAllWords: (value: unknown) => (value ? [...String(value).matchAll(/\b\w+\b/gim)].map(m => m[0].toLowerCase()) : []),
    canUseNegativeLookbehind: () => { try { new RegExp('(?<!a)b'); return true; } catch { return false; } },
    convertValueType,
    textValueMatcher: (text: unknown, filter: unknown) => String(text ?? '').toLowerCase().includes(String(filter ?? '').toLowerCase()),
    sortIgnoreCaseAndAccents: (a: unknown, b: unknown) => fold(a).localeCompare(fold(b)),
    stringToRange,
    trimSpaces: (input: unknown) => (typeof input === 'string' ? (powerUser().trim_spaces ? input.trim() : input) : input),
    debouncedThrottle: debouncedThrottleFn,
    setInfoBlock: (selector: string, text: string) => { const el = (window as any).jQuery(selector); el.addClass('info-block'); el.text(String(text ?? '')); },
    clearInfoBlock: (selector: string) => { const el = (window as any).jQuery(selector); el.removeClass('info-block'); el.text(''); },
    highlightRegex: (text: unknown, regex: RegExp | string) => String(text ?? '').replace(typeof regex === 'string' ? new RegExp(regex, 'g') : regex, m => `<span class="highlight">${m}</span>`),
    bufferToBase64: (buffer: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))),
    convertTextToBase64: (text: unknown) => btoa(unescape(encodeURIComponent(String(text ?? '')))),
    Stopwatch,
    RateLimiter,
    shiftUpByOne: (value: number) => Number(value) + 1,
    shiftDownByOne: (value: number) => Number(value) - 1,
    getCharIndex: (name: string) => st.characters.findIndex(character => fold(character.name) === fold(name)),
    findChar: (params: any = {}) => {
      if (params?.avatar) return st.characters.find(character => character.avatar === params.avatar) ?? null;
      if (typeof params?.name === 'string') return st.characters.find(character => fold(character.name).includes(fold(params.name))) ?? null;
      return st.character ?? null;
    },
    findPersona: (name: string) => (st.settings?.personas ?? []).find(persona => fold(persona.name).includes(fold(name))) ?? null,
    getFreeName: (base: string, exists?: (name: string) => boolean) => {
      const taken = exists ?? ((name: string) => (st.settings?.personas ?? []).some(p => p.name === name));
      let next = String(base ?? ''), i = 1;
      while (taken(next)) next = `${base} (${i++})`;
      return next;
    },
    getFileBuffer: async (file: File) => file.arrayBuffer(),
    isSameFile: (a: any, b: any) => !!a && !!b && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified,
    isExternalUrl: (url: string) => {
      try { const parsed = new URL(String(url), location.href); return /^https?:$/.test(parsed.protocol) && parsed.origin !== location.origin; } catch { return false; }
    },
    urlContentToDataUri: async (url: string) => {
      const response = await fetch(String(url));
      const blob = await response.blob();
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    },
    importFromExternalUrl: async (url: string) => { const response = await fetch(String(url)); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.text(); },
    resolveAvatarData: (character: any) => String(character?.avatar ?? ''),
    formatTime: (timestamp: number | string | Date) => new Date(timestamp).toLocaleTimeString(),
    getReadableText: (text: unknown) => new DOMParser().parseFromString(String(text ?? ''), 'text/html').body.textContent ?? '',
    setDatasetProperty: (element: any, key: string, value: unknown) => { const el = element instanceof Element ? element : (window as any).jQuery(element)?.[0]; if (el?.dataset) el.dataset[String(key)] = String(value ?? ''); },
    isElementInViewport: (element: any) => {
      const el = element instanceof Element ? element : (window as any).jQuery(element)?.[0];
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
    },
    toggleDrawer: (element: any, _options: any = {}) => { (window as any).jQuery?.(element).slideToggle?.(); },
    shakeElement: (element: any, duration = 500) => { const el = (window as any).jQuery(element); el.addClass('shake'); setTimeout(() => el.removeClass('shake'), duration); },
    sortByCssOrder: (a: any, b: any) => Number((a as any)?.style?.order ?? 0) - Number((b as any)?.style?.order ?? 0),
    sortMoments: (a: any, b: any) => Number(a?.valueOf?.() ?? a ?? 0) - Number(b?.valueOf?.() ?? b ?? 0),
    supportedImageMimeTypes,
    calculateThumbnailSize,
    createThumbnail,
    convertImageFile,
    ensureImageFormatSupported,
    hasAnimation: (element: any) => {
      const el = element instanceof Element ? element : (window as any).jQuery(element)?.[0];
      return !!el && getComputedStyle(el).animationName !== 'none';
    },
    addLongPressEvent: (element: any, callback: () => void, duration = 500) => {
      const el = element instanceof Element ? element : (window as any).jQuery(element)?.[0];
      if (!el) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      el.addEventListener('pointerdown', () => { timer = setTimeout(callback, duration); });
      el.addEventListener('pointerup', () => clearTimeout(timer));
      el.addEventListener('pointerleave', () => clearTimeout(timer));
    },
    createTimeout: (callback: () => void, ms = 0) => setTimeout(callback, ms),
    logSlashCommandWarn: (...args: unknown[]) => console.warn('[slash]', ...args),
    getSelect2OptionId: (text: string) => String(text ?? '').replace(/\s+/g, '-'),
    isSelect2ChoiceElement: (element: any) => !!(window as any).jQuery?.(element).hasClass?.('select2-selection__choice'),
    select2ChoiceClickSubscribe: (element: any, callback: (...a: any[]) => void) => { (window as any).jQuery?.(element).on?.('click', 'li.select2-selection__choice', callback); },
    select2ModifyOptions: (...args: any[]) => args[0],
    dynamicSelect2DataViaAjax: () => {},
    localizePagination: () => {},
    setupScrollToTop: () => {},
    saveCaretPosition: (element: any) => {
      const el = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
      return el ? { start: el.selectionStart, end: el.selectionEnd } : null;
    },
    restoreCaretPosition: (element: any, position: any) => {
      const el = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
      if (el && position) { el.setSelectionRange(Number(position.start ?? 0), Number(position.end ?? position.start ?? 0)); }
    },
    runAfterAnimation: (element: any, callback: () => void) => { const el = element instanceof Element ? element : null; if (el) el.addEventListener('animationend', () => callback(), { once: true }); else setTimeout(callback, 0); },
    getImageSizeFromDataURL: (url: string) => new Promise<{ width: number; height: number }>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error('Image failed to load'));
      image.src = String(url);
    }),
  });
  define('scripts/variables.js', {
    getLocalVariable: (name: string, args: any = {}) => coerceVariable(st.session?.vars.macroVariables()?.getLocal(String(args.key ?? name))),
    setLocalVariable: (name: string, value: unknown, args: any = {}) => setStVariable('local', name, value, args),
    getGlobalVariable: (name: string, args: any = {}) => coerceVariable(st.session?.vars.macroVariables()?.getGlobal(String(args.key ?? name))),
    setGlobalVariable: (name: string, value: unknown, args: any = {}) => setStVariable('global', name, value, args),
    addLocalVariable: (name: string, value: unknown) => addStVariable('local', name, value),
    addGlobalVariable: (name: string, value: unknown) => addStVariable('global', name, value),
    incrementLocalVariable: (name: string, value: unknown = 1) => { const vars = st.session?.vars.macroVariables(); const next = Number(vars?.getLocal(name) ?? 0) + Number(value ?? 1); vars?.setLocal(name, next); return next; },
    incrementGlobalVariable: (name: string, value: unknown = 1) => { const vars = st.session?.vars.macroVariables(); const next = Number(vars?.getGlobal(name) ?? 0) + Number(value ?? 1); vars?.setGlobal(name, next); return next; },
    decrementLocalVariable: (name: string, value: unknown = 1) => { const vars = st.session?.vars.macroVariables(); const next = Number(vars?.getLocal(name) ?? 0) - Number(value ?? 1); vars?.setLocal(name, next); return next; },
    decrementGlobalVariable: (name: string, value: unknown = 1) => { const vars = st.session?.vars.macroVariables(); const next = Number(vars?.getGlobal(name) ?? 0) - Number(value ?? 1); vars?.setGlobal(name, next); return next; },
    deleteLocalVariable: (name: string) => { st.session?.vars.macroVariables()?.deleteLocal(name); return true; },
    deleteGlobalVariable: (name: string) => { st.session?.vars.macroVariables()?.deleteGlobal(name); return true; },
    existsLocalVariable: (name: string) => st.session?.vars.macroVariables()?.getLocal(name) !== undefined,
    existsGlobalVariable: (name: string) => st.session?.vars.macroVariables()?.getGlobal(name) !== undefined,
    evalBoolean: (value: unknown) => (['true', 'on', '1', 'yes'].includes(String(value ?? '').trim().toLowerCase()) ? true : ['false', 'off', '0', 'no'].includes(String(value ?? '').trim().toLowerCase()) ? false : Boolean(value)),
    parseBooleanOperands: (a: unknown, b: unknown) => [a, b].map(v => (typeof v === 'string' && ['true', 'on', 'false', 'off'].includes(v.trim().toLowerCase()) ? ['true', 'on'].includes(v.trim().toLowerCase()) : v)),
    resolveVariable: (name: string) => { const vars = st.session?.vars.macroVariables(); const local = vars?.getLocal(name); return local !== undefined ? local : vars?.getGlobal(name); },
  });
  define('scripts/tags.js', {
    get tags() { return ctx.tags; },
    get tag_map() { return ctx.tagMap; },
    TAG_FOLDER_TYPES: {
      OPEN: { icon: '✔', class: 'folder_open', fa_icon: 'fa-folder-open', tooltip: 'Open Folder (Show all characters even if not selected)', color: 'green', size: '1' },
      CLOSED: { icon: '👁', class: 'folder_closed', fa_icon: 'fa-eye-slash', tooltip: 'Closed Folder (Hide all characters unless selected)', color: 'lightgoldenrodyellow', size: '0.7' },
      NONE: { icon: '✕', class: 'no_folder', tooltip: 'No Folder', color: 'red', size: '1' },
    },
    TAG_FOLDER_DEFAULT_TYPE: 'NONE',
    tag_filter_type: { character: 0, group_member: 1, group_candidates_list: 1, group_members_list: 2 },
    tag_sort_mode: { MANUAL: 'manual', ALPHABETICAL: 'alphabetical', BY_ENTRIES: 'by_entries' },
    tag_import_setting: { ASK: 1, NONE: 2, ALL: 3, ONLY_EXISTING: 4 },
    getTagKeyForEntity,
    getTagKeyForEntityElement,
    searchCharByName,
    getTagsList,
    compareTagsForSort,
    sortTags,
    addTagsToEntity,
    removeTagFromEntity,
    removeTagFromMap,
    renameTagKey,
    getTagsListByKey: getTagsList,
    appendTagToList,
    createTagMapFromList,
    isBogusFolder: (tag: any) => !!tag?.folder_type && tag.folder_type !== 'NONE',
    isBogusFolderOpen: (tag: any) => tag?.folder_type === 'OPEN',
    importTags: compat.importTags,
  });
  define('scripts/chats.js', {
    getCurrentEntityId: () => st.groupId ?? st.character?.avatar ?? null,
    isExternalMediaAllowed: () => true,
    formatCreatorNotes: (notes: string, thin = false) => {
      const text = String(notes ?? '');
      if (!text) return '';
      const html = escapeHtml(text).replace(/\n/g, '<br>');
      return thin ? html : `<div class="creator_notes">${html}</div>`;
    },
    encodeStyleTags: (text: string) => String(text ?? ''),
    decodeStyleTags: (text: string) => String(text ?? ''),
    appendFileContent: (message: any) => String(message?.mes ?? ''),
    getDataBankAttachments: () => [],
    getDataBankAttachmentsForSource: () => [],
    hasPendingFileAttachment: () => false,
    hideChatMessage: async (id: number) => hideMessageAt(id, true),
    unhideChatMessage: async (id: number) => hideMessageAt(id, false),
    hideChatMessageRange: async (start: number, end: number, hide = true) => {
      for (let i = Number(start); i <= Number(end); i++) await hideMessageAt(i, hide);
    },
    populateFileAttachment: () => {},
    uploadFileAttachment: async () => null,
    uploadFileAttachmentToServer: async () => null,
    deleteAttachment: async () => false,
    deleteFileFromServer: async () => false,
    deleteMediaFromServer: async () => false,
    registerFileConverter: () => {},
    initChatUtilities: () => {},
    addDOMPurifyHooks: () => {},
    preserveNeutralChat: () => {},
    restoreNeutralChat: () => {},
  });
  define('scripts/secrets.js', {
    SECRET_KEYS: {
      OPENAI: 'api_key_openai', CLAUDE: 'api_key_claude', WINDOWAI: 'api_key_windowai', OPENROUTER: 'api_key_openrouter',
      AI21: 'api_key_ai21', MAKERSUITE: 'api_key_makersuite', VERTEXAI: 'api_key_vertexai', MISTRALAI: 'api_key_mistralai',
      CUSTOM: 'api_key_custom', COHERE: 'api_key_cohere', PERPLEXITY: 'api_key_perplexity', GROQ: 'api_key_groq',
      ELECTRONHUB: 'api_key_electronhub', CHUTES: 'api_key_chutes', NANOGPT: 'api_key_nanogpt', DEEPSEEK: 'api_key_deepseek',
      AIMLAPI: 'api_key_aimlapi', XAI: 'api_key_xai', POLLINATIONS: 'api_key_pollinations', MOONSHOT: 'api_key_moonshot',
      FIREWORKS: 'api_key_fireworks', COMETAPI: 'api_key_cometapi', AZURE_OPENAI: 'api_key_azure_openai', ZAI: 'api_key_zai',
      SILICONFLOW: 'api_key_siliconflow', MINIMAX: 'api_key_minimax',
    },
    secret_state: {},
    initSecrets: () => {},
    resolveSecretKey: () => {
      const settings = st.settings;
      const profile = settings?.profiles.find(p => p.id === settings.activeProfile) ?? settings?.profiles[0];
      return profile ? `api_key_${String(profile.source ?? profile.provider ?? 'custom')}` : 'api_key_custom';
    },
    getSecretLabelById: () => null,
    canViewSecrets: async () => { try { const response = await fetch('/api/settings'); return response.ok; } catch { return false; } },
    readSecretState: async () => ({}),
    findSecret: async (key: string) => {
      try {
        const response = await fetch('/api/secrets/stscript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, action: 'read' }) });
        if (!response.ok) return '';
        const data = await response.json();
        return String(data?.value ?? data ?? '');
      } catch { return ''; }
    },
    writeSecret: async (key: string, value: string, label = '', { allowEmpty = false }: { allowEmpty?: boolean } = {}) => {
      const id = await scriptSecret({ key, action: 'write', value, label, empty: allowEmpty });
      if (id === null || !id) return null;
      await eventSource.emit(event_types.SECRET_WRITTEN, key);
      return id;
    },
    deleteSecret: async (key: string, id = '') => {
      if ((await scriptSecret({ key, action: 'delete', value: id })) === null) return false;
      await eventSource.emit(event_types.SECRET_DELETED, key);
      return true;
    },
    renameSecret: async (key: string, id: string, label: string) => {
      if ((await scriptSecret({ key, action: 'rename', id, value: label })) === null) return false;
      await eventSource.emit(event_types.SECRET_EDITED, key);
      return true;
    },
    // ST makes the secret `id` the active one for `key` (/api/secrets/rotate); here that is the 'id' action
    // with a value, as /secret-id does
    rotateSecret: async (key: string, id: string) => {
      if (!id) return;
      if (await scriptSecret({ key, action: 'id', value: id })) await eventSource.emit(event_types.SECRET_ROTATED, key);
    },
    checkOpenRouterAuth: async () => true,
  });
  define('scripts/reasoning.js', {
    extractReasoningFromData: openaiPrompt.extractReasoningFromData,
    parseReasoningFromString: ctx.parseReasoningFromString,
    updateReasoningUI: ctx.updateReasoningUI,
    removeReasoningFromString: (str: string) => compat.removeReasoningFromString(str, ctx.parseReasoningFromString),
    getReasoningTemplateByName: compat.getReasoningTemplateByName,
    get reasoning_templates() { return compat.reasoningTemplates(); },
    ReasoningType: compat.ReasoningType,
  });
  define('scripts/message-formatter.js', { MessageFormatter, formatting_stage, hook_order });
  define('scripts/action-loader.js', { loader, ActionLoaderHandle, ActionLoaderToastMode, showActionLoader, hideActionLoader, getLoaderHandleById, getActiveLoaderHandles: loader.active });
  define('scripts/preset-manager.js', { getPresetManager: ctx.getPresetManager });
  // ST PromptManager.js's constants, as extension code imports them to place injected prompts
  define('scripts/PromptManager.js', { INJECTION_POSITION, Prompt, PromptCollection });
  define('scripts/custom-request.js', { ChatCompletionService: ctx.ChatCompletionService, TextCompletionService: ctx.TextCompletionService });
  // ST's user.js (./user.ts): the signed-in user, live (`currentUser` is filled in after startup)
  define('scripts/user.js', {
    isAdmin: user.isAdmin,
    getCurrentUserHandle: user.getCurrentUserHandle,
    setUserControls: user.setUserControls,
    get currentUser() { return user.currentUser; },
    get accountsEnabled() { return user.accountsEnabled; },
  });
  define('scripts/authors-note.js', { NOTE_MODULE_NAME: '2_floating_prompt', metadata_keys: { prompt: 'note_prompt', interval: 'note_interval', depth: 'note_depth', position: 'note_position', role: 'note_role' } });
  define('scripts/personas.js', {
    get user_avatar() { return userAvatar(); },
    getUserAvatar: (avatar: string) => `User Avatars/${avatar}`,
    persona_description_positions: { NONE: 0, IN_PROMPT: 1, TOP_AN: 2, BOTTOM_AN: 3, AT_DEPTH: 4 },
    getUserAvatars: () => (st.settings?.personas ?? []).map(p => p.avatar),
    buildPersonaAvatarList: () => (st.settings?.personas ?? []).map(p => p.avatar),
    getConnectedPersonas: () => (st.settings?.personas ?? []),
    getCurrentConnectionObj: () => st.settings?.profiles.find(p => p.id === st.settings?.activeProfile) ?? null,
    getOrCreatePersonaDescriptor: (avatar: string) => (st.settings?.personas ?? []).find(p => p.avatar === avatar) ?? null,
    personasFilter: (list: any[], search: string) => (Array.isArray(list) ? list : []).filter(p => fold(p?.name).includes(fold(search))),
    isPersonaLocked: () => !!st.session?.header.chat_metadata.persona,
    isPersonaConnectionLocked: () => false,
    setUserAvatar: async (avatar: string) => { const { selectPersona } = await import('../store'); await selectPersona(String(avatar)); },
    setPersonaDescription: async (description: string, avatar?: string) => {
      const s = st.settings;
      if (!s) return;
      const target = avatar || s.personaAvatar;
      const persona = s.personas.find(p => p.avatar === target);
      if (!persona) return;
      persona.description = String(description ?? '');
      await st.saveSettings({ personas: s.personas });
    },
    togglePersonaLock: () => {
      const session = st.session;
      if (!session || !st.settings) return false;
      const metadata = session.header.chat_metadata;
      if (metadata.persona) delete metadata.persona;
      else metadata.persona = st.settings.personaAvatar;
      session.touch();
      return !!metadata.persona;
    },
    initPersona: () => {},
    initPersonas: () => {},
    initUserAvatar: () => {},
  });
  define('scripts/slash-commands.js', {
    executeSlashCommands: executeGuardedSlashCommands,
    executeSlashCommandsWithOptions: executeGuardedSlashCommands,
    registerSlashCommand,
    parser: new SlashCommandParser(),
    COMMENT_NAME_DEFAULT: 'Note',
    CONNECT_API_MAP: ctx.CONNECT_API_MAP,
    UNIQUE_APIS: {},
    commandsFromChatInputAbortController: new SlashCommandAbortController(),
    isExecutingCommandsFromChatInput: () => false,
    pauseScriptExecution: () => { const controller = (globalThis as any).__mtScriptAbort; if (controller?.signal) controller.signal.paused = true; },
    stopScriptExecution: (reason = 'Stopped by the user') => { (globalThis as any).__mtScriptAbort?.abort?.(reason); },
    validateArrayArg: (value: unknown) => (Array.isArray(value) ? value : []),
    validateArrayArgString: (value: unknown) => {
      if (Array.isArray(value)) return value.map(String);
      const text = String(value ?? '').trim();
      if (!text) return [];
      try { const parsed = JSON.parse(text); return Array.isArray(parsed) ? parsed.map(String) : [text]; } catch { return text.split(',').map(v => v.trim()).filter(Boolean); }
    },
    generateSystemMessage: (mes: string, type = 'generic') => ({ name: 'SillyTavern System', is_user: false, is_system: true, mes: String(mes ?? ''), extra: { type } }),
    getNameAndAvatarForMessage: (mes: any, opts: any = {}) => ({ name: mes?.name ?? opts?.name ?? st.character?.name ?? '', avatar: mes?.original_avatar ?? mes?.force_avatar ?? opts?.avatar ?? st.character?.avatar ?? '' }),
    sendMessageAs: async (mes: string, options: any = {}) => st.session?.addMessage({ name: options?.name ?? st.character?.name ?? '', is_user: false, is_system: false, mes: String(mes ?? ''), extra: options?.extra ?? {} }),
    sendNarratorMessage: async (mes: string, options: any = {}) => st.session?.addMessage({ name: options?.name ?? 'Narrator', is_user: false, is_system: true, mes: String(mes ?? ''), extra: { type: 'narrator', ...(options?.extra ?? {}) } }),
    executeSlashCommandsOnChatInput: async (text: string) => {
      const el = document.querySelector<HTMLTextAreaElement>('#send_textarea');
      if (el) el.value = '';
      return executeGuardedSlashCommands(String(text ?? ''));
    },
    processChatSlashCommands: () => {},
    getSlashCommandsHelp: () => '',
    initDefaultSlashCommands: () => {},
    initSlashCommandAutoComplete: () => {},
    setSlashCommandAutoComplete: () => {},
    activateScriptButtons: () => (window as any).jQuery?.('#script_buttons').show?.(),
    deactivateScriptButtons: () => (window as any).jQuery?.('#script_buttons').hide?.(),
  });
  define('scripts/slash-commands/SlashCommandParser.js', { SlashCommandParser, PARSER_FLAG });
  define('scripts/slash-commands/SlashCommand.js', { SlashCommand });
  define('scripts/slash-commands/SlashCommandArgument.js', { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument });
  define('scripts/slash-commands/SlashCommandEnumValue.js', { SlashCommandEnumValue, enumTypes });
  define('scripts/slash-commands/SlashCommandCommonEnumsProvider.js', { enumIcons, commonEnumProviders, commonEnumMatchProviders: {} });
  define('scripts/slash-commands/SlashCommandClosure.js', { SlashCommandClosure: Closure });
  define('scripts/slash-commands/SlashCommandScope.js', { SlashCommandScope: Scope });
  define('scripts/slash-commands/SlashCommandAbortController.js', { SlashCommandAbortController });
  define('scripts/slash-commands/SlashCommandClosureResult.js', { SlashCommandClosureResult });
  define('scripts/util/SimpleMutex.js', { SimpleMutex });
  define('scripts/request-compression.js', { compressRequest, setRequestCompressionConfig });
  define('scripts/extensions/regex/engine.js', {
    regex_placement: RegexPlacement,
    getRegexedString: ctx.getRegexedString,
    runRegexScript: (script: any, text: string) => runRegexScript(script, text),
    SCRIPT_TYPES: { GLOBAL: 0, SCOPED: 1, PRESET: 2 },
    substitute_find_regex: { NONE: 0, RAW: 1, ESCAPED: 2 },
    SCRIPT_TYPE_UNKNOWN: -1,
    RegexProvider: class RegexProvider {},
    getRegexScripts: () => st.settings?.regex ?? [],
    getScriptsByType: (type: string) => (st.settings?.regex ?? []).filter(script => String((script as any).scriptType ?? '') === String(type)),
    getCurrentPresetName: () => st.presetName,
    getCurrentPresetAPI: () => 'openai',
    isPresetScriptsAllowed: () => (st.settings?.allowedPresetRegex ?? []).includes(st.presetName),
    isScopedScriptsAllowed: (avatar?: string) => (st.settings?.allowedRegex ?? []).includes(String(avatar ?? st.character?.avatar ?? '')),
    allowPresetScripts: async (name: string) => { const s = st.settings; if (!s || s.allowedPresetRegex.includes(name)) return true; await st.saveSettings({ allowedPresetRegex: [...s.allowedPresetRegex, name] }); return true; },
    disallowPresetScripts: async (name: string) => { const s = st.settings; if (!s) return false; await st.saveSettings({ allowedPresetRegex: s.allowedPresetRegex.filter(x => x !== name) }); return true; },
    allowScopedScripts: async (avatar: string) => { const s = st.settings; if (!s || s.allowedRegex.includes(avatar)) return true; await st.saveSettings({ allowedRegex: [...s.allowedRegex, avatar] }); return true; },
    disallowScopedScripts: async (avatar: string) => { const s = st.settings; if (!s) return false; await st.saveSettings({ allowedRegex: s.allowedRegex.filter(x => x !== avatar) }); return true; },
  });
  // ST's /lib.js when the installed SillyTavern has not built its library bundle yet
  const libs = { lodash, DOMPurify, hljs, Handlebars, showdown, yaml: YAML };
  define('lib.js', { ...libs, default: libs });
  // the exports extensions import that follow ST's own code (st-parity.ts)
  installParityExports(extend);
}
