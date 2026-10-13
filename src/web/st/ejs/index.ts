/**
 * Port of the Prompt Template extension (ST-Prompt-Template 1.17): EJS in prompts, world info
 * and chat messages, with its context functions (getvar/setvar/getwi/define/…), decorators
 * (@@generate_before, @@render_after, @@if, @@preprocessing, @@activate, …), [InitialVariables],
 * and the `window.EjsTemplate` API that cards probe for. Hooks the same ST events the extension does.
 */
import _ from 'lodash';
import YAML from 'yaml';
import * as zod from 'zod';
import { RegexPlacement } from '@core/st/types';
import type { WorldEntry } from '@core/st/types';
import { chatDepths } from '@core/st/history';
import { promptState as st, chat, chatMetadata, extensionSettings, name1, name2, powerUser } from '../state';
import { eventSource, event_types } from '../bus';
import { loadWorldInfo, worldNames } from '../data';
import { messageFormatting } from '../format';
import { chatRenderer } from '../chat-dom';
import { executeSlashCommandsWithOptions, registerSlashCommand } from '../slash';
import { copyText } from '../util';
import { getSet as getQRSet, activeLinks } from '../quick-reply';
import { DEFAULT_TEMPLATE_FEATURES, templateFeatures, TemplateCompileCache } from '@core/prompt-template';
import { applyTemplateInjections, parseTemplateInjection } from '@core/prompt-template-inject';
import { disposeMessageFrames } from '../th/iframe-lifecycle';
import { TemplateWorkerCompiler } from './worker-compiler';
import { FunctionSandbox } from './sandbox';

// ---- settings --------------------------------------------------------------------------------

export const DEFAULT_FEATURES = DEFAULT_TEMPLATE_FEATURES;

export type Features = typeof DEFAULT_FEATURES;

export function settings(): Features {
  return templateFeatures(extensionSettings());
}

const compiledTemplates = new TemplateCompileCache<any>();
const workerCompiler = new TemplateWorkerCompiler();
const sandboxContexts = new WeakMap<Record<string, unknown>, FunctionSandbox>();

async function withTemplateEnvironment<T>(env: Record<string, unknown>, action: () => Promise<T>): Promise<T> {
  if (!settings().sandbox || sandboxContexts.has(env)) return action();
  const sandbox = new FunctionSandbox();
  sandboxContexts.set(env, sandbox);
  try { return await action(); }
  finally { sandboxContexts.delete(env); sandbox.destroyIframe(); }
}

export function setFeatures(features: Partial<Features>, reset = false): void {
  const current = settings();
  for (const key of Object.keys(DEFAULT_FEATURES) as Array<keyof Features>) {
    if (reset || features[key] !== undefined) (current as any)[key] = reset ? DEFAULT_FEATURES[key] : features[key];
  }
  compiledTemplates.clear();
  if (!current.enabled || !current.filter_message_enabled) deactivateRegex({ uuid: REGEX_FILTER_UUID });
  saveFeatures();
}

function saveFeatures() {
  void st.saveSettings({ extensionSettings: extensionSettings() });
}

// ---- the ejs library (the extension ships a browser build of ejs 3.1; the same from npm) -------------

let ejsLib: any = null;
export async function loadEjsLibrary(): Promise<any> {
  if (ejsLib) return ejsLib;
  const w = window as any;
  if (w.ejs?.compile) ejsLib = w.ejs;
  else {
    const mod: any = await import('ejs/ejs.min.js' as any).catch(() => null);
    ejsLib = mod?.default ?? mod ?? w.ejs;
  }
  return ejsLib;
}

// ---- state & variables -------------------------------------------------------------------------

export const STATE: {
  isDryRun: boolean;
  cacheVars: Record<string, any>;
  traceId: number;
  initialVariables: Record<string, any>;
  isInPlace: boolean;
  messageId: number;
  swipeId: number;
  schema?: zod.ZodType<any>;
} = { isDryRun: false, cacheVars: {}, traceId: 0, initialVariables: {}, isInPlace: false, messageId: -1, swipeId: -1 };

const globals = () => extensionSettings().variables.global as Record<string, any>;

function ensureVariable(messageId: number, swipeId = 0, defaults: Record<string, any> = {}): Record<string, any> | null {
  const m: any = chat()[messageId];
  if (!m) return null;
  if (!m.variables) m.variables = [];
  else if (!Array.isArray(m.variables)) m.variables = Object.assign([], m.variables);
  if (!m.variables[swipeId]) m.variables[swipeId] = defaults;
  if (!m.variables_initialized) m.variables_initialized = [];
  else if (!Array.isArray(m.variables_initialized)) m.variables_initialized = Object.assign([], m.variables_initialized);
  return m.variables[swipeId];
}

export function findPreviousMessageVariables(messageId?: number, key?: string): Record<string, any> {
  const msg: any = _.findLast(chat().slice(0, messageId), (m: any) => m.variables?.[m.swipe_id ?? 0] != null && (key == null || _.get(m.variables?.[m.swipe_id ?? 0], key, null) != null));
  return msg?.variables?.[msg.swipe_id ?? 0] ?? STATE.initialVariables;
}

export function clonePreviousMessage(messageId: number, swipeId?: number): boolean {
  const msgs: any[] = chat();
  if (msgs[messageId] == null || msgs[messageId - 1] == null) return false;
  const m = msgs[messageId];
  swipeId = swipeId ?? m.swipe_id ?? 0;
  if (m.variables_initialized?.[swipeId!]) return false;
  const last = ensureVariable(messageId, swipeId);
  const prev = findPreviousMessageVariables(messageId);
  m.variables[swipeId!] = _.cloneDeep(Object.assign({}, prev, last));
  m.variables_initialized[swipeId!] = true;
  return true;
}

export function precacheVariables(msgId?: number, swId?: number): Record<string, any> {
  const msgs: any[] = chat();
  if (msgs.length < 1) {
    STATE.cacheVars = {};
    return STATE.cacheVars;
  }
  STATE.messageId = msgId ?? msgs.length - 1;
  if (STATE.messageId < 0) STATE.messageId = msgs.length + STATE.messageId;
  if (STATE.messageId >= msgs.length) STATE.messageId = msgs.length - 1;
  // resolved first: myTavern adds the reply's message before the prompt is ready (ST adds it after),
  // so at -1 a generation meets that empty message, which must take over the previous floor's variables
  clonePreviousMessage(STATE.messageId);
  STATE.swipeId = swId ?? msgs[STATE.messageId].swipe_id ?? 0;
  const msgVars = ensureVariable(STATE.messageId, STATE.swipeId);
  STATE.cacheVars = _.cloneDeep(Object.assign({}, globals(), STATE.initialVariables, chatMetadata().variables ?? {}, msgVars ?? {}, { _trace_id: STATE.traceId++, _modify_id: 0 }));
  return STATE.cacheVars;
}

type Scope = 'global' | 'local' | 'message' | 'cache' | 'initial';
interface MessageFilter {
  role?: 'system' | 'user' | 'assistant' | 'any';
  id?: number;
  swipe_id?: number;
}
interface VarOpts {
  index?: number | string;
  scope?: Scope;
  inscope?: Scope;
  outscope?: Scope;
  flags?: 'nx' | 'xx' | 'n' | 'nxs' | 'xxs';
  results?: 'old' | 'new' | 'fullcache';
  withMsg?: MessageFilter;
  merge?: boolean;
  dryRun?: boolean;
  noCache?: boolean;
  defaults?: any;
  clone?: boolean;
  min?: number;
  max?: number;
}

function optionsConverter(o: any): VarOpts {
  if (typeof o === 'string') {
    if (['old', 'new', 'fullcache'].includes(o)) return { results: o as any };
    if (['nx', 'xx', 'nxs', 'xxs', 'n'].includes(o)) return { flags: o as any };
    if (['cache', 'global', 'local', 'message', 'initial'].includes(o)) return { scope: o as Scope, inscope: o as Scope, outscope: o as Scope };
  }
  if (typeof o === 'boolean') return { dryRun: o };
  return o ?? {};
}

function evalMessageFilter(filter: MessageFilter | undefined, msgid?: number, swipeid?: number, getter = false): [number?, number?] {
  const msgs: any[] = chat();
  let id = -1;
  if (filter?.id !== undefined) id = filter.id > -1 ? filter.id : msgs.length + filter.id;
  else if (filter?.role !== undefined) {
    id = _.findLastIndex(msgs, (m: any) => (m.is_system === (filter.role === 'system') || m.is_user === (filter.role === 'user') || (!m.is_system && !m.is_user && filter.role === 'assistant') || filter.role === 'any') && (!getter || m.variables?.[m.swipe_id ?? 0] != null));
  } else if (msgid === undefined) id = _.findLastIndex(msgs, (m: any) => !getter || m.variables?.[m.swipe_id ?? 0] != null);
  else {
    if (msgid > msgs.length) msgid = msgs.length - 1;
    else if (msgid < 0) msgid = msgs.length + msgid;
    id = msgid;
    if (getter) id = _.findLastIndex(msgs.slice(0, msgid + 1), (m: any) => m.variables?.[m.swipe_id ?? 0] != null);
  }
  if (id < 0 || id >= msgs.length) return [undefined, undefined];
  let sw = filter?.swipe_id !== undefined ? filter.swipe_id : swipeid !== undefined ? swipeid : msgs[id]?.swipe_id || 0;
  if (sw < 0) sw = (msgs[id]?.swipes?.length || 0) + sw;
  return [id, sw];
}

function vget(obj: any, key: string | number | null, defaults?: any): any {
  if (key == null) return obj;
  return _.get(obj, key, defaults);
}

function vset(obj: any, key: string | number | null, value: any): any {
  const res = STATE.schema ? _.cloneDeep(obj) : obj;
  if (key == null) Object.assign(res, value);
  else _.set(res, key, value);
  if (STATE.schema) {
    const v = STATE.schema.safeParse(res);
    if (!v.success) throw new Error(`failed to validate schema: ${JSON.stringify(zod.treeifyError(v.error))}`);
    Object.assign(obj, v.data);
  }
  return res;
}

function vunset(obj: any, key: string | number | null): any {
  const res = STATE.schema ? _.cloneDeep(obj) : obj;
  if (key == null) Object.keys(obj).forEach(k => delete res[k]);
  _.unset(res, key as any);
  if (STATE.schema) {
    const v = STATE.schema.safeParse(res);
    if (!v.success) throw new Error(`failed to validate schema: ${JSON.stringify(zod.treeifyError(v.error))}`);
    Object.assign(obj, v.data);
  }
  return res;
}

const vhas = (obj: any, key: string | number | null) => (key == null ? Object.keys(obj).length > 0 : _.has(obj, key));

function touchChat() {
  st.session?.touch();
}

