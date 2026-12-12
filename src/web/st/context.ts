/**
 * `SillyTavern.getContext()` backed by myTavern. Values that ST keeps as live module state
 * (chat, chatMetadata, characters, extensionSettings, extensionPrompts) are the live objects.
 */
import { addLocaleData, currentLanguage, translate, translateTemplate } from '../i18n';
import lodash from 'lodash';
import DOMPurify from 'dompurify';
import showdown from 'showdown';
import YAML from 'yaml';
import { RegexPlacement } from '@core/st/types';
import { convertCharacterBook } from '@core/st/card';
import { countTokens, tokenizers } from '@core/tokens';
import type { ChatSession } from '@core/session';
import { sourceEndpoint, sourceOf, usesProxy } from '@core/llm/connections';
import { postProcess, postProcessingAllowsTools, type PostProcessing } from '@core/prompt/postprocess';
import { getTextTokens, encodeTextAsync, activeTokenizerModel } from './tokenizers';
import { countTokensAsync } from './token-counts';
import type { AgentTool } from '@core/agent/tools';
import { ToolRegistry } from '@core/agent/registry';
import { promptState as st, chat, chatMetadata, extensionSettings, powerUser, name1, name2 } from './state';
import { eventSource, event_types } from './bus';
import { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup } from './popup';
import { messageFormatting, getConverter, hljs } from './format';
import { chatRenderer, getThumbnailUrl } from './chat-dom';
import { executeGuardedSlashCommands, SlashCommandParser, Closure, Scope, SlashCommandAbortController, SlashCommandClosureResult, registerSlashCommand } from './slash';
import { showFontAwesomePicker } from './icon-picker';
import { ConnectionManagerRequestService } from './connection-manager';
import { ChatCompletionService } from './chat-completion-service';
import { renderExtensionTemplateAsync, renderExtensionTemplate } from './templates';
import { addSwipe, ensureSwipes, selectSwipe, syncSwipe } from '@core/st/chat';
import { getOneCharacter, unshallowCharacter } from './data';
import { api, checkAccess } from '../api';
import { CHAT_MESSAGES } from '@core/agent/permissions';
import { PARSER_FLAG } from '@core/stscript-model';
import { SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, SlashCommandEnumValue, ARGUMENT_TYPE, enumTypes } from '@core/stscript-command';
import { slashCommandReturnHelper } from './slash-return';
import { loadWorldInfo, saveWorldInfo, worldNames, presetNames, openaiSettings, openaiSettingNames, presetObject, savePresetKeepingSettings, loadPresetData, savePresetData, deletePresetData, writeExtensionField, refreshWorldNames } from './data';
import { humanizedDateTime, uuidv4 } from './util';
import { generateQuietPrompt } from './quiet-prompt';
import { extensionApi } from './extensions';
import { loader } from './action-loader';
import { MessageFormatter } from './message-formatter';
import { attachReplyImages, renderMessageMedia } from './message-media';
import { tab } from './tab';
import { shell, tasks } from './shell';
import { appOfFunction, frameOfFunction } from './apps';
import { permissions, setToolOwners } from './permissions';
import { files } from './files';
import { preview } from './preview';
import { storeToolPictures } from './tool-pictures';
import {
  swipe, swipe_left, swipe_right, showSwipeButtons, hideSwipeButtons, refreshSwipeButtons, isSwipingAllowed, swipeState,
  ensureMessageMediaIsArray, getMediaDisplay, getMediaIndex, scrollOnMediaLoad, getCharacterSource, importFromExternalUrl, importTags,
  getReasoningTemplateByName, openThirdPartyExtensionMenu, installChatSaveBridge,
} from './st-compat';
import { streamingProcessor } from './streaming-processor';

// ---- custom macros (registerMacro) ------------------------------------------------------------

import { customMacros } from './custom-macros';
import { macros } from './macro-registry';
import { accountStorage, setAccountStorageSaver } from './account-storage';
import { abortExternalController, getWorldInfoPrompt } from './st-parity';
export { customMacros };

function registerMacro(key: string, value: string | ((...a: any[]) => unknown), _description?: string): void {
  customMacros.set(String(key).toLowerCase(), (args, raw) => (typeof value === 'function' ? String(value(raw, ...args) ?? '') : String(value)));
}

function unregisterMacro(key: string): void {
  customMacros.delete(String(key).toLowerCase());
}

// ---- function tools (ToolManager) → myTavern agent tools --------------------------------------

