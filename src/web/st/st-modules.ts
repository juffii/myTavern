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
import DOMPurify from 'dompurify';
import showdown from 'showdown';
import Handlebars from 'handlebars';
import YAML from 'yaml';
import { RegexPlacement } from '@core/st/types';
import { runRegexScript } from '@core/regex';
import { tokenizers, countTokens } from '@core/tokens';
import { trimToEndSentence, trimToStartSentence } from '@core/stscript-values';
import { ensureSwipes, syncSwipe } from '@core/st/chat';
import { ARGUMENT_TYPE, enumTypes, SlashCommand, SlashCommandArgument, SlashCommandEnumValue, SlashCommandNamedArgument } from '@core/stscript-command';
import { PARSER_FLAG } from '@core/stscript-model';
import { versionAtLeast } from '@core/st/extensions';
import { addLocaleData, applyLocale, currentLanguage, translate, translateTemplate } from '../i18n';
import { promptState as st, chat, chatMetadata, extensionSettings, powerUser, name1, name2, userAvatar, charaFileName } from './state';
import { eventSource, event_types, onBeforeEmit } from './bus';
import { getContext, chatCompletionSettings, ToolManager, ModuleWorkerWrapper } from './context';
import { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup } from './popup';
import { Closure, Scope, SlashCommandAbortController, SlashCommandClosureResult, SlashCommandParser, executeGuardedSlashCommands, registerSlashCommand } from './slash';
import { worldNames, presetNames, loadWorldInfo, saveWorldInfo, createNewWorldInfo, deleteWorldInfo, freeUid, writeExtensionField } from './data';
import { renderTemplate, renderTemplateAsync } from './templates';
import { getTextTokens, encodeTextAsync, activeTokenizerModel } from './tokenizers';
import { hljs } from './format';
import { chatRenderer } from './chat-dom';
import { showFontAwesomePicker } from './icon-picker';
import { copyText, delay, download, escapeHtml, escapeRegex, getBase64Async, getFileText, getStringHash, humanizedDateTime, parseRegexFromString, uuidv4 } from './util';
import { extensionApi, generationInterceptors } from './extensions';
import { fixMarkdown } from './format';
import { MessageFormatter, formatting_stage, hook_order } from './message-formatter';
import { loader, ActionLoaderHandle, ActionLoaderToastMode, showActionLoader, hideActionLoader, getLoaderHandleById } from './action-loader';
import * as compat from './st-compat';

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

function define(key: string, impl: Impl): void {
  registry.set(key, impl);
}

let installed = false;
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
    streamingProcessor: null,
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
    saveWorldInfo: ctx.saveWorldInfo,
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
    reloadEditor: () => {},
  });
  define('scripts/openai.js', {
    get oai_settings() { return chatCompletionSettings(); },
    get openai_setting_names() { return Object.fromEntries(presetNames.map((name, i) => [name, i])); },
    chat_completion_sources: { OPENAI: 'openai', CLAUDE: 'claude', OPENROUTER: 'openrouter', AI21: 'ai21', MAKERSUITE: 'makersuite', VERTEXAI: 'vertexai', MISTRALAI: 'mistralai', CUSTOM: 'custom', COHERE: 'cohere', PERPLEXITY: 'perplexity', GROQ: 'groq', ELECTRONHUB: 'electronhub', CHUTES: 'chutes', NANOGPT: 'nanogpt', DEEPSEEK: 'deepseek', AIMLAPI: 'aimlapi', XAI: 'xai', POLLINATIONS: 'pollinations', MOONSHOT: 'moonshot', FIREWORKS: 'fireworks', COMETAPI: 'cometapi', AZURE_OPENAI: 'azure_openai', ZAI: 'zai', SILICONFLOW: 'siliconflow', WORKERS_AI: 'workers_ai', MINIMAX: 'minimax' },
    custom_prompt_post_processing_types: { NONE: '', CLAUDE: 'claude', MERGE: 'merge', MERGE_TOOLS: 'merge_tools', SEMI: 'semi', SEMI_TOOLS: 'semi_tools', STRICT: 'strict', STRICT_TOOLS: 'strict_tools', SINGLE: 'single' },
    getChatCompletionModel: ctx.getChatCompletionModel,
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
  });
  define('scripts/tokenizers.js', {
    tokenizers,
    getTextTokens,
    getTokenCount: ctx.getTokenCount,
    getTokenCountAsync: ctx.getTokenCountAsync,
    countTokensOpenAI: (messages: any, full = false) => (Array.isArray(messages) ? messages : [messages]).reduce((sum: number, m: any) => sum + countTokens(typeof m === 'string' ? m : `${m.role ?? ''}\n${m.content ?? ''}`), full ? 3 : 0),
    countTokensOpenAIAsync: async (messages: any) => (await Promise.all((Array.isArray(messages) ? messages : [messages]).map(async (m: any) => (await encodeTextAsync(typeof m === 'string' ? m : `${m.role ?? ''}\n${m.content ?? ''}`)).length))).reduce((a, b) => a + b, 0),
    getTokenizerModel: activeTokenizerModel,
    guesstimate: (text: string) => Math.ceil(String(text).length / 3.35),
  });
  define('scripts/RossAscends-mods.js', { isMobile, humanizedDateTime, shouldSendOnEnter: ctx.shouldSendOnEnter, getMessageTimeStamp: () => new Date().toLocaleString(), dragElement: compat.dragElement });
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
  });
  define('scripts/variables.js', {
    getLocalVariable: (name: string) => ctx.variables.local.get(name),
    setLocalVariable: (name: string, value: unknown) => ctx.variables.local.set(name, value),
    getGlobalVariable: (name: string) => ctx.variables.global.get(name),
    setGlobalVariable: (name: string, value: unknown) => ctx.variables.global.set(name, value),
  });
  define('scripts/tags.js', {
    get tags() { return ctx.tags; },
    get tag_map() { return ctx.tagMap; },
  });
  define('scripts/reasoning.js', {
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
  define('scripts/custom-request.js', { ChatCompletionService: ctx.ChatCompletionService, TextCompletionService: ctx.TextCompletionService });
  define('scripts/user.js', { isAdmin: () => true, getCurrentUserHandle: () => 'default-user', currentUser: null, accountsEnabled: false });
  define('scripts/authors-note.js', { NOTE_MODULE_NAME: '2_floating_prompt', metadata_keys: { prompt: 'note_prompt', interval: 'note_interval', depth: 'note_depth', position: 'note_position', role: 'note_role' } });
  define('scripts/personas.js', { get user_avatar() { return userAvatar(); }, getUserAvatar: (avatar: string) => `User Avatars/${avatar}` });
  define('scripts/slash-commands.js', {
    executeSlashCommands: executeGuardedSlashCommands,
    executeSlashCommandsWithOptions: executeGuardedSlashCommands,
    registerSlashCommand,
    parser: new SlashCommandParser(),
    COMMENT_NAME_DEFAULT: 'Note',
    CONNECT_API_MAP: ctx.CONNECT_API_MAP,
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
  define('scripts/extensions/regex/engine.js', {
    regex_placement: RegexPlacement,
    getRegexedString: ctx.getRegexedString,
    runRegexScript: (script: any, text: string) => runRegexScript(script, text),
    SCRIPT_TYPES: { GLOBAL: 0, SCOPED: 1, PRESET: 2 },
  });
  // ST's /lib.js when the installed SillyTavern has not built its library bundle yet
  const libs = { lodash, DOMPurify, hljs, Handlebars, showdown, yaml: YAML };
  define('lib.js', { ...libs, default: libs });
}