export function setVariable(this: any, key: string | null, value: any, options: any = {}): any {
  const o = optionsConverter(options);
  if (o.noCache || this?.runID === undefined) precacheVariables(this?.message_id);
  const { index, scope, flags, results, withMsg, merge, dryRun } = o;
  if (!dryRun && STATE.isDryRun) return undefined;
  const msgs: any[] = chat();
  let oldValue: any;
  let newValue = value;
  const mergeValue = (old: any) => {
    if ((old === undefined || Array.isArray(old)) && Array.isArray(value)) return _.concat(old ?? [], value);
    return _.mergeWith(_.cloneDeep(old ?? {}), value, (_d: unknown, s: unknown) => (Array.isArray(s) ? s : undefined));
  };
  if (index != null) {
    let data = JSON.parse(vget(STATE.cacheVars, key, '{}'));
    const idx = Number.isNaN(Number(index)) ? index : Number(index);
    if (flags === 'nx' && vhas(data, idx as any)) return undefined;
    if (flags === 'xx' && !vhas(data, idx as any)) return undefined;
    if (flags === 'nxs' && getVariable.call(this, key, o) !== undefined) return undefined;
    if (flags === 'xxs' && getVariable.call(this, key, o) === undefined) return undefined;
    if (results === 'old' || merge) oldValue = vget(data, idx as any, undefined);
    if (merge) newValue = mergeValue(oldValue);
    newValue === undefined ? vunset(data, idx as any) : vset(data, idx as any, newValue);
    vset(STATE.cacheVars, key, JSON.stringify(data));
    switch (scope || 'message') {
      case 'global':
        data = JSON.parse(vget(globals(), key, '{}') || '{}');
        newValue === undefined ? vunset(data, idx as any) : vset(data, idx as any, newValue);
        vset(globals(), key, JSON.stringify(data));
        break;
      case 'local': {
        const md = chatMetadata();
        md.variables ??= {};
        data = JSON.parse(vget(md.variables, key, '{}') || '{}');
        newValue === undefined ? vunset(data, idx as any) : vset(data, idx as any, newValue);
        vset(md.variables, key, JSON.stringify(data));
        break;
      }
      case 'message': {
        if (withMsg) {
          const [mid, sid] = evalMessageFilter(withMsg, this?.message_id, this?.swipe_id);
          if (mid !== undefined && sid !== undefined) {
            const mv = ensureVariable(mid, sid) ?? {};
            data = JSON.parse(vget(mv, key, '{}') || '{}');
            newValue === undefined ? vunset(data, idx as any) : vset(data, idx as any, newValue);
            vset(msgs[mid].variables[sid], key, JSON.stringify(data));
            if (mid === STATE.messageId && sid === STATE.swipeId) vset(STATE.cacheVars, key, JSON.stringify(data));
          }
        } else {
          data = JSON.parse(vget(STATE.cacheVars, key, '{}') || '{}');
          newValue === undefined ? vunset(data, idx as any) : vset(data, idx as any, newValue);
          vset(ensureVariable(STATE.messageId, STATE.swipeId) ?? {}, key, JSON.stringify(data));
          vset(STATE.cacheVars, key, JSON.stringify(data));
        }
        break;
      }
      case 'initial':
        data = JSON.parse(vget(STATE.initialVariables, key, '{}') || '{}');
        newValue === undefined ? vunset(data, idx as any) : vset(data, idx as any, newValue);
        vset(STATE.initialVariables, key, JSON.stringify(data));
        break;
    }
    STATE.cacheVars._modify_id = (STATE.cacheVars._modify_id ?? 0) + 1;
  } else {
    if (flags === 'nx' && vhas(STATE.cacheVars, key)) return undefined;
    if (flags === 'xx' && !vhas(STATE.cacheVars, key)) return undefined;
    if (flags === 'nxs' && getVariable.call(this, key, o) !== undefined) return undefined;
    if (flags === 'xxs' && getVariable.call(this, key, o) === undefined) return undefined;
    if (results === 'old' || merge) oldValue = vget(STATE.cacheVars, key, undefined);
    if (merge) newValue = mergeValue(oldValue);
    newValue === undefined ? vunset(STATE.cacheVars, key) : vset(STATE.cacheVars, key, newValue);
    switch (scope || 'message') {
      case 'global':
        newValue === undefined ? vunset(globals(), key) : vset(globals(), key, newValue);
        break;
      case 'local': {
        const md = chatMetadata();
        md.variables ??= {};
        newValue === undefined ? vunset(md.variables, key) : vset(md.variables, key, newValue);
        break;
      }
      case 'message':
        if (withMsg) {
          const [mid, sid] = evalMessageFilter(withMsg, this?.message_id, this?.swipe_id);
          if (mid !== undefined && sid !== undefined) {
            ensureVariable(mid, sid);
            if (newValue === undefined) {
              vunset(msgs[mid].variables[sid], key);
              if (mid === STATE.messageId && sid === STATE.swipeId) vunset(STATE.cacheVars, key);
            } else {
              vset(msgs[mid].variables[sid], key, newValue);
              if (mid === STATE.messageId && sid === STATE.swipeId) vset(STATE.cacheVars, key, newValue);
            }
          }
        } else {
          const target = ensureVariable(STATE.messageId, STATE.swipeId) ?? {};
          if (newValue === undefined) {
            vunset(STATE.cacheVars, key);
            vunset(target, key);
          } else {
            vset(STATE.cacheVars, key, newValue);
            vset(target, key, newValue);
          }
        }
        break;
      case 'initial':
        newValue === undefined ? vunset(STATE.initialVariables, key) : vset(STATE.initialVariables, key, newValue);
        break;
    }
    STATE.cacheVars._modify_id = (STATE.cacheVars._modify_id ?? 0) + 1;
  }
  touchChat();
  if (results === 'old') return oldValue;
  if (results === 'fullcache') return STATE.cacheVars;
  return newValue;
}

export function getVariable(this: any, key: string | null, options: any = {}): any {
  const o = optionsConverter(options);
  if (o.noCache || this?.runID === undefined) precacheVariables(this?.message_id);
  const { index, scope, defaults, withMsg } = o;
  const msgs: any[] = chat();
  const byIndex = (src: any) => {
    const data = JSON.parse(vget(src, key, '{}') || '{}');
    const idx = Number(index);
    return vget(data, Number.isNaN(idx) ? (index as any) : idx, defaults);
  };
  let result: any;
  switch (scope || 'cache') {
    case 'global':
      if (index != null) return byIndex(globals());
      result = vget(globals(), key, defaults);
      return o.clone ? _.cloneDeep(result) : result;
    case 'local': {
      const md = chatMetadata();
      if (!md.variables) return defaults;
      if (index != null) return byIndex(md.variables);
      result = vget(md.variables, key, defaults);
      return o.clone ? _.cloneDeep(result) : result;
    }
    case 'message':
      if (withMsg) {
        const [mid, sid] = evalMessageFilter(withMsg, this?.message_id, this?.swipe_id, true);
        if (mid !== undefined && sid !== undefined) {
          if (!msgs[mid]?.variables?.[sid]) return defaults;
          if (index != null) return byIndex(msgs[mid].variables[sid]);
          result = vget(msgs[mid].variables[sid], key, defaults);
          return o.clone ? _.cloneDeep(result) : result;
        }
        return defaults;
      }
      if (index != null) return byIndex(STATE.cacheVars);
      result = vget(STATE.cacheVars, key, defaults);
      return o.clone ? _.cloneDeep(result) : result;
    case 'initial':
      if (index != null) return byIndex(STATE.initialVariables);
      result = vget(STATE.initialVariables, key, defaults);
      return o.clone ? _.cloneDeep(result) : result;
  }
  if (index != null) return byIndex(STATE.cacheVars);
  return vget(STATE.cacheVars, key, defaults);
}

export function removeVariable(this: any, key: string | null, index: any = undefined, options: any = {}): any {
  if (index == null) return setVariable.call(this, key, undefined, options);
  const variable = getVariable.call(this, key, options);
  if (Array.isArray(variable)) {
    const i = variable.indexOf(index);
    if (i !== -1) {
      variable.splice(i, 1);
      return setVariable.call(this, key, variable, options);
    }
  } else if (_.isObject(variable)) {
    delete (variable as any)[String(index)];
    return setVariable.call(this, key, variable, options);
  } else if (typeof variable === 'string' && typeof index === 'string') {
    const i = variable.indexOf(index);
    if (i !== -1) return setVariable.call(this, key, variable.slice(0, i) + variable.slice(i + index.length), options);
  }
  return undefined;
}

export function insertVariable(this: any, key: string | null, value: any, index: any = undefined, options: any = {}): any {
  const o = optionsConverter(options);
  const variable = getVariable.call(this, key, o);
  if (Array.isArray(variable)) {
    if (index == null) variable.push(value);
    else variable.splice(Number(index) < 0 ? variable.length + Number(index) : Number(index), 0, value);
    return setVariable.call(this, key, variable, o);
  }
  if (_.isObject(variable) && index != null) {
    const exists = Object.prototype.hasOwnProperty.call(variable, String(index));
    if (o.flags?.includes('nx') && exists) return undefined;
    if (o.flags?.includes('xx') && !exists) return undefined;
    (variable as any)[String(index)] = value;
    return setVariable.call(this, key, variable, o);
  }
  if (typeof variable === 'string') {
    let next = variable;
    if (index == null) next += String(value);
    else if (typeof index === 'string') {
      const i = variable.indexOf(index);
      if (i !== -1) next = variable.slice(0, i) + String(value) + variable.slice(i + String(value).length);
    } else {
      const i = Number(index) < 0 ? variable.length + Number(index) : Number(index);
      next = variable.slice(0, i) + String(value) + variable.slice(i);
    }
    return setVariable.call(this, key, next, o);
  }
  return undefined;
}

export function increaseVariable(this: any, key: string, value = 1, options: any = {}): any {
  const o = optionsConverter(options);
  if (o.noCache || this?.runID === undefined) precacheVariables(this?.message_id);
  const { index, inscope, outscope, flags, defaults, results, withMsg, dryRun, min, max } = o;
  if (
    (flags === 'nx' && !vhas(STATE.cacheVars, key)) ||
    (flags === 'xx' && vhas(STATE.cacheVars, key)) ||
    (flags === 'nxs' && getVariable.call(this, key, { index, withMsg, scope: inscope }) === undefined) ||
    (flags === 'xxs' && getVariable.call(this, key, { index, withMsg, scope: inscope }) !== undefined) ||
    flags === 'n' ||
    flags === undefined
  ) {
    let val = getVariable.call(this, key, { index, withMsg, scope: inscope, defaults: defaults || 0 }) + value;
    if (min != null) val = Math.max(val, min);
    if (max != null) val = Math.min(val, max);
    return setVariable.call(this, key, val, { index, results, withMsg, dryRun, scope: outscope, flags: 'n' });
  }
  return undefined;
}

export function decreaseVariable(this: any, key: string, value = 1, options: any = {}): any {
  return increaseVariable.call(this, key, -value, optionsConverter(options));
}

export async function checkAndSave(force = false): Promise<void> {
  if (force || settings().autosave_enabled !== false) await st.session?.flush();
}

export function setVariableSchema(schema: any): void {
  if (!(schema instanceof zod.ZodType)) {
    if (_.isPlainObject(schema)) schema = zod.looseObject(schema);
    else throw new Error('Schema root must be an object');
  }
  STATE.schema = STATE.schema ? (STATE.schema as any).and?.(schema) ?? schema : schema;
}

export function dumpYamlWithSchema(this: any, key: string | null = null, schema = ''): string {
  if (!schema) return YAML.stringify(getVariable.call(this, key));
  const tree = YAML.parseDocument(schema);
  const vars = getVariable.call(this, key);
  const deepSet = (path: string[], update: any) => {
    if (update == null) return;
    if (_.isPlainObject(update)) for (const [k, v] of Object.entries(update)) deepSet([...path, k], v);
    else tree.setIn(path, update);
  };
  deepSet([], vars);
  return tree.toString();
}

// ---- JSON patch ---------------------------------------------------------------------------------

