import { enterPromptContext } from './st/state';
import { nextBranchName } from './st/st-parity';
import { recordItemizedPrompt, deleteItemizedPromptForMessage, swapItemizedPrompts } from './st/itemized-prompts';
import { installTokenizers, activeTokenizerModel, preloadTokenizer, preloadTokenizerAfter } from './st/tokenizers';
import { countOffThread } from './st/token-counts';
import { finishStartup, preloadModules } from './first-paint';
import { endStartupScreen, waitForServer } from './startup-screen';
import { branchMessages } from '@core/st/history';
/**
 * App controller. Boots myTavern, opens chats the way SillyTavern does (getChat → printMessages →
 * CHAT_CHANGED → CHAT_CREATED → first_message → CHAT_LOADED), connects each ChatSession to the ST
 * compatibility layer (event source, variables, slash commands, card scripts, templates) and keeps
 * the reactive bits the React panels need in a zustand store.
 */
import { create } from 'zustand';
import { debounce, isEqual } from 'lodash-es';
import { diff, textHash, type PatchOp } from '@core/json-patch';
import { ChatSession, createGreetingMessage, type SessionConfig, type SessionDeps } from '@core/session';
import { presetSourceParams, sourceOf } from '@core/llm/connections';
import { convertCharacterBook, normalizeCard } from '@core/st/card';
import { newChatFileName, newChatHeader } from '@core/st/chat';
import { presetRegexScripts } from '@core/st/preset-regex';
import { settingsChangeEvents } from '@core/st/settings-events';
import { applySpresetChatSquash, applySpresetFinalRequest, applySpresetMessageInjections, createSpresetOutputProcessor, createSpresetToolCallFormatter, spresetConsumeToolCallsAvailable } from './st/spreset';
import { applyRegexScripts, normalizeRegexScript } from '@core/regex';
import type { RegexScript } from '@core/st/types';
import { substituteMacros } from '@core/macros/engine';
import { DEFAULT_WI_SETTINGS, type LoreBookRef } from '@core/worldinfo/scan';
import type { PostProcessing } from '@core/prompt/postprocess';
import { RegexPlacement, type Character, type CharacterSummary, type ChatFile, type ChatSummary, type Preset } from '@core/st/types';
import { api, ChatBusyError, hasClosingSaves, onOtherPageWrite, ServerUnreachable, trackClosingSave, type AppSettings, type Profile } from './api';
import { WIRE_SETTINGS, toSTSettings } from '@core/st/settings-wire';
import { setRequestCompressionConfig } from './st/request-compression';
import type { LLMStreamEvent } from '@core/llm/types';
import { chatBusy, ownChat, replyJob, replySaved, takeUpReply, watchGenerations } from './st/generations';
import { st, extensionSettings, setOpenCharacter, syncCharacters, currentPersona } from './st/state';
import { eventSource, event_types } from './st/bus';
import { chatRenderer, type ChatActions } from './st/chat-dom';
import { attachReplyImages } from './st/message-media';
import { customMacros, scriptAgentTools, chatCompletionSettings } from './st/context';
import { executeSlashCommands } from './st/slash';
import { setWorldNames, setPresetNames, presetsArriving, readCharacters, loadPresetData, savePresetData, loadWorldInfo, getCharacterFull, invalidatePreset } from './st/data';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from './st/popup';
import { accountStorage } from './st/account-storage';
import { escapeHtml, uuidv4 } from './st/util';
import { installGlobals } from './st/globals';
import { initAccount, userKey } from './account';
import { initUserControls } from './st/user';
import { applyTheme } from './st/theme';
import { extensionEnabled, generationInterceptors, loadExtensions } from './st/extensions';
import { contextInterceptor } from './st/context-manager';
import { rearrangeChat } from './st/vectors';
import { syncConnectionManager } from './st/connection-manager';
import { applyLocale, loadLocale, t } from './i18n';
import { applyToastrPosition } from './ui/user-settings';
import { takeOpenRouterCode } from './openrouter-oauth';
import { setUserCacheRules } from '@core/context/cache-rules';
import { offerRollback, type ChatVars } from './st/changes';
import { capturedStream, previewCapture, TAB } from './st/tab-page';
import { onLiveSettings } from './st/live';
import { watchSync } from './st/sync-live';
// asks before AI tool calls read or change cards, books and presets, run commands or change messages
import './st/permissions';

export type PanelName = 'chats' | 'character' | null;

interface AppState {
  ready: boolean;
  error: string | null;
  settings: AppSettings | null;
  characters: CharacterSummary[];
  /** chats of the open character */
  chats: ChatSummary[];
  session: ChatSession | null;
  /** bumped whenever session data or settings change (panels re-read live objects) */
  version: number;
  generating: boolean;
  opening: boolean;
  /** character whose editor is shown in the right panel (null = list) */
  editing: string | null;
}

export const useApp = create<AppState>(() => ({
  ready: false,
  error: null,
  settings: null,
  characters: [],
  chats: [],
  session: null,
  version: 0,
  generating: false,
  opening: false,
  editing: null,
}));

export const bump = () => useApp.setState(s => ({ version: s.version + 1 }));

/** A toast; fixed English texts (from core and the server too) are looked up in the locale. */
export function notify(kind: 'info' | 'error' | 'success' | 'warning', text: string, title?: string): void {
  (window as any).toastr?.[kind]?.(t(text), title && t(title));
}

// ---- settings ---------------------------------------------------------------------------------

let pending: Partial<AppSettings> = {};
let pendingWaiters: Array<() => void> = [];
let settingsWrite: Promise<void> = Promise.resolve();
let settingsWriteError: Error | null = null;
/**
 * Each setting as the server has it, serialized: as loaded, adopted or last saved. Extensions save every setting
 * (ST's saveSettings) after normalizing theirs at load, mostly to what it was: a setting equal to the server's is
 * not sent again, which over a remote link is most of each save.
 */
const serverSettings = new Map<string, string | undefined>();
function rememberServerSettings(values: Partial<AppSettings>): void {
  for (const [key, value] of Object.entries(values)) serverSettings.set(key, JSON.stringify(value));
}
/**
 * The server changed these settings by a route of their own (a key added or selected changes the profiles):
 * what this page remembered of them is no longer the server's, so its next save of them goes out even when it
 * equals that. Otherwise putting a profile back as it was recorded would be taken for nothing to save.
 */
export function forgetServerSettings(keys: string[]): void {
  for (const key of keys) serverSettings.delete(key);
}
/**
 * ST's settings (core/st/settings-wire.ts): a save of any of them posts ST's whole settings object to
 * /api/settings/save, as ST's page does at every save and whether or not anything changed. Extensions watch for
 * that request (and wait for it after asking for a save); myTavern's other settings are saved by their own keys.
 */
const ST_SETTINGS = new Set<string>(WIRE_SETTINGS);
/** Settings the server takes only whole (it rewrites them on the way in, or they are small): server/versioned.ts. */
const WHOLE_SETTINGS = new Set(['version', 'profiles', 'activeProfile', 'proxyPresets', 'vectorKeyRefs', 'cacheRules']);
/**
 * A setting sent as the change to the value the server has (server/versioned.ts applySettingChanges), when that
 * is the smaller thing to send: extensionSettings is often MB (extensions keep scripts and data in it), of which
 * a save mostly changes one value. `base` names the server's value by its hash; the server checks it.
 */
