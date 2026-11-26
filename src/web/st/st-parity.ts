/**
 * ST module exports third-party extensions import that were stubs, each following ST's own code (the
 * function in ST's file is named in its comment). Installed into the served ST modules by
 * `installSTModules` through `extend`, which adds to what st-modules.ts already defines.
 */
import { initTokenStore } from './token-store';
import Handlebars from 'handlebars';
import { RegexPlacement } from '@core/st/types';
import type { WIGlobalScanData } from '@core/worldinfo/scan';
import { SyntaxArgument, SyntaxBreak, SyntaxBreakpoint, SyntaxCommand, StscriptParserError } from '@core/stscript-model';
import { eventSource, event_types } from './bus';
import { st, powerUser } from './state';
import { loader } from './action-loader';
import { fixMarkdown, reloadMarkdownProcessor } from './format';
import { loadWorldInfo, saveWorldInfo, worldNames, freeUid, saveCharacterDebounced } from './data';
import { SlashCommandBreakController, executeGuardedSlashCommands } from './slash';
import { accountStorage } from './account-storage';
import * as itemized from './itemized-prompts';
import { MacroCategory, MacroEngine, MacroRegistry, MacroValueType, MACRO_IDENTIFIER_PATTERN, MACRO_VARIABLE_SHORTHAND_PATTERN, macros } from './macro-registry';
import * as textgen from './textgen-constants';
import EventSourceStream, { SmoothEventSourceStream, getEventSourceStream } from './sse-stream';
import { escapeRegex, uuidv4 } from './util';
import { trimToEndSentence } from '@core/stscript-values';
import { api } from '../api';
import { doNavbarIconClick } from '../ui/shell';
import * as dataBank from './data-bank';
import { ScraperManager, initScrapers } from './scrapers';
import * as secrets from './secrets';
import { DragAndDropHandler } from './dragdrop';
import * as converters from './file-converters';

type Extend = (key: string, impl: Record<string, unknown>) => void;

const chat = () => st.session?.messages ?? [];
const name1 = () => st.session?.config.userName ?? st.settings?.personas.find(p => p.avatar === st.settings?.personaAvatar)?.name ?? 'User';
const name2 = () => st.session?.charName ?? st.character?.name ?? '';
const substituteParams = (text: string) => (st.session ? st.session.substitute(String(text ?? '')) : String(text ?? ''));
const toastr = () => (window as any).toastr;

// ---- script.js ------------------------------------------------------------------------------------

/** ST's `abortController` that setExternalAbortController replaces: the stop button aborts it. A
 *  generation of the chat's own starts a fresh one, as ST's Generate does. */
let externalAbortController: AbortController | null = null;
export function setExternalAbortController(controller: AbortController | null): void {
  externalAbortController = controller;
}
/** Aborts what an extension handed to setExternalAbortController (ST stopGeneration). */
export function abortExternalController(): boolean {
  const controller = externalAbortController;
  if (!controller) return false;
  controller.abort('Clicked stop button');
  return true;
}

/** ST extractMessageBias: the `{{bias "…"}}` parts of a message, joined. */
export function extractMessageBias(message: string): string {
  if (!message) return '';
  try {
    const biasHandlebars = Handlebars.create();
    const biasMatches: string[] = [];
    biasHandlebars.registerHelper('bias', (text: string) => { biasMatches.push(text); return ''; });
    biasHandlebars.compile(message)({});
    return biasMatches.length > 0 ? ` ${biasMatches.join(' ')}` : '';
  } catch {
    return '';
  }
}

/** ST getBiasStrings: the reply prefix ("start reply with") of a generation — the user's `{{bias}}`, the last user or narrator message's, or the setting. */
export function getBiasStrings(textareaText: string, type?: string): { messageBias: string; promptBias: string; isUserPromptBias: boolean } {
  if (type == 'impersonate' || type == 'continue') return { messageBias: '', promptBias: '', isUserPromptBias: false };
  let promptBias = '';
  let messageBias = extractMessageBias(textareaText);
  // without user input, the bias of the most recent relevant message
  if (!textareaText) {
    const chat = (st.session?.messages ?? []) as any[];
    for (let i = chat.length - 1; i >= 0; i--) {
      const mes = chat[i];
      if (type === 'swipe' && chat.length - 1 === i) continue;
      if (mes && (mes.is_user || mes.is_system || mes.extra?.type === 'narrator')) {
        if (mes.extra?.bias?.trim()?.length > 0) promptBias = mes.extra.bias;
        break;
      }
    }
  }
  const userPromptBias = String(powerUser().user_prompt_bias ?? '');
  promptBias = messageBias || promptBias || userPromptBias || '';
  const isUserPromptBias = promptBias === userPromptBias;
  const substitute = (text: string) => st.session?.substitute(text) ?? text;
  messageBias = substitute(messageBias);
  promptBias = substitute(promptBias);
  return { messageBias, promptBias, isUserPromptBias };
}

/** ST setGenerationProgress: a progress bar (percent) in the send box; nothing to clear it. */
export function setGenerationProgress(progress?: number): void {
  const textarea = document.getElementById('send_textarea');
  if (!textarea) return;
  textarea.style.background = progress ? `linear-gradient(90deg, #008000d6 ${progress}%, transparent ${progress}%)` : '';
  textarea.style.transition = progress ? '0.25s ease-in-out' : '';
}

