/**
 * How Lyra shows SillyTavern data as text files. A worldbook entry, regex, script or preset prompt is
 * a settings block between `---` lines followed by the body. The settings use Tavern Helper's object
 * shapes (WorldbookEntry, TavernRegex, the script and PresetPrompt objects), so the files read like
 * what a character's scripts get from getWorldbook and friends; they list only values that differ from the
 * defaults. Pure functions: the tool script (browser) and build.ts (node) share them.
 */
import * as YAML from 'yaml';
import { normalizeWorldEntry } from '@core/st/card';
import { setFolder } from '@core/worldinfo/folders';
import { setEntryImage } from '@core/worldinfo/file-types';
import type { PresetPrompt, RegexScript, WorldEntry } from '@core/st/types';

export class FormatError extends Error {}

type Meta = Record<string, unknown>;
type Raw = Record<string, any>;

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every(k => same((a as Raw)[k], (b as Raw)[k]));
}

export const uuid = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });

// ---- settings block ------------------------------------------------------------------------

/** `---` on the first line opens the settings; only the first `---` … `---` block is settings. */
export function splitFile(text: string): { meta: Meta; body: string; hasMeta: boolean } {
  const lines = text.split('\n');
  if (lines[0].trimEnd() !== '---') return { meta: {}, body: text, hasMeta: false };
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (end < 0) throw new FormatError('the settings block has no closing ---');
  const source = lines.slice(1, end).join('\n');
  let meta: unknown;
  try {
    meta = source.trim() ? YAML.parse(source) : {};
  } catch (err) {
    throw new FormatError(`the settings block is not valid YAML: ${(err as Error).message}`);
  }
  if (meta == null) meta = {};
  if (typeof meta !== 'object' || Array.isArray(meta)) throw new FormatError('the settings block must be YAML `key: value` pairs');
  return { meta: meta as Meta, body: lines.slice(end + 1).join('\n'), hasMeta: true };
}

/** Line (0-based) where the body starts, to report positions in the whole file. */
export function bodyLine(text: string): number {
  const lines = text.split('\n');
  if (lines[0].trimEnd() !== '---') return 0;
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  return end < 0 ? 0 : end + 1;
}