function settingChange(key: string, serverText: string | undefined, text: string | undefined): { base: string; ops: PatchOp[] } | null {
  if (WHOLE_SETTINGS.has(key) || !serverText || !text || text.length < 2048) return null;
  const from = JSON.parse(serverText), to = JSON.parse(text);
  if (!from || typeof from !== 'object' || !to || typeof to !== 'object') return null;
  const change = { base: textHash(serverText), ops: diff(from, to) };
  return JSON.stringify(change).length < text.length * 0.6 ? change : null;
}
const flushSettings = debounce(() => {
  const queued = pending;
  const profileList = st.settings?.profiles;
  const waiters = pendingWaiters;
  pending = {};
  pendingWaiters = [];
  // Serialize writes and never replace a newer local profile edit with an older response.
  settingsWrite = settingsWrite.then(async () => {
    // compared when it goes out: the values are live objects, and what is sent is what they hold now
    const patch: Partial<AppSettings> = {};
    const sent = new Map<string, string | undefined>();
    const changes: Record<string, { base: string; ops: PatchOp[] }> = {};
    const whole = Object.keys(queued).filter(key => ST_SETTINGS.has(key));
    for (const [key, value] of Object.entries(queued)) {
      if (ST_SETTINGS.has(key)) continue;
      const text = JSON.stringify(value);
      if (serverSettings.has(key) && serverSettings.get(key) === text) continue;
      const change = settingChange(key, serverSettings.get(key), text);
      if (change) changes[key] = change;
      else (patch as any)[key] = value;
      sent.set(key, text);
    }
    try {
      // the settings as they are now: the live objects, which the queue only names
      if (whole.length && st.settings) await api.saveSTSettings(JSON.stringify(toSTSettings(st.settings)));
      if (sent.size) {
        let saved: Awaited<ReturnType<typeof api.patchSettingChanges>> = null;
        if (Object.keys(changes).length) {
          saved = await api.patchSettingChanges(patch, changes);
          // the server has other values (another page saved them): those go whole after all, as they were when compared
          if (!saved) for (const key of Object.keys(changes)) (patch as any)[key] = JSON.parse(sent.get(key)!);
        }
        saved ??= await api.patchSettings(patch);
        for (const [key, text] of sent) serverSettings.set(key, text);
        // a value the server's copy of came out differently (the order of its keys): its next save is whole
        for (const [key, hash] of Object.entries(saved.hashes ?? {})) if (hash !== textHash(sent.get(key) ?? '')) serverSettings.delete(key);
        // the server's public view of them (key references made `hasKey`), and it may choose another active one
        if (patch.profiles) { serverSettings.set('profiles', JSON.stringify(saved.profiles)); serverSettings.delete('activeProfile'); }
        if (st.settings && !pending.profiles && st.settings.profiles === profileList) {
          st.settings.profiles = saved.profiles;
          bump();
        }
      }
      settingsWriteError = null;
    } catch (err) {
      settingsWriteError = err as Error;
      // the live objects again, as they are when the save is retried
      pending = { ...Object.fromEntries([...whole, ...sent.keys()].map(key => [key, (queued as any)[key]])), ...pending };
      notify('error', t`Could not save settings: ${(err as Error).message}`);
    }
    for (const w of waiters) w();
  });
  return settingsWrite;
}, 300);

/** Connect and key operations must wait until all live connection edits reach the server. */
export async function persistSettings(): Promise<void> {
  if (Object.keys(pending).length) void flushSettings();
  flushSettings.flush();
  await settingsWrite;
  if (settingsWriteError) throw settingsWriteError;
}

/** Apply server-side key operations without persisting the public key projection back. */
export async function adoptSettings(saved: AppSettings): Promise<void> {
  if (!st.settings) return;
  const target = st.settings;
  rememberServerSettings(saved);
  for (const [key, value] of Object.entries(saved)) {
    if (['extensionSettings', 'powerUser', 'tagMap'].includes(key) && value && typeof value === 'object' && (target as any)[key]) Object.assign((target as any)[key], value);
    else (target as any)[key] = value;
  }
  useApp.setState({ settings: target }); await refreshSession(); bump();
  syncConnectionManager();
}

/**
 * Another page changed these settings (st/live.ts): take in the saved values, but not of those this page
 * is about to save itself. Otherwise this page's next save of a whole setting (extensionSettings) would put
 * back what it had: another tab's global variables, another device's extension switches.
 */
async function adoptOtherPageSettings(keys: string[]): Promise<void> {
  if (!st.settings) return;
  // this page's save of those goes out even if it equals what the server had: it now has something else
  for (const k of keys) serverSettings.delete(k);
  const wanted = keys.filter(k => !(k in pending));
  if (!wanted.length) return;
  const saved = await api.settings(wanted);
  const picked = Object.fromEntries(wanted.filter(k => k in saved && !(k in pending)).map(k => [k, (saved as any)[k]])) as Partial<AppSettings>;
  if (!Object.keys(picked).length) return;
  await adoptSettings(picked as AppSettings);
  void import('./st/st-modules').then(m => m.syncModuleBindings());
  if ('regex' in picked || 'extensionSettings' in picked) globalRegexMemo = null;
}

export async function saveSettings(patch: Partial<AppSettings>, opts: { reload?: boolean } = {}): Promise<void> {
  const s = st.settings;
  if (!s) return;
  // ST raises these from its settings panels; extensions follow preset / persona / connection changes.
  const profileBefore = s.profiles?.length ? activeProfile(s) : undefined;
  const settingsBefore = { presetName: s.presetName, personaAvatar: s.personaAvatar, source: profileBefore ? sourceOf(profileBefore).id : undefined, model: profileBefore?.model };
  // ST emits WORLDINFO_SETTINGS_UPDATED when the global lorebooks or a world info setting change
  const wiChanged = (['worldInfo', 'globalLorebooks'] as const).some(k => k in patch && !isEqual(s[k], patch[k]));
  for (const [k, v] of Object.entries(patch)) {
    // keep the identity of objects scripts hold (extension_settings, power_user)
    if ((s as any)[k] !== v) (s as any)[k] = v;
  }
  Object.assign(pending, patch);
  // extensions read settings through ST module bindings (selected_world_info …): refresh them now
  void import('./st/st-modules').then(m => m.syncModuleBindings());
  if ('regex' in patch || 'extensionSettings' in patch) globalRegexMemo = null;
  if ('cacheRules' in patch) setUserCacheRules(patch.cacheRules);
  if (patch.profiles || patch.activeProfile || patch.extensionSettings) { syncConnectionManager(); pending.extensionSettings = s.extensionSettings; }
  // a new model or tokenizer setting: load its tokenizer in the page before anything counts with it
  if (patch.profiles || patch.activeProfile || patch.powerUser) void preloadTokenizer();
  const done = new Promise<void>(resolve => pendingWaiters.push(resolve));
  void flushSettings();
  if (wiChanged) void eventSource.emit(event_types.WORLDINFO_SETTINGS_UPDATED);
  const profileAfter = s.profiles?.length ? activeProfile(s) : undefined;
  for (const change of settingsChangeEvents(settingsBefore, { presetName: s.presetName, personaAvatar: s.personaAvatar, source: profileAfter ? sourceOf(profileAfter).id : undefined, model: profileAfter?.model })) {
    void eventSource.emit((event_types as unknown as Record<string, string>)[change.event], ...change.args);
  }
  useApp.setState({ settings: s });
  bump();
  if (opts.reload) await refreshSession();
  await done;
}

export function activeProfile(s: AppSettings = st.settings!): Profile {
  return s.profiles.find(p => p.id === s.activeProfile) ?? s.profiles[0];
}

// ---- building sessions --------------------------------------------------------------------------