export const functionTools = new ToolRegistry();
// what a tool does is counted to the app that registered it (st/permissions.ts)
functionTools.resolveOwner = tool => {
  const frame = frameOfFunction(tool.action);
  if (frame?.contentWindow) watchToolFrame(tool.action, frame.contentWindow);
  return appOfFunction(tool.action);
};
// A tool made in a frame (a Tavern Helper script's or a message's) goes when the frame does: the script
// has unloaded, for example because another chat was opened or the card was deleted. A removed frame's
// window reads as closed.
const toolFrames = new WeakMap<Function, Window>();
let frameWatch: MutationObserver | null = null;
function watchToolFrame(action: Function, win: Window): void {
  toolFrames.set(action, win);
  if (frameWatch) return;
  frameWatch = new MutationObserver(records => {
    if (!records.some(r => r.removedNodes.length)) return;
    functionTools.prune(t => !!toolFrames.get(t.action)?.closed);
    if (!functionTools.tools.some(t => toolFrames.has(t.action))) { frameWatch?.disconnect(); frameWatch = null; }
  });
  frameWatch.observe(document.documentElement, { childList: true, subtree: true });
}
setToolOwners(name => functionTools.ownerOf(name));
export function scriptAgentTools(): AgentTool[] {
  // inline pictures a tool returns are stored, so the chat keeps links (tool-pictures.ts)
  return functionTools.agentTools().map(t => ({ ...t, run: async (args, host) => storeToolPictures(await t.run(args, host)), formatMessage: async args => {
    const message = await functionTools.formatToolCallMessage(t.name, args);
    if (message) (window as any).toastr?.info(message);
    return message;
  } }));
}
export const ToolManager = Object.assign(functionTools, {
  isToolCallingSupported: () => {
    const s = st.settings;
    const p = s?.profiles.find(x => x.id === s.activeProfile);
    return (s?.toolMode ?? 'native') !== 'off' && postProcessingAllowsTools((p?.postProcessing || 'none') as PostProcessing);
  },
  canPerformToolCalls: (type: string) => !['impersonate', 'quiet', 'continue'].includes(type) && ToolManager.isToolCallingSupported(),
  RECURSE_LIMIT: 5,
});

// ---- presets (getPresetManager) -----------------------------------------------------------------

let detachedSelect: any;
/** A select outside the page: React renders the preset dropdown from presetNames. */
const presetSelect = () => (detachedSelect ??= (window as any).jQuery?.('<select></select>'));

function presetManager(_apiId = 'openai') {
  return {
    apiId: 'openai',
    getAllPresets: () => [...presetNames],
    // ST: openai_settings and openai_setting_names themselves, which extensions change in place
    getPresetList: () => ({ presets: openaiSettings, preset_names: openaiSettingNames }),
    getSelectedPresetName: () => st.presetName,
    getSelectedPreset: () => presetNames.indexOf(st.presetName),
    findPreset: (name: string) => (presetNames.includes(name) ? name : undefined),
    selectPreset: (value: string) => void st.saveSettings({ presetName: String(value) }, { reload: true }),
    getCompletionPresetByName: (name: string) => presetObject(name),
    getPresetSettings: async (name: string) => loadPresetData(name),
    // extensions save the presets they changed in place: myTavern's own prompt settings stay
    savePreset: async (name: string, data: any) => savePresetKeepingSettings(name, data ?? st.preset),
    // ST: the preset dropdown, which extensions add a new preset's option to; myTavern's lists its presets itself
    get select() { return presetSelect(); },
    deletePreset: async (name: string) => deletePresetData(name),
    /** ST: renames the selected preset (the events are the preset panel's) */
    renamePreset: async (newName: string) => {
      const oldName = st.presetName;
      if (String(oldName).localeCompare(String(newName), undefined, { sensitivity: 'base' }) === 0) throw new Error('New name must be different from old name');
      const { renamePreset } = await import('./data');
      if (!(await renamePreset(oldName, newName))) throw new Error('Preset could not be renamed');
    },
  };
}