/** ST cleanGroupMessage: in a group, a reply ends where another member starts speaking. */
function cleanGroupMessage(text: string): string {
  if (powerUser().disable_group_trimming) return text;
  const group = st.groups.find(g => g.id === st.groupId);
  const speaker = st.session?.charName ?? '';
  for (const member of group?.members ?? []) {
    const name = st.characters.find(c => c.avatar === member)?.name;
    if (!name || name === speaker) continue;
    const match = text.match(new RegExp(`(^|\n)${escapeRegex(name)}:`));
    if (match) text = text.substring(0, match.index);
  }
  return text;
}

/** ST getCustomStoppingStrings with the ephemeral ones (Chat Completion uses only these). */
function customStoppingStrings(): string[] {
  const ephemeral = [...(((globalThis as any).__mtEphemeralStops ?? new Set()) as Set<string>)];
  try {
    const list = JSON.parse(String(powerUser().custom_stopping_strings ?? '[]'));
    return [...(Array.isArray(list) ? list.map(String) : []), ...ephemeral].filter(Boolean);
  } catch {
    return ephemeral;
  }
}

/**
 * ST cleanUpMessage: a generated text as the settings want it kept (reply prefix, stop strings, AI-output
 * regexes, names, markdown fixes, incomplete sentences). Takes ST's options object or its old positional
 * arguments. myTavern generates through Chat Completion, so instruct sequences don't apply.
 */
export function cleanUpMessage(...args: any[]): string {
  let { getMessage, isImpersonate, isContinue, displayIncompleteSentences = false, stoppingStrings = null, includeUserPromptBias = true, trimNames = true, trimWrongNames = true } = (typeof args[0] === 'object' && args[0] !== null ? args[0] : {}) as Record<string, any>;
  if (args.length > 0 && typeof args[0] !== 'object') {
    [getMessage, isImpersonate, isContinue, displayIncompleteSentences = false, stoppingStrings = null, includeUserPromptBias = true, trimNames = true, trimWrongNames = true] = args;
  }
  if (!getMessage) return '';
  const pu = powerUser();
  const substitute = (text: string) => st.session?.substitute(text) ?? text;
  const user = st.session?.config.userName ?? '';
  const char = st.session?.charName ?? '';
  let text = String(getMessage);
  // the reply prefix goes first
  if (includeUserPromptBias && pu.user_prompt_bias && !isImpersonate && !isContinue) text = substitute(String(pu.user_prompt_bias)) + text;
  for (const stop of (Array.isArray(stoppingStrings) ? stoppingStrings : customStoppingStrings())) {
    if (!stop.length) continue;
    for (let j = stop.length; j > 0; j--) {
      if (text.slice(-j) === stop.slice(0, j)) {
        text = text.slice(0, -j);
        break;
      }
    }
  }
  // regexes use variables, so before the formatting
  text = st.session?.regexed(text, isImpersonate ? RegexPlacement.USER_INPUT : RegexPlacement.AI_OUTPUT) ?? text;
  if (pu.collapse_newlines) text = text.replaceAll(/\n+/g, '\n');
  // trailing invisible whitespace before every newline
  text = text.replace(/[^\S\r\n]+$/gm, '');
  if (trimWrongNames) {
    const wrongName = isImpersonate ? (!pu.allow_name2_display ? char : '') : (!pu.allow_name1_display ? user : '');
    if (wrongName) {
      if (text.indexOf(`${wrongName}:`) === 0) text = '';
      const start = text.indexOf(`\n${wrongName}:`);
      if (start >= 0) text = text.substring(0, start);
    }
  }
  if (text.indexOf('<|endoftext|>') !== -1) text = text.substring(0, text.indexOf('<|endoftext|>'));
  if (st.groupId) text = cleanGroupMessage(text);
  if (!pu.allow_name2_display && char) text = text.replace(new RegExp(`(^|\n)${escapeRegex(char)}:\\s*`, 'g'), '$1');
  if (isImpersonate) text = text.trim();
  if (pu.auto_fix_generated_markdown) text = fixMarkdown(text, false);
  if (trimNames) {
    const nameToTrim = isImpersonate ? (!pu.allow_name1_display ? user : '') : (!pu.allow_name2_display ? char : '');
    if (nameToTrim && text.startsWith(nameToTrim + ':')) text = text.replace(nameToTrim + ':', '').trimStart();
  }
  if (isImpersonate) text = text.trim();
  if (!displayIncompleteSentences && pu.trim_sentences) text = trimToEndSentence(text);
  if (pu.trim_spaces) text = text.trim();
  return text;
}

const animationDuration = () => (powerUser().reduced_motion ? 0 : 125);

/** ST createRawPrompt: a prompt from a string or messages, with system prompt and prefill. myTavern's
 *  main API is Chat Completion ('openai'); other APIs get ST's plain text form (no instruct template). */
export function createRawPrompt(prompt: string | Array<Record<string, any>>, api = 'openai', _instructOverride?: boolean, _quietToLoud?: boolean, systemPrompt?: string, prefill?: string): Array<Record<string, any>> | string {
  let messages: Array<Record<string, any>>;
  if (typeof prompt === 'string') messages = [{ role: 'user', content: prompt.trim() }];
  else {
    if (prompt.length === 0 && !systemPrompt) throw Error('No messages provided');
    messages = prompt;
  }
  const filledPrefill = substituteParams(prefill ?? '');
  for (const message of messages) {
    let name = '';
    if (message.role === 'user') name = message.name ?? name1();
    if (message.role === 'assistant') name = message.name ?? name2();
    if (message.role === 'system') name = message.name ?? '';
    const prefix = api === 'openai' ? '' : (name ? `${name}: ` : '');
    message.content = prefix + substituteParams(message.content ?? '');
  }
  if (systemPrompt) messages.unshift({ role: 'system', content: substituteParams(systemPrompt).trim() });
  if (api === 'openai' && filledPrefill) messages.push({ role: 'assistant', content: filledPrefill });
  if (api !== 'openai') return messages.map(m => m.content).join('\n') + `\n${filledPrefill}`;
  return messages;
}