function pointerToPath(pointer: string): string[] {
  if (pointer === '') return [];
  if (pointer.charAt(0) !== '/') throw new Error('Invalid JSON Pointer: must start with "/".');
  return pointer.substring(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function jsonPatch(doc: object, patches: any[]): object {
  const newDoc = _.cloneDeep(doc);
  const toast = (window as any).toastr;
  for (const patch of patches) {
    const { op, path, value } = patch;
    const from = patch.from ? pointerToPath(patch.from) : undefined;
    const p = pointerToPath(path);
    switch (op) {
      case 'set':
      case 'assign':
      case 'add':
      case 'replace': {
        if (p[p.length - 1] === '-') {
          const parent = _.get(newDoc, p.slice(0, -1));
          if (Array.isArray(parent)) parent.push(value);
          else toast?.error(`Cannot push to a non-array value at path: ${p.slice(0, -1).join('.')}`, 'JSON Patch');
        } else _.set(newDoc, p, value);
        break;
      }
      case 'remove':
        _.unset(newDoc, p);
        break;
      case 'move': {
        const v = _.get(newDoc, from!);
        if (v === undefined) break;
        _.unset(newDoc, from!);
        _.set(newDoc, p, v);
        break;
      }
      case 'copy': {
        const v = _.get(newDoc, from!);
        if (v !== undefined) _.set(newDoc, p, v);
        break;
      }
      case 'test':
        if (!_.isEqual(_.get(newDoc, p), value)) return doc;
        break;
    }
  }
  return newDoc;
}

export function parseJSON(json: string): any {
  try {
    return JSON.parse(json);
  } catch {
    // light repair: trailing commas, single quotes
    return JSON.parse(json.replace(/,\s*([}\]])/g, '$1').replace(/'/g, '"'));
  }
}

function patchVariables(this: any, key: string | null, change: any[] | string, options: any = {}) {
  const doc = getVariable.call(this, key, options);
  return setVariable.call(this, key, jsonPatch(doc, typeof change === 'string' ? parseJSON(change) : change), options);
}

// ---- world info --------------------------------------------------------------------------------

const KNOWN_DECORATORS = new Set(['@@activate', '@@dont_activate', '@@message_formatting', '@@generate_before', '@@generate_after', '@@render_before', '@@render_after', '@@dont_preload', '@@initial_variables', '@@always_enabled', '@@only_preload', '@@preload', '@@iframe', '@@preprocessing', '@@if', '@@private']);

export type PTEntry = WorldEntry & { world: string; decorators: string[] };

export function parseDecorators(content: string): [string[], string] {
  if (!content.startsWith('@@')) return [[], content];
  const decorators: string[] = [];
  let lineStart = 0;
  let fallbacked = false;
  while (lineStart < content.length) {
    if (!content.startsWith('@@', lineStart)) break;
    let lineEnd = content.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = content.length;
    let line = content.substring(lineStart, lineEnd);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    const escaped = line.startsWith('@@@');
    if (escaped && !fallbacked) break;
    const candidate = escaped ? line.substring(1) : line;
    const sp = candidate.indexOf(' ');
    const base = sp !== -1 ? candidate.substring(0, sp) : candidate;
    if (KNOWN_DECORATORS.has(base)) {
      decorators.push(candidate);
      fallbacked = false;
    } else fallbacked = true;
    if (lineEnd === content.length) {
      lineStart = content.length;
      break;
    }
    lineStart = lineEnd + 1;
  }
  return [decorators, content.slice(lineStart)];
}

export class Decorators {
  decorators: string[] = [];
  arguments: string[] = [];
  cleanContent = '';
  decoratorContent = '';
  constructor(public entry: any, override = false) {
    if (entry.decorators?.length) {
      this.decorators = [...entry.decorators];
      this.cleanContent = entry.content;
    } else {
      const [d, c] = parseDecorators(entry.content ?? '');
      this.decorators = d;
      this.cleanContent = c;
      if (override) {
        entry.decorators = d;
        entry.content = c;
      }
    }
    this.decoratorContent = this.decorators.join('\n');
    this.decorators.forEach((d, i) => {
      const sp = d.indexOf(' ');
      if (sp !== -1) {
        this.arguments[i] = d.substring(sp + 1);
        this.decorators[i] = d.substring(0, sp);
      }
    });
  }
  has(d?: string | null) {
    return !!d && this.decorators.includes(d);
  }
  get isSpecialEntry() {
    const c = String(this.entry.comment ?? '');
    if (this.has('@@initial_variables') || c.includes('[InitialVariables]') || c.includes('@INJECT')) return true;
    if (this.has('@@only_preload')) return true;
    return c.includes('[GENERATE:') || c.includes('[RENDER:') || this.has('@@generate_after') || this.has('@@generate_before') || this.has('@@render_after') || this.has('@@render_before');
  }
  get isPreloadEntry() {
    if (this.has('@@dont_preload')) return false;
    if (this.has('@@only_preload') || this.has('@@preload')) return true;
    if (settings().preload_only) return false;
    return !this.isSpecialEntry;
  }
  get isEnabled() {
    if (this.has('@@always_enabled')) return true;
    if (settings().invert_enabled && this.isSpecialEntry) return !!this.entry.disable;
    return !this.entry.disable;
  }
  get isPreprocessingEntry() {
    return String(this.entry.comment ?? '').includes('[Preprocessing]') || this.has('@@preprocessing');
  }
  async isConditionFiltedEntry(env: Record<string, unknown>, options: any = {}): Promise<boolean> {
    const i = this.decorators.indexOf('@@if');
    if (i < 0) return false;
    return (await evalTemplateHandler(`<%- !!(${this.arguments[i]}) %>`, env, `lore book condition ${this.entry.world}/${this.entry.comment}/${this.entry.uid}`, options)) === 'false';
  }
  get isPrivateEntry() {
    return this.decorators.includes('@@private');
  }
  get isForceActivation() {
    return !this.decorators.includes('@@dont_activate') && this.decorators.includes('@@activate');
  }
  get isForceDeactivation() {
    return this.decorators.includes('@@dont_deactivate');
  }
}

export function getEnabledLoreBooks(chara = true, global = true, persona = true, charaExtra = true, chatBook = true, onlyExisting = true): string[] {
  const s = st.settings;
  const selected = s?.globalLorebooks ?? [];
  const out: string[] = [];
  const charWorld = st.character?.data.extensions?.world as string | undefined;
  if (chara && charWorld && !selected.includes(charWorld)) out.push(charWorld);
  if (global) out.push(...selected.filter(Boolean));
  const chatWorld = chatMetadata().world_info as string | undefined;
  if (persona) {
    const pw = st.session?.config.persona?.lorebook || powerUser().persona_description_lorebook;
    if (pw && pw !== chatWorld && !selected.includes(pw)) out.push(pw);
  }
  if (charaExtra && st.character) {
    const file = st.character.avatar.replace(/\.[^.]+$/, '');
    const extra = s?.charLore?.find(e => e.name === file);
    for (const b of extra?.extraBooks ?? []) if (b && b !== charWorld && !selected.includes(b)) out.push(b);
  }
  if (chatBook && chatWorld && !selected.includes(chatWorld)) out.push(chatWorld);
  // the card's embedded book counts when it has no file of its own
  const known = new Set([...worldNames, ...(st.session?.books.map(b => b.name) ?? [])]);
  return onlyExisting ? out.filter(e => e && known.has(e)) : out;
}

const DEPTH_MAPPING: Record<number, number> = { 0: 4, 1: 3, 5: 2, 6: 1, 2: 1, 3: -1 };

function sorter(entries: PTEntry[]) {
  const top = Math.max(0, ...entries.map(x => (x.position === 4 ? x.depth : 0)));
  const calc = (e: PTEntry) => {
    const offset = DEPTH_MAPPING[e.position];
    if (offset == null) return e.depth ?? 4;
    if (e.position === 2 || e.position === 3) {
      const np = chatMetadata().note_position;
      if (np === 0 || np === 2) return offset + top + DEPTH_MAPPING[0] + 2;
      if (np === 1) return (chatMetadata().note_depth ?? 4) + (e.depth ?? 4);
    }
    return offset + top;
  };
  return (a: PTEntry, b: PTEntry) => calc(b) - calc(a) || a.order - b.order || b.uid - a.uid;
}

export async function getWorldInfoEntries(name?: string): Promise<PTEntry[]> {
  const lore = name || (st.character?.data.extensions?.world as string) || powerUser().persona_description_lorebook || (chatMetadata().world_info as string) || '';
  let raw: WorldEntry[] | null = null;
  const file = worldNames.includes(lore) ? await loadWorldInfo(lore) : null;
  if (file) raw = Object.values(file.entries);
  else raw = st.session?.books.find(b => b.name === lore)?.entries ?? null;
  if (!raw) return [];
  const entries = raw.map(e => {
    const [decorators, content] = parseDecorators(e.content ?? '');
    return { ...e, uid: Number(e.uid), decorators, content, world: lore } as PTEntry;
  });
  return entries.sort(sorter(entries));
}

export async function getEnabledWorldInfoEntries(...args: boolean[]): Promise<PTEntry[]> {
  let out: PTEntry[] = [];
  for (const book of getEnabledLoreBooks(...args)) out = out.concat(await getWorldInfoEntries(book));
  return out.sort(sorter(out));
}

export async function getWorldInfoEntry(name: any, title?: any): Promise<PTEntry | null> {
  let entries: PTEntry[];
  if (title != null) entries = await getWorldInfoEntries(name);
  else {
    entries = await getWorldInfoEntries();
    title = name;
    name = '';
  }
  for (const d of entries) if (d.comment === title || d.uid === title || (typeof title !== 'number' && String(d.comment ?? '').match(title))) return d;
  if ((name === '' || name == null) && typeof title !== 'number') {
    for (const book of getEnabledLoreBooks()) {
      if (book === entries?.[0]?.world) continue;
      for (const d of await getWorldInfoEntries(book)) if (d.comment === title || String(d.comment ?? '').match(title)) return d;
    }
  }
  return null;
}

function matchKeys(haystack: string, needle: string, entry: PTEntry): boolean {
  const m = needle.match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
  if (m) {
    try {
      return new RegExp(m[1], m[2]).test(haystack);
    } catch {
      return false;
    }
  }
  const cs = entry.caseSensitive ?? st.settings?.worldInfo.caseSensitive ?? false;
  const h = cs ? haystack : haystack.toLowerCase();
  const n = cs ? needle : needle.toLowerCase();
  const whole = entry.matchWholeWords ?? st.settings?.worldInfo.matchWholeWords ?? false;
  if (whole) {
    if (n.split(/\s+/).length > 1) return h.includes(n);
    return new RegExp(`(?:^|\\W)(${_.escapeRegExp(n)})(?:$|\\W)`).test(h);
  }
  return h.includes(n);
}

export function selectActivatedEntries(entries: PTEntry[], keywords: string | string[], condition: { constant?: boolean; disabled?: boolean; vectorized?: boolean } = {}): PTEntry[] {
  const activated = new Set<PTEntry>();
  const trigger = _.castArray(keywords).join('\n\n');
  const sub = (t: string) => st.session?.substitute(t) ?? t;
  for (const d of entries) {
    if (condition.constant != null && d.constant !== condition.constant) continue;
    if (condition.disabled != null && d.disable !== condition.disabled) continue;
    if (condition.vectorized != null && !!d.vectorized !== condition.vectorized) continue;
    if (d.useProbability && d.probability < _.random(1, 100)) continue;
    if (d.constant || d.decorators.includes('@@activate')) {
      activated.add(d);
      continue;
    }
    if (d.decorators.includes('@@dont_activate') || d.decorators.includes('@@only_preload')) continue;
    const matched = d.key.map(sub).find(k => matchKeys(trigger, k, d));
    if (!matched) continue;
    if (!(d.selective && d.keysecondary?.length)) {
      activated.add(d);
      continue;
    }
    const logic = d.selectiveLogic ?? 0;
    let any = false;
    let all = true;
    for (const k of d.keysecondary) {
      const s = sub(k);
      const hit = !!s && matchKeys(trigger, s.trim(), d);
      if (hit) any = true;
      else all = false;
      if (logic === 0 && hit) {
        activated.add(d);
        break;
      }
      if (logic === 1 && !hit) {
        activated.add(d);
        break;
      }
    }
    if (logic === 2 && !any) activated.add(d);
    if (logic === 3 && all) activated.add(d);
  }
  if (!activated.size) return [];
  const grouped = _.groupBy([...activated], d => d.group);
  const ungrouped = grouped[''] ?? [];
  if (ungrouped.length && _.size(grouped) <= 1) return ungrouped.sort(sorter(ungrouped));
  const matched: PTEntry[] = [];
  for (const [group, list] of Object.entries(grouped)) {
    if (group === '') continue;
    if (list.length === 1) {
      matched.push(list[0]);
      continue;
    }
    const weights = list.map(d => d.groupWeight ?? 100);
    let roll = _.random(1, _.sum(weights));
    const winner = weights.findIndex(w => (roll -= w) <= 0);
    if (winner >= 0) matched.push(list[winner]);
  }
  const all = ungrouped.concat(matched);
  return all.sort(sorter(all));
}

const activatedWorldEntries = new Map<string, PTEntry>();

export async function activateWorldInfo(world: any, uid?: any, force?: boolean): Promise<PTEntry | null> {
  const entry = await getWorldInfoEntry(world, typeof uid === 'boolean' ? undefined : uid);
  if (entry) {
    force = typeof uid === 'boolean' ? uid : force;
    activatedWorldEntries.set(`${world}.${uid}`, {
      ...entry,
      disable: false,
      constant: force ? true : entry.constant,
      cooldown: force ? 0 : entry.cooldown,
      delay: force ? 0 : entry.delay,
      vectorized: force ? false : entry.vectorized,
      triggers: force ? [] : entry.triggers,
      content: force ? entry.content.replace('@@dont_activate', '') : entry.content,
      ignoreBudget: force || entry.ignoreBudget,
      group: force ? '' : entry.group,
    } as PTEntry);
  }
  return entry;
}

export async function activateWorldInfoByKeywords(keywords: string | string[], condition: any = {}) {
  const activated = selectActivatedEntries(await getEnabledWorldInfoEntries(), keywords, condition);
  for (const x of activated) await activateWorldInfo(x.world, x.uid, condition.force);
  return activated;
}

export async function getWorldInfoActivatedEntries(name: string, keywords: string | string[], condition: any = {}) {
  return selectActivatedEntries(await getWorldInfoEntries(name), keywords, condition);
}

// ---- regex (temporary) ---------------------------------------------------------------------------

interface RegexEntry {
  search: RegExp | string;
  replace: string | ((...a: any[]) => string);
  user: boolean;
  assistant: boolean;
  system: boolean;
  worldinfo: boolean;
  reasoning?: boolean;
  order: number;
  sticky: number;
  minDepth?: number;
  maxDepth?: number;
  before?: boolean;
  after?: boolean;
  html?: boolean;
}

const REGEX = { generate: new Map<string, RegexEntry>(), message: new Map<string, RegexEntry>() };

function hashString(content: string, seed = 0x1337): string {
  let h = 5381 ^ seed;
  let i = content.length;
  while (i) h = (h << 5) + h + content.charCodeAt(--i);
  return (h | 0).toString(16);
}

export function activateRegex(pattern: string | RegExp, replace: any, opts: any = {}): void {
  const uuid = opts.uuid || hashString(`${pattern}@${replace}`, 0x0baddead);
  if (opts.basic || (opts.basic == null && opts.message == null && opts.generate == null)) {
    if (typeof replace !== 'string') throw new Error('Basic mode regexes must have a string replace value.');
    const list = st.session?.config.regex.global;
    if (list) {
      const exist = list.find(x => x.id === uuid);
      const placement = _.compact([(opts.user ?? true) ? 1 : 0, (opts.assistant ?? true) ? 2 : 0, (opts.worldinfo ?? !!exist) ? 5 : 0, (opts.reasoning ?? true) ? 6 : 0]);
      if (exist) {
        exist.findRegex = pattern instanceof RegExp ? `/${pattern.source}/${pattern.flags}` : pattern;
        exist.replaceString = replace;
        exist.placement = placement;
      } else {
        list.push({ id: uuid, scriptName: `​${uuid}`, findRegex: pattern instanceof RegExp ? `/${pattern.source}/${pattern.flags}` : pattern, replaceString: replace, trimStrings: [], placement, disabled: false, markdownOnly: false, promptOnly: true, runOnEdit: false, substituteRegex: 0, minDepth: opts.minDepth ?? null, maxDepth: opts.maxDepth ?? null });
      }
    }
  }
  if (opts.generate) REGEX.generate.set(uuid, { search: pattern, replace, user: opts.user ?? true, assistant: opts.assistant ?? true, system: opts.system ?? true, worldinfo: opts.worldinfo ?? false, order: opts.order ?? 100, sticky: opts.sticky ?? 0 });
  if (opts.message) {
    REGEX.message.set(uuid, {
      search: pattern,
      replace,
      user: opts.user ?? true,
      assistant: opts.assistant ?? true,
      system: opts.system ?? true,
      reasoning: opts.reasoning ?? false,
      worldinfo: opts.worldinfo ?? false,
      order: opts.order ?? 100,
      minDepth: opts.minDepth ?? NaN,
      maxDepth: opts.maxDepth ?? NaN,
      before: opts.before ?? (opts.after ?? opts.html) == null,
      after: opts.after ?? false,
      html: opts.html ?? false,
      sticky: opts.sticky ?? 0,
    });
  }
}

export function deactivateRegex(selector: { uuid?: string; basic?: boolean; message?: boolean; generate?: boolean } = {}, count = 1): void {
  const list = st.session?.config.regex.global;
  if (selector.uuid) {
    if (list) _.remove(list, x => x.id === selector.uuid);
    for (const map of [REGEX.generate, REGEX.message]) {
      const r = map.get(selector.uuid);
      if (r) {
        r.sticky -= count;
        if (r.sticky <= 0) map.delete(selector.uuid);
      }
    }
    return;
  }
  if (selector.basic && list) _.remove(list, x => String(x.scriptName).startsWith('​'));
  for (const [flag, map] of [
    [selector.generate, REGEX.generate],
    [selector.message, REGEX.message],
  ] as const) {
    if (!flag) continue;
    for (const [uuid, r] of [...map.entries()]) {
      r.sticky -= count;
      if (r.sticky <= 0) map.delete(uuid);
    }
  }
}

export function applyRegex(env: Record<string, unknown>, content: string, options: any = {}): string {
  if (typeof content !== 'string') return content;
  if (options.uuid) {
    const m = REGEX.message.get(options.uuid);
    if (m) content = content.replace(m.search as any, m.replace as any);
    const g = REGEX.generate.get(options.uuid);
    if (g) content = content.replace(g.search as any, g.replace as any);
    return content;
  }
  if (options.message) {
    for (const r of [...REGEX.message.values()].sort((a, b) => a.order - b.order)) {
      if (options.assistant && r.assistant === false) continue;
      if (options.user && r.user === false) continue;
      if (options.system && r.system === false) continue;
      if (options.reasoning && !r.reasoning) continue;
      if (options.worldinfo && !r.worldinfo) continue;
      if (options.before && !r.before) continue;
      if (options.after && !r.after) continue;
      if (options.html && !r.html) continue;
      if (Number.isSafeInteger(options.depth)) {
        if ((r.minDepth ?? NaN) >= -1 && options.depth < (r.minDepth as number)) continue;
        if ((r.maxDepth ?? NaN) >= 0 && options.depth > (r.maxDepth as number)) continue;
      }
      content = content.replace(r.search as any, typeof r.replace === 'function' ? r.replace.bind(env) : (r.replace as any));
    }
  }
  if (options.generate) {
    for (const r of [...REGEX.generate.values()].sort((a, b) => a.order - b.order)) {
      if (options.role === 'user' && r.user === false) continue;
      if (options.role === 'assistant' && r.assistant === false) continue;
      if (options.role === 'system' && r.system === false) continue;
      if (options.worldinfo && !r.worldinfo) continue;
      content = content.replace(r.search as any, typeof r.replace === 'function' ? r.replace.bind(env) : (r.replace as any));
    }
  }
  return content;
}

// ---- prompt injection (injectPrompt / getPromptsInjected) -----------------------------------------

const promptInjected = new Map<string, Map<string, { order: number; prompt: string; sticky: number; uid: string }>>();
let forceOutlet = false;

export function injectPrompt(key: string, prompt: string, order = 100, sticky = 0, uid = ''): void {
  if (!promptInjected.has(key)) promptInjected.set(key, new Map());
  if (!uid) uid = hashString(`${key}#${prompt}`, 0xdeadbeef);
  promptInjected.get(key)!.set(uid, { prompt, order, sticky, uid });
}

export function getPromptsInjected(key: string, postprocess: Array<{ search: RegExp | string; replace: string }> = [], outlet = forceOutlet): string {
  if (outlet && !postprocess.length) return `{{outletPromptsInjected:${key}}}`;
  const inner = promptInjected.get(key);
  if (!inner) return '';
  let combined = [...inner.values()]
    .sort((a, b) => a.order - b.order)
    .map(p => p.prompt)
    .join('\n');
  for (const pp of postprocess) combined = combined.replace(pp.search, pp.replace);
  return combined;
}

export function hasPromptsInjected(key: string): boolean {
  return promptInjected.has(key);
}

function applyOutletPromptsInjected(content: string, recursion = (st.settings?.worldInfo.maxRecursionSteps ?? 0) + 1): string {
  let result = content;
  for (let i = 0; i < recursion; i++) {
    if (!result.includes('{{outletPromptsInjected:')) break;
    result = result.replace(/\{\{outletPromptsInjected:(.+?)\}\}/g, (_m, key) => getPromptsInjected(key, [], false));
  }
  return result;
}

function deactivatePromptInjection(count = 1): void {
  for (const [key, inner] of [...promptInjected.entries()]) {
    for (const [uid, p] of [...inner.entries()]) {
      const next = p.sticky - count;
      if (next >= 0) p.sticky = next;
      else inner.delete(uid);
    }
    if (!inner.size) promptInjected.delete(key);
  }
}

// ---- characters / presets / quick replies / chat ----------------------------------------------------

export const DEFAULT_CHAR_DEFINE = `<% if (name) { %><<%- name %>>
<% if (system_prompt) { %>System: <%- system_prompt %>
<% } %>name: <%- name %>
<% if (personality) { %>personality: <%- personality %>
<% } %><% if (description) { %>description: <%- description %>
<% } %><% if (message_example) { %>example:
<%- message_example %>
<% } %><% if (depth_prompt) { %>System: <%- depth_prompt %>
<% } %></<%- name %>><% } %>`;

function getCharacterData(name?: any): any {
  const chars = st.characters;
  name = name ?? st.thisChid;
  if (name == null) return null;
  const c = chars[name] ?? chars.find(x => x.name === name || (typeof name !== 'number' && x.name.match(name)));
  if (!c) return null;
  if (c.avatar === st.character?.avatar && st.character) return { ...c, description: st.character.data.description, personality: st.character.data.personality, scenario: st.character.data.scenario, first_mes: st.character.data.first_mes, mes_example: st.character.data.mes_example, data: st.character.data };
  return c;
}

function getCharacterDefine(name?: any) {
  const c = getCharacterData(name);
  if (!c) return null;
  let example = String(c.mes_example ?? c.data?.mes_example ?? '').trim();
  if (example.startsWith('<START>')) example = example.slice(7).trim();
  example = example.replace('<START>', '```\n```');
  if (example && example.includes('```')) example += '\n```';
  return {
    name: c.name,
    description: c.description ?? c.data?.description ?? '',
    personality: c.personality ?? c.data?.personality ?? '',
    scenario: c.scenario ?? c.data?.scenario ?? '',
    first_message: c.first_mes ?? c.data?.first_mes ?? '',
    message_example: example,
    creator_notes: c.data?.creator_notes,
    creatorcomment: c.creatorcomment,
    system_prompt: c.data?.system_prompt,
    post_history_instructions: c.data?.post_history_instructions,
    alternate_greetings: c.data?.alternate_greetings,
    depth_prompt: c.data?.depth_prompt,
    creator: c.data?.creator,
  };
}

function getPresetPromptsContent(name: string | RegExp): string | null {
  const p = st.preset?.prompts?.find(x => x.name === name || (x.name ?? '').match(name));
  return p?.content || null;
}

function processMessage(m: any): string {
  if (!m) return '';
  const s = st.session;
  if (!s) return m.mes ?? '';
  const placement = m.is_user ? RegexPlacement.USER_INPUT : RegexPlacement.AI_OUTPUT;
  return s.substitute(s.regexed(m.mes ?? '', placement, { characterOverride: m.name, isPrompt: true, depth: chatDepths(chat(), { completed: true }).depthOf(m.id) }));
}

const roleFilter = (role?: string) => (x: any) => !role || (role === 'user' && x.is_user) || (role === 'system' && x.is_system) || (role === 'assistant' && !x.is_user && !x.is_system);

export function getChatMessage(idx: number, role?: string): string {
  const list = chat()
    .map((m, id) => ({ ...m, id }))
    .filter(roleFilter(role));
  return processMessage(list[idx > -1 ? idx : list.length + idx]);
}

export function getChatMessages(startOrCount: number = chat().length, endOrRole?: number | string, role?: string): string[] {
  const all = chat().map((m, id) => ({ ...m, id }));
  if (endOrRole == null) {
    if (startOrCount > 0) return all.slice(0, startOrCount).map(processMessage);
    if (startOrCount < 0) return all.slice(startOrCount).map(processMessage);
  } else if (typeof endOrRole === 'string') {
    const f = all.filter(roleFilter(endOrRole));
    if (startOrCount > 0) return f.slice(0, startOrCount).map(processMessage);
    if (startOrCount < 0) return f.slice(startOrCount).map(processMessage);
  } else {
    const f = all.filter(roleFilter(role));
    if (startOrCount !== 0) return f.slice(startOrCount, endOrRole).map(processMessage);
  }
  return [];
}

export function matchChatMessages(pattern: any, options: { start?: number; end?: number; role?: string; and?: boolean } = {}): boolean {
  const messages = getChatMessages(options.start ?? -2, options.end as any, options.role);
  const pats = Array.isArray(pattern) ? pattern : [pattern];
  return messages.some(x => (options.and ? pats.every(y => x.match(y)) : pats.some(y => x.match(y))));
}

function getQuickReplyData(name: string | RegExp): any {
  const set = getQRSet(name);
  if (!set) return null;
  return { set, isVisible: activeLinks().find(l => l.set === set.name)?.isVisible ?? false };
}

function getQuickReply(name: string | RegExp, label: string | RegExp): string {
  const link = getQuickReplyData(name);
  const qr = link?.set?.qrList?.find((q: any) => q.label === label || String(q.label ?? '').match(label));
  return qr?.message || '';
}

// ---- evaluation ---------------------------------------------------------------------------------------

export const SharedDefines: Record<string, unknown> = {};

const escapeIdentity = (markup: string) => markup;

export function rethrow(err: any, str: string, flnm: string, lineno: number) {
  const lines = String(str).split('\n');
  const start = Math.max(lineno - 3, 0);
  const end = Math.min(lines.length, lineno + 3);
  const context = lines
    .slice(start, end)
    .map((line, i) => {
      const curr = i + start + 1;
      return (curr === lineno ? ' >> ' : '    ') + curr + '| ' + line;
    })
    .join('\n');
  err.path = flnm;
  err.message = (flnm || 'ejs') + ':' + lineno + '\n' + context + '\n\n' + err.message;
  throw err;
}

export function getSyntaxErrorInfo(code: string, count = 4): string {
  try {
    const lib = ejsLib;
    if (!lib) return '';
    lib.compile(code, { async: true, client: true, _with: true, localsName: 'locals', outputFunctionName: 'print' });
    return '';
  } catch (e) {
    const err = e as Error & { lineNumber?: number };
    const m = String(err.stack ?? '').match(/<anonymous>:(\d+):(\d+)/);
    const line = m ? Number(m[1]) - 1 : 0;
    const lines = code.split('\n');
    count = _.clamp(count, 0, lines.length);
    return `\n${lines.slice(Math.max(0, line - count), line + count + 1).join('\n')}\n\n${err.message}`;
  }
}

export async function evalTemplate(content: string, data: Record<string, unknown>, opts: any = {}): Promise<string> {
  if (typeof content !== 'string') return content;
  const open = opts?.options?.openDelimiter ?? '<';
  const delim = opts?.options?.delimiter ?? '%';
  if (!content.includes(`${open}${delim}`)) return content;
  try {
    const fn = await compileTemplate(content, opts, data);
    return await fn.call(data, data);
  } catch (err: any) {
    if (opts.logging ?? true) {
      if (err instanceof SyntaxError) err.message += getSyntaxErrorInfo(content);
      console.error(err);
      (window as any).toastr?.error(err.message, 'EJS Template Error', { onclick: () => void copyText(`Error: ${err.message}\n\nPrompt:\n${content}\n\nSourcecode:\n${err.src}`) });
    }
    throw err;
  }
}

export async function compileTemplate(content: string, opts: any = {}, thisData: Record<string, unknown> = {}): Promise<(this: unknown, data?: Record<string, unknown>) => Promise<string>> {
  const lib = await loadEjsLibrary();
  const options = { async: true, outputFunctionName: 'print', _with: true, localsName: 'locals', ...(opts.options ?? {}), client: true };
  const f = settings();
  if (f.with_context_disabled || options._with === false || options.strict) {
    options._with = false;
    options.destructuredLocals ??= Object.keys(thisData);
  }
  if (f.cache_enabled === 0 && options.cache !== true) compiledTemplates.clear();
  const cached = options.cache ?? (f.cache_enabled === 1 || (f.cache_enabled === 2 && opts.worldinfo === true));
  options.cache = false;
  const cacheOptions = { ..._.omit(options, ['context', 'includer']), compiler: f.compile_workers ? 'worker' : 'page' };
  let fn: any;
  try { fn = await compiledTemplates.getOrCompile(content, cacheOptions, cached, Number(f.cache_size), () => f.compile_workers ? workerCompiler.compile(content, options) : lib.compile(content, options)); }
  catch (error) { compiledTemplates.clear(); throw error; }
  const isolated = f.sandbox;
  return async function(this: unknown, data: Record<string, unknown> = {}) {
    const args = [data, opts.escaper ?? escapeIdentity, opts.includer ?? (() => ({ filename: '', template: '' })), rethrow];
    const shared = opts.sandbox ?? sandboxContexts.get(data);
    const owned = !shared && isolated ? new FunctionSandbox() : null;
    const sandbox = shared ?? owned;
    try { return sandbox ? await sandbox.run(fn, args, {}, thisData) : await fn.call(this, ...args); }
    finally { owned?.destroyIframe(); }
  };
}

/** Errors are reported and the content left untouched (evaluate.ts evalTemplateHandler). */
export async function evalTemplateHandler(content: string, env: Record<string, unknown>, where = '', opt: any = {}): Promise<string | null> {
  try {
    return await evalTemplate(content, env, { ...opt, logging: false, options: { strict: settings().with_context_disabled ?? false, debug: settings().debug_enabled ?? false, ...(opt.options || {}) } });
  } catch (err: any) {
    if (err instanceof SyntaxError) err.message += getSyntaxErrorInfo(content);
    // a prompt preview runs again and again: its errors are reported when the prompt is sent
    if (previewing) { console.debug(`[Prompt Template] preview: ${where}`, err.message); return null; }
    console.error(`[Prompt Template] ${where}`, err);
    (window as any).toastr?.error(err.message, 'EJS Error', { onclick: () => void copyText(`Error: ${err.message}\n\nPrompt:\n${content}\n\nSourcecode:\n${err.src}`) });
  }
  return null;
}

async function boundedReadWorldinfo(this: any, worldOrEntry: string, entryOrData: any = {}, data: Record<string, unknown> = {}): Promise<string> {
  let wi: PTEntry | null;
  if (_.isPlainObject(entryOrData)) {
    wi = await getWorldInfoEntry(this.world_info?.world || '', worldOrEntry);
    data = entryOrData;
  } else wi = await getWorldInfoEntry(worldOrEntry || this.world_info?.world || '', entryOrData);
  if (!wi) {
    console.warn(`[Prompt Template] worldinfo ${worldOrEntry} or entry ${entryOrData} not found`);
    return '';
  }
  const s = st.session!;
  return evalTemplate(s.substitute(s.regexed(wi.content, RegexPlacement.WORLD_INFO)), _.merge(this, data, { world_info: wi }), { when: `${wi.world}.${wi.comment}` });
}

async function boundedCharDef(this: any, name: any, template = DEFAULT_CHAR_DEFINE, data: Record<string, unknown> = {}): Promise<string> {
  const defs = getCharacterDefine(name);
  if (!defs) return '';
  const s = st.session!;
  return s.substitute(await evalTemplate(template, _.merge(this, data, defs, { chara_name: defs.name })), { char: defs.name });
}

async function boundedPresetPrompt(this: any, name: any, data: Record<string, unknown> = {}): Promise<string> {
  const prompt = getPresetPromptsContent(name);
  if (!prompt) return '';
  return st.session!.substitute(await evalTemplate(prompt, _.merge(this, data, { prompt_name: name })));
}

function boundedDefine(this: any, name: string, value: unknown, merge = false) {
  const old = _.get(SharedDefines, name, undefined);
  if (merge) {
    if ((old === undefined || Array.isArray(old)) && Array.isArray(value)) value = _.concat(old ?? [], value);
    else if ((old === undefined || _.isPlainObject(old)) && _.isPlainObject(value)) value = _.mergeWith(old ?? {}, value, (_d: unknown, s: unknown) => (Array.isArray(s) ? s : undefined));
  }
  _.set(SharedDefines, name, value);
  _.set(this, name, value);
  return old;
}

function boundCloneDefines(self: any, defines: any): any {
  const result: any = Array.isArray(defines) ? [] : {};
  for (const [k, v] of Object.entries(defines)) {
    if (typeof v === 'function') result[k] = v.bind(self);
    else if (Array.isArray(v) || _.isPlainObject(v)) result[k] = boundCloneDefines(self, v);
    else result[k] = v;
  }
  return result;
}

async function boundedQuickReply(this: any, name: string, label: string, data: Record<string, unknown> = {}) {
  const reply = getQuickReply(name, label);
  if (!reply) return '';
  return st.session!.substitute(await evalTemplate(reply, _.merge(this, data, { qr_name: name, qr_label: label })));
}

async function boundedEvalTemplate(this: any, content: string, data: Record<string, unknown> = {}, options: Record<string, unknown> = {}) {
  return st.session!.substitute(await evalTemplate(content, _.merge(this, data), { when: 'evalTemplate', options }));
}

const SHARE_CONTEXT = () => ({
  _,
  $: (window as any).jQuery,
  z: zod,
  toastr: (window as any).toastr,
  console,
  getCharaData: getCharacterData,
  getCharData: getCharacterData,
  getWorldInfoData: getWorldInfoEntries,
  getQuickReplyData,
  getWorldInfoActivatedData: getWorldInfoActivatedEntries,
  getEnabledWorldInfoEntries,
  selectActivatedEntries,
  activewi: activateWorldInfo,
  activateWorldInfo,
  getChatMessage,
  getChatMessages,
  activateRegex,
  injectPrompt,
  getPromptsInjected,
  activateWorldInfoByKeywords,
  getEnabledLoreBooks,
  hasPromptsInjected,
  matchChatMessages,
  jsonPatch,
  parseJSON,
  get model() {
    return st.session?.config.model ?? '';
  },
  setVariableSchema,
});

let runID = 0;

export async function prepareContext(msgId?: number, env: Record<string, unknown> = {}): Promise<Record<string, any>> {
  precacheVariables(msgId);
  const msgs = chat();
  const context: Record<string, any> = {
    ...SHARE_CONTEXT(),
    get variables() {
      return STATE.cacheVars;
    },
    execute: async (cmd: string) => (await executeSlashCommandsWithOptions(cmd)).pipe,
    get SillyTavern() {
      return (window as any).SillyTavern?.getContext();
    },
    faker: {},
    userName: name1(),
    assistantName: name2(),
    charName: name2(),
    get chatId() {
      return st.session?.file;
    },
    characterId: st.thisChid,
    get charAvatar() {
      return st.character ? `/thumbnail?type=avatar&file=${encodeURIComponent(st.character.avatar)}` : '';
    },
    userAvatar: `/User Avatars/${st.settings?.personaAvatar ?? ''}`,
    groups: st.groups,
    groupId: st.groupId,
    charLoreBook: st.character?.data.extensions?.world,
    userLoreBook: powerUser().persona_description_lorebook,
    chatLoreBook: chatMetadata().world_info,
    get lastUserMessageId() {
      return _.findLastIndex(msgs, (m: any) => m.is_user);
    },
    get lastUserMessage() {
      return _.findLast(msgs, (m: any) => m.is_user)?.mes ?? '';
    },
    get lastCharMessageId() {
      return _.findLastIndex(msgs, (m: any) => !m.is_user && !m.is_system);
    },
    get lastCharMessage() {
      return _.findLast(msgs, (m: any) => !m.is_user && !m.is_system)?.mes ?? '';
    },
    get lastMessageId() {
      return msgs.length - 1;
    },
    ...env,
  };
  _.merge(context, {
    getwi: boundedReadWorldinfo.bind(context),
    getWorldInfo: boundedReadWorldinfo.bind(context),
    getchr: boundedCharDef.bind(context),
    getchar: boundedCharDef.bind(context),
    getChara: boundedCharDef.bind(context),
    getprp: boundedPresetPrompt.bind(context),
    getpreset: boundedPresetPrompt.bind(context),
    getPresetPrompt: boundedPresetPrompt.bind(context),
    define: boundedDefine.bind(context),
    setvar: setVariable.bind(context),
    setLocalVar: (k: string, v: unknown, o: any = {}) => setVariable.call(context, k, v, { ...o, scope: 'local' }),
    setGlobalVar: (k: string, v: unknown, o: any = {}) => setVariable.call(context, k, v, { ...o, scope: 'global' }),
    setMessageVar: (k: string, v: unknown, o: any = {}) => setVariable.call(context, k, v, { ...o, scope: 'message' }),
    getvar: getVariable.bind(context),
    getLocalVar: (k: string, o: any = {}) => getVariable.call(context, k, { ...o, scope: 'local' }),
    getGlobalVar: (k: string, o: any = {}) => getVariable.call(context, k, { ...o, scope: 'global' }),
    getMessageVar: (k: string, o: any = {}) => getVariable.call(context, k, { ...o, scope: 'message' }),
    incvar: increaseVariable.bind(context),
    incLocalVar: (k: string, v = 1, o: any = {}) => increaseVariable.call(context, k, v, { ...o, outscope: 'local' }),
    incGlobalVar: (k: string, v = 1, o: any = {}) => increaseVariable.call(context, k, v, { ...o, outscope: 'global' }),
    incMessageVar: (k: string, v = 1, o: any = {}) => increaseVariable.call(context, k, v, { ...o, outscope: 'message' }),
    decvar: decreaseVariable.bind(context),
    decLocalVar: (k: string, v = 1, o: any = {}) => decreaseVariable.call(context, k, v, { ...o, outscope: 'local' }),
    decGlobalVar: (k: string, v = 1, o: any = {}) => decreaseVariable.call(context, k, v, { ...o, outscope: 'global' }),
    decMessageVar: (k: string, v = 1, o: any = {}) => decreaseVariable.call(context, k, v, { ...o, outscope: 'message' }),
    patchVariables: patchVariables.bind(context),
    applyVarYamlAnnotate: dumpYamlWithSchema.bind(context),
    getqr: boundedQuickReply.bind(context),
    getQuickReply: boundedQuickReply.bind(context),
    evalTemplate: boundedEvalTemplate.bind(context),
    findVariables: (key?: string, mesId: number = msgs.length) => findPreviousMessageVariables(mesId, key),
    delvar: removeVariable.bind(context),
    delLocalVar: (k: string, o: any = {}) => removeVariable.call(context, k, undefined, { ...o, scope: 'local' }),
    delGlobalVar: (k: string, o: any = {}) => removeVariable.call(context, k, undefined, { ...o, scope: 'global' }),
    delMessageVar: (k: string, o: any = {}) => removeVariable.call(context, k, undefined, { ...o, scope: 'message' }),
    insvar: insertVariable.bind(context),
    insertLocalVar: (k: string, v: unknown, i?: any, o: any = {}) => insertVariable.call(context, k, v, i, { ...o, scope: 'local' }),
    insertGlobalVar: (k: string, v: unknown, i?: any, o: any = {}) => insertVariable.call(context, k, v, i, { ...o, scope: 'global' }),
    insertMessageVar: (k: string, v: unknown, i?: any, o: any = {}) => insertVariable.call(context, k, v, i, { ...o, scope: 'message' }),
    ...boundCloneDefines(context, SharedDefines),
  });
  await eventSource.emit('prompt_template_prepare', context);
  return context;
}

// ---- WI entity evaluation (evaluate.ts) ---------------------------------------------------------------

export async function evaluateWIEntities(env: Record<string, unknown>, options: any = {}): Promise<string> {
  const all: PTEntry[] = options.entries ?? (await getEnabledWorldInfoEntries());
  const data = selectActivatedEntries(
    all.filter(x => {
      const h = new Decorators(x);
      return h.isEnabled && (h.has(options.decorator) || String(x.comment ?? '').startsWith(options.comment ?? String(x.comment ?? '') + ' '));
    }),
    options.content ?? '',
    { vectorized: false },
  );
  let prompts = '';
  for (const d of data) {
    const h = new Decorators(d);
    if (await h.isConditionFiltedEntry(env, options)) continue;
    let result = await evalTemplateHandler(
      applyRegex(env, st.session!.substitute(d.content), {
        generate: options.comment?.startsWith('[GENERATE') || options.decorator?.includes('@@generate') || false,
        message: options.comment?.startsWith('[RENDER') || options.decorator?.includes('@@render') || false,
        worldinfo: true,
        before: false,
        html: true,
      }),
      _.merge(env, { world_info: d, generateBuffer: options.buffer ?? '' }),
      `worldinfo ${d.world}.${d.comment}`,
      { ...options, worldinfo: true },
    );
    if (result != null) {
      if (options.msgId != null && result.trim() && d.decorators?.includes('@@message_formatting')) {
        const m = chat()[options.msgId];
        result = messageFormatting(result, m?.name ?? '', !!m?.is_system, !!m?.is_user, options.msgId);
      }
      prompts += result;
    }
  }
  return prompts;
}

async function evalTemplateWI(entry: PTEntry, env: Record<string, unknown>, options: any = {}): Promise<[string, string[], string[]]> {
  const content = new Decorators(entry).cleanContent;
  const s = st.session!;
  const wiOptions = { ...options, worldinfo: true };
  const result = (await evalTemplateHandler(applyRegex(env, s.substitute(s.regexed(content, RegexPlacement.WORLD_INFO)), { generate: true }), env, `lore book ${entry.world}/${entry.comment}/${entry.uid}`, wiOptions)) ?? content;
  const keys = await Promise.all(entry.key.map(async k => (await evalTemplateHandler(applyRegex(env, k, { generate: true }), env, 'key', wiOptions)) ?? k));
  const secondary = await Promise.all(entry.keysecondary.map(async k => (await evalTemplateHandler(applyRegex(env, k, { generate: true }), env, 'key', wiOptions)) ?? k));
  return [result, keys, secondary];
}

async function handleInitialVariables(env: Record<string, unknown>, entries?: PTEntry[]): Promise<void> {
  if (!entries?.length) entries = await getEnabledWorldInfoEntries();
  for (const k of Object.keys(STATE.initialVariables)) delete STATE.initialVariables[k];
  for (const x of entries.filter(e => {
    const d = new Decorators(e);
    return d.isEnabled && (d.has('@@initial_variables') || String(e.comment ?? '').startsWith('[InitialVariables]'));
  })) {
    const content = await evalTemplate(applyRegex(env, st.session!.substitute(new Decorators(x).cleanContent), { worldinfo: true }), env).catch(() => null);
    if (content == null) continue;
    let data: any = {};
    try {
      data = JSON.parse(content);
    } catch {
      try {
        data = YAML.parse(content);
      } catch {
        (window as any).toastr?.error(`Can't parse initial variables ${x.world}/${x.comment}/${x.uid}`, 'Prompt Template');
        continue;
      }
    }
    if (!_.isPlainObject(data)) continue;
    _.mergeWith(STATE.initialVariables, data, (_d: unknown, s: unknown) => (Array.isArray(s) ? s : undefined));
  }
}

// ---- prompt / display helpers (prompts.ts) ---------------------------------------------------------

function escapeForTemplateLiteral(str: string) {
  return str.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

function escapePreContent(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const pre of [...doc.querySelectorAll('pre')]) pre.outerHTML = `&lt;% __append(\`${escapeForTemplateLiteral(pre.outerHTML)}\`) %&gt;`;
  return doc.body.innerHTML;
}

function splitNested(input: string, match: (s: string, i: number) => { type: 'open' | 'close'; value: string; len: number } | null): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  let buf = '';
  let i = 0;
  while (i < input.length) {
    const m = match(input, i);
    if (!m) {
      buf += input[i++];
      continue;
    }
    if (m.type === 'open') {
      if (!stack.length && buf) {
        out.push(buf);
        buf = '';
      }
      buf += m.value;
      stack.push(m.value);
    } else {
      buf += m.value;
      stack.pop();
      if (!stack.length) {
        out.push(buf);
        buf = '';
      }
    }
    i += m.len;
  }
  if (buf) out.push(buf);
  return out;
}

function unescapeHtmlEntities(html: string): string {
  return splitNested(html, (s, i) => (s.startsWith('&lt;%', i) ? { type: 'open', value: '&lt;%', len: 5 } : s.startsWith('%&gt;', i) ? { type: 'close', value: '%&gt;', len: 5 } : null))
    .map(s => (!s.startsWith('&lt;%') || !s.endsWith('%&gt;') || s.startsWith('&lt;% __append(`') ? s : `&lt;%${_.unescape(s.slice(5, -5))}%&gt;`))
    .join('');
}

function wrapEscapeBlocks(content: string, blocks: string[], opts: any = {}): string {
  const od = opts.openDelimiter || '<';
  const cd = opts.closeDelimiter || '>';
  const d = opts.delimiter || '%';
  const openTags = blocks.map(t => `${od}${t}${cd}`);
  const closeTags = blocks.map(t => `${od}/${t}${cd}`);
  const stack: Array<{ start: number }> = [];
  const ranges: Array<{ start: number; end: number }> = [];
  let i = 0;
  outer: while (i < content.length) {
    for (const tag of openTags) {
      if (content.startsWith(tag, i)) {
        stack.push({ start: i });
        i += tag.length;
        continue outer;
      }
    }
    for (const tag of closeTags) {
      if (content.startsWith(tag, i)) {
        if (stack.length) {
          const f = stack.pop()!;
          if (!stack.length) ranges.push({ start: f.start, end: i + tag.length });
        }
        i += tag.length;
        continue outer;
      }
    }
    i++;
  }
  if (!ranges.length) return content;
  let result = '';
  let last = 0;
  for (const r of ranges) {
    result += content.slice(last, r.start) + `${od}${d} __append(\`${escapeForTemplateLiteral(content.slice(r.start, r.end))}\`) ${d}${cd}`;
    last = r.end;
  }
  return result + content.slice(last);
}

const escapeReasoningBlocks = (content: string, opts: any = {}) => wrapEscapeBlocks(content, [opts.disableMarkup || 'escape-ejs', 'thinking', 'think', 'reasoning'], opts.options);

function updateTokens(prompts: string, type: 'send' | 'receive') {
  setTimeout(() => {
    const count = Math.ceil(prompts.length / 2);
    const g = globals();
    if (type === 'send') {
      g.LAST_SEND_TOKENS = count;
      g.LAST_SEND_CHARS = prompts.length;
    } else {
      g.LAST_RECEIVE_TOKENS = count;
      g.LAST_RECEIVE_CHARS = prompts.length;
    }
  });
}

// ---- event handlers (handler.ts) ------------------------------------------------------------------

let isFakeRun = false;
let generateBefore = '';
let generateType = '';
const REGEX_FILTER_UUID = 'a8ff1bc7-15f2-4122-b43b-ded692560538';

async function handleGenerateBefore(type: string, _data: unknown, dryRun: boolean) {
  if (!settings().enabled || !settings().generate_enabled || dryRun) { generateBefore = ''; return; }
  generateType = type;
  STATE.isInPlace = ['swipe', 'append', 'continue', 'appendFinal'].includes(type);
  deactivateRegex({ message: true });
  if (settings().generate_loader_enabled) {
    const env = await prepareContext(-1 - Number(STATE.isInPlace), { runType: 'generate', runID: runID++, isDryRun: false, generateType });
    generateBefore = await withTemplateEnvironment(env, () => evaluateWIEntities(env, { decorator: '@@generate_before', comment: '[GENERATE:BEFORE]' })).catch(err => {
      console.error('[Prompt Template] Error in generateBefore:', err);
      return '';
    });
  } else generateBefore = '';
}

async function handleWorldInfoLoaded(data: Record<string, PTEntry[]>) {
  if (!settings().enabled) return;
  const env = await prepareContext(-1 - Number(STATE.isInPlace), { runType: 'generate', runID: runID++, isDryRun: false, generateType: (data as any).type ?? generateType });
  return withTemplateEnvironment(env, async () => {
  for (const type of ['characterLore', 'globalLore', 'personaLore', 'chatLore']) {
    const list = data[type] ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      const h = new Decorators(entry);
      let removed = false;
      if (h.isSpecialEntry) {
        list.splice(i, 1);
        removed = true;
      } else if (!entry.disable && (await h.isConditionFiltedEntry(env))) {
        list.splice(i, 1);
        removed = true;
      } else if (!entry.disable && h.isPreprocessingEntry) {
        const [content, key, keysecondary] = await evalTemplateWI(entry as PTEntry, env);
        list[i] = { ...entry, content, key, keysecondary };
      } else if (!entry.disable && h.isPrivateEntry) {
        list[i] = { ...entry, content: `${h.decoratorContent}\n<% await (async()=>{%>${h.cleanContent}<%})(); %>` };
      }
      if (!removed) {
        if (h.isForceActivation) await activateWorldInfo(entry.world, entry.uid, true);
        else if (h.isForceDeactivation) list[i] = { ...list[i], disable: true };
      }
    }
  }
  for (const entry of activatedWorldEntries.values()) {
    let position = 'chatLore';
    for (const type of ['characterLore', 'globalLore', 'personaLore', 'chatLore']) {
      const idx = (data[type] ?? []).findIndex(e => e.world === entry.world && e.uid == entry.uid);
      if (idx > -1) {
        data[type].splice(idx, 1);
        position = type;
      }
    }
    (data[position] ??= []).push(entry);
  }
  });
}