/** ST's oai_settings for the active connection + preset */
export function chatCompletionSettings(): Record<string, any> {
  const s = st.settings;
  const p = s?.profiles.find(x => x.id === s.activeProfile);
  const preset: any = st.preset ?? {};
  const source = p ? sourceOf(p).id : 'custom';
  return {
    ...preset,
    preset_settings_openai: st.presetName,
    chat_completion_source: source,
    custom_url: p?.baseUrl ?? '',
    custom_model: p?.model ?? '',
    openai_model: p?.model ?? '',
    claude_model: p?.model ?? '',
    // ST keeps each source's model under a name of its own, which extensions read by the source in use
    google_model: p?.model ?? '',
    deepseek_model: p?.model ?? '',
    moonshot_model: p?.model ?? '',
    siliconflow_model: p?.model ?? '',
    xai_model: p?.model ?? '',
    zai_model: p?.model ?? '',
    reverse_proxy: p && sourceOf(p).proxy && usesProxy(p) ? p.baseUrl : '',
    ...(p && sourceOf(p).id === 'siliconflow' ? { siliconflow_endpoint: sourceEndpoint(p)?.id === 'global' ? 'global' : 'cn' } : {}),
    ...(p && sourceOf(p).id === 'zai' ? { zai_endpoint: sourceEndpoint(p)?.id.startsWith('coding') ? 'coding' : 'common' } : {}),
    proxy_password: '',
    temp_openai: preset.temperature,
    freq_pen_openai: preset.frequency_penalty,
    pres_pen_openai: preset.presence_penalty,
    top_p_openai: preset.top_p,
    top_k_openai: preset.top_k,
    openai_max_context: preset.openai_max_context,
    openai_max_tokens: preset.openai_max_tokens,
    stream_openai: preset.stream_openai !== false,
    custom_prompt_post_processing: p?.postProcessing ?? '',
    custom_include_body: JSON.stringify(p?.extraBody ?? {}),
    custom_include_headers: JSON.stringify(p?.extraHeaders ?? {}),
    custom_exclude_body: JSON.stringify(p?.excludeBody ?? []),
    bypass_status_check: !!p?.bypassStatusCheck,
    show_external_models: !!p?.showExternalModels,
    openrouter_model: p?.model ?? '',
    openrouter_use_fallback: !!p?.openrouterUseFallback,
    openrouter_providers: [...(p?.openrouterProviders ?? [])],
    openrouter_allow_fallbacks: p?.openrouterAllowFallbacks ?? true,
    openrouter_quantizations: [...(p?.openrouterQuantizations ?? [])],
    sort_models: st.settings?.sortModels ?? 'alphabetically',
    group_models: !!st.settings?.groupModels,
  };
}

// ---- misc helpers ---------------------------------------------------------------------------------

/** ST's SimpleMutex (scripts/util/SimpleMutex.js): `update()` runs the callback unless a previous run is still going. */
export class SimpleMutex {
  isBusy = false;
  constructor(public callback: (...args: any[]) => unknown = () => {}) {}
  async update(...args: any[]): Promise<void> {
    if (this.isBusy) return;
    try {
      this.isBusy = true;
      await this.callback(...args);
    } finally {
      this.isBusy = false;
    }
  }
}

/**
 * ST's reloadChatMutex: extensions read `isBusy` to tell a chat being reloaded from one being changed. It is
 * busy during every reload the context starts, each of which runs (ST drops one asked for during another).
 */
export const reloadChatMutex = new SimpleMutex(() => st.reloadChat());
let reloads = 0;
async function reloadCurrentChat(): Promise<void> {
  reloads++;
  reloadChatMutex.isBusy = true;
  try {
    await st.reloadChat();
  } finally {
    if (!--reloads) reloadChatMutex.isBusy = false;
  }
}

/** ST's ModuleWorkerWrapper (SimpleMutex): `update()` runs the callback unless a previous run is still going. */
export class ModuleWorkerWrapper {
  private busy = false;
  constructor(private callback: (...args: any[]) => unknown) {}
  async update(...args: any[]): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.callback(...args);
    } finally {
      this.busy = false;
    }
  }
}


function substituteParams(content: string, _n1?: string, n2?: string, original?: string, _group?: string, _replaceCard = true, additional: Record<string, any> = {}, post?: (t: string) => string): string {
  const s = st.session;
  if (!s || typeof content !== 'string') return content;
  const custom = new Map(s.macroEnv().custom ?? []);
  for (const [k, v] of Object.entries(additional ?? {})) custom.set(k.toLowerCase(), (args: string[], raw: string) => String(typeof v === 'function' ? v(raw, ...args) : v));
  let out = s.substitute(content, { ...(n2 ? { char: n2 } : {}), ...(original !== undefined ? { original } : {}), custom });
  if (post) out = post(out);
  return out;
}

function getCharacterCardFields() {
  const d = st.character?.data;
  const persona = st.session?.config.persona?.description ?? '';
  return {
    system: d?.system_prompt ?? '',
    mesExamples: d?.mes_example ?? '',
    description: d?.description ?? '',
    personality: d?.personality ?? '',
    persona,
    scenario: d?.scenario ?? '',
    jailbreak: d?.post_history_instructions ?? '',
    version: d?.character_version ?? '',
    charDepthPrompt: (d?.extensions?.depth_prompt as any)?.prompt ?? '',
    creatorNotes: d?.creator_notes ?? '',
  };
}

async function sendSystemMessage(_type: string, text: string, extra: Record<string, unknown> = {}) {
  const s = st.session;
  if (!s) return;
  await s.addMessage({ name: 'SillyTavern System', is_user: false, is_system: true, send_date: new Date().toISOString(), mes: String(text ?? ''), extra: { type: 'generic', isSmallSys: false, ...extra } as any }, { emit: false });
}

