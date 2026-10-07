/**
 * `SillyTavern.getContext()` backed by myTavern. Values that ST keeps as live module state
 * (chat, chatMetadata, characters, extensionSettings, extensionPrompts) are the live objects.
 */
import { translate } from '../i18n';
import lodash from 'lodash';
import DOMPurify from 'dompurify';
import showdown from 'showdown';
import YAML from 'yaml';
import { RegexPlacement } from '@core/st/types';
import { convertCharacterBook } from '@core/st/card';
import { countTokens, tokenizers } from '@core/tokens';
import { sourceOf, normalizeEndpoint } from '@core/llm/connections';
import { postProcessingAllowsTools, type PostProcessing } from '@core/prompt/postprocess';
import { getTextTokens, encodeTextAsync, activeTokenizerModel } from './tokenizers';
import type { AgentTool } from '@core/agent/tools';
import { ToolRegistry } from '@core/agent/registry';
import { promptState as st, chat, chatMetadata, extensionSettings, powerUser, name1, name2 } from './state';
import { eventSource, event_types } from './bus';
import { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup } from './popup';
import { messageFormatting, getConverter, hljs } from './format';
import { chatRenderer, getThumbnailUrl } from './chat-dom';
import { executeSlashCommandsWithOptions, SlashCommandParser, Closure, Scope, SlashCommandAbortController, SlashCommandClosureResult } from './slash';
import { showFontAwesomePicker } from './icon-picker';
import { ConnectionManagerRequestService } from './connection-manager';
import { ChatCompletionService } from './chat-completion-service';
import { renderExtensionTemplateAsync, renderExtensionTemplate } from './templates';
import { addSwipe, ensureSwipes, selectSwipe, syncSwipe } from '@core/st/chat';
import { getCharacterFull } from './data';
import { api } from '../api';
import { PARSER_FLAG } from '@core/stscript-model';
import { SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, SlashCommandEnumValue, ARGUMENT_TYPE, enumTypes } from '@core/stscript-command';
import { slashCommandReturnHelper } from './slash-return';
import { loadWorldInfo, saveWorldInfo, worldNames, presetNames, loadPresetData, savePresetData, deletePresetData, writeExtensionField, refreshWorldNames } from './data';
import { humanizedDateTime, uuidv4 } from './util';
import { generateQuietPrompt } from './th/generate';
import { disposeMessageFrames } from './th/iframe-lifecycle';

// ---- custom macros (registerMacro) ------------------------------------------------------------

export const customMacros = new Map<string, (args: string[], raw: string) => string>();

function registerMacro(key: string, value: string | ((...a: any[]) => unknown), _description?: string): void {
  customMacros.set(String(key).toLowerCase(), (args, raw) => (typeof value === 'function' ? String(value(raw, ...args) ?? '') : String(value)));
}

function unregisterMacro(key: string): void {
  customMacros.delete(String(key).toLowerCase());
}

// ---- function tools (ToolManager) → myTavern agent tools --------------------------------------

export const functionTools = new ToolRegistry();
export function scriptAgentTools(): AgentTool[] {
  return functionTools.agentTools().map(t => ({ ...t, formatMessage: async args => {
    const message = await functionTools.formatToolCallMessage(t.name, args);
    if (message) (window as any).toastr?.info(message);
    return message;
  } }));
}
export const ToolManager = Object.assign(functionTools, {
  isToolCallingSupported: () => {
    const s = st.settings;
    const p = s?.profiles.find(x => x.id === s.activeProfile);
    return (p?.toolMode ?? 'native') !== 'off' && postProcessingAllowsTools((p?.postProcessing || 'none') as PostProcessing);
  },
  canPerformToolCalls: (type: string) => !['impersonate', 'quiet', 'continue'].includes(type) && ToolManager.isToolCallingSupported(),
  RECURSE_LIMIT: 5,
});

// ---- presets (getPresetManager) -----------------------------------------------------------------