async function loadBooks(character: Character, metadata: Record<string, any>): Promise<LoreBookRef[]> {
  const s = st.settings!;
  const books: LoreBookRef[] = [];
  const add = async (name: string | undefined, source: LoreBookRef['source']) => {
    if (!name || books.some(b => b.name === name)) return;
    const w = await loadWorldInfo(name);
    if (w) books.push({ name, source, entries: Object.values(w.entries) });
  };
  const chatWorld = metadata.world_info as string | undefined;
  const personaWorld = currentPersona()?.lorebook || (s.powerUser.persona_description_lorebook as string | undefined);
  const charWorld = character.data.extensions?.world as string | undefined;
  const fileName = character.avatar.replace(/\.[^.]+$/, '');
  const extraWorlds = s.charLore.find(x => x.name === fileName)?.extraBooks ?? [];
  // all downloads start now (loadWorldInfo keeps them); the books are still added in priority order
  for (const name of new Set([chatWorld, personaWorld, charWorld, ...extraWorlds, ...(s.globalLorebooks ?? [])])) {
    if (name) loadWorldInfo(name).catch(() => {});
  }
  await add(chatWorld, 'chat');
  await add(personaWorld, 'persona');
  if (charWorld) await add(charWorld, 'character');
  if ((!charWorld || !books.some(b => b.name === charWorld)) && character.data.character_book?.entries?.length) {
    const w = convertCharacterBook(character.data.character_book, character.name);
    books.push({ name: charWorld || character.name, source: 'character', entries: Object.values(w.entries) });
  }
  for (const extra of extraWorlds) await add(extra, 'character');
  for (const g of s.globalLorebooks ?? []) await add(g, 'global');
  return books;
}

/**
 * The global regex scripts normalized, recomputed when the list (`extension_settings.regex`) or a script
 * in it is replaced, or the settings are saved (extensions edit scripts in place, then save).
 */
let globalRegexMemo: { list: unknown[]; items: unknown[]; scripts: RegexScript[] } | null = null;
function liveGlobalRegex(): RegexScript[] {
  const list: unknown[] = Array.isArray(st.settings?.regex) ? st.settings!.regex : [];
  const memo = globalRegexMemo;
  if (memo && memo.list === list && memo.items.length === list.length && memo.items.every((x, i) => x === list[i])) return memo.scripts;
  const scripts = (list as RegexScript[]).map(normalizeRegexScript);
  globalRegexMemo = { list, items: [...list], scripts };
  return scripts;
}

function buildConfig(character: Character, preset: Preset, presetName: string): SessionConfig {
  const s = st.settings!;
  const profile = activeProfile(s);
  const persona = currentPersona();
  const charAllowed = s.allowedRegex.includes(character.avatar);
  const presetAllowed = s.allowedPresetRegex.includes(presetName);
  const maxContext = Number(preset.openai_max_context ?? 32000);
  return {
    replyPrefix: String(s.powerUser.user_prompt_bias ?? ''),
    // ST power_user.reasoning defaults
    promptReasoning: {
      addToPrompts: !!s.powerUser.reasoning?.add_to_prompts,
      maxAdditions: Number(s.powerUser.reasoning?.max_additions ?? 1) || 0,
      prefix: String(s.powerUser.reasoning?.prefix ?? '<think>'),
      suffix: String(s.powerUser.reasoning?.suffix ?? '</think>'),
      separator: String(s.powerUser.reasoning?.separator ?? '\n'),
    },
    stoppingStringsMacro: s.powerUser.custom_stopping_strings_macro !== false,
    tokenizerModel: activeTokenizerModel(),
    userName: persona?.name ?? st.boot?.stUserName ?? 'User',
    persona,
    preset,
    presetName,
    wi: { ...DEFAULT_WI_SETTINGS, ...(s.worldInfo ?? {}), maxContext },
    regex: {
      // ST reads extension_settings.regex when it applies the scripts: what extensions add counts at once
      get global() { return extensionEnabled('regex') ? liveGlobalRegex() : []; },
      preset: extensionEnabled('regex') && presetAllowed ? presetRegexScripts(preset).map(normalizeRegexScript) : [],
      character: extensionEnabled('regex') && charAllowed ? ((character.data.extensions?.regex_scripts as any[]) ?? []).map(normalizeRegexScript) : [],
    },
    layout: 'conversation',
    toolMode: s.toolMode ?? 'native',
    postProcessing: (profile.postProcessing as PostProcessing) || 'none',
    maxSteps: s.maxSteps,
    request: {
      stop: (() => {
        try {
          const list = JSON.parse(s.powerUser.custom_stopping_strings || '[]');
          const ephemeral = [...(((globalThis as any).__mtEphemeralStops ?? new Set()) as Set<string>)];
          return [...(Array.isArray(list) ? list.map(String) : []), ...ephemeral];
        } catch { return []; }
      })(),
      model: profile.model,
      temperature: preset.temperature,
      top_p: preset.top_p,
      frequency_penalty: preset.frequency_penalty,
      presence_penalty: preset.presence_penalty,
      ...presetSourceParams(preset, sourceOf(profile).id, s.biasPresets),
      max_tokens: preset.openai_max_tokens,
      reasoning_effort: preset.reasoning_effort,
      verbosity: typeof preset.verbosity === 'string' ? preset.verbosity : undefined,
      cache_retention: preset.cache_retention === 'long' ? 'long' : undefined,
      seed: Number(preset.seed ?? -1),
      stream: preset.stream_openai !== false,
    },
    maxContext,
    maxTokens: Number(preset.openai_max_tokens ?? 1024),
    continuePrefill: !!preset.continue_prefill,
    continuePostfix: typeof preset.continue_postfix === 'string' ? preset.continue_postfix : ' ',
    sendIfEmpty: preset.send_if_empty,
    model: profile.model,
    api: profile.provider === 'openai' ? 'custom' : profile.provider,
    completionSource: profile.provider === 'mock' ? 'custom' : sourceOf(profile).id,
    connection: profile.id,
  };
}

const persistGlobalVars = debounce(() => void saveSettings({ extensionSettings: extensionSettings() }), 1000);

/** SPreset's OutputPreprocessing over a reply's events: either the text form over the stream, or consumeToolCalls. */
async function* replyOutput(events: AsyncIterable<LLMStreamEvent>): AsyncGenerator<LLMStreamEvent> {
  const consume = spresetConsumeToolCallsAvailable();
  const formatter = consume ? await createSpresetToolCallFormatter() : null;
  const processor = consume ? null : await createSpresetOutputProcessor();
  const calls: Array<{ id?: string; name?: string; arguments: string }> = [];
  let pendingDone: { type: 'done'; finishReason?: string } | null = null;
  for await (const ev of events) {
    if (ev.type === 'tool_call') {
      if (!consume) { yield ev; continue; }
      const call = (calls[ev.index] ??= { arguments: '' });
      if (ev.id) call.id = ev.id;
      if (ev.name) call.name = ev.name;
      if (ev.argsDelta) call.arguments += ev.argsDelta;
      continue;
    }
    if (ev.type === 'done' && (consume || processor)) { pendingDone = ev; continue; }
    if (ev.type === 'text' && processor) { const out = await processor(ev.delta, false); if (out) yield { type: 'text', delta: out }; continue; }
    yield ev;
  }
  if (processor) { const tail = await processor('', true); if (tail) yield { type: 'text', delta: tail }; }
  if (consume && calls.filter(Boolean).length) {
    const text = formatter ? await formatter(calls.filter(Boolean) as Array<{ id?: string; name?: string; arguments: string }>) : '';
    if (text) yield { type: 'text', delta: text };
  }
  if (pendingDone) yield pendingDone;
}

/** A save refused because another page writes a reply into the chat: told once, and the chat read again after (st/generations.ts). */
const refusedSave = (session: ChatSession) => (err: unknown): never => {
  if (err instanceof ChatBusyError) chatBusy(session);
  throw err;
};

/** ST chat_completion_source of a connection: the generation wire carries it for extensions. */
function stStSource(connection: string): string | undefined {
  const profile = st.settings?.profiles.find(p => p.id === connection);
  return profile && profile.provider !== 'mock' ? sourceOf(profile).id : 'custom';
}

