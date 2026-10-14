/** Tavern Helper variables (function/variables.ts) over myTavern's data. */
import { cloneDeep, get as lodashGet, has, inRange, isPlainObject, mergeWith, range, set as lodashSet, times, unset } from 'lodash-es';
import { promptState as st, st as liveState, chat, chatMetadata, extensionSettings } from '../state';
import { characterTH, presetTH, persist, runtime } from './scripts';
import { _getCurrentMessageId, _getIframeName, _getScriptId } from './frame';
import { t } from '../../i18n';

type Win = Window & Record<string, any>;

export type VariableOption =
  | { type: 'chat' | 'character' | 'preset' | 'global' }
  | { type: 'message'; message_id?: number | 'latest' }
  | { type: 'script'; script_id?: string }
  | { type: 'extension'; extension_id: string };

export type SchemaType = 'global' | 'preset' | 'character' | 'chat' | 'message';
const SCHEMA_TYPES: readonly string[] = ['global', 'preset', 'character', 'chat', 'message'];

/** a zod schema as the variable manager uses it */
export interface VariableSchema {
  safeParse(data: unknown): { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } };
}

/**
 * TH store/variable_schemas: the preset schema belongs to the preset, the character / chat / message
 * schemas to the card, and TH clears them when those change. A card's scripts start before CHAT_CHANGED
 * here, so each schema keeps the preset or card it was registered under and only applies while that is current.
 */
const schemas: Partial<Record<SchemaType, { schema: VariableSchema; owner?: string }>> = {};

function schemaOwner(type: SchemaType): string | undefined {
  if (type === 'global') return undefined;
  return type === 'preset' ? liveState.presetName : liveState.character?.avatar;
}

export function registerVariableSchema(schema: unknown, { type }: { type: string }): void {
  if (!SCHEMA_TYPES.includes(type)) return;
  schemas[type as SchemaType] = { schema: schema as VariableSchema, owner: schemaOwner(type as SchemaType) };
}

/** The schema the variable manager validates this scope with, if one was registered for it. */
export function variableSchema(type: string): VariableSchema | undefined {
  if (!SCHEMA_TYPES.includes(type)) return undefined;
  const entry = schemas[type as SchemaType];
  return entry && entry.owner === schemaOwner(type as SchemaType) ? entry.schema : undefined;
}

let saveGlobalTimer: ReturnType<typeof setTimeout> | null = null;
export function saveSettingsDebounced(): void {
  if (saveGlobalTimer) clearTimeout(saveGlobalTimer);
  saveGlobalTimer = setTimeout(() => {
    saveGlobalTimer = null;
    void st.saveSettings({ extensionSettings: extensionSettings() });
  }, 1000);
}

function touchChat(): void {
  st.session?.touch();
}

export function getVariablesWithoutClone(option: VariableOption): Record<string, any> {
  if (st.session?.isBackground) return st.session.vars.ref(option);
  switch (option.type) {
    case 'message': {
      const msgs = chat();
      const id = option.message_id === undefined || option.message_id === 'latest' ? -1 : option.message_id;
      if (!inRange(id, -msgs.length, msgs.length)) throw Error(t`The message id '${option.message_id}' is out of range [${-msgs.length}, ${msgs.length})`);
      const m = option.message_id === undefined || option.message_id === 'latest' ? msgs.filter(x => !x.is_system).at(id) : msgs.at(id);
      const v = Array.isArray(m?.variables) ? m.variables[m?.swipe_id ?? 0] : m?.variables?.[m?.swipe_id ?? 0];
      return v ?? {};
    }
    case 'chat': {
      const md = chatMetadata();
      return lodashGet(md, 'variables', {});
    }
    case 'character':
      return characterTH()?.variables ?? {};
    case 'preset':
      return presetTH()?.variables ?? {};
    case 'global':
      return extensionSettings().variables.global;
    case 'script': {
      if (!option.script_id) throw Error(t('Could not get the variables: no script_id given'));
      return runtime.data(option.script_id);
    }
    case 'extension':
      return lodashGet(extensionSettings(), option.extension_id, {});
  }
}

export function getVariables(option: VariableOption = { type: 'chat' }): Record<string, any> {
  return cloneDeep(getVariablesWithoutClone(option));
}