/**
 * ST generateRaw: exactly the given messages (no preset, chat history or world info) on the current
 * connection. As in ST, the message objects are kept (macros substituted in place) through
 * CHAT_COMPLETION_PROMPT_READY and CHAT_COMPLETION_SETTINGS_READY, so a hook can recognise its own
 * request; the stop button cancels it. Raw requests read no chat state, so they do not take the
 * session's prompt-preparation lock and may run beside a generation.
 */
/** The text of a raw generation and the options it was read from (ST's positional or named arguments). */
async function generateRawText(args: any[]): Promise<{ text: string; opts: any }> {
  const named = typeof args[0] === 'object' && args[0] !== null && !Array.isArray(args[0]);
  const [prompt = '', , , , systemPrompt = '', responseLength = null, , prefill = '', jsonSchema = null] = named ? [] : args;
  const opts = named ? args[0] : { prompt, systemPrompt, responseLength, prefill, jsonSchema };
  const { requestSession } = await import('../store');
  const s = await requestSession();
  const messages: any[] = typeof opts.prompt === 'string' || opts.prompt === undefined ? [{ role: 'user', content: String(opts.prompt ?? '').trim() }] : opts.prompt;
  if (!Array.isArray(messages) || (!messages.length && !opts.systemPrompt)) throw new Error('No messages provided');
  for (const m of messages) if (typeof m.content === 'string' || m.content === undefined) m.content = s.substitute(m.content ?? '');
  if (opts.systemPrompt) messages.unshift({ role: 'system', content: s.substitute(String(opts.systemPrompt)) });
  if (opts.prefill) messages.push({ role: 'assistant', content: s.substitute(String(opts.prefill)) });
  const promptReady = { chat: messages, dryRun: false };
  await eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY, promptReady);
  const length = Number(opts.responseLength);
  // `stop`: the stop strings of /genraw (ST's ephemeral stopping strings)
  const stop = Array.isArray(opts.stop) && opts.stop.length ? { stop: opts.stop.map(String) } : {};
  const ready = await s.prepareRequest(promptReady.chat, 'quiet', opts.jsonSchema ?? undefined, { ...(length > 0 ? { max_tokens: length } : {}), ...stop });
  const controller = new AbortController();
  const offStop = eventSource.on(event_types.GENERATION_STOPPED, () => controller.abort());
  let text = '';
  try {
    const sent = postProcess(ready.messages, s.config.postProcessing, { charName: s.charName, userName: s.config.userName }, false);
    for await (const ev of s.streamFn({ ...ready.request, messages: sent }, controller.signal, { source: 'script' })) {
      if (ev.type === 'text') text += ev.delta;
      else if (ev.type === 'error') throw new Error(ev.message);
    }
    controller.signal.throwIfAborted();
  } finally {
    offStop();
  }
  return { text, opts };
}

export async function generateRaw(...args: any[]): Promise<any> {
  const { text, opts } = await generateRawText(args);
  if (opts.jsonSchema) {
    try { return JSON.parse(text); } catch { return text; }
  }
  if (!text.trim()) throw new Error('No message generated');
  return text.trim();
}

/** ST generateRawData: the response data instead of its text (read it with extractMessageFromData). */
async function generateRawData(opts: Record<string, unknown> = {}): Promise<any> {
  const { text } = await generateRawText([opts]);
  return { choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] };
}

/** ST Generate(type, options, dryRun) */
async function generate(type: string = 'normal', opts: any = {}, dryRun = false): Promise<any> {
  const s = st.session;
  if (!s) return;
  if (dryRun) return s.preview();
  if (type === 'quiet') return s.generate('quiet', { quietPrompt: opts.quiet_prompt ?? opts.quietPrompt, quietToLoud: opts.quietToLoud, skipWIAN: opts.skipWIAN });
  return s.generate((type || 'normal') as any, { quietPrompt: opts.quiet_prompt, automatic_trigger: opts.automatic_trigger, forceChid: opts.force_chid, signal: opts.signal });
}

function updateMessageBlock(messageId: number, message: any, { rerenderMessage = true } = {}) {
  const el = chatRenderer.messageElement(messageId);
  if (!el) return;
  if (rerenderMessage) {
    const text = message?.extra?.display_text ?? message?.mes ?? '';
    el.querySelector('.mes_text')!.innerHTML = messageFormatting(text, message.name, !!message.is_system, !!message.is_user, messageId);
  }
}