function presetManager(_apiId = 'openai') {
  return {
    apiId: 'openai',
    getAllPresets: () => [...presetNames],
    getPresetList: () => ({ presets: presetNames.map(() => ({})), preset_names: Object.fromEntries(presetNames.map((n, i) => [n, i])) }),
    getSelectedPresetName: () => st.presetName,
    getSelectedPreset: () => presetNames.indexOf(st.presetName),
    findPreset: (name: string) => (presetNames.includes(name) ? name : undefined),
    selectPreset: (value: string) => void st.saveSettings({ presetName: String(value) }, { reload: true }),
    getCompletionPresetByName: (name: string) => (name === st.presetName ? st.preset : undefined),
    getPresetSettings: async (name: string) => loadPresetData(name),
    savePreset: async (name: string, data: any) => savePresetData(name, data ?? st.preset),
    deletePreset: async (name: string) => deletePresetData(name),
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
    reverse_proxy: p && sourceOf(p).proxy && normalizeEndpoint(p.baseUrl) !== normalizeEndpoint(sourceOf(p).url) ? p.baseUrl : '',
    proxy_password: '',
    temp_openai: preset.temperature,
    freq_pen_openai: preset.frequency_penalty,
    pres_pen_openai: preset.presence_penalty,
    top_p_openai: preset.top_p,
    top_k_openai: preset.top_k,
    openai_max_context: preset.openai_max_context,
    openai_max_tokens: preset.openai_max_tokens,
    stream_openai: true,
    custom_prompt_post_processing: p?.postProcessing ?? '',
    custom_include_body: JSON.stringify(p?.extraBody ?? {}),
    custom_include_headers: JSON.stringify(p?.extraHeaders ?? {}),
    custom_exclude_body: JSON.stringify(p?.excludeBody ?? []),
    bypass_status_check: !!p?.bypassStatusCheck,
    show_external_models: !!p?.showExternalModels,
  };
}

// ---- misc helpers ---------------------------------------------------------------------------------