function sessionDeps(avatar: string): SessionDeps {
  return {
    stream: async function* (req, signal, meta) {
      if (previewCapture.request) { yield* capturedStream(req); return; }
      // SPreset: ChatSquash (history merged) → MessageInjections (synthetic tool turns) → FinalRequestProcessing
      const squashed = await applySpresetChatSquash(req);
      const injected = applySpresetMessageInjections(squashed);
      const prepared = await applySpresetFinalRequest(injected);
      // a chat reply's step: the server receives its answer to the end, should this page go (st/generations.ts)
      const job = !TAB && meta?.source === 'chat' && meta.reply ? replyJob(meta.reply) : undefined;
      // the connection the request was made for (its model and parameters): a reply under way when the
      // user chooses another connection goes on with its own
      const connection = meta?.connection ?? st.settings!.activeProfile;
      yield* replyOutput(api.stream(connection, prepared, signal, false, { source: TAB ? 'tab' : meta?.source ?? 'chat', chat: st.session?.file || undefined, character: st.session?.charName, stSource: stStSource(connection), job }));
    },
    persist: async session => {
      if (session.closed || !session.file) return;
      await api.saveChat(avatar, session.file, session.header, session.messages).catch(refusedSave(session));
    },
    replySaved,
    events: eventSource,
    saveReplyImages: (message, urls) => attachReplyImages(message, urls),
    countMissing: misses => countOffThread(misses),
    configureCharacter: async (session, index) => { const c = st.characters[index]; if (c) await configureSessionCharacter(session, await getCharacterFull(c.avatar)); },
    globals: () => extensionSettings().variables.global,
    varsChanged: scope => { if (scope === 'global') persistGlobalVars(); },
    customMacros: () => customMacros,
    hooks: {
      processCommands: async text => {
        const r = await executeSlashCommands(text);
        if (r.isError) notify('error', r.errorMessage, t('Slash command error'));
        return true;
      },
    },
    ui: chatRenderer,
    extraTools: scriptAgentTools,
    enterPromptContext,
    // the context manager runs last: it compresses the chat as the other interceptors left it
    // Vector Storage (ST loading order 100) takes its messages out before the context manager compresses
    interceptors: () => [...generationInterceptors(), ...(extensionEnabled('stable-diffusion') && typeof (globalThis as any).SD_ProcessTriggers === 'function' ? [(globalThis as any).SD_ProcessTriggers] : []), ...(extensionEnabled('vectors') ? [rearrangeChat] : []), ...(extensionEnabled('context-manager') ? [contextInterceptor] : [])],
    // ST's PromptManager: extensions wrapping getPromptCollection (xiaobaix prompt injection and the like)
    promptManagerInjections: async type => { const m = await import('./st/st-modules'); m.collectPromptManagerInjections(type); },
    // ST's itemized prompts follow the open chat's generations and message moves
    promptBuilt: ({ snapshot, type, mesId, session }) => { if (session === st.session) recordItemizedPrompt(snapshot, type, mesId); },
    messagesDropped: (indices, session) => { if (session === st.session) for (const i of [...indices].reverse()) deleteItemizedPromptForMessage(i); },
    messagesSwapped: (a, b, session) => { if (session === st.session) swapItemizedPrompts(a, b); },
  };
}

async function neutralSession(): Promise<ChatSession> {
  if (!st.preset) {
    const { preset, name } = await loadPreset(st.settings!.presetName);
    st.preset = preset;
    st.presetName = name;
  }
  const character: Character = {
    avatar: '',
    name: 'Assistant',
    data: { name: 'Assistant', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } as any,
  };
  const header = newChatHeader(currentPersona()?.name ?? st.boot?.stUserName ?? 'User', character.name);
  const books = await loadBooks(character, header.chat_metadata);
  const config = buildConfig(character, st.preset, st.presetName);
  return new ChatSession(character, header, [], '', books, config, { ...sessionDeps(''), persist: async () => {}, ui: undefined, varsChanged: undefined });
}

/** The session a raw request uses: the open chat's, or without a chat (ST's welcome screen) a neutral one. */
export async function requestSession(): Promise<ChatSession> {
  return st.session ?? neutralSession();
}

async function loadPreset(name: string): Promise<{ preset: Preset; name: string }> {
  const found = await loadPresetData(name);
  let preset = found ?? (await loadPresetData('Default'));
  const resolved = found ? name : 'Default';
  if (!preset) throw new Error(t`The preset "${name}" doesn't exist`);
  // ST OAI_PRESET_CHANGED_BEFORE: listeners may edit the preset before it is applied (and ask to save it)
  const event = {
    preset: structuredClone(preset),
    presetName: resolved,
    presetNameBefore: st.presetName,
    settings: chatCompletionSettings(),
    settingsToUpdate: {},
    savePreset: false,
  };
  await eventSource.emit(event_types.OAI_PRESET_CHANGED_BEFORE, event);
  if (event.preset) preset = event.preset;
  if (event.savePreset) await savePresetData(resolved, preset);
  return { preset, name: resolved };
}

// ---- trust ------------------------------------------------------------------------------------

/** ST regex checkCharEmbeddedRegexScripts: once per card, ask before its embedded (scoped) regexes run. */
async function confirmEmbedded(character: Character): Promise<void> {
  const s = st.settings!;
  const regexes = (character.data.extensions?.regex_scripts as any[]) ?? [];
  if (!regexes.length || s.allowedRegex.includes(character.avatar)) return;
  const checkKey = `AlertRegex_${character.avatar}`;
  // cards myTavern asked about before it followed ST count as asked
  if (accountStorage.getItem(checkKey) || (extensionSettings().mytavern_asked ?? []).includes(character.avatar)) return;
  accountStorage.setItem(checkKey, 'true');
  const result = await callGenericPopup(
    `<div><h3>${t('This character has embedded regex script(s).')}</h3><h3>${t('Would you like to allow using them?')}</h3><div class="m-b-1">${t("If you want to do it later, select 'Regex' from the extensions menu.")}</div></div>`,
    POPUP_TYPE.CONFIRM,
    '',
  );
  if (result === POPUP_RESULT.AFFIRMATIVE) await saveSettings({ allowedRegex: [...s.allowedRegex, character.avatar] });
}

// ---- opening chats -------------------------------------------------------------------------------