export function buildContext(): Record<string, any> {
  const ctx: Record<string, any> = {
    accountStorage,
    get chat() {
      return chat();
    },
    get characters() {
      return st.characters;
    },
    get groups() { return st.groups; },
    get name1() {
      return name1();
    },
    get name2() {
      return name2();
    },
    get characterId() {
      return st.thisChid === undefined ? undefined : String(st.thisChid);
    },
    get this_chid() {
      return st.thisChid;
    },
    get groupId() { return st.groupId; },
    get chatId() {
      return st.session?.file;
    },
    getCurrentChatId: () => st.session?.file,
    // omitContentType: for FormData bodies, whose multipart boundary the browser writes itself
    getRequestHeaders: ({ omitContentType = false }: { omitContentType?: boolean } = {}): Record<string, string> =>
      omitContentType ? { 'X-CSRF-Token': 'disabled' } : { 'Content-Type': 'application/json', 'X-CSRF-Token': 'disabled' },
    reloadCurrentChat,
    renameChat: async (oldName: string, newName: string) => { const { renameChat } = await import('../store'); await renameChat(oldName, newName); },
    saveSettingsDebounced: () => saveSTSettingsDebounced(),
    saveSettings: () => saveSTSettings(),
    get onlineStatus() {
      return st.onlineStatus;
    },
    get maxContext() {
      return st.session?.config.maxContext ?? 0;
    },
    get chatMetadata() {
      return chatMetadata();
    },
    streamingProcessor,
    eventSource: {
      on: eventSource.on.bind(eventSource),
      once: eventSource.once.bind(eventSource),
      emit: eventSource.emit.bind(eventSource),
      emitAndWait: eventSource.emit.bind(eventSource),
      removeListener: eventSource.off.bind(eventSource),
      makeFirst: eventSource.makeFirst.bind(eventSource),
      makeLast: eventSource.makeLast.bind(eventSource),
    },
    eventTypes: event_types,
    event_types,
    addOneMessage: (mes: any, opts: any = {}) => {
      const id = typeof opts.forceId === 'number' ? opts.forceId : chat().indexOf(mes) !== -1 ? chat().indexOf(mes) : chat().length - 1;
      if (opts.type === 'swipe') chatRenderer.updated(id);
      else chatRenderer.added(id);
      return (window as any).jQuery(`#chat > .mes[mesid="${id}"]`);
    },
    deleteLastMessage: async () => {
      await checkAccess(CHAT_MESSAGES, 'delete');
      const s = st.session;
      if (s?.messages.length) await s.deleteMessages(s.messages.length - 1, 1);
    },
    generate,
    Generate: generate,
    sendStreamingRequest: async (_type: string, data: any, options: any = {}) => {
      if (!st.settings) throw new Error('No connection selected');
      return ChatCompletionService.sendRequest(ChatCompletionService.createRequestData({ ...data, messages: data.messages ?? (Array.isArray(data.prompt) ? data.prompt : [{ role: 'user', content: data.prompt ?? '' }]), stream: true }), true, options.signal);
    },
    sendGenerationRequest: async (_type: string, data: any, options: any = {}) => {
      if (!st.settings) throw new Error('No connection selected');
      return ChatCompletionService.sendRequest(ChatCompletionService.createRequestData({ ...data, messages: data.messages ?? (Array.isArray(data.prompt) ? data.prompt : [{ role: 'user', content: data.prompt ?? '' }]), stream: false }), false, options.signal);
    },
    // ST stopGeneration: also aborts what an extension set with setExternalAbortController
    stopGeneration: () => {
      const s = st.session;
      const was = !!(s?.generating || s?.groupBusy);
      s?.stop();
      return abortExternalController() || was;
    },
    tokenizers,
    getTextTokens,
    getTokenCountAsync: async (text: string, padding = 0) => (await countTokensAsync(String(text ?? ''))) + padding,
    getTokenCount: (text: string, padding = 0) => countTokens(String(text ?? '')) + padding,
    get extensionPrompts() {
      return st.session?.extensionPrompts ?? {};
    },
    setExtensionPrompt: async (key: string, value: string, position: number, depth: number, scan = false, role = 0, filter: any = null) => st.session?.setExtensionPrompt(key, value, position, depth, scan, role, filter),
    updateChatMetadata: (newValues: any, reset = false) => {
      const md = chatMetadata();
      if (reset) for (const k of Object.keys(md)) delete md[k];
      Object.assign(md, newValues);
      st.session?.touch();
    },
    saveChat: async () => st.session?.flush(),
    saveChatConditional: async () => st.session?.flush(),
    openCharacterChat: async (fileName: string) => {
      if (st.character) await st.openChat(st.character.avatar, String(fileName).replace(/\.jsonl$/, ''));
    },
    openGroupChat: async (groupId: string, chatId?: string) => { const { openGroupChat } = await import('../store'); await openGroupChat(String(groupId), chatId); },
    saveMetadata: async () => st.session?.flush(),
    saveMetadataDebounced: () => st.session?.touch(),
    sendSystemMessage,
    activateSendButtons: () => document.body.classList.remove('mt-generating'),
    deactivateSendButtons: () => document.body.classList.add('mt-generating'),
    saveReply: async (options: any, ...legacy: any[]) => {
      if (typeof options !== 'object') { const [type, getMessage, fromStreaming, title, swipes, reasoning, imageUrls, reasoningSignature] = [options, ...legacy]; options = { type, getMessage, fromStreaming, title, swipes, reasoning, imageUrls, reasoningSignature }; }
      const s = st.session; if (!s) throw new Error('No chat open');
      const { type = 'normal', getMessage = '', fromStreaming = false, title = '', swipes = [], reasoning = '', imageUrls = [], reasoningSignature = null } = options;
      const last = s.messages.at(-1); let index = s.messages.length - 1, message = last;
      const extra: Record<string, any> = { api: s.config.api, model: s.config.model, reasoning: String(reasoning ?? ''), reasoning_duration: null, reasoning_signature: reasoningSignature };
      if (Array.isArray(imageUrls) && imageUrls.length) await attachReplyImages({ name: s.charName, extra }, imageUrls);
      if (last && !last.is_user && ['swipe', 'append', 'continue', 'appendFinal'].includes(type)) {
        ensureSwipes(last); if (type === 'swipe') selectSwipe(last, addSwipe(last, String(getMessage), extra));
        else { last.mes = type === 'appendFinal' ? String(getMessage) : last.mes + String(getMessage); Object.assign(last.extra ??= {}, extra); }
        last.title = title; last.gen_finished = new Date().toISOString(); syncSwipe(last); s.touch();
        if (!fromStreaming) await eventSource.emit(event_types.MESSAGE_RECEIVED, index, type); s.ui?.updated(index); if (!fromStreaming) await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, index, type);
      } else {
        index = await s.addMessage({ name: s.charName, is_user: false, is_system: false, mes: String(getMessage ?? ''), title, send_date: new Date().toISOString(), extra,
          ...(s.config.messageAvatar ? { original_avatar: s.config.messageAvatar, force_avatar: api.avatarUrl(s.config.messageAvatar) } : {}) }, { emit: !fromStreaming, type });
        message = s.messages[index]; ensureSwipes(message); const selected = message.swipe_id ?? 0; for (const swipe of swipes) if (swipe !== message.swipes?.[selected]) addSwipe(message, String(swipe)); selectSwipe(message, selected); syncSwipe(message);
      }
      await s.flush(); return { getMessage: message?.mes ?? '', type };
    },
    substituteParams,
    substituteParamsExtended: (content: string, additional: Record<string, any> = {}, post?: (t: string) => string) => substituteParams(content, undefined, undefined, undefined, undefined, true, additional, post),
    SlashCommandParser,
    showFontAwesomePicker,
    SlashCommandClosure: Closure,
    SlashCommandScope: Scope,
    SlashCommandAbortController,
    SlashCommandClosureResult,
    PARSER_FLAG,
    SlashCommand,
    SlashCommandArgument,
    SlashCommandNamedArgument,
    SlashCommandEnumValue,
    ARGUMENT_TYPE,
    enumTypes,
    slashCommandReturnHelper,
    executeSlashCommandsWithOptions: executeGuardedSlashCommands,
    executeSlashCommands: executeGuardedSlashCommands,
    timestampToMoment: (ts: string | number) => {
      const d = new Date(ts);
      return { isValid: () => !Number.isNaN(d.getTime()), format: () => d.toLocaleString(), toDate: () => d, valueOf: () => d.getTime() };
    },
    registerMacro,
    unregisterMacro,
    // ST 1.19's macro system (macros/macro-system.js)
    macros,
    registerFunctionTool: ToolManager.registerFunctionTool,
    unregisterFunctionTool: ToolManager.unregisterFunctionTool,
    /** myTavern: the tab a tool plays a card in, a myTavern page in a browser tab of its own (st/tab.ts) */
    tab,
    /** myTavern: record what `run` changes on a message, to be undone with its tool calls' changes (st/changes.ts) */
    recordChanges: async (messageId: number, run: () => unknown) => (await import('./changes')).recordChanges(messageId, run),
    /** myTavern: undo the tool and script changes of messages (st/changes.ts) */
    rollbackChanges: async (messageIds: number[], opts?: { ask?: boolean; swipes?: boolean; action?: string }) => (await import('./changes')).rollbackChanges(messageIds, opts),
    /** myTavern: run a command on this computer from a tool call, asking the user (st/shell.ts) */
    shell,
    /** myTavern: commands left running in the background, whose end can be told to the chat (st/shell.ts, st/tasks.ts) */
    tasks,
    /** myTavern: what apps are allowed, and an app's own policy for its tools' access (st/permissions.ts) */
    permissions,
    /** myTavern: files on this computer by absolute path, the chat's folders and the tools' own (st/files.ts) */
    files,
    /** myTavern: the preview window, a page of the chat's folders or of a port of this computer, and screenshots of it (st/preview.ts) */
    preview,
    /** myTavern: a subagent with its own conversation, run from inside a tool call (ChatSession.runSubagent) */
    runSubagent: (opts: Parameters<ChatSession['runSubagent']>[0]) => {
      if (!st.session) throw new Error('No chat is open');
      return st.session.runSubagent(opts);
    },
    isToolCallingSupported: ToolManager.isToolCallingSupported,
    canPerformToolCalls: ToolManager.canPerformToolCalls,
    ToolManager,
    registerDebugFunction: () => {},
    renderExtensionTemplateAsync,
    renderExtensionTemplate,
    registerDataBankScraper: (scraper: unknown) => import('./scrapers').then(m => m.ScraperManager.registerDataBankScraper(scraper)),
    showLoader: () => document.body.classList.add('mt-loading'),
    hideLoader: async () => document.body.classList.remove('mt-loading'),
    mainApi: 'openai',
    get extensionSettings() {
      return extensionSettings();
    },
    ModuleWorkerWrapper,
    getTokenizerModel: activeTokenizerModel,
    generateQuietPrompt,
    generateRaw,
    getWorldInfoNames: () => [...worldNames],
    writeExtensionField,
    getThumbnailUrl: (type: 'avatar' | 'persona' | 'bg', file: string) => getThumbnailUrl(type, file),
    selectCharacterById: async (id: number) => {
      const c = st.characters[Number(id)];
      if (c) await st.openChat(c.avatar);
    },
    messageFormatting,
    shouldSendOnEnter: () => st.settings?.ui.sendOnEnter !== false,
    isMobile: () => window.innerWidth < 1000,
    t: translateTemplate,
    translate,
    getCurrentLocale: currentLanguage,
    addLocaleData,
    get tags() { return st.settings?.tags ?? []; },
    get tagMap() { return st.settings?.tagMap ?? {}; },
    menuType: 'character_edit',
    createCharacterData: {},
    Popup,
    POPUP_TYPE,
    POPUP_RESULT,
    callGenericPopup,
    callPopup: async (text: string, type: string, inputValue = '') => {
      const t = type === 'input' ? POPUP_TYPE.INPUT : type === 'confirm' ? POPUP_TYPE.CONFIRM : POPUP_TYPE.TEXT;
      return callGenericPopup(text, t, inputValue);
    },
    get chatCompletionSettings() {
      return chatCompletionSettings();
    },
    textCompletionSettings: {},
    get powerUserSettings() {
      return powerUser();
    },
    getCharacters: () => st.refreshCharacters(),
    getOneCharacter,
    getCharacterCardFields,
    uuidv4,
    humanizedDateTime,
    updateMessageBlock,
    appendMediaToMessage: (mes: any, messageElement: any) => { const el = messageElement?.[0] ?? messageElement; if (el instanceof HTMLElement) renderMessageMedia(el, mes); },
    loadWorldInfo,
    saveWorldInfo: (name: string, data: any, _immediately?: boolean) => saveWorldInfo(name, data),
    reloadWorldInfoEditor: () => {},
    updateWorldInfoList: async () => void (await refreshWorldNames()),
    get worldNames() {
      return worldNames;
    },
    convertCharacterBook: (book: any) => ({ ...convertCharacterBook(book), originalData: book }),
    // ST world-info.js getWorldInfoPrompt(chat, maxContext, isDryRun, globalScanData)
    getWorldInfoPrompt,
    CONNECT_API_MAP: {},
    getTextGenServer: () => '',
    extractMessageFromData: (data: any) => data?.choices?.[0]?.message?.content ?? data?.content?.[0]?.text ?? '',
    getPresetManager: presetManager,
    getChatCompletionModel: () => {
      const s = st.settings;
      return s?.profiles.find(x => x.id === s.activeProfile)?.model ?? '';
    },
    printMessages: async () => chatRenderer.printMessages(),
    clearChat: async () => chatRenderer.clear(),
    ChatCompletionService,
    TextCompletionService: {},
    ConnectionManagerRequestService,
    updateReasoningUI: (index: number) => chatRenderer.updated(index),
    parseReasoningFromString: (value: string, options: { strict?: boolean } = {}, template = powerUser().reasoning) => {
      if (!template?.prefix || !template?.suffix) return null;
      const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); let reasoning = '', matched = false;
      const content = String(value).replace(new RegExp(`${options.strict === false ? '' : '^\\s*?'}${escape(template.prefix)}(.*?)${escape(template.suffix)}`, 's'), (_, capture) => { matched = true; reasoning = capture; return ''; });
      return { reasoning: matched ? reasoning.trim() : '', content: matched ? content.trim() : content };
    },
    unshallowCharacter: (index: number | string | undefined = st.thisChid) => unshallowCharacter(index),
    unshallowGroupMembers: async () => { const group = st.groups.find(g => g.id === st.groupId); if (group) await Promise.all(group.members.map(avatar => unshallowCharacter(st.characters.findIndex(c => c.avatar === avatar)))); },
    symbols: { ignore: Symbol.for('ignore') },
    variables: {
      local: {
        get: (k: string) => st.session?.vars.macroVariables().getLocal(k),
        set: (k: string, v: unknown) => st.session?.vars.macroVariables().setLocal(k, v),
      },
      global: {
        get: (k: string) => st.session?.vars.macroVariables().getGlobal(k),
        set: (k: string, v: unknown) => st.session?.vars.macroVariables().setGlobal(k, v),
      },
    },
    libs: { lodash, DOMPurify, showdown, hljs, yaml: YAML, converter: getConverter() },
    getRegexedString: (text: string, placement: number, opts: any = {}) => st.session?.regexed(text, placement, opts) ?? text,
    regex_placement: RegexPlacement,
    generateRawData,
    deleteMessage: async (id: number, swipeDeletionIndex?: number) => {
      await checkAccess(CHAT_MESSAGES, 'delete');
      const s = st.session;
      if (!s) return;
      if (typeof swipeDeletionIndex !== 'number') return s.deleteMessages(Number(id), 1);
      s.deleteSwipe(Number(id), swipeDeletionIndex);
      await s.flush();
    },
    swipe: { left: swipe_left, right: swipe_right, to: swipe, show: showSwipeButtons, hide: hideSwipeButtons, refresh: refreshSwipeButtons, isAllowed: isSwipingAllowed, state: swipeState },
    ensureMessageMediaIsArray,
    getMediaDisplay,
    getMediaIndex,
    scrollChatToBottom: () => chatRenderer.scrollToBottom(true),
    scrollOnMediaLoad,
    getCharacterSource,
    importFromExternalUrl,
    importTags,
    messageFormatter: MessageFormatter,
    loader,
    registerSlashCommand,
    registerHelper: () => {},
    getReasoningTemplateByName,
    getExtensionManifest: extensionApi.manifest,
    openThirdPartyExtensionMenu,
    writeExtensionFieldBulk: async (avatars: string[], key: string, value: unknown) => {
      for (const avatar of avatars) {
        const index = st.characters.findIndex(c => c.avatar === avatar);
        if (index >= 0) await writeExtensionField(index, key, value);
      }
    },
    constants: { unset: '__@@UNSET@@__' },
  };
  return ctx;
}