/** ST processCommands: a chat input that starts with a slash runs as commands (the input is cleared). */
export async function processCommands(message: string): Promise<boolean> {
  if (!message || !message.trim().startsWith('/')) return false;
  const el = document.querySelector<HTMLTextAreaElement>('#send_textarea');
  if (el) el.value = '';
  await executeGuardedSlashCommands(message);
  return true;
}

// ---- utils.js / f-localStorage.js / loader.js ------------------------------------------------------

export function loadFileToDocument(url: string, type: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let element: HTMLLinkElement | HTMLScriptElement;
    if (type === 'css') {
      element = document.createElement('link');
      element.rel = 'stylesheet';
      element.href = url;
    } else if (type === 'js') {
      element = document.createElement('script');
      element.src = url;
    } else {
      reject('Invalid type specified');
      return;
    }
    element.onload = resolve;
    element.onerror = reject;
    if (type === 'css') document.head.appendChild(element); else document.body.appendChild(element);
  });
}

const localStorageExports = {
  SaveLocal: (target: string, val: string) => { localStorage.setItem(target, val); console.debug('SaveLocal -- ' + target + ' : ' + val); },
  LoadLocal: (target: string) => { console.debug('LoadLocal -- ' + target); return localStorage.getItem(target); },
  LoadLocalBool: (target: string) => localStorage.getItem(target) === 'true',
  CheckLocal: () => {
    console.log('----------local storage---------');
    for (let i = 0; i < localStorage.length; i++) console.log(localStorage.key(i) + ' : ' + localStorage.getItem(localStorage.key(i)!));
    console.log('------------------------------');
  },
  ClearLocal: () => { localStorage.clear(); console.log('Removed All Local Storage'); },
};

let legacyLoaderHandle: any = null;
function showLoader(): void {
  if (legacyLoaderHandle && legacyLoaderHandle.isActive) legacyLoaderHandle.hide();
  legacyLoaderHandle = loader.show({ slug: 'legacy-loader', blocking: true, toastMode: loader.ToastMode.NONE });
}
async function hideLoader(): Promise<void> {
  if (!legacyLoaderHandle || !legacyLoaderHandle.isActive) {
    console.warn('There is no loader showing to hide');
    return;
  }
  await legacyLoaderHandle.hide();
  legacyLoaderHandle = null;
}

// ---- slash-commands.js ---------------------------------------------------------------------------------

/** ST promptQuietForLoudResponse: a quiet generation whose answer is posted as the character's message. */
async function promptQuietForLoudResponse(who: string, text: string): Promise<void> {
  const session = st.session;
  if (!session) return;
  const charName = session.charName;
  if (who === 'sys') text = 'System: ' + text;
  else if (who === 'user') text = name1() + ': ' + text;
  else if (who === 'char') text = charName + ': ' + text;
  const { getContext } = await import('./context');
  const reply = await getContext().generateQuietPrompt({ quietPrompt: text, quietToLoud: true });
  const regexed = session.regexed(String(reply ?? ''), RegexPlacement.SLASH_COMMAND);
  const message = {
    name: charName, is_user: false, is_name: true, is_system: false, send_date: new Date().toLocaleString(),
    mes: substituteParams(regexed.trim()),
    extra: { type: 'comment', gen_id: Date.now(), api: 'manual', model: 'slash command' },
  };
  session.header.chat_metadata.tainted = true;
  const id = await session.addMessage(message as any, { emit: false });
  await eventSource.emit(event_types.MESSAGE_SENT, id);
  await eventSource.emit(event_types.USER_MESSAGE_RENDERED, id);
  await session.flush();
}

// ---- bookmarks.js ---------------------------------------------------------------------------------

/** ST getUniqueName */
function getUniqueName(baseName: string, exists: (name: string) => boolean, { nameBuilder = null as null | ((b: string, i: number) => string), maxTries = 1000, startIndex = 0 } = {}): string | null {
  const build = nameBuilder ?? ((b: string, i: number) => (i === 0 ? b : `${b} (${i})`));
  for (let i = startIndex; i < maxTries + startIndex; i++) {
    const name = build(baseName, i);
    if (!exists(name)) return name;
  }
  return null;
}

async function existingChatNames(): Promise<string[]> {
  const groupId = st.groupId;
  if (groupId) return (await api.groupChats(groupId)).map(c => String((c as any).file_name ?? (c as any).file ?? '').replace(/\.jsonl$/, ''));
  const avatar = st.character?.avatar;
  if (!avatar) return [];
  return (await api.chats(avatar)).map(c => String((c as any).file_name ?? (c as any).file ?? '').replace(/\.jsonl$/, ''));
}

/** ST createBranch's name for a branch of `mainChatName`: "<chat> - Branch #N", the first N not taken. */
export async function nextBranchName(mainChatName: string): Promise<string | null> {
  const buildBranchName = (name: string, i: number) => `${name.replace(/ - Branch #\d+$/, '').replace(/^Branch #\d+ - /, '')} - Branch #${i}`;
  const existing = await existingChatNames();
  return getUniqueName(mainChatName, x => existing.includes(x), { nameBuilder: buildBranchName, startIndex: 1 });
}