/** ST askForPersonaSelection: pick one of several personas connected to the character. */
async function askForPersona(avatars: string[]): Promise<string | null> {
  const s = st.settings!;
  const options = avatars.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(s.personas.find(p => p.avatar === a)?.name ?? a)}</option>`).join('');
  const text = escapeHtml(t('Multiple personas are connected to this character.\nSelect a persona to use for this chat.')).replace(/\n/g, '<br>');
  let picked: string | null = null;
  const ok = await callGenericPopup(`<h3>${escapeHtml(t('Select Persona'))}</h3><div>${text}</div><select id="mt_persona_pick" class="text_pole">${options}</select>`, POPUP_TYPE.CONFIRM, '', {
    onClosing: () => { picked = (document.getElementById('mt_persona_pick') as HTMLSelectElement | null)?.value ?? null; return true; },
  });
  return ok ? picked : null;
}

/**
 * ST setPersonaForChat: chat lock, then character connection, then the default persona. With
 * auto-lock the persona chosen is locked to the chat; returns whether the chat metadata changed.
 */
async function applyPersonaLock(avatar: string, metadata: Record<string, any>): Promise<boolean> {
  const s = st.settings!;
  const has = (id: unknown) => typeof id === 'string' && s.personas.some(p => p.avatar === id);
  let target = has(metadata.persona) ? (metadata.persona as string) : null;
  if (!target) {
    const connected = s.personas.filter(p => (p.connections ?? []).some(c => c.type === 'character' && c.id === avatar)).map(p => p.avatar);
    target = connected.length > 1 && s.powerUser.persona_allow_multi_connections ? await askForPersona(connected) : connected[0] ?? null;
  }
  target ??= has(s.powerUser.default_persona) ? (s.powerUser.default_persona as string) : null;
  const lock = !!target && !!s.powerUser.persona_auto_lock && metadata.persona !== target;
  if (lock) metadata.persona = target;
  if (!target || target === s.personaAvatar) return lock;
  await saveSettings({ personaAvatar: target });
  if (s.powerUser.persona_show_notifications) notify('info', s.personas.find(p => p.avatar === target)?.name ?? target, 'Persona auto-selected');
  return lock;
}

let openSeq = 0;

function rememberLast(avatar: string, file: string) {
  try {
    localStorage.setItem(userKey('mytavern:last'), JSON.stringify({ avatar, file }));
    const map = JSON.parse(localStorage.getItem(userKey('mytavern:lastChats')) ?? '{}');
    map[avatar] = file;
    localStorage.setItem(userKey('mytavern:lastChats'), JSON.stringify(map));
  } catch {
    /* storage unavailable */
  }
}

function lastChatOf(avatar: string): string | undefined {
  try {
    return JSON.parse(localStorage.getItem(userKey('mytavern:lastChats')) ?? '{}')[avatar];
  } catch {
    return undefined;
  }
}

// leaving while a closed chat is still uploading would lose its last changes: the browser asks first
addEventListener('beforeunload', event => { if (hasClosingSaves()) event.preventDefault(); });

async function closeCurrent(): Promise<void> {
  const prev = st.session;
  if (!prev) return;
  await prev.stopAndWait();
  // the screen doesn't wait for the upload: requests about this card's or group's chats do (api.ts)
  const saved = prev.flush();
  trackClosingSave(st.groupId ?? prev.character.avatar, saved);
  saved.catch(err => notify('error', (err as Error).message, t('Could not save the chat')));
  prev.closed = true;
  st.session = null;
  chatRenderer.attach(null);
  useApp.setState({ session: null, generating: false });
}

/** ST selectCharacterById: open the character's most recent chat, or start one. */
export async function selectCharacter(avatar: string): Promise<void> {  if (st.character?.avatar === avatar && st.session) return;
  const chats = await api.chats(avatar).catch(() => [] as ChatSummary[]);
  const remembered = lastChatOf(avatar);
  const file = chats.find(c => c.file === remembered)?.file ?? [...chats].sort((a, b) => b.lastDate - a.lastDate)[0]?.file;
  await openChat(avatar, file, { chats });
}

/**
 * Open (or with no `file`, create) a chat of `avatar`. `chats`: the character's chat list, when the caller has
 * just read it to choose the chat; the list is not asked for again (over a remote link a round trip each).
 */
export async function openChat(avatar: string, file?: string, opts: { chats?: ChatSummary[] } = {}): Promise<void> {
  const seq = ++openSeq;
  useApp.setState({ opening: true });
  try {
    await closeCurrent();
    st.groupId = null;

    // together: over a remote link each request in turn costs a round trip
    const chatLoad = file ? api.chat(avatar, file) : null;
    chatLoad?.catch(() => {});
    const character = await getCharacterFull(avatar);
    if (seq !== openSeq) return;
    let chat: ChatFile;
    let isNew = false;
    if (file) chat = await chatLoad!;
    else {
      const s = st.settings!;
      chat = { header: newChatHeader(currentPersona()?.name ?? st.boot?.stUserName ?? 'User', character.name), messages: [] };
      const an = s.authorNote;
      Object.assign(chat.header.chat_metadata, { note_prompt: an?.prompt ?? '', note_interval: an?.interval ?? 1, note_position: an?.position ?? 1, note_depth: an?.depth ?? 4, note_role: an?.role ?? 0 });
      file = newChatFileName(character.name);
      isNew = true;
    }
    if (seq !== openSeq) return;
    const personaLocked = await applyPersonaLock(avatar, chat.header.chat_metadata);
    if (isNew) chat.header.user_name = currentPersona()?.name ?? chat.header.user_name;

    setOpenCharacter(character, file);
    await confirmEmbedded(character);
    const { preset, name: presetName } = await loadPreset(st.settings!.presetName);
    st.preset = preset;
    st.presetName = presetName;
    const books = await loadBooks(character, chat.header.chat_metadata);
    const config = buildConfig(character, preset, presetName);
    const session = new ChatSession(character, chat.header, chat.messages, file, books, config, sessionDeps(avatar));
    ownChat(session, { avatar });
    if (isNew) {
      const regexAll = session.regexScripts();
      const greeting = createGreetingMessage(
        character,
        t => substituteMacros(t, session.macroEnv()),
        t => applyRegexScripts(t, regexAll, RegexPlacement.AI_OUTPUT, {}),
      );
      if (greeting) session.messages.push(greeting);
    }
    st.session = session;
    if (personaLocked) session.touch();
    session.subscribe(() => {
      if (st.session !== session) return;
      useApp.setState({ generating: session.generating || session.groupBusy });
      scheduleBump();
    });
    useApp.setState({ session, editing: null });

    // the chat shows first, as in ST (printMessages, then CHAT_CHANGED): card scripts can take many seconds to
    // download from their CDNs. Sending stays locked by `opening` until they are up.
    chatRenderer.attach(session);
    await eventSource.emit(event_types.CHAT_CHANGED, session.file);
    if (isNew) await eventSource.emit(event_types.CHAT_CREATED);
    if (session.messages.length === 1 && !session.messages[0].is_user) {
      await eventSource.emit(event_types.MESSAGE_RECEIVED, 0, 'first_message');
      await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, 0, 'first_message');
    }
    await eventSource.emit(event_types.CHAT_LOADED);
    if (isNew) await session.flush();
    // a reply a page that closed left in the chat is taken up (st/generations.ts), then the background tasks
    // that ended while no page had the chat open are told
    if (!TAB && !isNew) void takeUpReply(session, replyOutput).then(() => import('./st/tasks')).then(m => m.deliverPendingTasks(session)).catch(() => {});
    rememberLast(avatar, session.file);
    // a new chat is not in a list read before it was made
    useApp.setState({ chats: !isNew && opts.chats ? opts.chats : await api.chats(avatar).catch(() => []) });
  } catch (err) {
    console.error(err);
    notify('error', t`Could not open the chat: ${(err as Error).message}`);
  } finally {
    if (seq === openSeq) useApp.setState({ opening: false });
    bump();
  }
}

let bumpScheduled = false;
function scheduleBump() {
  if (bumpScheduled) return;
  bumpScheduled = true;
  requestAnimationFrame(() => {
    bumpScheduled = false;
    bump();
  });
}

export async function newChat(): Promise<void> {
  if (isTemporaryChat()) { await openTemporaryChat(); return; }
  if (st.groupId) { const group = st.groups.find(g => g.id === st.groupId)!; const file = uuidv4(); group.chat_id = file; group.chats.push(file); await api.saveGroup(group); await openGroupChat(group.id, file); return; }
  const avatar = st.character?.avatar;
  if (avatar) await openChat(avatar);
}

/** An empty file identifies an in-memory chat, including while /ask changes its character. */
export function isTemporaryChat(session: ChatSession | null = st.session): boolean {
  return !!session && session.file === '';
}

/** ST's temporary Assistant chat uses the active settings without creating a chat file. */
export async function openTemporaryChat(chat?: ChatFile): Promise<void> {
  const seq = ++openSeq;
  useApp.setState({ opening: true });
  try {
    await closeCurrent();
    if (seq !== openSeq) return;
    st.groupId = null;
    setOpenCharacter(null);
    const character = normalizeCard({ data: { name: 'Assistant' } }, '');
    const { preset, name } = await loadPreset(st.settings!.presetName);
    const header = chat?.header ?? newChatHeader(currentPersona()?.name ?? st.boot?.stUserName ?? 'User', character.name);
    const books = await loadBooks(character, header.chat_metadata);
    if (seq !== openSeq) return;
    st.preset = preset; st.presetName = name;
    header.character_name = character.name;
    setOpenCharacter(character);
    const session = new ChatSession(character, header, chat?.messages ?? [], '', books, buildConfig(character, preset, name), { ...sessionDeps(''), persist: async () => {} });
    st.session = session;
    session.subscribe(() => { if (st.session === session) { useApp.setState({ generating: session.generating }); scheduleBump(); } });
    useApp.setState({ session, chats: [], editing: null });
    localStorage.removeItem(userKey('mytavern:last'));
    chatRenderer.attach(session);
    await eventSource.emit(event_types.CHAT_CHANGED, undefined);
    if (!chat) await eventSource.emit(event_types.CHAT_CREATED);
    await eventSource.emit(event_types.CHAT_LOADED);
  } finally {
    if (seq === openSeq) useApp.setState({ opening: false });
    bump();
  }
}

/** Ask another character in the same chat, restoring prompt state even when generation fails. */
export async function generateAsCharacter(avatar: string, text = '') {
  const session = st.session; if (!session || session.generating) return null;
  if (text) await session.sendUserMessage(session.regexed(text, RegexPlacement.SLASH_COMMAND));
  const character = await getCharacterFull(avatar);
  const previous = { character: st.character, config: session.config, books: session.books };
  const before = session.messages.length;
  try {
    setOpenCharacter(character, session.file); session.character = character;
    session.config = buildConfig(character, st.preset!, st.presetName);
    session.config.messageAvatar = avatar;
    session.books = await loadBooks(character, session.header.chat_metadata);
    await session.generate('normal');
    const message = session.messages.length > before ? session.messages.at(-1)! : null;
    if (message?.name === character.name) {
      message.original_avatar = avatar; message.force_avatar = api.avatarUrl(avatar);
      session.ui?.updated(session.messages.length - 1); session.touch();
    }
    return message;
  } finally {
    session.character = previous.character ?? session.character; session.config = previous.config; session.books = previous.books;
    if (st.session === session) setOpenCharacter(previous.character, session.file);
    await session.flush(); bump();
  }
}

export async function closeChat(): Promise<void> {
  ++openSeq;
  await closeCurrent();
  st.groupId = null;
  setOpenCharacter(null);
  await eventSource.emit(event_types.CHAT_CHANGED, undefined);
  localStorage.removeItem(userKey('mytavern:last'));
  useApp.setState({ chats: [], opening: false });
  bump();
}

export async function reloadChat(): Promise<void> {
  const s = st.session;
  if (!s) return;
  await s.flush();
  if (isTemporaryChat(s)) {
    chatRenderer.reloaded();
    await eventSource.emit(event_types.CHAT_LOADED);
    bump();
    return;
  }
  if (st.groupId) { await openGroupChat(st.groupId, s.file); return; }
  await openChat(s.character.avatar, s.file);
}

export async function deleteChat(file: string): Promise<void> {
  if (isTemporaryChat() && !file) { await closeChat(); return; }
  if (st.groupId) {
    const id = st.groupId, isOpen = st.session?.file === file;
    if (isOpen) await closeCurrent();
    await api.deleteGroupChat(id, file); await refreshGroups();
    await eventSource.emit(event_types.GROUP_CHAT_DELETED, file);
    useApp.setState({ chats: await api.groupChats(id) });
    if (isOpen) await openGroupChat(id); return;
  }
  const avatar = st.character?.avatar;
  if (!avatar) return;
  const isOpen = st.session?.file === file;
  if (isOpen) await closeCurrent();
  await api.deleteChat(avatar, file);
  await eventSource.emit(event_types.CHAT_DELETED, file);
  const chats = await api.chats(avatar);
  useApp.setState({ chats });
  if (isOpen) await selectCharacter(avatar);
}

export async function renameChat(file: string, name: string): Promise<void> {
  if (st.groupId) {
    const id = st.groupId, s = st.session; await s?.flush();
    const r = await api.renameGroupChat(id, file, name); await refreshGroups();
    if (s?.file === file) s.file = r.file;
    useApp.setState({ chats: await api.groupChats(id) }); await eventSource.emit(event_types.CHAT_RENAMED, file, r.file); return;
  }
  const avatar = st.character?.avatar;
  if (!avatar) return;
  const open = st.session?.file === file;
  if (open) await st.session!.flush();
  const r = await api.renameChat(avatar, file, name);
  if (open && st.session) {
    st.session.file = r.file;
    rememberLast(avatar, r.file);
    const ch = st.characters[st.thisChid ?? -1];
    if (ch) ch.chat = r.file;
  }
  useApp.setState({ chats: await api.chats(avatar) });
}

/** Rebuild the open session's config and world books after settings or bindings changed. */
export async function refreshSession(opts: { reloadPreset?: boolean } = {}): Promise<void> {
  const s = st.session;
  if (opts.reloadPreset) invalidatePreset();
  if (opts.reloadPreset || !st.preset || st.presetName !== st.settings!.presetName) {
    const { preset, name } = await loadPreset(st.settings!.presetName);
    st.preset = preset;
    st.presetName = name;
  }
  if (!s || s.generating || s.groupBusy) {
    // a reply under way keeps the settings it started with; the session takes the new ones when it ends
    if (s) refreshWhenIdle(s);
    bump();
    return;
  }
  if (st.character) s.character = st.character;
  await configureSessionCharacter(s, s.character);
  s.notify();
  bump();
}

const awaitingRefresh = new WeakSet<ChatSession>();

/** Settings changed while the session wrote a reply: refresh it once the reply has ended. */
function refreshWhenIdle(s: ChatSession): void {
  if (awaitingRefresh.has(s)) return;
  awaitingRefresh.add(s);
  const stop = s.subscribe(() => {
    if (s.generating || s.groupBusy) return;
    stop();
    awaitingRefresh.delete(s);
    if (st.session === s && !s.closed) void refreshSession();
  });
}

/** Re-derive the session config after the live preset / settings objects were edited in place. */
export function applyLiveEdits(): void {
  const s = st.session;
  if (s && st.preset && !s.generating) { s.config = buildConfig(s.character, st.preset, st.presetName); s.config.groupNames = st.groups.find(g => g.id === st.groupId)?.members.map(avatar => st.characters.find(c => c.avatar === avatar)?.name).filter((name): name is string => !!name); }
  bump();
}

/** ST getCharacters: the list, then each card in full (one that did not change is a 304). */
export async function refreshCharacters(): Promise<void> {
  const list = await api.characters();
  syncCharacters(list);
  useApp.setState({ characters: list });
  await readCharacters();
  bump();
}

export async function refreshGroups(): Promise<void> {
  const groups = await api.groups(); st.groups.splice(0, st.groups.length, ...groups); bump();
}

export async function createCheckpoint(index: number, name: string): Promise<string> {
  const s = st.session; if (!s?.messages[index]) return '';
  name ||= `Checkpoint #${index} - ${newChatFileName(s.character.name).split(' - ').pop()}`;
  await forkChat(index, name, false);
  s.messages[index].extra = { ...s.messages[index].extra, bookmark_link: name };
  s.touch(); s.ui?.updated(index); await s.flush(); return name;
}

