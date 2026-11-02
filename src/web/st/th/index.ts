/**
 * `window.TavernHelper`: the same object JS-Slash-Runner builds (function/index.ts), backed
 * by myTavern. Iframes copy it through /th/predefine.js; `_bind` members are bound to the iframe.
 */
import { cloneDeep, isEqual } from 'lodash-es';
import { st } from '../state';
import { eventSource } from '../bus';
import { tavern_events, iframe_events } from '@core/events';
import * as frame from './frame';
import * as vars from './variables';
import * as chatApi from './chat';
import * as wb from './worldbook';
import * as ch from './character';
import * as preset from './preset';
import * as gen from './generate';
import * as audio from './audio';
import { runtime, getTrees, setTrees, normalizeTree, type ScriptButton, type ScriptSource } from './scripts';
import { executeGuardedSlashCommands } from '../slash';
import { renderMessageFrontends } from '../frames';
import { chatRenderer } from '../chat-dom';
import { getConverter } from '../format';
import { copyText, uuidv4, parseRegexFromString } from '../util';
import { writeExtensionField } from '../data';
import { t } from '../../i18n';
import { recordChanges, rollbackChanges } from '../changes';

type Win = Window & Record<string, any>;

export const TH_VERSION = '4.11.3';
export const ST_VERSION = '1.18.0';

// ---- script-bound functions --------------------------------------------------------------

function _getButtonEvent(this: Win, buttonName: string): string {
  return frame.getButtonId(frame._getScriptId.call(this), buttonName);
}

function _getScriptButtons(this: Win): ScriptButton[] {
  const s = runtime.get(frame._getScriptId.call(this));
  return s ? cloneDeep(s.button.buttons) : [];
}

function _replaceScriptButtons(this: Win, p1: string | ScriptButton[], p2?: ScriptButton[]): void {
  const buttons = typeof p1 === 'string' ? p2! : p1;
  runtime.setButtons(frame._getScriptId.call(this), buttons);
}

function _updateScriptButtonsWith(this: Win, updater: (b: ScriptButton[]) => any): any {
  const result = updater(_getScriptButtons.call(this));
  if (result && typeof result.then === 'function') {
    return result.then((r: ScriptButton[]) => {
      _replaceScriptButtons.call(this, r);
      return r;
    });
  }
  _replaceScriptButtons.call(this, result);
  return result;
}

function _appendInexistentScriptButtons(this: Win, p1: string | ScriptButton[], p2?: ScriptButton[]): any {
  const add = typeof p1 === 'string' ? p2! : p1;
  return _updateScriptButtonsWith.call(this, buttons => [...buttons, ...add.filter(b => !buttons.some(x => x.name === b.name))]);
}

function _getScriptName(this: Win): string {
  return runtime.get(frame._getScriptId.call(this))?.name ?? '';
}

function _getScriptInfo(this: Win): string {
  return runtime.get(frame._getScriptId.call(this))?.info ?? '';
}

function _replaceScriptInfo(this: Win, info: string): void {
  runtime.setInfo(frame._getScriptId.call(this), info);
}

function _eventOnButton(this: Win, name: string, listener: (...a: any[]) => any): void {
  frame._eventOn.call(this, _getButtonEvent.call(this, name), listener);
}

// ---- script trees (public) ----------------------------------------------------------------

function getScriptTrees({ type }: { type: ScriptSource }): any[] {
  return cloneDeep(getTrees(type));
}

function replaceScriptTrees(trees: any[], { type }: { type: ScriptSource }): void {
  setTrees(type, trees.map(normalizeTree));
}

function updateScriptTreesWith(updater: (t: any[]) => any, option: { type: ScriptSource }): any {
  const result = updater(getScriptTrees(option));
  if (result && typeof result.then === 'function') {
    return result.then((r: any[]) => {
      replaceScriptTrees(r, option);
      return getScriptTrees(option);
    });
  }
  replaceScriptTrees(result, option);
  return getScriptTrees(option);
}

// ---- slash ----------------------------------------------------------------------------------

async function triggerSlash(command: string): Promise<string> {
  const r = await executeGuardedSlashCommands(command);
  if (r.isError) throw Error(t`Error running the slash command '${command}': ${r.errorMessage}`);
  return String(r.pipe);
}

// ---- extension info ---------------------------------------------------------------------------

const KNOWN_EXTENSIONS: Record<string, 'local' | 'global' | 'system'> = {
  'JS-Slash-Runner': 'local',
  'ST-Prompt-Template': 'local',
  regex: 'system',
  'quick-reply': 'system',
};

function getExtensionType(id: string): 'local' | 'global' | 'system' | null {
  return KNOWN_EXTENSIONS[id] ?? null;
}