/**
 * ST's saveSettings writes every setting, so extensions change power_user or world_info objects in
 * place and then save; myTavern saves those objects (the extension ones included) the same way.
 */
async function saveSTSettings(): Promise<void> {
  cancelDebouncedSave();
  const s = st.settings;
  if (!s) return;
  await st.saveSettings({ extensionSettings: extensionSettings(), powerUser: powerUser(), regex: s.regex, globalLorebooks: s.globalLorebooks, charLore: s.charLore, ...(accountStorage.ready ? { accountStorage: accountStorage.getState() } : {}) });
  // As in ST, SETTINGS_UPDATED follows only a save that reached the server: extensions take it as the
  // confirmation that their settings are on disk. persistSettings throws when the write failed.
  const { persistSettings } = await import('../store');
  await persistSettings();
  await eventSource.emit(event_types.SETTINGS_UPDATED);
}

/** ST's DEFAULT_SAVE_EDIT_TIMEOUT (debounce_timeout.relaxed): extensions time their save checks by it. */
const SAVE_DEBOUNCE_MS = 1000;
let debouncedSave: ReturnType<typeof setTimeout> | null = null;
function cancelDebouncedSave(): void {
  if (debouncedSave) clearTimeout(debouncedSave);
  debouncedSave = null;
}
/** ST's saveSettingsDebounced: one save a second after the last call. */
function saveSTSettingsDebounced(): void {
  cancelDebouncedSave();
  debouncedSave = setTimeout(() => { debouncedSave = null; void saveSTSettings().catch(() => { /* the store reports the failure */ }); }, SAVE_DEBOUNCE_MS);
}
// a save still waiting when the page goes away is sent at once
if (typeof window !== 'undefined') {
  const flushPending = () => { if (debouncedSave) void saveSTSettings().catch(() => {}); };
  window.addEventListener('pagehide', flushPending);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPending(); });
}

setAccountStorageSaver(() => saveSTSettingsDebounced());

let cached: Record<string, any> | null = null;
export function getContext(): Record<string, any> {
  return (cached ??= buildContext());
}

export function installSillyTavernGlobal(): void {
  const SillyTavern = { getContext, libs: getContext().libs };
  (window as any).SillyTavern = SillyTavern;
  installChatSaveBridge();
}