/** ST createBranch: a copy of the chat up to `mesId` (optionally with another swipe), named
 *  "<chat> - Branch #N", linked back with `main_chat`; the message records the branch. */
export async function createBranch(mesId: number, { swipeId = null as number | null } = {}): Promise<string | undefined> {
  const session = st.session;
  const messages = chat();
  if (!session || !messages.length) { toastr()?.warning('The chat is empty.', 'Branch creation failed'); return; }
  if (mesId < 0 || mesId >= messages.length) { toastr()?.warning('Invalid message ID.', 'Branch creation failed'); return; }
  const lastMes = messages[mesId] as any;
  const mainChatName = session.file;
  const newMetadata = { main_chat: mainChatName, integrity: uuidv4() };
  const selectedSwipeId = swipeId === null ? null : Number(swipeId);
  if (selectedSwipeId !== null && (!Number.isInteger(selectedSwipeId) || selectedSwipeId < 0 || selectedSwipeId >= (lastMes?.swipes?.length ?? 0))) {
    toastr()?.warning('Invalid swipe ID.', 'Branch creation failed');
    return;
  }
  const name = await nextBranchName(mainChatName);
  if (!name) { toastr()?.error('Could not generate a unique branch name.', 'Branch creation failed'); return; }
  const snapshot = structuredClone(messages.slice(0, Number(mesId) + 1)) as any[];
  if (selectedSwipeId !== null) {
    const target = snapshot[mesId];
    target.swipe_id = selectedSwipeId;
    target.mes = target.swipes[selectedSwipeId];
    if (target.swipe_info?.[selectedSwipeId]) {
      const info = target.swipe_info[selectedSwipeId];
      if (info.send_date) target.send_date = info.send_date;
      if (info.extra) target.extra = structuredClone(info.extra);
    }
  }
  const header = structuredClone(session.header);
  Object.assign(header.chat_metadata, newMetadata);
  if (st.groupId) await api.saveGroupChat(st.groupId, name, header, snapshot);
  else await api.saveChat(session.character.avatar, name, header, snapshot);
  if (typeof lastMes.extra !== 'object' || !lastMes.extra) lastMes.extra = {};
  if (typeof lastMes.extra.branches !== 'object') lastMes.extra.branches = [];
  lastMes.extra.branches.push(name);
  session.touch();
  return name;
}

/** ST branchChat: creates the branch and opens it. */
export async function branchChat(mesId: number, { swipeId = null as number | null } = {}): Promise<string | null> {
  if (!st.character && !st.groupId) { toastr()?.info('No character selected.', 'Create Branch'); return null; }
  const fileName = await createBranch(mesId, { swipeId });
  if (!fileName) return null;
  await itemized.saveItemizedPrompts(fileName);
  const store = await import('../store');
  if (st.groupId) await store.openGroupChat(st.groupId, fileName);
  else await store.openChat(st.character!.avatar, fileName);
  return fileName;
}

// ---- world-info.js --------------------------------------------------------------------------------

/** ST checkWorldInfo(chat, maxContext, isDryRun, globalScanData): the entries `chat` activates. */
export async function checkWorldInfo(scanChat: string[], maxContext: number, isDryRun = false, globalScanData?: Partial<WIGlobalScanData>) {
  const session = st.session;
  const empty = { worldInfoBefore: '', worldInfoAfter: '', WIDepthEntries: [], EMEntries: [], ANBeforeEntries: [], ANAfterEntries: [], outletEntries: {}, allActivatedEntries: new Set() };
  if (!session) return empty;
  const lore = await session.scanWorldInfo(Array.isArray(scanChat) ? scanChat : [], Number(maxContext) || session.config.maxContext, !!isDryRun, globalScanData);
  // ST's buckets, by each entry's own position (myTavern places keyword entries with the input when it
  // builds its prompt; a caller of this API builds its own): sorted high→low order, then unshifted
  const WIBeforeEntries: string[] = [], WIAfterEntries: string[] = [], ANTopEntries: string[] = [], ANBottomEntries: string[] = [];
  const EMEntries: Array<{ position: number; content: string }> = [];
  const WIDepthEntries: Array<{ depth: number; entries: string[]; role: number }> = [];
  const outletEntries: Record<string, string[]> = {};
  for (const entry of [...lore.activated].sort((a, b) => Number(b.order ?? 0) - Number(a.order ?? 0))) {
    const content = String(entry.promptContent ?? entry.content ?? '');
    if (!content) continue;
    switch (Number(entry.position)) {
      case 0: WIBeforeEntries.unshift(content); break;
      case 1: WIAfterEntries.unshift(content); break;
      case 2: ANTopEntries.unshift(content); break;
      case 3: ANBottomEntries.unshift(content); break;
      case 5: EMEntries.unshift({ position: 0, content }); break;
      case 6: EMEntries.unshift({ position: 1, content }); break;
      case 4: {
        const depth = entry.depth ?? 4, role = entry.role ?? 0;
        const existing = WIDepthEntries.find(e => e.depth === depth && e.role === role);
        if (existing) existing.entries.unshift(content);
        else WIDepthEntries.push({ depth, entries: [content], role });
        break;
      }
      case 7: {
        const name = String((entry as any).outletName ?? '');
        if (name) (outletEntries[name] ??= []).unshift(content);
        break;
      }
    }
  }
  return {
    worldInfoBefore: WIBeforeEntries.join('\n'),
    worldInfoAfter: WIAfterEntries.join('\n'),
    WIDepthEntries,
    EMEntries,
    ANBeforeEntries: ANTopEntries,
    ANAfterEntries: ANBottomEntries,
    outletEntries,
    allActivatedEntries: new Set(lore.activated),
  };
}