export async function configureSessionCharacter(session: ChatSession, character: Character): Promise<void> {
  session.character = character; session.config = buildConfig(character, st.preset!, st.presetName);
  session.config.groupNames = st.groups.find(g => g.id === st.groupId)?.members.map(avatar => st.characters.find(c => c.avatar === avatar)?.name).filter((name): name is string => !!name);
  session.books = await loadBooks(character, session.header.chat_metadata);
}

export async function openGroupChat(id: string, file?: string): Promise<void> {
  const seq = ++openSeq; useApp.setState({ opening: true });
  try {
    await closeCurrent(); await refreshGroups();
    const group = st.groups.find(g => g.id === String(id)); if (!group) throw new Error(`Group ${id} not found`);
    st.groupId = group.id;
    const member = group.members.find(avatar => st.characters.some(c => c.avatar === avatar));
    const character = member ? await getCharacterFull(member) : normalizeCard({ name: group.name }, '');
    const selected = file ?? group.chat_id ?? ''; const list = await api.groupChats(group.id);
    const isNew = !selected || !list.some(c => c.file === selected); file = selected || uuidv4();
    const chat = isNew ? { header: newChatHeader(currentPersona()?.name ?? st.boot?.stUserName ?? 'User', group.name), messages: [] } : await api.groupChat(group.id, file);
    group.chat_id = file; if (!group.chats.includes(file)) group.chats.push(file); await api.saveGroup(group);
    if (seq !== openSeq) return;
    st.character = character; st.thisChid = undefined;
    const { preset, name } = await loadPreset(st.settings!.presetName); st.preset = preset; st.presetName = name;
    const session = new ChatSession(character, chat.header, chat.messages, file, [], buildConfig(character, preset, name), { ...sessionDeps(''), persist: async s => { if (!s.closed) await api.saveGroupChat(group.id, s.file, s.header, s.messages).catch(refusedSave(s)); } });
    ownChat(session, { group: group.id });
    await configureSessionCharacter(session, character);
    const { generateGroup } = await import('./st/groups');
    session.groupGenerate = (type, opts) => generateGroup(session, group.id, type, opts);
    st.session = session;
    if (isNew) for (const avatar of group.members.filter(a => !group.disabled_members.includes(a) && st.characters.some(c => c.avatar === a))) {
      const card = await getCharacterFull(avatar);
      // ST CHARACTER_FIRST_MESSAGE_SELECTED: a listener may replace the greeting (eventArgs.output)
      const args: { input: string; output: string; character: Character } = { input: card.data.first_mes ?? '', output: '', character: card };
      eventSource.emitSync(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, args);
      const chosen = args.output || args.input;
      const withGreeting = chosen !== card.data.first_mes ? { ...card, data: { ...card.data, first_mes: chosen } } : card;
      const greeting = createGreetingMessage(withGreeting, text => substituteMacros(text, session.macroEnv({ char: card.name })), text => text);
      if (greeting) { greeting.original_avatar = avatar; greeting.force_avatar = api.avatarUrl(avatar); session.messages.push(greeting); }
    }
    session.subscribe(() => { if (st.session === session) { useApp.setState({ generating: session.generating || session.groupBusy }); scheduleBump(); } });
    useApp.setState({ session, editing: `group:${group.id}` });
    chatRenderer.attach(session); await eventSource.emit(event_types.CHAT_CHANGED, file);
    if (isNew) { await eventSource.emit(event_types.CHAT_CREATED); await eventSource.emit(event_types.GROUP_CHAT_CREATED); await session.flush(); }
    await eventSource.emit(event_types.CHAT_LOADED);
    // a member's reply a page that closed left in the chat is taken up (st/generations.ts)
    if (!TAB && !isNew) void takeUpReply(session, replyOutput).catch(() => {});
    useApp.setState({ chats: await api.groupChats(group.id) });
    localStorage.setItem(userKey('mytavern:last'), JSON.stringify({ groupId: group.id, file }));
  } catch (err) { notify('error', (err as Error).message, t('Could not open the group chat')); }
  finally { if (seq === openSeq) useApp.setState({ opening: false }); bump(); }
}