/**
 * The templates of the prompt, at CHAT_COMPLETION_SETTINGS_READY. With `preview` (previewPromptTemplates)
 * nothing is written and nothing a generation keeps is cleared, and @@generate_before is evaluated here.
 */
async function processGenerateAfter(messages: any[], type = generateType, preview = false): Promise<any[]> {
  if (!settings().enabled) return messages;
  if (!preview) {
    deactivateRegex({ basic: true });
    activatedWorldEntries.clear();
  }
  if (!settings().generate_enabled) return messages;
  STATE.isDryRun = preview;
  const entries = await getEnabledWorldInfoEntries();
  const env = await prepareContext(-1 - Number(STATE.isInPlace), { runType: 'generate', runID: runID++, isDryRun: preview, generateType: type, generateData: messages });
  return withTemplateEnvironment(env, async () => {
  const head = !preview ? generateBefore : settings().generate_loader_enabled
    ? await evaluateWIEntities(env, { decorator: '@@generate_before', comment: '[GENERATE:BEFORE]' }).catch(() => '')
    : '';
  let collected = head;
  forceOutlet = true;
  const loader = settings().generate_loader_enabled;
  try {
    for (const [idx, message] of messages.entries()) {
      // tool results are data (a file read by a card-writing tool may hold EJS source), not templates
      if (message.frozen || message.role === 'tool') { collected += message.content ?? ''; continue; }
      const before = loader ? await evaluateWIEntities(env, { comment: `[GENERATE:${idx}:BEFORE]`, decorator: `@@generate_before ${idx}`, entries, buffer: collected }) : '';
      if (typeof message.content === 'string') {
        const prompt = await evalTemplateHandler(applyRegex(env, message.content, { generate: true, role: message.role }), env, `message #${idx + 1}(${message.role})`);
        const after = loader ? await evaluateWIEntities(env, { comment: `[GENERATE:${idx}:AFTER]`, decorator: `@@generate_after ${idx}`, content: prompt, entries, buffer: collected + before + prompt }) : '';
        if (prompt != null) {
          message.content = before + prompt + after;
          collected += before + prompt + after;
        }
      }
    }
    const after = loader ? await evaluateWIEntities(env, { decorator: '@@generate_after', comment: '[GENERATE:AFTER]', content: collected, entries, buffer: head + collected }) : '';
    collected += after;
    if (head.trim() && messages.length) {
      if (messages[0].frozen) messages.unshift({ role: 'system', content: head });
      else if (typeof messages[0].content === 'string') messages[0].content = head + messages[0].content;
    }
    if (after.trim() && messages.length) {
      if (messages[messages.length - 1].frozen) messages.push({ role: 'system', content: after });
      else if (typeof messages[messages.length - 1].content === 'string') messages[messages.length - 1].content += after;
    }
  } finally {
    forceOutlet = false;
  }
  for (const m of messages) if (!m.frozen && typeof m.content === 'string') m.content = applyOutletPromptsInjected(m.content);
  if (settings().inject_loader_enabled) {
    const injections = [];
    for (const entry of entries) {
      const instruction = parseTemplateInjection(entry.comment ?? '');
      const decorators = new Decorators(entry);
      if (!instruction || !decorators.isEnabled) continue;
      if (entry.useProbability && Math.floor(Math.random() * 100) + 1 > entry.probability) continue;
      if (await decorators.isConditionFiltedEntry(env)) continue;
      const content = await evalTemplateHandler(
        applyRegex(env, st.session!.substitute(decorators.cleanContent), { generate: true, role: instruction.role, worldinfo: true }),
        _.merge(env, { world_info: entry }), `inject ${entry.world}.${entry.comment}`, { worldinfo: true },
      );
      if (content != null && content.trim()) injections.push({ comment: entry.comment, content: applyOutletPromptsInjected(content), order: entry.order });
    }
    messages = applyTemplateInjections(messages, injections);
  }
  if (preview) return messages;
  generateBefore = '';
  await checkAndSave();
  updateTokens(collected, 'send');
  activatedWorldEntries.clear();
  deactivateRegex({ generate: true, basic: true });
  deactivatePromptInjection();
  STATE.isInPlace = false;
  return messages;
  });
}