const accountStorage = {
  getItem: (key: string) => {
    try {
      return localStorage.getItem(`mytavern:account:${key}`);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string) => {
    try {
      localStorage.setItem(`mytavern:account:${key}`, String(value));
    } catch { /* storage unavailable */ }
  },
  removeItem: (key: string) => {
    try {
      localStorage.removeItem(`mytavern:account:${key}`);
    } catch { /* storage unavailable */ }
  },
  getState: () => ({}),
};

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
    disposeMessageFrames(el.querySelector('.mes_text')!);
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
    getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'disabled' }),
    reloadCurrentChat: () => st.reloadChat(),
    renameChat: async (oldName: string, newName: string) => { const { renameChat } = await import('../store'); await renameChat(oldName, newName); },
    saveSettingsDebounced: () => void st.saveSettings({ extensionSettings: extensionSettings() }),
    saveSettings: () => st.saveSettings({ extensionSettings: extensionSettings() }),
    get onlineStatus() {
      return st.onlineStatus;
    },
    get maxContext() {
      return st.session?.config.maxContext ?? 0;
    },
    get chatMetadata() {
      return chatMetadata();
    },
    streamingProcessor: null,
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
    stopGeneration: () => {
      const s = st.session;
      const was = !!(s?.generating || s?.groupBusy);
      s?.stop();
      return was;
    },
    tokenizers,
    getTextTokens,
    getTokenCountAsync: async (text: string, padding = 0) => (await encodeTextAsync(String(text ?? ''))).length + padding,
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
      if (imageUrls.length) { extra.image = imageUrls[0]; extra.images = imageUrls; }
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
    executeSlashCommandsWithOptions,
    executeSlashCommands: executeSlashCommandsWithOptions,
    timestampToMoment: (ts: string | number) => {
      const d = new Date(ts);
      return { isValid: () => !Number.isNaN(d.getTime()), format: () => d.toLocaleString(), toDate: () => d, valueOf: () => d.getTime() };
    },
    registerMacro,
    unregisterMacro,
    macros: { register: registerMacro, unregister: unregisterMacro },
    registerFunctionTool: ToolManager.registerFunctionTool,
    unregisterFunctionTool: ToolManager.unregisterFunctionTool,
    isToolCallingSupported: ToolManager.isToolCallingSupported,
    canPerformToolCalls: ToolManager.canPerformToolCalls,
    ToolManager,
    registerDebugFunction: () => {},
    renderExtensionTemplateAsync,
    renderExtensionTemplate,
    registerDataBankScraper: async () => {},
    showLoader: () => document.body.classList.add('mt-loading'),
    hideLoader: async () => document.body.classList.remove('mt-loading'),
    mainApi: 'openai',
    get extensionSettings() {
      return extensionSettings();
    },
    ModuleWorkerWrapper: class {
      constructor(private fn: () => unknown) {}
      update() {
        return this.fn();
      }
    },
    getTokenizerModel: activeTokenizerModel,
    generateQuietPrompt,
    generateRaw: async (prompt: string | any, _api?: string, _instruct?: boolean, _quiet?: boolean, systemPrompt?: string) => {
      const { generateRaw } = await import('./th/generate');
      const opts = typeof prompt === 'object' && prompt !== null && !Array.isArray(prompt) ? prompt : { prompt, systemPrompt };
      const ordered: any[] = [];
      if (opts.systemPrompt) ordered.push({ role: 'system', content: opts.systemPrompt });
      if (Array.isArray(opts.prompt)) ordered.push(...opts.prompt);
      else ordered.push({ role: 'user', content: String(opts.prompt ?? '') });
      return generateRaw({ ordered_prompts: ordered });
    },
    writeExtensionField,
    getThumbnailUrl: (type: 'avatar' | 'persona' | 'bg', file: string) => getThumbnailUrl(type, file),
    selectCharacterById: async (id: number) => {
      const c = st.characters[Number(id)];
      if (c) await st.openChat(c.avatar);
    },
    messageFormatting,
    shouldSendOnEnter: () => st.settings?.ui.sendOnEnter !== false,
    isMobile: () => window.innerWidth < 1000,
    t: (strings: TemplateStringsArray | string, ...values: unknown[]) => (typeof strings === 'string' ? strings : strings.reduce((a, s, i) => a + s + (i < values.length ? String(values[i]) : ''), '')),
    translate,
    getCurrentLocale: () => 'zh-cn',
    addLocaleData: () => {},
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
    getOneCharacter: () => st.refreshCharacters(),
    getCharacterCardFields,
    uuidv4,
    humanizedDateTime,
    updateMessageBlock,
    appendMediaToMessage: () => {},
    loadWorldInfo,
    saveWorldInfo: (name: string, data: any, _immediately?: boolean) => saveWorldInfo(name, data),
    reloadWorldInfoEditor: () => {},
    updateWorldInfoList: async () => void (await refreshWorldNames()),
    get worldNames() {
      return worldNames;
    },
    convertCharacterBook: (book: any) => ({ ...convertCharacterBook(book), originalData: book }),
    getWorldInfoPrompt: async (_chat: string[], _maxContext: number, _isDryRun: boolean) => {
      const s = st.session;
      const snap = s ? await s.preview() : null;
      const lore = snap?.plan.lore;
      return { worldInfoString: `${lore?.worldInfoBefore ?? ''}\n${lore?.worldInfoAfter ?? ''}`, worldInfoBefore: lore?.worldInfoBefore ?? '', worldInfoAfter: lore?.worldInfoAfter ?? '', worldInfoExamples: lore?.examples ?? [], worldInfoDepth: lore?.depthEntries ?? [], anBefore: lore?.anTop ?? [], anAfter: lore?.anBottom ?? [] };
    },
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
    unshallowCharacter: async (index = st.thisChid) => { if (index !== undefined && st.characters[index]) await getCharacterFull(st.characters[index].avatar); },
    unshallowGroupMembers: async () => { const group = st.groups.find(g => g.id === st.groupId); if (group) await Promise.all(group.members.map(getCharacterFull)); },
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
  };
  return ctx;
}

let cached: Record<string, any> | null = null;
export function getContext(): Record<string, any> {
  return (cached ??= buildContext());
}

export function installSillyTavernGlobal(): void {
  const SillyTavern = { getContext, libs: getContext().libs };
  (window as any).SillyTavern = SillyTavern;
}