/** Save a copy of the chat up to `index` and open it (ST branch / checkpoint). */
async function forkChat(index: number, name: string, open: boolean, header = structuredClone(st.session!.header)): Promise<string> {
  const s = st.session!;
  if (isTemporaryChat(s)) throw new Error(t('Temporary chats don\'t support checkpoints or branches; export the chat first.'));
  const avatar = s.character.avatar;
  if (!open) header.chat_metadata.main_chat = s.file;
  const messages = structuredClone(branchMessages(s.messages, index));
  if (st.groupId) { const id = st.groupId; await api.saveGroupChat(id, name, header, messages); await refreshGroups(); if (open) await openGroupChat(id, name); }
  else { await api.saveChat(avatar, name, header, messages); if (open) await openChat(avatar, name); }
  if (!open) useApp.setState({ chats: st.groupId ? await api.groupChats(st.groupId) : await api.chats(avatar) });
  return name;
}

export const chatActions: ChatActions = {
  branch: async index => {
    const s = st.session;
    if (!s) return;
    if (isTemporaryChat(s)) { notify('info', t('Temporary chats don\'t support branches; export the chat first.')); return; }
    // ST bookmarks.js createBranch: "<chat> - Branch #N", linked back to this chat, recorded on the message
    const name = await nextBranchName(s.file);
    if (!name) { notify('error', t('Could not generate a unique branch name.')); return; }
    // what the tool calls of the messages left out changed: the branch's own variables, and the files everyone shares
    const header = structuredClone(s.header);
    Object.assign(header.chat_metadata, { main_chat: s.file, integrity: uuidv4() });
    const vars: ChatVars = { get: () => header.chat_metadata.variables ?? {}, set: v => { header.chat_metadata.variables = v; }, live: false };
    if (!(await offerRollback(s.messages.slice(index + 1), { action: t('branch'), swipes: true, vars }))) return;
    const message = s.messages[index] as any;
    if (message) {
      if (typeof message.extra !== 'object' || !message.extra) message.extra = {};
      if (!Array.isArray(message.extra.branches)) message.extra.branches = [];
      message.extra.branches.push(name);
      s.touch();
      await s.flush();
    }
    await forkChat(index, name, true, header);
  },
  checkpoint: async index => {
    const s = st.session;
    if (!s) return;
    if (isTemporaryChat(s)) { notify('info', t('Temporary chats don\'t support checkpoints; export the chat first.')); return; }
    const input = await callGenericPopup(t('Enter Checkpoint Name:'), POPUP_TYPE.INPUT, `Checkpoint #${index} - ${newChatFileName('x').split(' - ').pop()}`);
    if (!input || typeof input !== 'string') return;
    await forkChat(index, input, false);
    const msg = s.messages[index];
    msg.extra = { ...(msg.extra ?? {}), bookmark_link: input } as any;
    s.touch();
    chatRenderer.updated(index);
  },
  openCheckpoint: async name => {
    if (st.groupId) { await openGroupChat(st.groupId, name); return; }
    const avatar = st.character?.avatar;
    if (avatar) await openChat(avatar, name);
  },
  notify: (kind, text) => notify(kind, text),
};

// ---- presets / personas -----------------------------------------------------------------------------

export async function selectPreset(name: string): Promise<void> {
  await saveSettings({ presetName: name });
  const { preset, name: n } = await loadPreset(name);
  st.preset = preset;
  st.presetName = n;
  await refreshSession();
  await eventSource.emit(event_types.OAI_PRESET_CHANGED_AFTER);
}

export async function selectPersona(avatar: string): Promise<void> {
  await saveSettings({ personaAvatar: avatar });
  const s = st.session;
  // ST persona_auto_lock: a persona chosen in a chat is locked to it
  if (s && st.settings!.powerUser.persona_auto_lock && s.header.chat_metadata.persona !== avatar) {
    s.header.chat_metadata.persona = avatar;
    s.touch();
  }
  if (s) {
    s.config = buildConfig(s.character, s.config.preset, s.config.presetName);
    s.books = await loadBooks(s.character, s.header.chat_metadata);
    chatRenderer.reloaded();
  }
  await eventSource.emit(event_types.SETTINGS_UPDATED);
  bump();
}

// ---- boot ---------------------------------------------------------------------------------------------

/** Resolves once no chat has been opening for `ms`. */
async function noChatOpeningFor(ms: number): Promise<void> {
  let since = Date.now();
  while (Date.now() - since < ms) {
    await new Promise(resolve => setTimeout(resolve, 500));
    if (useApp.getState().opening) since = Date.now();
  }
}

