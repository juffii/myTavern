/** Regex persistence and isolated preview helpers for the extension panel. */
import { cloneDeep } from 'lodash-es';
import type { RegexScript } from '@core/st/types';
import type { RegexLists, RegexScope, RegexStatePreset } from '@core/regex-management';
import { applyRegexPreset, REGEX_SCOPES } from '@core/regex-management';
import type { RegexMacroHooks } from '@core/regex';
import { escapeRegexMacro, substituteMacros, type MacroVariables } from '@core/macros/engine';
import { st } from './state';
import { saveCharacter, savePresetData } from './data';
import { chatRenderer } from './chat-dom';
import { refreshSession, saveSettings } from '../store';
import { t } from '../i18n';

export function regexLists(): RegexLists {
  const array = (value: unknown): RegexScript[] => Array.isArray(value) ? value : [];
  return {
    global: array(st.settings?.regex),
    preset: array(st.preset?.extensions?.regex_scripts),
    character: array(st.character?.data.extensions?.regex_scripts),
  };
}

export function regexPresets(): RegexStatePreset[] {
  const presets = st.settings?.extensionSettings.regex_presets;
  return Array.isArray(presets) ? presets : [];
}

export async function saveRegexPresets(presets: RegexStatePreset[]): Promise<void> {
  await saveSettings({ extensionSettings: { ...st.settings!.extensionSettings, regex_presets: presets } });
}

/** Capture file targets before awaiting: switching characters must not redirect a pending save. */
export async function saveRegexLists(changes: Partial<RegexLists>, first?: RegexScope): Promise<void> {
  const preset = st.preset;
  const presetName = st.presetName;
  const character = st.character;
  if (changes.preset && !preset) throw new Error(t('Select an AI response preset first'));
  if (changes.character && !character) throw new Error(t('Select a character first'));
  // Cross-scope moves write the destination before removing the source.
  const scopes = first ? [first, ...REGEX_SCOPES.filter(scope => scope !== first)] : REGEX_SCOPES;
  for (const scope of scopes) {
    const list = changes[scope];
    if (!list) continue;
    if (scope === 'global') await saveSettings({ regex: list });
    if (scope === 'preset' && preset) {
      const next = { ...preset, extensions: { ...preset.extensions, regex_scripts: list } };
      await savePresetData(presetName, next);
      if (st.presetName === presetName) st.preset = next;
    }
    if (scope === 'character' && character) {
      await saveCharacter({ ...character, data: { ...character.data, extensions: { ...character.data.extensions, regex_scripts: list } } });
    }
  }
  await refreshSession();
  chatRenderer.reloaded();
}

export async function selectRegexPreset(id: string): Promise<void> {
  const preset = regexPresets().find(p => p.id === id);
  if (!preset) throw new Error(t('Regex preset not found'));
  const changes: Partial<RegexLists> = applyRegexPreset(regexLists(), preset);
  if (!st.preset) delete changes.preset;
  if (!st.character) delete changes.character;
  await saveRegexLists(changes);
  await saveRegexPresets(regexPresets().map(p => ({ ...p, isSelected: p.id === id })));
}

export function regexScopeAllowed(scope: RegexScope): boolean {
  if (scope === 'global') return true;
  if (scope === 'preset') return !!st.preset && !!st.settings?.allowedPresetRegex.includes(st.presetName);
  return !!st.character && !!st.settings?.allowedRegex.includes(st.character.avatar);
}

/** Evaluate built-in macros using isolated variables; preview never writes to the chat. */
export function regexPreviewHooks(): RegexMacroHooks {
  const original = st.session?.macroEnv();
  const base = original?.vars;
  const local = new Map<string, unknown>();
  const global = new Map<string, unknown>();
  const read = (map: Map<string, unknown>, name: string, getter?: (name: string) => unknown) => {
    if (!map.has(name)) map.set(name, cloneDeep(getter?.(name)));
    return map.get(name);
  };
  const vars: MacroVariables = {
    getLocal: name => read(local, name, base?.getLocal.bind(base)),
    getGlobal: name => read(global, name, base?.getGlobal.bind(base)),
    setLocal: (name, value) => { local.set(name, value); },
    setGlobal: (name, value) => { global.set(name, value); },
    deleteLocal: name => { local.set(name, undefined); },
    deleteGlobal: name => { global.set(name, undefined); },
  };
  const env = { ...original, user: original?.user ?? '', char: st.character?.name ?? '', vars, custom: undefined };
  return {
    substitute: text => substituteMacros(text, env),
    substituteEscaped: text => substituteMacros(text, { ...env, sanitize: escapeRegexMacro }),
  };
}