/** ST getWorldInfoPrompt: checkWorldInfo's text, and WORLD_INFO_ACTIVATED unless a dry run. */
export async function getWorldInfoPrompt(scanChat: string[], maxContext: number, isDryRun = false, globalScanData?: Partial<WIGlobalScanData>) {
  const activated = await checkWorldInfo(scanChat, maxContext, isDryRun, globalScanData);
  if (!isDryRun && activated.allActivatedEntries.size > 0) await eventSource.emit(event_types.WORLD_INFO_ACTIVATED, [...activated.allActivatedEntries.values()]);
  return {
    worldInfoString: activated.worldInfoBefore + activated.worldInfoAfter,
    worldInfoBefore: activated.worldInfoBefore,
    worldInfoAfter: activated.worldInfoAfter,
    worldInfoExamples: activated.EMEntries ?? [],
    worldInfoDepth: activated.WIDepthEntries ?? [],
    anBefore: activated.ANBeforeEntries ?? [],
    anAfter: activated.ANAfterEntries ?? [],
    outletEntries: activated.outletEntries ?? {},
  };
}

/** ST getSortedEntries(): every entry of the lorebooks in play, in scan order. */
export async function getSortedEntries(): Promise<unknown[]> {
  const session = st.session;
  return session ? session.sortedLoreEntries() : [];
}

/** ST moveWorldInfoEntry: moves (or copies) an entry to the end of another lorebook. */
export async function moveWorldInfoEntry(sourceName: string, targetName: string, uid: number | string, { deleteOriginal = true } = {}): Promise<boolean> {
  if (sourceName === targetName) return false;
  if (!worldNames.includes(sourceName)) { toastr()?.error(`Source lorebook '${sourceName}' not found.`); return false; }
  if (!worldNames.includes(targetName)) { toastr()?.error(`Target lorebook '${targetName}' not found.`); return false; }
  const entryUidString = String(uid);
  try {
    const sourceData = structuredClone(await loadWorldInfo(sourceName)) as any;
    const targetData = structuredClone(await loadWorldInfo(targetName)) as any;
    if (!sourceData?.entries) { toastr()?.error(`Failed to load data for source lorebook '${sourceName}'.`); return false; }
    if (!targetData?.entries) { toastr()?.error(`Failed to load data for target lorebook '${targetName}'.`); return false; }
    if (!sourceData.entries[entryUidString]) { toastr()?.error(`Entry not found in source lorebook '${sourceName}'.`); return false; }
    const entryToMove = structuredClone(sourceData.entries[entryUidString]);
    const newUid = freeUid(targetData.entries);
    if (newUid === null || newUid === undefined) return false;
    entryToMove.uid = newUid;
    entryToMove.displayIndex = Object.values(targetData.entries).reduce((max: number, e: any) => Math.max(max, e.displayIndex ?? -1), -1) + 1;
    targetData.entries[newUid] = entryToMove;
    if (deleteOriginal) {
      delete sourceData.entries[entryUidString];
      if (sourceData.originalData?.entries) sourceData.originalData.entries = sourceData.originalData.entries.filter((e: any) => String(e.id) !== entryUidString);
    }
    await saveWorldInfo(targetName, targetData);
    await saveWorldInfo(sourceName, sourceData);
    toastr()?.success(deleteOriginal ? `Entry moved successfully from '${sourceName}' to '${targetName}'.` : `Entry copied successfully to '${targetName}'.`);
    return true;
  } catch (error) {
    toastr()?.error(`An unexpected error occurred while moving the entry: ${(error as Error).message}`);
    return false;
  }
}

// ---- regex/engine.js ------------------------------------------------------------------------------

const SCRIPT_TYPES = { GLOBAL: 0, SCOPED: 1, PRESET: 2 } as const;
const SCRIPT_TYPE_UNKNOWN = -1;

/** ST getScriptsByType: the global, the character's or the preset's regex scripts. */
export function getScriptsByType(scriptType: number, { allowedOnly = false } = {}): any[] {
  switch (scriptType) {
    case SCRIPT_TYPE_UNKNOWN: return [];
    case SCRIPT_TYPES.GLOBAL: return st.settings?.regex ?? [];
    case SCRIPT_TYPES.SCOPED: {
      const avatar = st.character?.avatar;
      if (allowedOnly && !(st.settings?.allowedRegex ?? []).includes(String(avatar))) return [];
      const scoped = (st.character?.data.extensions as any)?.regex_scripts;
      return Array.isArray(scoped) ? scoped : [];
    }
    case SCRIPT_TYPES.PRESET: {
      if (allowedOnly && !(st.settings?.allowedPresetRegex ?? []).includes(String(st.presetName))) return [];
      const scripts = (st.preset?.extensions as any)?.regex_scripts;
      return Array.isArray(scripts) ? scripts : [];
    }
    default:
      console.warn(`getScriptsByType: Invalid script type ${scriptType}`);
      return [];
  }
}

export function getRegexScripts(options = { allowedOnly: false }): any[] {
  return Object.values(SCRIPT_TYPES).flatMap(type => getScriptsByType(type, options));
}