export async function boot(): Promise<void> {
  const opensBefore = openSeq;
  // back from OpenRouter's authorization page (/callback/openrouter?code=)
  const openRouterCode = takeOpenRouterCode();
  let firstScreenDone = () => {};
  const firstScreen = new Promise<void>(resolve => { firstScreenDone = resolve; });
  try {
    installTokenizers();
    // every preset (ST's openai_settings) can be MB: it downloads alongside (index.html asked for both at once)
    // and the first screen waits only for the bootstrap; whatever reads a preset waits for them (st/data.ts)
    const presets = presetsArriving(api.presetData());
    presets.catch(err => console.warn('[myTavern] the presets did not load at once; each is read when needed', err));
    // a browser's first visit: the extensions' files, asked for as soon as the bootstrap names them (not after
    // the locale) rather than one import after another
    const bootstrap = api.bootstrap();
    bootstrap.then(boot => preloadModules(boot.startupModules), () => {});
    const [b] = await Promise.all([bootstrap, loadLocale()]);
    applyLocale();
    st.boot = b;
    setRequestCompressionConfig(b.requestCompression);
    // who is signed in, before anything reads a user's keys in this browser (account.ts), and ST's user.js
    initAccount(b.account);
    initUserControls(b.account);
    st.settings = b.settings;
    // before any extension normalizes its settings in place
    rememberServerSettings(b.settings);
    // a few MB that a remote link takes many seconds over: after the first screen, and out of the way of a card
    // being opened (a request that needs counts loads it at once); panels then redraw with real counts
    void preloadTokenizerAfter(firstScreen.then(() => noChatOpeningFor(12000))).then(bump);
    setUserCacheRules(b.settings.cacheRules);
    st.saveSettings = saveSettings;
    st.openChat = (avatar, file) => (file ? openChat(avatar, file) : selectCharacter(avatar));
    st.reloadChat = reloadChat;
    st.refreshCharacters = refreshCharacters;
    st.refreshSession = refreshSession;
    setWorldNames(b.worlds);
    setPresetNames(b.presets);
    syncCharacters(b.characters);
    st.groups.splice(0, st.groups.length, ...(b.groups ?? []));
    installGlobals();
    syncConnectionManager();
    applyTheme();
    applyToastrPosition();
    // the first screen; the panels show the preset once it is in
    useApp.setState({ ready: true, settings: b.settings, characters: b.characters });
    endStartupScreen();
    // every card in full by APP_READY, as ST reads them after the extensions: the ones this browser keeps cost
    // little (`unchanged`) and go alongside them; new ones (a first visit's MB) only after, not to hold the extensions up
    const keptCards = readCharacters('kept');
    try {
      const { preset, name } = await loadPreset(b.settings.presetName);
      st.preset = preset;
      st.presetName = name;
    } catch (err) {
      notify('warning', (err as Error).message);
    }
    bump();
    if (openRouterCode !== null) void import('./ui/api-panel').then(m => m.finishOpenRouterAuth(openRouterCode));
    // third-party extensions, like ST: after the settings, before the app is announced and a chat opens
    await loadExtensions();
    await keptCards;
    await readCharacters('rest');
    // background tasks of the open chat that end: the event for apps, and their notices to its model (st/tasks.ts)
    if (!TAB) (await import('./st/tasks')).watchTasks();
    // replies other pages write into the open chat: taken up, or the chat read again, when they end (st/generations.ts)
    if (!TAB) watchGenerations();
  // the workbench beside the chat: its folders, editor, diffs, preview and commands
  if (!TAB) (await import('./st/workbench')).installWorkbench();
    // a tool's tab keeps its settings to itself (st/tab-page.ts)
    if (!TAB) onLiveSettings(keys => void adoptOtherPageSettings(keys).catch(err => console.warn('[myTavern] settings changed in another page could not be taken in', err)));
    // a card, world book or preset another page of the app wrote: this page reads it again
    onOtherPageWrite(w => void (async () => {
      if (await (await import('./st/data')).otherPageWrote(w)) await refreshSession({ reloadPreset: w.kind === 'preset' });
    })().catch(err => console.warn('[myTavern] a write in another page could not be taken in', err)));
    // what a sync or a backup import changed on the server: chats, the card list, … (st/sync-live.ts)
    watchSync();
    await eventSource.emit(event_types.APP_INITIALIZED);
    await eventSource.emit(event_types.APP_READY);

    // a tool's tab waits for the page that opened it (st/tab-api.ts)
    if (TAB) {
      (await import('./st/tab-api')).serveTab();
      return;
    }
    // a chat opened while the app was loading (by the user or a script) stays: reopening it would drop unsaved changes
    if (openSeq !== opensBefore) return;
    let last: { avatar: string; file: string; groupId?: string } | null = null;
    try {
      last = JSON.parse(localStorage.getItem(userKey('mytavern:last')) ?? 'null');
    } catch {
      last = null;
    }
    if (last?.groupId && b.settings.powerUser.auto_load_chat !== false && st.groups.some(g => g.id === last!.groupId)) await openGroupChat(last.groupId, last.file);
    else if (last && b.settings.powerUser.auto_load_chat !== false && b.characters.some(c => c.avatar === last!.avatar)) {
      const chats = await api.chats(last.avatar).catch(() => []);
      await openChat(last.avatar, chats.some(c => c.file === last!.file) ? last.file : undefined, { chats });
    }
  } catch (err) {
    console.error(err);
    // the server is not there (yet): the cover stays and the page starts again when it answers
    if (err instanceof ServerUnreachable) {
      waitForServer();
      return;
    }
    endStartupScreen();
    // the failure in the user's language, also when it came before the texts
    await loadLocale();
    useApp.setState({ error: (err as Error).message });
  } finally {
    finishStartup();
    firstScreenDone();
  }
}

// ---- input actions (send form / options menu) -----------------------------------------------------------

export async function generate(type: 'normal' | 'regenerate' | 'swipe' | 'continue' | 'impersonate', text = '', extra?: Record<string, unknown>): Promise<void> {
  const s = st.session;
  if (!s || s.generating) return;
  try {
    if (type === 'impersonate') {
      const out = await s.generate('impersonate');
      const ta = document.querySelector<HTMLTextAreaElement>('#send_textarea');
      if (ta && out) {
        ta.value = out;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } else {
      if (type === 'regenerate' && !(await offerRollback(s.regenerateTarget(), { action: t('regenerate'), swipes: true }))) return;
      await s.generate(type, type === 'normal' ? { userInput: text, userExtra: extra } : {});
      await sendQueued(s);
    }
  } catch (err) {
    notify('error', (err as Error).message, t('Generation failed'));
  }
  if (s.lastError) notify('error', s.lastError, t('Generation failed'));
}

/**
 * A message sent while a reply is generated: queued, for the model before the reply's next step
 * (ChatSession.queued).
 */
export async function queueMessage(text: string, extra?: Record<string, unknown>): Promise<void> {
  const s = st.session;
  if (!s) return;
  s.queueUserMessage(text, extra);
}

/** What a reply ended before taking: sent now, the last of it with a reply. */
export async function sendQueued(s: ChatSession): Promise<void> {
  while (!s.closed && !s.generating && s.queued.length) {
    const items = s.takeQueued();
    for (const q of items.slice(0, -1)) await s.sendUserMessage(q.text, { extra: q.extra });
    const last = items.at(-1)!;
    await s.generate('normal', { userInput: last.text, userExtra: last.extra });
  }
}

export function stopGeneration(): void {
  st.session?.stop();
  // the stop button also stops what an extension handed to setExternalAbortController (ST stopGeneration)
  void import('./st/st-parity').then(m => m.abortExternalController());
}

/** ST bookmarks.js branchChat: a branch up to `index`, opened. */
export async function branchChat(index: number): Promise<string> {
  const s = st.session;
  if (!s) throw new Error('No chat open');
  const { branchChat: stBranchChat } = await import('./st/st-parity');
  const name = await stBranchChat(index);
  if (!name) throw new Error('Could not create the branch');
  return name;
}