// ---- prompt previews ----------------------------------------------------------------------------------

let previewing: Promise<unknown> | null = null;
/** handlers changing the template state that are running (a preview waits for none, they wait for it) */
let activeRuns = 0;

/**
 * Runs a handler that changes the template state after a running preview. The wait is bounded: a
 * template of the preview may itself trigger one of these handlers.
 */
function afterPreview<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args) => {
    if (previewing) await Promise.race([previewing, new Promise(resolve => setTimeout(resolve, 3000))]);
    activeRuns++;
    try { return await fn(...args); } finally { activeRuns--; }
  };
}

/**
 * The prompt's templates evaluated as a generation would, so a preview matches what will be sent
 * (the prompt cache prediction compares it with the last request). Variables are not written, and
 * what a generation keeps (activated entries, injections, regexes, the template state) is restored
 * afterwards. Null when templates are off, or while a generation or render is running.
 */
export async function previewPromptTemplates<M extends { content?: unknown }>(messages: M[]): Promise<M[] | null> {
  if (!settings().enabled || !settings().generate_enabled || activeRuns > 0 || previewing) return null;
  const state = { ...STATE };
  const activated = new Map(activatedWorldEntries);
  const injected = new Map([...promptInjected].map(([key, inner]) => [key, new Map([...inner].map(([uid, p]) => [uid, { ...p }]))]));
  const regexes = { generate: new Map(REGEX.generate), message: new Map(REGEX.message) };
  const global = st.session?.config.regex.global;
  const globalList = global ? [...global] : null;
  const run = processGenerateAfter(messages.map(m => ({ ...m })), generateType, true);
  previewing = run;
  try {
    return await run;
  } catch (err) {
    console.warn('[Prompt Template] preview failed', err);
    return null;
  } finally {
    previewing = null;
    Object.assign(STATE, state);
    activatedWorldEntries.clear();
    for (const [k, v] of activated) activatedWorldEntries.set(k, v);
    promptInjected.clear();
    for (const [k, v] of injected) promptInjected.set(k, v);
    for (const kind of ['generate', 'message'] as const) {
      REGEX[kind].clear();
      for (const [k, v] of regexes[kind]) REGEX[kind].set(k, v);
    }
    if (global && globalList) global.splice(0, global.length, ...globalList);
  }
}