/** ST saveScriptsByType: replaces the global, the character's or the preset's regex scripts. */
export async function saveScriptsByType(scripts: any[], scriptType: number): Promise<void> {
  switch (scriptType) {
    case SCRIPT_TYPES.GLOBAL: {
      await st.saveSettings({ regex: scripts });
      break;
    }
    case SCRIPT_TYPES.SCOPED: {
      const avatar = st.character?.avatar;
      if (!avatar) break;
      const { writeExtensionField } = await import('./data');
      await writeExtensionField(avatar, 'regex_scripts', scripts);
      break;
    }
    case SCRIPT_TYPES.PRESET: {
      const preset = st.preset;
      if (!preset || !st.presetName) break;
      ((preset.extensions ??= {}) as any).regex_scripts = scripts;
      const { savePresetData } = await import('./data');
      await savePresetData(st.presetName, preset);
      break;
    }
    default:
      console.warn(`saveScriptsByType: Invalid script type ${scriptType}`);
  }
}

// ---- openai.js / instruct-mode.js -------------------------------------------------------------------

/** ST parseExampleIntoIndividual: one `<START>` block as example messages. */
export function parseExampleIntoIndividual(messageExampleString: string, appendNamesForGroup = true): Array<{ role: string; content: string; name: string }> {
  const groupBotNames = (st.session?.config.groupNames ?? []).map(name => `${name}:`);
  const result: Array<{ role: string; content: string; name: string }> = [];
  const tmp = String(messageExampleString ?? '').split('\n');
  let curMsgLines: string[] = [];
  let inUser = false, inBot = false;
  const user = name1(), char = name2();
  let botName = char;
  const addMsg = (name: string, role: string, systemName: string) => {
    let parsed = curMsgLines.join('\n').replace(name + ':', '').trim();
    if (appendNamesForGroup && st.groupId && ['example_user', 'example_assistant'].includes(systemName)) parsed = `${name}: ${parsed}`;
    result.push({ role, content: parsed, name: systemName });
    curMsgLines = [];
  };
  for (let i = 1; i < tmp.length; i++) {
    const cur = tmp[i];
    if (cur.startsWith(user + ':')) {
      inUser = true;
      if (inBot) addMsg(botName, 'system', 'example_assistant');
      inBot = false;
    } else if (cur.startsWith(char + ':') || groupBotNames.some(n => cur.startsWith(n))) {
      if (!cur.startsWith(char + ':') && groupBotNames.length) botName = cur.split(':')[0];
      inBot = true;
      if (inUser) addMsg(user, 'system', 'example_user');
      inUser = false;
    }
    curMsgLines.push(cur);
  }
  if (inUser) addMsg(user, 'system', 'example_user');
  else if (inBot) addMsg(botName, 'system', 'example_assistant');
  return result;
}

/** ST power-user.js instruct / context defaults: myTavern has no instruct templates (Chat Completion only). */
const names_behavior_types = { NONE: 'none', FORCE: 'force', ALWAYS: 'always' } as const;
const DEFAULT_INSTRUCT = {
  enabled: false, preset: 'Alpaca', input_sequence: '### Instruction:', input_suffix: '', output_sequence: '### Response:', output_suffix: '',
  system_sequence: '', system_suffix: '', last_system_sequence: '', first_input_sequence: '', first_output_sequence: '', last_input_sequence: '',
  last_output_sequence: '', story_string_prefix: '', story_string_suffix: '', stop_sequence: '', wrap: true, macro: true,
  names_behavior: names_behavior_types.FORCE, activation_regex: '', bind_to_context: false, user_alignment_message: '', system_same_as_user: false,
  separator_sequence: '', sequences_as_stop_strings: true,
};
const instruct = () => ({ ...DEFAULT_INSTRUCT, ...(powerUser().instruct ?? {}) });
const contextTemplate = () => ({ example_separator: '***', ...(powerUser().context ?? {}) });
const subNames = (text: string, n1: string, n2: string) => (st.session ? st.session.substitute(text, { user: n1, char: n2 } as any) : text);

function formatInstructModeSystemPrompt(systemPrompt: string): string {
  return systemPrompt || '';
}

function formatInstructModeExamples(mesExamplesArray: string[], n1: string, n2: string): string[] {
  const ins = instruct();
  const separator0 = contextTemplate().example_separator;
  const blockHeading = separator0 ? `${substituteParams(separator0)}\n` : '';
  if (ins.skip_examples) return mesExamplesArray.map(x => x.replace(/<START>\n/i, blockHeading));
  const includeNames = ins.names_behavior === names_behavior_types.ALWAYS;
  const includeGroupNames = !!st.groupId && ([names_behavior_types.ALWAYS, names_behavior_types.FORCE] as string[]).includes(ins.names_behavior);
  let inputPrefix = ins.input_sequence || '', outputPrefix = ins.output_sequence || '', inputSuffix = ins.input_suffix || '', outputSuffix = ins.output_suffix || '';
  if (ins.macro) {
    inputPrefix = subNames(inputPrefix, n1, n2).replace(/{{name}}/gi, n1);
    outputPrefix = subNames(outputPrefix, n1, n2).replace(/{{name}}/gi, n2);
    inputSuffix = subNames(inputSuffix, n1, n2).replace(/{{name}}/gi, n1);
    outputSuffix = subNames(outputSuffix, n1, n2).replace(/{{name}}/gi, n2);
    if (!inputSuffix && ins.wrap) inputSuffix = '\n';
    if (!outputSuffix && ins.wrap) outputSuffix = '\n';
  }
  const separator = ins.wrap ? '\n' : '';
  const formatted: string[] = [];
  for (const item of mesExamplesArray) {
    const cleaned = item.replace(/<START>/i, '{Example Dialogue:}').replace(/\r/gm, '');
    const blockExamples = parseExampleIntoIndividual(cleaned, includeGroupNames);
    if (blockExamples.length === 0) continue;
    if (blockHeading) formatted.push(blockHeading);
    for (const example of blockExamples) {
      const includeThisName = !includeGroupNames && (includeNames || (ins.names_behavior === names_behavior_types.FORCE && example.name == 'example_user'));
      const isUser = example.name == 'example_user';
      const content = includeThisName ? `${isUser ? n1 : n2}: ${example.content}` : example.content;
      formatted.push([isUser ? inputPrefix : outputPrefix, content + (isUser ? inputSuffix : outputSuffix)].filter(x => x).join(separator));
    }
  }
  return formatted.length === 0 ? mesExamplesArray.map(x => x.replace(/<START>\n/i, blockHeading)) : formatted;
}