const notSupportedResponse = (what: string) => async () => Response.json({ message: t`myTavern doesn't support ${what}` }, { status: 501 });

export function buildTavernHelper(): Record<string, any> {
  return {
    _th_impl: {
      _init: () => {},
      _log: (_name: string, _level: string, _message: string) => {},
      _clearLog: () => {},
      writeExtensionField,
    },
    _bind: {
      _eventOn: frame._eventOn,
      _eventOnButton,
      _eventMakeLast: frame._eventMakeLast,
      _eventMakeFirst: frame._eventMakeFirst,
      _eventOnce: frame._eventOnce,
      _eventEmit: frame._eventEmit,
      _eventEmitAndWait: frame._eventEmitAndWait,
      _eventRemoveListener: frame._eventRemoveListener,
      _eventClearEvent: frame._eventClearEvent,
      _eventClearListener: frame._eventClearListener,
      _eventClearAll: frame._eventClearAll,
      _initializeGlobal: frame._initializeGlobal,
      _waitGlobalInitialized: frame._waitGlobalInitialized,
      _registerMacroLike: chatApi._registerMacroLike,
      _getButtonEvent,
      _getScriptButtons,
      _replaceScriptButtons,
      _updateScriptButtonsWith,
      _appendInexistentScriptButtons,
      _getScriptName,
      _getScriptInfo,
      _replaceScriptInfo,
      _getVariables: vars._getVariables,
      _getAllVariables: vars._getAllVariables,
      _replaceVariables: vars._replaceVariables,
      _updateVariablesWith: vars._updateVariablesWith,
      _insertOrAssignVariables: vars._insertOrAssignVariables,
      _insertVariables: vars._insertVariables,
      _deleteVariable: vars._deleteVariable,
      _reloadIframe: frame._reloadIframe,
      _errorCatched: frame._errorCatched,
      _getIframeName: frame._getIframeName,
      _getScriptId: frame._getScriptId,
      _getCurrentMessageId: frame._getCurrentMessageId,
    },

    // audio
    audioEnable: audio.audioEnable,
    audioImport: audio.audioImport,
    audioMode: audio.audioMode,
    audioPlay: audio.audioPlay,
    audioSelect: audio.audioSelect,
    playAudio: audio.playAudio,
    pauseAudio: audio.pauseAudio,
    getAudioList: audio.getAudioList,
    replaceAudioList: audio.replaceAudioList,
    appendAudioList: audio.appendAudioList,
    getAudioSettings: audio.getAudioSettings,
    setAudioSettings: audio.setAudioSettings,
    getCurrentAudio: audio.getCurrentAudio,

    builtin: {
      addOneMessage: (mes: any, opts: any = {}) => {
        const id = typeof opts.forceId === 'number' ? opts.forceId : chatApi.getLastMessageId();
        if (opts.type === 'swipe') chatRenderer.updated(id);
        else chatRenderer.added(id);
        return (window as any).jQuery(`#chat > .mes[mesid="${id}"]`);
      },
      copyText,
      duringGenerating: () => !!st.session?.generating,
      getImageTokenCost: async () => 85,
      getVideoTokenCost: async () => 1000,
      parseRegexFromString,
      promptManager: { render: () => {}, renderDebounced: () => {} },
      reloadAndRenderChatWithoutEvents: async () => {
        await st.session?.flush();
        chatRenderer.printMessages();
        for (const m of document.querySelectorAll<HTMLElement>('#chat > .mes[mesid]')) {
          const id = Number(m.getAttribute('mesid'));
          void eventSource.emit(m.getAttribute('is_user') === 'true' ? 'user_message_rendered' : 'character_message_rendered', id);
        }
      },
      reloadChatWithoutEvents: async () => {
        await st.session?.flush();
        chatRenderer.printMessages();
      },
      reloadEditor: () => {},
      reloadEditorDebounced: () => {},
      renderMarkdown: (md: string) => getConverter().makeHtml(md),
      renderPromptManager: () => {},
      renderPromptManagerDebounced: () => {},
      saveSettings: async () => st.saveSettings({ extensionSettings: st.settings?.extensionSettings }),
      uuidv4,
    },

    // character
    getCharacterNames: ch.getCharacterNames,
    getCharacterIds: ch.getCharacterIds,
    getCurrentCharacterName: ch.getCurrentCharacterName,
    getCurrentCharacterId: ch.getCurrentCharacterId,
    createCharacter: ch.createCharacter,
    createOrReplaceCharacter: ch.createOrReplaceCharacter,
    deleteCharacter: ch.deleteCharacter,
    getCharacter: ch.getCharacter,
    replaceCharacter: ch.replaceCharacter,
    updateCharacterWith: ch.updateCharacterWith,

    // chat messages
    getChatMessages: chatApi.getChatMessages,
    setChatMessages: chatApi.setChatMessages,
    setChatMessage: chatApi.setChatMessage,
    createChatMessages: chatApi.createChatMessages,
    deleteChatMessages: chatApi.deleteChatMessages,
    rotateChatMessages: chatApi.rotateChatMessages,
    // myTavern: changes recorded on a message, undone with it
    recordChanges,
    rollbackChanges,

    // displayed messages
    formatAsDisplayedMessage: chatApi.formatAsDisplayedMessage,
    retrieveDisplayedMessage: chatApi.retrieveDisplayedMessage,
    refreshOneMessage: chatApi.refreshOneMessage,

    // events
    tavern_events,
    iframe_events,

    // extension
    isAdmin: () => true,
    getTavernHelperExtensionId: () => 'JS-Slash-Runner',
    getExtensionType,
    getExtensionStatus: async (id: string) => (getExtensionType(id) ? { current_branch_name: 'main', current_commit_hash: '', is_up_to_date: true, remote_url: '' } : null),
    isInstalledExtension: (id: string) => getExtensionType(id) !== null,
    installExtension: notSupportedResponse('installing extensions'),
    uninstallExtension: notSupportedResponse('uninstalling extensions'),
    reinstallExtension: notSupportedResponse('reinstalling extensions'),
    updateExtension: notSupportedResponse('updating extensions'),

    // import raw
    importRawCharacter: ch.importRawCharacter,
    importRawPreset: ch.importRawPreset,
    importRawChat: ch.importRawChat,
    importRawWorldbook: ch.importRawWorldbook,
    importRawTavernRegex: ch.importRawTavernRegex,

    // inject
    injectPrompts: (prompts: any[], { once = false }: { once?: boolean } = {}) => {
      const s = st.session;
      for (const p of prompts) s?.setExtensionPrompt(p.id ?? uuidv4(), p.content ?? '', p.position === 'none' ? -1 : 1, p.depth ?? 0, p.should_scan ?? false, ({ system: 0, user: 1, assistant: 2 } as Record<string, number>)[p.role ?? 'system'] ?? 0, p.filter ?? null);
      let done = false;
      const uninject = () => {
        if (done) return;
        done = true;
        for (const p of prompts) if (p.id) delete st.session?.extensionPrompts[p.id];
      };
      if (once) {
        eventSource.once('js_generation_ended', uninject);
        eventSource.once('generation_ended', uninject);
        eventSource.once('generation_stopped', uninject);
      }
      return { uninject };
    },
    uninjectPrompts: (ids: string[]) => {
      for (const id of ids) delete st.session?.extensionPrompts[id];
    },

    // generate
    builtin_prompt_default_order: ['world_info_before', 'persona_description', 'char_description', 'char_personality', 'scenario', 'world_info_after', 'dialogue_examples', 'chat_history', 'user_input'],
    getModelList: gen.getModelList,
    getProxyPresetNames: gen.getProxyPresetNames,
    generate: gen.generate,
    generateRaw: gen.generateRaw,
    stopGenerationById: gen.stopGenerationById,
    stopAllGeneration: gen.stopAllGeneration,

    // global
    initializeGlobal: frame.initializeGlobal,
    waitGlobalInitialized: frame.waitGlobalInitialized,

    // lorebook entries (legacy)
    getLorebookEntries: wb.getLorebookEntries,
    replaceLorebookEntries: wb.replaceLorebookEntries,
    updateLorebookEntriesWith: wb.updateLorebookEntriesWith,
    setLorebookEntries: wb.setLorebookEntries,
    createLorebookEntries: wb.createLorebookEntries,
    createLorebookEntry: wb.createLorebookEntry,
    deleteLorebookEntries: wb.deleteLorebookEntries,
    deleteLorebookEntry: wb.deleteLorebookEntry,

    // lorebook (legacy)
    getLorebookSettings: wb.getLorebookSettings,
    setLorebookSettings: wb.setLorebookSettings,
    getCharLorebooks: wb.getCharLorebooks,
    setCurrentCharLorebooks: wb.setCurrentCharLorebooks,
    getLorebooks: wb.getLorebooks,
    deleteLorebook: wb.deleteLorebook,
    createLorebook: wb.createLorebook,
    getCurrentCharPrimaryLorebook: wb.getCurrentCharPrimaryLorebook,
    getChatLorebook: wb.getChatLorebook,
    setChatLorebook: wb.setChatLorebook,
    getOrCreateChatLorebook: wb.getOrCreateChatLorebook,

    // preset
    isPresetNormalPrompt: preset.isPresetNormalPrompt,
    isPresetSystemPrompt: preset.isPresetSystemPrompt,
    isPresetPlaceholderPrompt: preset.isPresetPlaceholderPrompt,
    default_preset: preset.default_preset,
    getPresetNames: preset.getPresetNames,
    getLoadedPresetName: preset.getLoadedPresetName,
    loadPreset: preset.loadPreset,
    createPreset: preset.createPreset,
    createOrReplacePreset: preset.createOrReplacePreset,
    deletePreset: preset.deletePreset,
    renamePreset: preset.renamePreset,
    getPreset: preset.getPreset,
    replacePreset: preset.replacePreset,
    updatePresetWith: preset.updatePresetWith,
    setPreset: preset.setPreset,

    // persona
    getPersonaNames: ch.getPersonaNames,
    getPersonaIds: ch.getPersonaIds,
    getCurrentPersonaName: ch.getCurrentPersonaName,
    getCurrentPersonaId: ch.getCurrentPersonaId,
    getPersonaAvatarPath: ch.getPersonaAvatarPath,
    createPersona: ch.createPersona,
    createOrReplacePersona: ch.createOrReplacePersona,
    deletePersona: ch.deletePersona,
    getPersona: ch.getPersona,
    replacePersona: ch.replacePersona,
    updatePersonaWith: ch.updatePersonaWith,

    // raw character
    RawCharacter: ch.RawCharacter,
    getCharData: ch.getCharData,
    getCharAvatarPath: ch.getCharAvatarPath,
    getChatHistoryBrief: ch.getChatHistoryBrief,
    getChatHistoryDetail: ch.getChatHistoryDetail,

    // macro-like
    registerMacroLike: chatApi.registerMacroLike,
    unregisterMacroLike: chatApi.unregisterMacroLike,

    // script
    getAllEnabledScriptButtons: () => cloneDeep(runtime.buttonMap()),
    getScriptTrees,
    replaceScriptTrees,
    updateScriptTreesWith,

    // slash
    triggerSlash,
    triggerSlashWithResult: triggerSlash,

    // tavern regex
    formatAsTavernRegexedString: ch.formatAsTavernRegexedString,
    isCharacterTavernRegexesEnabled: ch.isCharacterTavernRegexesEnabled,
    getTavernRegexes: ch.getTavernRegexes,
    replaceTavernRegexes: ch.replaceTavernRegexes,
    updateTavernRegexesWith: ch.updateTavernRegexesWith,

    // util
    substitudeMacros: chatApi.substitudeMacros,
    getLastMessageId: chatApi.getLastMessageId,
    errorCatched: frame.errorCatched,
    getMessageId: frame.getMessageId,

    // variables
    registerVariableSchema: vars.registerVariableSchema,
    getVariables: vars.getVariables,
    replaceVariables: vars.replaceVariables,
    updateVariablesWith: vars.updateVariablesWith,
    insertOrAssignVariables: vars.insertOrAssignVariables,
    deleteVariable: vars.deleteVariable,
    insertVariables: vars.insertVariables,

    // version
    getTavernHelperVersion: () => TH_VERSION,
    getFrontendVersion: () => TH_VERSION,
    updateTavernHelper: async () => false,
    updateFrontendVersion: async () => false,
    getTavernVersion: () => ST_VERSION,

    // worldbook
    getWorldbookNames: wb.getWorldbookNames,
    getGlobalWorldbookNames: wb.getGlobalWorldbookNames,
    rebindGlobalWorldbooks: wb.rebindGlobalWorldbooks,
    getCharWorldbookNames: wb.getCharWorldbookNames,
    rebindCharWorldbooks: wb.rebindCharWorldbooks,
    getChatWorldbookName: wb.getChatWorldbookName,
    rebindChatWorldbook: wb.rebindChatWorldbook,
    getOrCreateChatWorldbook: wb.getOrCreateChatWorldbook,
    createWorldbook: wb.createWorldbook,
    createOrReplaceWorldbook: wb.createOrReplaceWorldbook,
    deleteWorldbook: wb.deleteWorldbook,
    getWorldbook: wb.getWorldbook,
    replaceWorldbook: wb.replaceWorldbook,
    updateWorldbookWith: wb.updateWorldbookWith,
    createWorldbookEntries: wb.createWorldbookEntries,
    deleteWorldbookEntries: wb.deleteWorldbookEntries,
  };
}

/** Rerender a message's front-ends (used after script-driven message edits). */
export const rerenderFrontends = renderMessageFrontends;
export { isEqual };