async function handleChatCompletionReady(data: { messages: any[]; type?: string }) {
  STATE.isDryRun = false;
  if (!settings().enabled || !settings().generate_enabled) return;
  data.messages = await processGenerateAfter(data.messages, data.type ?? generateType);
}

export async function handleMessageRender(messageId: number | string, type?: string, isDryRun?: boolean): Promise<void> {
  const f = settings();
  if (!f.enabled || !f.render_enabled || isFakeRun) return;
  STATE.isDryRun = !!isDryRun;
  const idx = parseInt(String(messageId), 10);
  const msgs: any[] = chat();
  if (Number.isNaN(idx) || idx < 0 || idx >= msgs.length) return;
  const depth = chatDepths(msgs).depthOf(idx);
  if (f.depth_limit > -1 && depth > f.depth_limit) return;
  const message = msgs[idx];
  // a record of tool calls shows their results, which are data rather than templates
  if (message.extra?.tool_invocations?.length) return;
  const parent = chatRenderer.messageElement(idx);
  const container = parent?.querySelector<HTMLElement>('.mes_text');
  if (!container?.textContent || !message.mes || message.mes === '...' || message.mes === message.swipes?.[(message.swipe_id ?? 0) - 1]) return;
  if (isDryRun && !message?.is_ejs_processed?.[message.swipe_id || 0]) STATE.isDryRun = isDryRun = false;
  const env = await prepareContext(idx, { runType: 'render', message_id: idx, swipe_id: message.swipe_id, runID: runID++, is_last: idx >= msgs.length - 1, is_user: message.is_user, is_system: message.is_system, name: message.name, isDryRun, generateType: '' });
  return withTemplateEnvironment(env, async () => {
  const escaper = (markup: string) => messageFormatting(markup, message.name ?? '', !!message.is_system, !!message.is_user, idx);
  const entries = await getEnabledWorldInfoEntries();
  let newContent: string | null = null;
  let content: string | null = null;
  try {
    const before = f.render_loader_enabled ? await evaluateWIEntities(env, { escaper, msgId: idx, decorator: '@@render_before', comment: '[RENDER:BEFORE]', entries }) : '';
    if (!isDryRun && f.raw_message_evaluation_enabled && message.mes.includes('<%')) {
      env.runType = 'render_permanent';
      const permanent = await evalTemplateHandler(
        escapeReasoningBlocks(applyRegex(env, message.mes, { message: true, user: message.is_user, assistant: !message.is_user && !message.is_system, system: message.is_system, depth, before: true, after: false, html: false })),
        env,
        `chat #${idx}.${message.swipe_id} raw`,
      );
      env.runType = 'render';
      if (permanent != null) {
        message.mes = permanent;
        if (Array.isArray(message.swipes)) message.swipes[message.swipe_id ?? 0] = permanent;
        chatRenderer.updated(idx);
      }
    }
    const raw = (chatRenderer.messageElement(idx)?.querySelector('.mes_text') as HTMLElement | null)?.innerHTML ?? '';
    content = f.code_blocks_enabled === false ? escapePreContent(raw) : raw;
    const opts = { escaper, options: { openDelimiter: '&lt;', closeDelimiter: '&gt;' } };
    newContent = await evalTemplateHandler(
      unescapeHtmlEntities(escapeReasoningBlocks(applyRegex(env, content, { message: true, user: message.is_user, assistant: !message.is_user && !message.is_system, system: message.is_system, worldinfo: false, depth, before: false, html: true }), opts)),
      env,
      `chat #${idx}.${message.swipe_id}`,
      opts,
    );
    const after = f.render_loader_enabled ? await evaluateWIEntities(env, { escaper, msgId: idx, decorator: '@@render_after', comment: '[RENDER:AFTER]', content: newContent, entries }) : '';
    if (newContent != null) newContent = before + newContent + after;
  } catch (err) {
    console.error(`Error processing message #${idx}:`, err);
    newContent = null;
  }
  const target = chatRenderer.messageElement(idx)?.querySelector<HTMLElement>('.mes_text');
  if (target && newContent != null && newContent !== content) { disposeMessageFrames(target); target.innerHTML = newContent; }
  if (newContent?.includes('<pre>') && isDryRun) {
    isFakeRun = true;
    try {
      if (message.is_user) await eventSource.emit(event_types.USER_MESSAGE_RENDERED, idx);
      else if (!message.is_system) await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, idx, type);
    } finally {
      isFakeRun = false;
    }
  }
  if (!message.is_ejs_processed) message.is_ejs_processed = [];
  message.is_ejs_processed[message.swipe_id || 0] = true;
  if (!isDryRun) {
    await checkAndSave();
    updateTokens(target?.textContent ?? '', 'receive');
  }
  });
}