export function dumpYaml(value: unknown): string {
  const doc = new YAML.Document(value);
  YAML.visit(doc, { Seq: (_key, node) => void (node.flow = true) });
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

export function joinFile(meta: Meta, body: string): string {
  return `---\n${Object.keys(meta).length ? dumpYaml(meta) : ''}---\n${body}`;
}

// ---- values ----------------------------------------------------------------------------------

const bool = (key: string, v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new FormatError(`${key} must be true or false`);
  return v;
};
const int = (key: string, v: unknown, min = 0): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < min) throw new FormatError(`${key} must be an integer of at least ${min}`);
  return n;
};
const num = (key: string, v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new FormatError(`${key} must be a number`);
  return n;
};
const text = (key: string, v: unknown): string => {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new FormatError(`${key} must be text`);
};
const list = (key: string, v: unknown): string[] => (v == null ? [] : Array.isArray(v) ? v.map(x => text(key, x)) : [text(key, v)]);
const object = (key: string, v: unknown): Raw => {
  if (v == null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new FormatError(`${key} must be an object of \`key: value\` pairs`);
  return v as Raw;
};
const oneOf = <T extends string>(key: string, v: unknown, names: readonly T[]): T => {
  if (!names.includes(v as T)) throw new FormatError(`${key} must be one of: ${names.join(', ')}`);
  return v as T;
};
/** `names[i]` is the name of raw value i (an ST number); unnamed slots are null. */
const fromName = (key: string, v: unknown, names: ReadonlyArray<string | null>): number => {
  const i = names.indexOf(v as string);
  if (v == null || i < 0) throw new FormatError(`${key} must be one of: ${names.filter(Boolean).join(', ')}`);
  return i;
};
const unknownKey = (key: string, valid: readonly string[]) => new FormatError(`unknown setting \`${key}\`; valid: ${valid.join(', ')}`);
/** The keys of an object setting, each checked against `valid`. */
function fields(key: string, v: unknown, valid: readonly string[]): Array<[string, unknown]> {
  const entries = Object.entries(object(key, v));
  for (const [k] of entries) if (!valid.includes(k)) throw unknownKey(`${key}.${k}`, valid.map(x => `${key}.${x}`));
  return entries;
}
/** null or a positive integer (0 means none) */
const optionalCount = (key: string, v: unknown): number | null => (v == null || v === 0 ? null : int(key, v, 1));

const LIFECYCLES = ['single_turn', 'persistent'] as const;
const lifecycleOf = (raw: Raw): boolean => raw.mytavern?.lifecycle === 'persistent';
function setLifecycle(raw: Raw, v: unknown): void {
  const value = oneOf('lifecycle', v, LIFECYCLES);
  raw.mytavern = { ...raw.mytavern, lifecycle: value === 'persistent' ? 'persistent' : undefined };
  if (!raw.mytavern.lifecycle) delete raw.mytavern.lifecycle;
  if (!Object.keys(raw.mytavern).length) delete raw.mytavern;
}

/** Raw fields with no setting of their own that differ from the defaults go under `other`. */
function others(raw: Raw, handled: Set<string>, base: Raw): Meta | undefined {
  const out: Meta = {};
  for (const [k, v] of Object.entries(raw).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (handled.has(k) || v === undefined) continue;
    if (k === 'mytavern') {
      // the lifecycle has a setting of its own, the folder is the file's path and an image entry's picture is not text
      const { lifecycle: _l, folder: _f, image: _i, ...rest } = v ?? {};
      if (Object.keys(rest).length) out.mytavern = rest;
      continue;
    }
    if (!same(v, base[k]) && !(v == null && base[k] == null)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}
function applyOthers(raw: Raw, value: unknown, handled: Set<string>): void {
  for (const [k, v] of Object.entries(object('other', value))) {
    if (handled.has(k)) throw new FormatError(`other.${k} has a setting of its own; use that setting instead`);
    if (k === 'mytavern') {
      const { lifecycle, folder, image } = raw.mytavern ?? {};
      raw.mytavern = { ...object('other.mytavern', v), ...(lifecycle ? { lifecycle } : {}), ...(folder ? { folder } : {}), ...(image ? { image } : {}) };
    }
    else raw[k] = v;
  }
}

// ---- worldbook entries (Tavern Helper's WorldbookEntry) --------------------------------------

/** position.type by ST's position number */
export const POSITIONS = ['before_character_definition', 'after_character_definition', 'before_author_note', 'after_author_note', 'at_depth', 'before_example_messages', 'after_example_messages', 'outlet'] as const;
const ROLES = ['system', 'user', 'assistant'] as const;
const LOGICS = ['and_any', 'not_all', 'not_any', 'and_all'] as const;
const STRATEGIES = ['constant', 'selective', 'vectorized'] as const;
/** settings that keep the raw field names Tavern Helper keeps */
const ENTRY_FLAT: Record<string, 'bool' | 'nullBool' | 'int' | 'text'> = {
  group: 'text', groupWeight: 'int', groupOverride: 'bool', useGroupScoring: 'nullBool',
  caseSensitive: 'nullBool', matchWholeWords: 'nullBool', ignoreBudget: 'bool', outletName: 'text',
};
const ENTRY_KEYS = ['enabled', 'strategy', 'position', 'probability', 'recursion', 'effect', ...Object.keys(ENTRY_FLAT), 'lifecycle', 'other'];
const ENTRY_HANDLED = new Set(['uid', 'displayIndex', 'comment', 'content', 'constant', 'vectorized', 'key', 'keysecondary', 'selectiveLogic', 'position', 'depth', 'role', 'order', 'probability', 'useProbability', 'disable', 'scanDepth', 'excludeRecursion', 'preventRecursion', 'delayUntilRecursion', 'sticky', 'cooldown', 'delay', 'addMemo', ...Object.keys(ENTRY_FLAT)]);
const ENTRY_DEFAULTS_FLAT: Raw = { group: '', groupWeight: 100, groupOverride: false, useGroupScoring: null, caseSensitive: null, matchWholeWords: null, ignoreBudget: false, outletName: '' };

/** A new entry as ST creates it. */
export function entryDefaults(uid: number): WorldEntry {
  return {
    ...normalizeWorldEntry({ uid }, uid),
    addMemo: true, vectorized: false, automationId: '', ignoreBudget: false, outletName: '', triggers: [],
    matchPersonaDescription: false, matchCharacterDescription: false, matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false, matchScenario: false, matchCreatorNotes: false,
    characterFilter: { isExclude: false, names: [], tags: [] },
  };
}

export const strategyOf = (e: Partial<WorldEntry>): (typeof STRATEGIES)[number] => (e.constant ? 'constant' : e.vectorized ? 'vectorized' : 'selective');
export const positionOf = (e: Partial<WorldEntry>): string => POSITIONS[Number(e.position ?? 0)] ?? String(e.position);

export function entryMeta(e: WorldEntry): Meta {
  const m: Meta = {};
  if (e.disable) m.enabled = false;
  const strategy: Meta = { type: strategyOf(e) };
  if (e.key?.length) strategy.keys = [...e.key];
  const logic = Number(e.selectiveLogic ?? 0);
  if (e.keysecondary?.length || logic !== 0) strategy.keys_secondary = { logic: LOGICS[logic] ?? logic, keys: [...(e.keysecondary ?? [])] };
  if (e.scanDepth != null) strategy.scan_depth = e.scanDepth;
  m.strategy = strategy;
  const position: Meta = {};
  const at = Number(e.position ?? 0);
  if (at !== 0) position.type = POSITIONS[at] ?? at;
  if (at === 4) {
    if (Number(e.role ?? 0) !== 0) position.role = ROLES[Number(e.role)] ?? e.role;
    if (Number(e.depth ?? 4) !== 4) position.depth = Number(e.depth);
  }
  if (Number(e.order ?? 100) !== 100) position.order = Number(e.order);
  if (Object.keys(position).length) m.position = position;
  if (e.useProbability !== false && Number(e.probability ?? 100) !== 100) m.probability = Number(e.probability);
  const recursion: Meta = {};
  if (e.excludeRecursion) recursion.prevent_incoming = true;
  if (e.preventRecursion) recursion.prevent_outgoing = true;
  if (e.delayUntilRecursion) recursion.delay_until = e.delayUntilRecursion;
  if (Object.keys(recursion).length) m.recursion = recursion;
  const effect: Meta = {};
  for (const k of ['sticky', 'cooldown', 'delay'] as const) if (e[k]) effect[k] = e[k];
  if (Object.keys(effect).length) m.effect = effect;
  for (const k of Object.keys(ENTRY_FLAT)) if (!same((e as Raw)[k], ENTRY_DEFAULTS_FLAT[k]) && !((e as Raw)[k] == null && ENTRY_DEFAULTS_FLAT[k] == null)) m[k] = (e as Raw)[k];
  if (lifecycleOf(e)) m.lifecycle = 'persistent';
  const rest = others(e, ENTRY_HANDLED, entryDefaults(e.uid));
  if (rest) m.other = rest;
  return m;
}

export const entryText = (e: WorldEntry): string => joinFile(entryMeta(e), e.content ?? '');

/** `keep` carries the identity of the entry being replaced: `folder` is where its file is, `image` an image entry's picture. */
export function entryFromText(name: string, source: string, keep: { uid: number; displayIndex?: number; folder?: string; image?: string }): WorldEntry {
  const { meta, body } = splitFile(source);
  const e: Raw = { ...entryDefaults(keep.uid), comment: name, content: body };
  if (keep.displayIndex !== undefined) e.displayIndex = keep.displayIndex;
  if (keep.folder) setFolder(e, keep.folder);
  if (keep.image) setEntryImage(e, keep.image);
  for (const [k, v] of Object.entries(meta)) {
    switch (k) {
      case 'enabled': e.disable = !bool(k, v); break;
      case 'strategy':
        for (const [sk, sv] of fields(k, v, ['type', 'keys', 'keys_secondary', 'scan_depth'])) {
          if (sk === 'type') {
            const type = oneOf('strategy.type', sv, STRATEGIES);
            e.constant = type === 'constant';
            e.vectorized = type === 'vectorized';
          } else if (sk === 'keys') e.key = list('strategy.keys', sv);
          else if (sk === 'keys_secondary') {
            for (const [lk, lv] of fields('strategy.keys_secondary', sv, ['logic', 'keys'])) {
              if (lk === 'logic') e.selectiveLogic = fromName('strategy.keys_secondary.logic', lv, LOGICS);
              else e.keysecondary = list('strategy.keys_secondary.keys', lv);
            }
          } else e.scanDepth = sv == null || sv === 'same_as_global' ? null : int('strategy.scan_depth', sv);
        }
        break;
      case 'position':
        for (const [pk, pv] of fields(k, v, ['type', 'role', 'depth', 'order'])) {
          if (pk === 'type') e.position = fromName('position.type', pv, POSITIONS);
          else if (pk === 'role') e.role = fromName('position.role', pv, ROLES);
          else if (pk === 'depth') e.depth = int('position.depth', pv);
          else e.order = num('position.order', pv);
        }
        break;
      case 'probability': e.probability = int(k, v); e.useProbability = true; break;
      case 'recursion':
        for (const [rk, rv] of fields(k, v, ['prevent_incoming', 'prevent_outgoing', 'delay_until'])) {
          if (rk === 'prevent_incoming') e.excludeRecursion = bool('recursion.prevent_incoming', rv);
          else if (rk === 'prevent_outgoing') e.preventRecursion = bool('recursion.prevent_outgoing', rv);
          else e.delayUntilRecursion = rv == null || rv === false ? false : rv === true ? true : int('recursion.delay_until', rv, 1);
        }
        break;
      case 'effect':
        for (const [ek, ev] of fields(k, v, ['sticky', 'cooldown', 'delay'])) e[ek] = optionalCount(`effect.${ek}`, ev);
        break;
      case 'lifecycle': setLifecycle(e, v); break;
      case 'other': applyOthers(e, v, ENTRY_HANDLED); break;
      default: {
        const type = ENTRY_FLAT[k];
        if (!type) throw unknownKey(k, ENTRY_KEYS);
        e[k] = type === 'bool' ? bool(k, v) : type === 'nullBool' ? (v == null ? null : bool(k, v)) : type === 'int' ? int(k, v) : list(k, v).join(',');
      }
    }
  }
  return e as WorldEntry;
}

/** Short state for listings, e.g. `disabled constant at_depth 0`. */
export function entryFlags(e: WorldEntry): string[] {
  const flags: string[] = [];
  if (e.disable) flags.push('disabled');
  const strategy = strategyOf(e);
  flags.push(strategy === 'selective' && !e.key?.length ? 'selective (no keys)' : strategy);
  const at = Number(e.position ?? 0);
  if (at === 4) flags.push(`at_depth ${e.depth ?? 4}`);
  else if (at !== 0) flags.push(positionOf(e));
  return flags;
}

// ---- regex scripts (Tavern Helper's TavernRegex) -------------------------------------------------

/** source keys by ST's placement number; 0 is ST's old markdown-only placement */
const SOURCES: Array<string | null> = ['legacy_markdown', 'user_input', 'ai_output', 'slash_command', null, 'world_info', 'reasoning'];
const SUBSTITUTE: Array<string | null> = ['none', 'raw', 'escaped'];
const REGEX_KEYS = ['find_regex', 'source', 'destination', 'trim_strings', 'min_depth', 'max_depth', 'run_on_edit', 'substitute_regex', 'enabled', 'other'];
const REGEX_HANDLED = new Set(['id', 'scriptName', 'findRegex', 'replaceString', 'trimStrings', 'placement', 'disabled', 'markdownOnly', 'promptOnly', 'runOnEdit', 'substituteRegex', 'minDepth', 'maxDepth']);
const depthOf = (v: unknown): number | null => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** What the regex changes: `display`, `prompt`, `display and prompt`, or `the message text` itself. */
export const regexScope = (r: Partial<RegexScript>): string =>
  r.markdownOnly ? (r.promptOnly ? 'display and prompt' : 'display') : r.promptOnly ? 'prompt' : 'the message text';

export function regexMeta(r: RegexScript): Meta {
  const source: Meta = {};
  for (const p of r.placement ?? []) source[SOURCES[Number(p)] ?? String(p)] = true;
  const m: Meta = { find_regex: r.findRegex ?? '', source, destination: { display: !!r.markdownOnly, prompt: !!r.promptOnly } };
  if (r.trimStrings?.length) m.trim_strings = [...r.trimStrings];
  if (depthOf(r.minDepth) !== null) m.min_depth = depthOf(r.minDepth);
  if (depthOf(r.maxDepth) !== null) m.max_depth = depthOf(r.maxDepth);
  if (r.runOnEdit !== true) m.run_on_edit = false;
  if (Number(r.substituteRegex)) m.substitute_regex = SUBSTITUTE[Number(r.substituteRegex)] ?? r.substituteRegex;
  if (r.disabled) m.enabled = false;
  const rest = others(r, REGEX_HANDLED, {});
  if (rest) m.other = rest;
  return m;
}

export const regexText = (r: RegexScript): string => joinFile(regexMeta(r), r.replaceString ?? '');

export function regexFromText(name: string, source: string, keep?: { id: string }): RegexScript {
  const { meta, body } = splitFile(source);
  for (const k of ['find_regex', 'source', 'destination']) if (!(k in meta)) throw new FormatError(`a regex's settings must give ${k}`);
  const r: Raw = {
    id: keep?.id ?? uuid(), scriptName: name, findRegex: '', replaceString: body, trimStrings: [], placement: [],
    disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null,
  };
  for (const [k, v] of Object.entries(meta)) {
    switch (k) {
      case 'find_regex': r.findRegex = text(k, v); break;
      case 'source':
        r.placement = fields(k, v, SOURCES.filter((s): s is string => !!s)).filter(([, on]) => bool('source', on)).map(([s]) => SOURCES.indexOf(s));
        break;
      case 'destination':
        for (const [dk, dv] of fields(k, v, ['display', 'prompt'])) {
          if (dk === 'display') r.markdownOnly = bool('destination.display', dv);
          else r.promptOnly = bool('destination.prompt', dv);
        }
        break;
      case 'trim_strings': r.trimStrings = list(k, v); break;
      case 'min_depth': r.minDepth = v == null ? null : int(k, v, -1); break;
      case 'max_depth': r.maxDepth = v == null ? null : int(k, v); break;
      case 'run_on_edit': r.runOnEdit = bool(k, v); break;
      case 'substitute_regex': r.substituteRegex = fromName(k, v, SUBSTITUTE); break;
      case 'enabled': r.disabled = !bool(k, v); break;
      case 'other': applyOthers(r, v, REGEX_HANDLED); break;
      default: throw unknownKey(k, REGEX_KEYS);
    }
  }
  if (!r.findRegex) throw new FormatError('find_regex must not be empty');
  return r as RegexScript;
}

// ---- Tavern Helper scripts -------------------------------------------------------------------

export interface ScriptItem {
  type: 'script';
  enabled: boolean;
  name: string;
  id: string;
  content: string;
  info: string;
  button: { enabled: boolean; buttons: Array<{ name: string; visible: boolean }> };
  data: Record<string, unknown>;
  [key: string]: unknown;
}
export interface ScriptFolder {
  type: 'folder';
  enabled: boolean;
  name: string;
  id: string;
  scripts: ScriptItem[];
  [key: string]: unknown;
}
const SCRIPT_KEYS = ['enabled', 'info', 'button'];

export function scriptMeta(s: ScriptItem): Meta {
  const m: Meta = {};
  if (s.enabled === false) m.enabled = false;
  if (s.info) m.info = s.info;
  const buttons = (s.button?.buttons ?? []).map(b => (b.visible === false ? { name: b.name, visible: false } : b.name));
  if (buttons.length || s.button?.enabled === false) m.button = { ...(s.button?.enabled === false ? { enabled: false } : {}), ...(buttons.length ? { buttons } : {}) };
  return m;
}

export const scriptText = (s: ScriptItem): string => joinFile(scriptMeta(s), s.content ?? '');

/** Keeps the replaced script's id, data and any fields the file does not show. */
export function scriptFromText(name: string, source: string, prev?: ScriptItem): ScriptItem {
  const { meta, body } = splitFile(source);
  const s: ScriptItem = prev
    ? { ...structuredClone(prev), name, content: body, enabled: true, info: '' }
    : { type: 'script', enabled: true, name, id: uuid(), content: body, info: '', button: { enabled: true, buttons: [] }, data: {} };
  let wanted: Array<{ name: string; visible: boolean }> = [], bar = true;
  for (const [k, v] of Object.entries(meta)) {
    switch (k) {
      case 'enabled': s.enabled = bool(k, v); break;
      case 'info': s.info = text(k, v); break;
      case 'button':
        for (const [bk, bv] of fields(k, v, ['enabled', 'buttons'])) {
          if (bk === 'enabled') bar = bool('button.enabled', bv);
          else {
            if (!Array.isArray(bv)) throw new FormatError('button.buttons must be a list of names, or of { name, visible: false } for hidden buttons');
            wanted = bv.map(b => {
              if (typeof b === 'string') return { name: b, visible: true };
              const o = object('button.buttons[]', b);
              return { name: text('button.buttons[].name', o.name), visible: o.visible == null ? true : bool('button.buttons[].visible', o.visible) };
            });
          }
        }
        break;
      default: throw unknownKey(k, SCRIPT_KEYS);
    }
  }
  s.button = { enabled: bar, buttons: wanted };
  return s;
}

// ---- preset prompts (Tavern Helper's PresetPrompt) -----------------------------------------------

/** the built-in placeholders a preset orders: they hold a place, with no text of their own */
export const MARKERS = ['chatHistory', 'worldInfoBefore', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription', 'dialogueExamples'] as const;
const PROMPT_KEYS = ['marker', 'role', 'position', 'enabled', 'lifecycle', 'other'];
const PROMPT_HANDLED = new Set(['identifier', 'name', 'content', 'role', 'marker', 'injection_position', 'injection_depth', 'injection_order', 'enabled']);
const PROMPT_BASE: Raw = { system_prompt: false, forbid_overrides: false, injection_trigger: [] };

export function promptMeta(p: PresetPrompt, enabled: boolean): Meta {
  const m: Meta = {};
  if (p.marker) m.marker = p.identifier;
  if (p.role && p.role !== 'system') m.role = p.role;
  if (Number(p.injection_position) === 1) {
    const position: Meta = { type: 'in_chat' };
    if (Number(p.injection_depth ?? 4) !== 4) position.depth = Number(p.injection_depth);
    if (Number(p.injection_order ?? 100) !== 100) position.order = Number(p.injection_order);
    m.position = position;
  }
  if (!enabled) m.enabled = false;
  if (lifecycleOf(p)) m.lifecycle = 'persistent';
  const rest = others(p, PROMPT_HANDLED, PROMPT_BASE);
  if (rest) m.other = rest;
  return m;
}

export const promptText = (p: PresetPrompt, enabled: boolean): string => joinFile(promptMeta(p, enabled), p.content ?? '');

export function promptFromText(name: string, source: string, prev?: PresetPrompt): { prompt: PresetPrompt; enabled: boolean } {
  const { meta, body } = splitFile(source);
  if (prev?.marker) {
    if (body.trim()) throw new FormatError('a marker only holds a place: it has no text');
  } else if ('marker' in meta) throw new FormatError('markers are built into the preset: they cannot be created or changed');
  // the file is the whole prompt: fields it does not list are back at their defaults
  const p: Raw = {
    identifier: prev?.identifier ?? uuid(), name, ...(prev?.marker ? { marker: true } : { content: body }), role: 'system',
    ...structuredClone(PROMPT_BASE), injection_position: 0, injection_depth: 4, injection_order: 100,
  };
  let enabled = true;
  for (const [k, v] of Object.entries(meta)) {
    switch (k) {
      case 'marker': break;
      case 'role': p.role = oneOf(k, v, ROLES); break;
      case 'position':
        for (const [pk, pv] of fields(k, v, ['type', 'depth', 'order'])) {
          if (pk === 'type') p.injection_position = oneOf('position.type', pv, ['relative', 'in_chat'] as const) === 'in_chat' ? 1 : 0;
          else if (pk === 'depth') p.injection_depth = int('position.depth', pv);
          else p.injection_order = num('position.order', pv);
        }
        break;
      case 'enabled': enabled = bool(k, v); break;
      case 'lifecycle': setLifecycle(p, v); break;
      case 'other': applyOthers(p, v, PROMPT_HANDLED); break;
      default: throw unknownKey(k, PROMPT_KEYS);
    }
  }
  return { prompt: p as PresetPrompt, enabled };
}

// ---- character.yaml --------------------------------------------------------------------------

export interface CardInfo {
  name: string;
  creator: string;
  version: string;
  /** the bound (primary) worldbook */
  worldbook: string;
}
const CARD_KEYS = ['name', 'creator', 'version', 'worldbook'];

export const cardInfoText = (c: CardInfo): string => dumpYaml({ name: c.name, creator: c.creator, version: c.version, worldbook: c.worldbook });

export function cardInfoFromText(source: string): Partial<CardInfo> {
  let data: unknown;
  try {
    data = YAML.parse(source) ?? {};
  } catch (err) {
    throw new FormatError(`not valid YAML: ${(err as Error).message}`);
  }
  const out: Partial<CardInfo> = {};
  for (const [k, v] of Object.entries(object('character.yaml', data))) {
    if (!CARD_KEYS.includes(k)) throw unknownKey(k, CARD_KEYS);
    out[k as keyof CardInfo] = k !== 'name' && v == null ? '' : text(k, v);
  }
  return out;
}

// ---- file names --------------------------------------------------------------------------------

export const fileStem = (name: string): string => (name || 'untitled').replaceAll('/', '／');

/** Display names for a list; names that repeat get `~tag` so every item has its own path. */
export function uniqueStems<T>(items: T[], name: (t: T) => string, tag: (t: T) => string): string[] {
  const stems = items.map(t => fileStem(name(t)));
  const count = new Map<string, number>();
  for (const s of stems) count.set(s, (count.get(s) ?? 0) + 1);
  return stems.map((s, i) => (count.get(s)! > 1 ? `${s}~${tag(items[i])}` : s));
}
