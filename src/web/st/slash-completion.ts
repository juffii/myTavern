import { commandCompletion, tokenizeScript } from '@core/slash-editor';
import { KNOWN_MACROS } from '@core/macros/engine';
import { SlashCommandParser, getSlashCommandNames, Scope } from './slash';
import { st } from './state';
import { worldNames, presetNames } from './data';
import { tokenizers } from '@core/tokens';
import { COMPLETION_SOURCES } from '@core/llm/connections';
import { qrSets } from './quick-reply';
import { customMacros } from './context';
import type { SlashCommand } from '@core/stscript-command';

export interface ScriptCompletion { start: number; end: number; names: string[]; kind: 'command' | 'argument' | 'value' | 'macro'; descriptions?: Record<string, string> }
const filter = (values: string[], prefix: string) => {
  const mode = st.settings?.powerUser.stscript?.matching ?? 'fuzzy', needle = prefix.toLowerCase();
  const match = (value: string) => { const text = value.toLowerCase(); if (mode === 'strict') return text.startsWith(needle); if (mode === 'includes') return text.includes(needle); let index = 0; for (const char of text) if (char === needle[index]) index++; return index === needle.length; };
  return [...new Set(values)].filter(match).sort((a, b) => Number(!a.toLowerCase().startsWith(needle)) - Number(!b.toLowerCase().startsWith(needle)) || a.length - b.length || a.localeCompare(b)).slice(0, 40);
};
function dynamicValues(command: string, argument?: string): string[] {
  if (argument === 'char' || argument === 'persona' || argument === 'name' && ['sendas', 'ask', 'char-create', 'char-update', 'char-get'].includes(command)) return argument === 'persona' ? (st.settings?.personas ?? []).map(p => p.name) : st.characters.map(c => c.name);
  if (['file', 'world', 'lorebook'].includes(argument ?? '') || ['getglobalbooks', 'getchatbook', 'getpersonabook', 'getcharbook'].includes(command)) return worldNames;
  if (argument === 'set' || ['qr-set', 'qr-set-on', 'qr-set-off', 'qr-chat-set', 'qr-chat-set-on', 'qr-chat-set-off', 'qr-list'].includes(command)) return qrSets.map(s => s.name);
  if (argument === 'api' || command === 'api') return COMPLETION_SOURCES.map(s => s.id);
  if (argument === 'profile' || ['profile', 'profile-get'].includes(command)) return ['<None>', ...(st.settings?.profiles ?? []).filter(p => !p.draft).map(p => p.name)];
  if (command === 'preset') return presetNames;
  if (command === 'tokenizer') return Object.keys(tokenizers);
  if (['go', 'char', 'char-find', 'message-name', 'member-add', 'member-remove', 'member-disable', 'member-enable', 'member-up', 'member-down', 'member-get', 'member-peek'].includes(command)) return [...st.characters.map(c => c.name), ...(['go', 'char'].includes(command) ? st.groups.map(g => g.name) : [])];
  if (command === 'persona-set') return (st.settings?.personas ?? []).map(p => p.name);
  if (command.startsWith('regex')) return command === 'regex-preset' ? (st.settings?.extensionSettings.regex_presets ?? []).map((p: any) => p.name) : [...(st.settings?.regex ?? []), ...(st.character?.data.extensions?.regex_scripts as any[] ?? []), ...(st.preset?.extensions?.regex_scripts as any[] ?? [])].map(s => s.scriptName);
  return [];
}
/** Completion reads source/metadata only; typing never executes closures or macros. */
export function completeScript(text: string, caret: number): ScriptCompletion | undefined {
  const command = commandCompletion(text, caret, getSlashCommandNames()); if (command) return { ...command, names: filter(getSlashCommandNames(), text.slice(command.start, caret)), kind: 'command' };
  const before = text.slice(0, caret), macro = before.match(/\{\{([^{}]*)$/);
  if (macro) {
    const value = macro[1], marker = value.lastIndexOf('::'), start = caret - value.length;
    if (marker >= 0) {
      const prefix = value.slice(marker + 2), name = value.slice(0, marker).toLowerCase();
      const variables = /get(?:global)?var|var|\.\$?/.test(name) ? [...Object.keys(st.session?.header.chat_metadata.variables ?? {}), ...Object.keys(st.settings?.extensionSettings.variables?.global ?? {}), ...Array.from(text.matchAll(/\/let\s+([\w-]+)/g), m => m[1])] : [];
      return { start: start + marker + 2, end: caret, names: filter(variables, prefix), kind: 'value' };
    }
    return { start, end: caret + (text.slice(caret).match(/^[^{}:\s]*/)?.[0].length ?? 0), names: filter([...KNOWN_MACROS, ...customMacros.keys()], value), kind: 'macro' };
  }
  let offset = 0, commandStart = -1, commandName = '', suffixStart = 0;
  for (const token of tokenizeScript(before)) {
    if (token.kind === 'command') { commandStart = offset; commandName = token.text.slice(1); suffixStart = offset + token.text.length; }
    else if (token.kind === 'comment' || token.kind === 'punctuation' && /\||\{:|:\}/.test(token.text)) { commandStart = -1; commandName = ''; }
    offset += token.text.length;
  }
  if (commandStart < 0) return;
  const definition = SlashCommandParser.commands[commandName] as SlashCommand | undefined; if (!definition) return;
  const suffix = before.slice(suffixStart), named = suffix.match(/(?:^|\s)([\w-]+)=(?:"([^"\\]*(?:\\.[^"\\]*)*)|'([^'\\]*(?:\\.[^'\\]*)*)|([^\s]*))$/);
  if (named) {
    const arg = (definition.namedArgumentList ?? []).find(arg => arg.name === named[1] || arg.aliasList?.includes(named[1])); if (!arg) return;
    const prefix = named[2] ?? named[3] ?? named[4] ?? '';
    let enums = [...(arg.enumList ?? []).map(v => v.value), ...(arg.typeList?.includes('bool') ? ['true', 'false', 'on', 'off'] : []), ...dynamicValues(definition.name, arg.name)];
    if (arg.enumProvider) { try { enums.push(...arg.enumProvider({ command: definition, namedArgumentList: [] }, new Scope()).map(v => v.value)); } catch { /* incomplete input may not supply provider dependencies */ } }
    const quoted = named[2] !== undefined || named[3] !== undefined;
    return { start: caret - prefix.length, end: caret + (text.slice(caret).match(quoted ? /^[^"']*/ : /^[^\s|]*/)?.[0].length ?? 0), names: filter(enums.map(String), prefix).map(v => !quoted && /\s/.test(v) ? JSON.stringify(v) : v), kind: 'value' };
  }
  const tail = suffix.match(/(?:^|\s)([^\s]*)$/); if (!tail) return;
  const prefix = tail[1], start = caret - prefix.length, used = new Set(Array.from(suffix.matchAll(/(?:^|\s)([\w-]+)=/g), m => m[1]));
  const arguments_ = (definition.namedArgumentList ?? []).filter(arg => !used.has(arg.name) || arg.acceptsMultiple).map(arg => `${arg.name}=`);
  const unnamed = (definition.unnamedArgumentList ?? []).flatMap(arg => arg.enumList?.map(v => v.value) ?? []);
  const values = [...unnamed, ...dynamicValues(definition.name)].map(v => /\s/.test(v) ? JSON.stringify(v) : v);
  const names = filter([...arguments_, ...values], prefix); if (!names.length) return;
  const descriptions = Object.fromEntries((definition.namedArgumentList ?? []).map(arg => [`${arg.name}=`, `${arg.description}${arg.defaultValue == null ? '' : ` (${arg.defaultValue})`}`]));
  return { start, end: caret, names, kind: names.every(v => v.endsWith('=')) ? 'argument' : 'value', descriptions };
}

export function completionText(text: string, completion: ScriptCompletion, name: string): string {
  if (completion.kind === 'macro') return name + (text.slice(completion.end).startsWith('}}') ? '' : '}}');
  const quote = text[completion.start - 1];
  return name + (completion.kind === 'value' && (quote === '"' || quote === "'") && text[completion.end] !== quote ? quote : '');
}