export async function handlePreloadWorldInfo(chatFile?: string, force = false): Promise<void> {
  if (!settings().enabled) return;
  deactivateRegex({ basic: true, message: true, generate: true }, 999);
  activatedWorldEntries.clear();
  deactivatePromptInjection(999);
  STATE.schema = undefined;
  if (!settings().preload_worldinfo_enabled && !force) return;
  if (!chatFile && !force) return;
  STATE.isDryRun = true;
  const entries = await getEnabledWorldInfoEntries();
  const preload = entries.filter(d => {
    const h = new Decorators(d);
    return h.isEnabled && h.isPreloadEntry;
  });
  const env = await prepareContext(-1, { runType: 'preparation', runID: runID++, isDryRun: true, generateType: '' });
  await withTemplateEnvironment(env, async () => {
  try {
    await handleInitialVariables(env, entries);
    let prompts = '';
    if (settings().generate_loader_enabled) prompts += await evaluateWIEntities(env, { decorator: '@@generate_before', comment: '[GENERATE:BEFORE]', entries, preload: true });
    for (const d of preload) prompts += (await evalTemplateHandler(st.session!.substitute(new Decorators(d).cleanContent), _.merge(env, { world_info: d }), `worldinfo ${d.world}.${d.comment}`)) ?? '';
    const def = getCharacterDefine();
    if (def?.description || def?.scenario) prompts += (await evalTemplateHandler((def.description || '') + '\n---\n' + (def.scenario || ''), env, `character ${def.name}`)) ?? '';
    if (settings().generate_loader_enabled) await evaluateWIEntities(env, { decorator: '@@generate_after', comment: '[GENERATE:AFTER]', content: prompts, entries, preload: true });
  } catch (err) {
    console.error('[Prompt Template] Error processing world info:', err);
  }
  });
  if (chat().length > 1) {
    for (const mes of document.querySelectorAll<HTMLElement>('#chat > .mes[mesid]')) {
      const id = mes.getAttribute('mesid');
      if (id) await handleMessageRender(id, 'preload', true);
    }
  }
}