function formatInstructModePrompt(name: string, isImpersonate: boolean, promptBias: string, n1: string, n2: string, isQuiet: boolean, isQuietToLoud: boolean, customInstruct: any = null): string {
  const ins = structuredClone(customInstruct ?? instruct());
  const includeNames = !!name && (ins.names_behavior === names_behavior_types.ALWAYS || (!!st.groupId && ins.names_behavior === names_behavior_types.FORCE)) && !(isQuiet && !isQuietToLoud);
  const getSequence = () => {
    if (isImpersonate) return ins.last_input_sequence || ins.input_sequence;
    if (isQuiet && !isQuietToLoud) return ins.last_system_sequence || ins.output_sequence;
    return ins.last_output_sequence || ins.output_sequence;
  };
  let sequence = getSequence() || '';
  let nameFiller = '';
  if (includeNames && ins.last_output_sequence && ins.output_sequence && sequence === ins.last_output_sequence && /\s$/.test(ins.output_sequence) && !/\s$/.test(ins.last_output_sequence)) {
    nameFiller = ins.output_sequence.slice(-1);
  }
  if (ins.macro) sequence = subNames(sequence, n1, n2).replace(/{{name}}/gi, name || 'System');
  const separator = ins.wrap ? '\n' : '';
  let text = includeNames ? (separator + sequence + separator + nameFiller + `${name}:`) : (separator + sequence);
  if (isQuiet && separator) text = text.slice(separator.length);
  if (!isImpersonate && promptBias) text += includeNames ? promptBias : (separator + promptBias.trimStart());
  return (ins.wrap ? text.trimEnd() : text) + (includeNames ? '' : separator);
}

// ---- install --------------------------------------------------------------------------------------