export function replaceVariables(variables: Record<string, any>, option: VariableOption = { type: 'chat' }): void {
  if (st.session?.isBackground) { st.session.vars.replace(variables, option); return; }
  switch (option.type) {
    case 'message': {
      const msgs = chat();
      const id = option.message_id === undefined || option.message_id === 'latest' ? -1 : option.message_id;
      if (!inRange(id, -msgs.length, msgs.length)) throw Error(t`The message id '${option.message_id}' is out of range (${-msgs.length}, ${msgs.length})`);
      const m = msgs.at(id) as Record<string, any>;
      if (!has(m, 'variables')) m.variables = times(m.swipes?.length ?? 1, () => ({}));
      if (isPlainObject(m.variables)) m.variables = range(0, m.swipes?.length ?? 1).map(i => m.variables[i] ?? {});
      m.variables[m.swipe_id ?? 0] = variables;
      touchChat();
      break;
    }
    case 'chat': {
      lodashSet(chatMetadata(), 'variables', variables);
      touchChat();
      break;
    }
    case 'character': {
      const th = characterTH();
      if (!th) throw new Error(t('No character card is open, so the character variables could not be saved'));
      th.variables = variables;
      persist('character');
      break;
    }
    case 'preset': {
      const th = presetTH();
      if (!th) return;
      th.variables = variables;
      persist('preset');
      break;
    }
    case 'global':
      extensionSettings().variables.global = variables;
      saveSettingsDebounced();
      break;
    case 'script':
      if (!option.script_id) throw Error(t('Could not save the variables: no script_id given'));
      runtime.setData(option.script_id, variables);
      break;
    case 'extension':
      lodashSet(extensionSettings(), option.extension_id, variables);
      saveSettingsDebounced();
      break;
  }
  st.session?.notify();
}

export function updateVariablesWith(updater: (v: Record<string, any>) => any, option: VariableOption = { type: 'chat' }): any {
  const variables = getVariables(option);
  const result = updater(variables);
  if (result && typeof result.then === 'function') {
    return result.then((r: Record<string, any>) => {
      replaceVariables(r, option);
      return r;
    });
  }
  replaceVariables(result, option);
  return result;
}

const arrayReplace = (_l: unknown, r: unknown) => (Array.isArray(r) ? r : undefined);

export function insertOrAssignVariables(variables: Record<string, any>, option: VariableOption = { type: 'chat' }) {
  return updateVariablesWith(old => mergeWith(old, variables, arrayReplace), option);
}

export function insertVariables(variables: Record<string, any>, option: VariableOption = { type: 'chat' }) {
  return updateVariablesWith(old => mergeWith({}, variables, old, arrayReplace), option);
}

export function deleteVariable(path: string, option: VariableOption = { type: 'chat' }) {
  let deleteOccurred = false;
  const variables = updateVariablesWith(old => {
    deleteOccurred = has(old, path) && unset(old, path);
    return old;
  }, option);
  return { variables, delete_occurred: deleteOccurred };
}

// ---- bound (per-iframe) variants: `type: 'script'` means the calling script ----------------

const withScript = (win: Win, option?: VariableOption): VariableOption =>
  option?.type === 'script' ? { type: 'script', script_id: (option as any).script_id ?? _getScriptId.call(win) } : option ?? { type: 'chat' };

export function _getVariables(this: Win, option?: VariableOption) {
  return getVariables(withScript(this, option));
}
export function _replaceVariables(this: Win, variables: Record<string, any>, option?: VariableOption) {
  return replaceVariables(variables, withScript(this, option));
}
export function _updateVariablesWith(this: Win, updater: (v: Record<string, any>) => any, option?: VariableOption) {
  return updateVariablesWith(updater, withScript(this, option));
}
export function _insertOrAssignVariables(this: Win, variables: Record<string, any>, option?: VariableOption) {
  return insertOrAssignVariables(variables, withScript(this, option));
}
export function _insertVariables(this: Win, variables: Record<string, any>, option?: VariableOption) {
  return insertVariables(variables, withScript(this, option));
}
export function _deleteVariable(this: Win, path: string, option?: VariableOption) {
  return deleteVariable(path, withScript(this, option));
}

export function _getAllVariables(this: Win): Record<string, any> {
  const isMessage = _getIframeName.call(this).startsWith('TH-message');
  const out: Record<string, any> = {};
  Object.assign(out, getVariablesWithoutClone({ type: 'global' }), getVariablesWithoutClone({ type: 'character' }));
  if (!isMessage) Object.assign(out, getVariablesWithoutClone({ type: 'script', script_id: _getScriptId.call(this) }));
  Object.assign(out, getVariablesWithoutClone({ type: 'chat' }));
  if (isMessage) {
    const last = _getCurrentMessageId.call(this);
    for (const m of chat().slice(0, last + 1)) {
      const v = Array.isArray(m?.variables) ? m.variables[m?.swipe_id ?? 0] : m?.variables?.[m?.swipe_id ?? 0];
      if (v) Object.assign(out, v);
    }
  }
  return cloneDeep(out);
}