async function handleFilterInstall(_type: string, _opts: unknown, dryRun: boolean) {
  if (dryRun) return;
  if (!settings().enabled || !settings().filter_message_enabled) { deactivateRegex({ uuid: REGEX_FILTER_UUID }); return; }
  const list = st.session?.config.regex.global ?? [];
  const exists = list.some(x => x.id === REGEX_FILTER_UUID);
  if (settings().filter_message_enabled && !exists) activateRegex('/<%(?![%])([\\s\\S]*?)(?<!%)%>/g', '', { uuid: REGEX_FILTER_UUID });
  else if (!settings().filter_message_enabled && exists) deactivateRegex({ uuid: REGEX_FILTER_UUID });
}

async function handleMessageCreated(messageId: number, type?: string) {
  if (!settings().enabled) return;
  if (['append', 'continue', 'appendFinal', 'first_message', 'impersonate'].includes(type ?? '')) return;
  clonePreviousMessage(messageId);
}

async function handleCustomGenerated(data: { message: string }, generationId: string) {
  const f = settings();
  if (!f.enabled || !f.render_enabled || !f.raw_message_evaluation_enabled) return;
  if (!data?.message?.includes('<%')) return;
  const env = await prepareContext(undefined, { runID: runID++, isDryRun: false, generateType: 'custom' });
  const out = await evalTemplateHandler(escapeReasoningBlocks(applyRegex(env, data.message, { message: true, user: false, assistant: true, system: false, depth: 0, before: true, after: false, html: false })), env, `custom #${generationId}`);
  if (out != null) data.message = out;
}

async function handleSwipeDeleted(info: { messageId: number; swipeId: number }) {
  if (!settings().enabled) return;
  const m: any = chat()[info?.messageId];
  if (!m) return;
  if (m.variables?.length > m.swipes?.length) m.variables.splice(info.swipeId, 1);
  if (Array.isArray(m.variables_initialized)) m.variables_initialized.splice(info.swipeId, 1);
  if (Array.isArray(m.is_ejs_processed)) m.is_ejs_processed.splice(info.swipeId, 1);
}

async function handleRefreshWorldInfo(world: string) {
  if (!settings().enabled || !settings().preload_worldinfo_enabled || st.thisChid === undefined) return;
  if (!getEnabledLoreBooks().includes(world)) return;
  const entries = await getWorldInfoEntries(world);
  const env = await prepareContext(-1, { runType: 'preparation', runID: runID++, isDryRun: true, generateType: '' });
  return withTemplateEnvironment(env, async () => {
  try {
    await handleInitialVariables(env, entries);
    for (const d of entries.filter(x => new Decorators(x).isEnabled && new Decorators(x).isPreloadEntry)) await evalTemplateHandler(st.session!.substitute(d.content), _.merge(env, { world_info: d }), `worldinfo ${d.world}.${d.comment}`);
  } catch (err) {
    console.error('[Prompt Template] Error refreshing world info:', err);
  }
  });
}

// ---- install --------------------------------------------------------------------------------------------

let installed = false;
export function installPromptTemplate(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('pagehide', () => workerCompiler.dispose());
  void loadEjsLibrary();
  // the handlers below change the template state: they wait for a running prompt preview
  eventSource.makeLast(event_types.CHAT_CHANGED, afterPreview((chatFile: string) => handlePreloadWorldInfo(chatFile)));
  eventSource.on(event_types.GENERATION_AFTER_COMMANDS, handleFilterInstall);
  eventSource.on(event_types.WORLDINFO_UPDATED, afterPreview(handleRefreshWorldInfo));
  eventSource.on(event_types.GENERATION_AFTER_COMMANDS, afterPreview(handleGenerateBefore));
  eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, afterPreview(handleChatCompletionReady));
  for (const e of [event_types.MESSAGE_UPDATED, event_types.MESSAGE_SWIPED, event_types.USER_MESSAGE_RENDERED]) eventSource.on(e, afterPreview((id: number) => handleMessageRender(id)));
  eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, afterPreview(handleWorldInfoLoaded));
  for (const e of [event_types.MESSAGE_SENT, event_types.MESSAGE_RECEIVED, event_types.MESSAGE_SWIPED]) eventSource.on(e, afterPreview(handleMessageCreated));
  eventSource.makeFirst(event_types.CHARACTER_MESSAGE_RENDERED, afterPreview((id: number, type?: string) => handleMessageRender(id, type)));
  eventSource.on('js_generation_before_end', afterPreview(handleCustomGenerated));
  eventSource.on(event_types.MESSAGE_SWIPE_DELETED, afterPreview(handleSwipeDeleted));

  (window as any).EjsTemplate = {
    evalTemplate: afterPreview(async (code: string, context: Record<string, unknown> | null = null, options: Record<string, unknown> = {}) => {
      STATE.isDryRun = false;
      context = context ?? (await prepareContext());
      return evalTemplate(code, context, { logging: false, options });
    }),
    prepareContext: async (context: Record<string, unknown> = {}, end = -1) => prepareContext(end, context),
    getSyntaxErrorInfo,
    setFeatures,
    allVariables: precacheVariables,
    saveVariables: checkAndSave,
    resetFeatures: () => setFeatures({}, true),
    get defines() {
      return SharedDefines;
    },
    refreshWorldInfo: async () => handlePreloadWorldInfo(st.session?.file, true),
    get initialVariables() {
      return STATE.initialVariables;
    },
    parseJSON,
    jsonPatch,
    getFeatures: () => ({ ...settings() }),
    compileTemplate,
    FunctionSandbox,
    finalization: typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((sandbox: any) => sandbox?.destroyIframe?.()) : null,
  };

  registerSlashCommand('ejs', async (named, unnamed) => {
    const env = await prepareContext(undefined, named.ctx ? JSON.parse(named.ctx) : {});
    return evalTemplate(unnamed, env);
  });
  registerSlashCommand('ejs-refresh', async () => {
    await handlePreloadWorldInfo(st.session?.file, true);
    return '';
  });
}