export function installParityExports(extend: Extend): void {
  extend('script.js', {
    setExternalAbortController,
    get isChatSaving() { return !!st.session?.isSaving; },
    saveCharacterDebounced,
    extractMessageBias,
    getBiasStrings,
    setGenerationProgress,
    cleanUpMessage,
    reloadMarkdownProcessor,
    createRawPrompt,
    getSlideToggleOptions: () => ({ miliseconds: animationDuration() * 1.5, transitionFunction: animationDuration() > 0 ? 'ease-in-out' : 'step-start' }),
    cancelDebouncedChatSave: () => st.session?.cancelPendingSave(),
    processCommands,
    doNavbarIconClick,
    get itemizedPrompts() { return itemized.itemizedPrompts; },
    itemizedParams: itemized.itemizedParams,
    findItemizedPromptSet: itemized.findItemizedPromptSet,
    promptItemize: itemized.promptItemize,
    loadItemizedPrompts: itemized.loadItemizedPrompts,
    saveItemizedPrompts: itemized.saveItemizedPrompts,
    replaceItemizedPromptText: itemized.replaceItemizedPromptText,
    deleteItemizedPrompts: itemized.deleteItemizedPrompts,
    clearItemizedPrompts: itemized.clearItemizedPrompts,
  });
  extend('scripts/itemized-prompts.js', {
    get itemizedPrompts() { return itemized.itemizedPrompts; },
    loadItemizedPrompts: itemized.loadItemizedPrompts,
    saveItemizedPrompts: itemized.saveItemizedPrompts,
    replaceItemizedPromptText: itemized.replaceItemizedPromptText,
    deleteItemizedPrompts: itemized.deleteItemizedPrompts,
    clearItemizedPrompts: itemized.clearItemizedPrompts,
    itemizedParams: itemized.itemizedParams,
    findItemizedPromptSet: itemized.findItemizedPromptSet,
    promptItemize: itemized.promptItemize,
    initItemizedPrompts: () => {},
    swapItemizedPrompts: itemized.swapItemizedPrompts,
    deleteItemizedPromptForMessage: itemized.deleteItemizedPromptForMessage,
  });
  extend('scripts/utils.js', {
    loadFileToDocument,
    getReadableText: converters.getReadableText,
    getFileBuffer: converters.getFileBuffer,
    extractTextFromPDF: converters.extractTextFromPDF,
    extractTextFromHTML: converters.extractTextFromHTML,
    extractTextFromMarkdown: converters.extractTextFromMarkdown,
    extractTextFromEpub: converters.extractTextFromEpub,
    extractTextFromOffice: converters.extractTextFromOffice,
  });
  // the Data Bank and file attachments (ST chats.js), its scrapers and drag-and-drop helper
  extend('scripts/chats.js', {
    getDataBankAttachments: dataBank.getDataBankAttachments,
    getDataBankAttachmentsForSource: dataBank.getDataBankAttachmentsForSource,
    uploadFileAttachmentToServer: dataBank.uploadFileAttachmentToServer,
    uploadFileAttachment: dataBank.uploadFileAttachment,
    getFileAttachment: dataBank.getFileAttachment,
    deleteAttachment: dataBank.deleteAttachment,
    deleteFileFromServer: dataBank.deleteFileFromServer,
    deleteMediaFromServer: dataBank.deleteMediaFromServer,
    registerFileConverter: dataBank.registerFileConverter,
  });
  extend('scripts/scrapers.js', { ScraperManager, initScrapers });
  // ST's secrets client over ST's secrets API (/api/secrets/…)
  extend('scripts/secrets.js', {
    SECRET_KEYS: secrets.SECRET_KEYS,
    secret_state: secrets.secret_state,
    writeSecret: secrets.writeSecret,
    deleteSecret: secrets.deleteSecret,
    readSecretState: secrets.readSecretState,
    findSecret: secrets.findSecret,
    rotateSecret: secrets.rotateSecret,
    renameSecret: secrets.renameSecret,
    canViewSecrets: secrets.canViewSecrets,
    updateSecretDisplay: secrets.updateSecretDisplay,
    getSecretLabelById: secrets.getSecretLabelById,
    initSecrets: secrets.initSecrets,
  });
  extend('scripts/dragdrop.js', { DragAndDropHandler });
  extend('scripts/f-localStorage.js', localStorageExports);
  extend('scripts/loader.js', { showLoader, hideLoader });
  extend('scripts/util/AccountStorage.js', { accountStorage });
  extend('scripts/sse-stream.js', { default: EventSourceStream, SmoothEventSourceStream, getEventSourceStream });
  extend('scripts/macros/macro-system.js', { macros, MacroCategory, MacroValueType, initRegisterMacros: () => {} });
  extend('scripts/macros/engine/MacroRegistry.js', { MacroRegistry, MacroCategory, MacroValueType });
  extend('scripts/macros/engine/MacroEngine.js', { MacroEngine });
  extend('scripts/macros/engine/MacroLexer.js', { MACRO_IDENTIFIER_PATTERN, MACRO_VARIABLE_SHORTHAND_PATTERN });
  extend('scripts/slash-commands.js', { promptQuietForLoudResponse });
  extend('scripts/slash-commands/SlashCommandBreakController.js', { SlashCommandBreakController });
  extend('scripts/slash-commands/SlashCommandNamedArgumentAssignment.js', { SlashCommandNamedArgumentAssignment: SyntaxArgument });
  extend('scripts/slash-commands/SlashCommandUnnamedArgumentAssignment.js', { SlashCommandUnnamedArgumentAssignment: SyntaxArgument });
  extend('scripts/slash-commands/SlashCommandBreak.js', { SlashCommandBreak: SyntaxBreak });
  extend('scripts/slash-commands/SlashCommandBreakPoint.js', { SlashCommandBreakPoint: SyntaxBreakpoint });
  extend('scripts/slash-commands/SlashCommandExecutor.js', { SlashCommandExecutor: SyntaxCommand });
  extend('scripts/slash-commands/SlashCommandParserError.js', { SlashCommandParserError: StscriptParserError });
  extend('scripts/bookmarks.js', { createBranch, branchChat });
  extend('scripts/world-info.js', { checkWorldInfo, getWorldInfoPrompt, getSortedEntries, moveWorldInfoEntry });
  extend('scripts/extensions/regex/engine.js', { getScriptsByType, getRegexScripts, saveScriptsByType, SCRIPT_TYPES, SCRIPT_TYPE_UNKNOWN });
  extend('scripts/openai.js', { parseExampleIntoIndividual });
  extend('scripts/instruct-mode.js', { names_behavior_types, formatInstructModeSystemPrompt, formatInstructModeExamples, formatInstructModePrompt });
  extend('scripts/textgen-settings.js', {
    textgen_types: textgen.textgen_types, textgenerationwebui_settings: textgen.textgenerationwebui_settings, isJsonSchemaSupported: textgen.isJsonSchemaSupported,
    APHRODITE_DEFAULT_ORDER: textgen.APHRODITE_DEFAULT_ORDER, SERVER_INPUTS: textgen.SERVER_INPUTS, MANCER_SERVER: textgen.MANCER_SERVER,
    TOGETHERAI_SERVER: textgen.TOGETHERAI_SERVER, INFERMATICAI_SERVER: textgen.INFERMATICAI_SERVER, DREAMGEN_SERVER: textgen.DREAMGEN_SERVER,
    OPENROUTER_SERVER: textgen.OPENROUTER_SERVER, FEATHERLESS_SERVER: textgen.FEATHERLESS_SERVER,
  });
  itemized.initItemizedPrompts();
  // ST's per-chat token cache, kept between visits
  initTokenStore();
  // ST loads a chat's itemized prompts before CHAT_CHANGED reaches extensions; a chat's own generation
  // starts a fresh abort controller, so one an extension set no longer answers the stop button
  eventSource.on(event_types.CHAT_CHANGED, () => itemized.loadItemizedPrompts(st.session?.file));
  eventSource.on(event_types.GENERATION_STARTED, (_type: string, options: { signal?: AbortSignal } = {}) => {
    if (!(externalAbortController && options?.signal)) externalAbortController = null;
  });
}
