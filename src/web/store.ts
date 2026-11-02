import { enterPromptContext } from './st/state';
import { installTokenizers, activeTokenizerModel, preloadTokenizer, tokenizerReady } from './st/tokenizers';
import { stopBackgroundAndWait } from './st/th/generate';
import { branchMessages } from '@core/st/history';
/**
 * App controller. Boots myTavern, opens chats the way SillyTavern does (getChat → printMessages →
 * CHAT_CHANGED → CHAT_CREATED → first_message → CHAT_LOADED), connects each ChatSession to the ST
 * compatibility layer (event source, variables, slash commands, card scripts, templates) and keeps
 * the reactive bits the React panels need in a zustand store.
 */
import { create } from 'zustand';
import { debounce, isEqual } from 'lodash-es';
import { ChatSession, createGreetingMessage, type SessionConfig, type SessionDeps } from '@core/session';
import type { LLMMessage } from '@core/llm/types';
import { presetSourceParams, sourceOf } from '@core/llm/connections';
import { convertCharacterBook, normalizeCard } from '@core/st/card';
import { newChatFileName, newChatHeader } from '@core/st/chat';
import { applyRegexScripts, normalizeRegexScript } from '@core/regex';
import { substituteMacros } from '@core/macros/engine';
import { DEFAULT_WI_SETTINGS, type LoreBookRef } from '@core/worldinfo/scan';
import type { PostProcessing } from '@core/prompt/postprocess';
import { RegexPlacement, type Character, type CharacterSummary, type ChatFile, type ChatSummary, type Preset } from '@core/st/types';
import { api, type AppSettings, type Profile } from './api';
import { st, extensionSettings, setOpenCharacter, syncCharacters, currentPersona } from './st/state';
import { eventSource, event_types } from './st/bus';
import { chatRenderer, type ChatActions } from './st/chat-dom';
import { attachReplyImages } from './st/message-media';
import { customMacros, scriptAgentTools } from './st/context';
import { executeSlashCommands } from './st/slash';
import { setWorldNames, setPresetNames, loadPresetData, loadWorldInfo, getCharacterFull, invalidatePreset, saveCharacterDebounced } from './st/data';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from './st/popup';
import { escapeHtml, uuidv4 } from './st/util';
import { runtime, characterTH, presetTH, flattenTrees, getTrees, isSourceEnabled, persist, thSettings } from './st/th/scripts';
import { maxContextOverride } from './st/th/optimize';
import { stopAllAudio } from './st/th/audio';
import { installGlobals } from './st/globals';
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
import { capturedStream, sandboxCapture, SANDBOX } from './st/sandbox-guard';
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

const bump = () => useApp.setState(s => ({ version: s.version + 1 }));

/** A toast; fixed English texts (from core and the server too) are looked up in the locale. */
export function notify(kind: 'info' | 'error' | 'success' | 'warning', text: string, title?: string): void {
  (window as any).toastr?.[kind]?.(t(text), title && t(title));
}

// ---- settings ---------------------------------------------------------------------------------

let pending: Partial<AppSettings> = {};
let pendingWaiters: Array<() => void> = [];
let settingsWrite: Promise<void> = Promise.resolve();
let settingsWriteError: Error | null = null;
const flushSettings = debounce(() => {
  const patch = pending;
  const profileList = st.settings?.profiles;
  const waiters = pendingWaiters;
  pending = {};
  pendingWaiters = [];
  // Serialize writes and never replace a newer local profile edit with an older response.
  settingsWrite = settingsWrite.then(async () => {
    try {
      const saved = await api.patchSettings(patch);
      settingsWriteError = null;
      if (st.settings && !pending.profiles && st.settings.profiles === profileList) {
        st.settings.profiles = saved.profiles;
        bump();
      }
    } catch (err) {
      settingsWriteError = err as Error;
      pending = { ...patch, ...pending };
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
  for (const [key, value] of Object.entries(saved)) {
    if (['extensionSettings', 'powerUser', 'tagMap'].includes(key) && value && typeof value === 'object' && (target as any)[key]) Object.assign((target as any)[key], value);
    else (target as any)[key] = value;
  }
  useApp.setState({ settings: target }); await refreshSession(); bump();
  syncConnectionManager();
}

export async function saveSettings(patch: Partial<AppSettings>, opts: { reload?: boolean } = {}): Promise<void> {
  const s = st.settings;
  if (!s) return;
  // ST emits WORLDINFO_SETTINGS_UPDATED when the global lorebooks or a world info setting change
  const wiChanged = (['worldInfo', 'globalLorebooks'] as const).some(k => k in patch && !isEqual(s[k], patch[k]));
  for (const [k, v] of Object.entries(patch)) {
    // keep the identity of objects scripts hold (extension_settings, power_user)
    if ((s as any)[k] !== v) (s as any)[k] = v;
  }
  Object.assign(pending, patch);
  // extensions read settings through ST module bindings (selected_world_info …): refresh them now
  void import('./st/st-modules').then(m => m.syncModuleBindings());
  if ('cacheRules' in patch) setUserCacheRules(patch.cacheRules);
  if (patch.profiles || patch.activeProfile || patch.extensionSettings) { syncConnectionManager(); pending.extensionSettings = s.extensionSettings; }
  // a new model or tokenizer setting: load its tokenizer in the page before anything counts with it
  if (patch.profiles || patch.activeProfile || patch.powerUser) void preloadTokenizer();
  const done = new Promise<void>(resolve => pendingWaiters.push(resolve));
  void flushSettings();
  if (wiChanged) void eventSource.emit(event_types.WORLDINFO_SETTINGS_UPDATED);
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
  await add(metadata.world_info as string | undefined, 'chat');
  await add(currentPersona()?.lorebook || (s.powerUser.persona_description_lorebook as string | undefined), 'persona');
  const charWorld = character.data.extensions?.world as string | undefined;
  if (charWorld) await add(charWorld, 'character');
  if ((!charWorld || !books.some(b => b.name === charWorld)) && character.data.character_book?.entries?.length) {
    const w = convertCharacterBook(character.data.character_book, character.name);
    books.push({ name: charWorld || character.name, source: 'character', entries: Object.values(w.entries) });
  }
  const fileName = character.avatar.replace(/\.[^.]+$/, '');
  for (const extra of s.charLore.find(x => x.name === fileName)?.extraBooks ?? []) await add(extra, 'character');
  for (const g of s.globalLorebooks ?? []) await add(g, 'global');
  return books;
}

function buildConfig(character: Character, preset: Preset, presetName: string): SessionConfig {
  const s = st.settings!;
  const profile = activeProfile(s);
  const persona = currentPersona();
  const charAllowed = s.allowedRegex.includes(character.avatar);
  const presetAllowed = s.allowedPresetRegex.includes(presetName);
  const maxContext = maxContextOverride() ?? Number(preset.openai_max_context ?? 32000);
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
      global: extensionEnabled('regex') ? s.regex.map(normalizeRegexScript) : [],
      preset: extensionEnabled('regex') && presetAllowed ? ((preset.extensions?.regex_scripts as any[]) ?? []).map(normalizeRegexScript) : [],
      character: extensionEnabled('regex') && charAllowed ? ((character.data.extensions?.regex_scripts as any[]) ?? []).map(normalizeRegexScript) : [],
    },
    layout: 'conversation',
    toolMode: s.toolMode ?? 'native',
    postProcessing: (profile.postProcessing as PostProcessing) || 'none',
    maxSteps: s.maxSteps,
    request: {
      stop: (() => { try { const list = JSON.parse(s.powerUser.custom_stopping_strings || '[]'); return Array.isArray(list) ? list.map(String) : []; } catch { return []; } })(),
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
  };
}

const persistPresetVars = debounce(() => persist('preset'), 1500);
const persistGlobalVars = debounce(() => void saveSettings({ extensionSettings: extensionSettings() }), 1000);

function sessionDeps(avatar: string): SessionDeps {
  return {
    stream: (req, signal, meta) => sandboxCapture.request
      ? capturedStream(req)
      : api.stream(st.settings!.activeProfile, req, signal, false, { source: SANDBOX ? 'playtest' : meta?.source ?? 'chat', chat: st.session?.file || undefined, character: st.session?.charName }),
    persist: async session => {
      if (session.closed || !session.file) return;
      await api.saveChat(avatar, session.file, session.header, session.messages);
    },
    events: eventSource,
    saveReplyImages: (message, urls) => attachReplyImages(message, urls),
    tokenizerReady: model => tokenizerReady(model),
    configureCharacter: async (session, index) => { const c = st.characters[index]; if (c) await configureSessionCharacter(session, await getCharacterFull(c.avatar)); },
    globals: () => extensionSettings().variables.global,
    characterVars: () => characterTH()?.variables ?? {},
    presetVars: () => presetTH()?.variables ?? {},
    scriptVars: id => runtime.data(id),
    extensionVars: id => (extensionSettings()[id] ??= {}),
    varsChanged: scope => {
      if (scope === 'global' || scope === 'extension') persistGlobalVars();
      else if (scope === 'character') saveCharacterDebounced();
      else if (scope === 'preset') persistPresetVars();
      else if (scope === 'script') {
        for (const src of ['global', 'preset', 'character'] as const) persist(src);
      }
    },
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
    interceptors: () => [...generationInterceptors(), ...(extensionEnabled('vectors') ? [rearrangeChat] : []), ...(extensionEnabled('context-manager') ? [contextInterceptor] : [])],
  };
}

/**
 * Build the next request when no chat is open, as ST does from its welcome screen: a neutral
 * "Assistant" card with an empty chat, the current preset / persona and the global world books.
 * The throwaway session never saves anything.
 */
export async function previewWithoutChat(): Promise<{ messages: LLMMessage[]; model?: string }> {
  const session = await neutralSession();
  const snap = await session.preview();
  const ready = await session.prepareRequest(snap.messages, 'normal');
  return { messages: ready.messages, model: session.config.model };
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
  const preset = (await loadPresetData(name)) ?? (await loadPresetData('Default'));
  if (!preset) throw new Error(t`The preset "${name}" doesn't exist`);
  return { preset, name: (await loadPresetData(name)) ? name : 'Default' };
}

// ---- trust ------------------------------------------------------------------------------------

/** A script that loads the MVU (MagVarUpdate) bundle. */
const MVU_SCRIPT = /MagVarUpdate|mvu[_-]?bundle|MVU-offline/i;

/** ST/Tavern Helper ask before running a card's embedded scripts and regexes. */
async function confirmEmbedded(character: Character): Promise<void> {
  const s = st.settings!;
  const scripts = flattenTrees(getTrees('character'), false).filter(x => x.content?.trim());
  const regexes = (character.data.extensions?.regex_scripts as any[]) ?? [];
  const asked: string[] = (extensionSettings().mytavern_asked ??= []);
  const needScripts = scripts.length > 0 && !s.trustedScripts.includes(character.avatar);
  const needRegex = regexes.length > 0 && !s.allowedRegex.includes(character.avatar);
  if ((!needScripts && !needRegex) || asked.includes(character.avatar)) return;
  const lines = [needScripts ? t`${scripts.length} Tavern Helper scripts` : '', needRegex ? t`${regexes.length} scoped regexes` : ''].filter(Boolean);
  const usesMvu = needScripts && scripts.some(x => MVU_SCRIPT.test(x.content));
  const result = await callGenericPopup(
    `<h3>${t`The character card "${character.name}" embeds: ${lines.join(t(', '))}`}</h3><div>${t('Allow them to run? Scripts have the same permissions as the web page, so only allow character cards you trust. You can change this later under Extensions → Tavern Helper / Regex.')}</div>${usesMvu ? `<div>${t('This includes the MVU variable framework: without it, this card\'s state variables and status bar won\'t work.')}</div>` : ''}`,
    POPUP_TYPE.CONFIRM,
    '',
    { okButton: t('Allow'), cancelButton: t('Don\'t allow') },
  );
  asked.push(character.avatar);
  // TH's own records: the cards it asked about and the cards whose scripts run, by avatar file name
  const th = thSettings().script;
  if (needScripts && !th.popuped.characters.includes(character.avatar)) th.popuped.characters.push(character.avatar);
  const patch: Partial<AppSettings> = { extensionSettings: extensionSettings() };
  if (result === POPUP_RESULT.AFFIRMATIVE) {
    if (needScripts && !th.enabled.characters.includes(character.avatar)) th.enabled.characters.push(character.avatar);
    if (needScripts) patch.trustedScripts = [...s.trustedScripts, character.avatar];
    if (needRegex) patch.allowedRegex = [...s.allowedRegex, character.avatar];
  }
  await saveSettings(patch);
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
    localStorage.setItem('mytavern:last', JSON.stringify({ avatar, file }));
    const map = JSON.parse(localStorage.getItem('mytavern:lastChats') ?? '{}');
    map[avatar] = file;
    localStorage.setItem('mytavern:lastChats', JSON.stringify(map));
  } catch {
    /* storage unavailable */
  }
}

function lastChatOf(avatar: string): string | undefined {
  try {
    return JSON.parse(localStorage.getItem('mytavern:lastChats') ?? '{}')[avatar];
  } catch {
    return undefined;
  }
}

async function closeCurrent(): Promise<void> {
  const prev = st.session;
  if (!prev) return;
  await Promise.all([prev.stopAndWait(), stopBackgroundAndWait()]);
  await prev.flush().catch(() => {});
  prev.closed = true;
  st.session = null;
  chatRenderer.attach(null);
  useApp.setState({ session: null, generating: false });
}

/** ST selectCharacterById: open the character's most recent chat, or start one. */
export async function selectCharacter(avatar: string): Promise<void> {
  if (st.character?.avatar === avatar && st.session) return;
  const chats = await api.chats(avatar).catch(() => [] as ChatSummary[]);
  const remembered = lastChatOf(avatar);
  const file = chats.find(c => c.file === remembered)?.file ?? [...chats].sort((a, b) => b.lastDate - a.lastDate)[0]?.file;
  await openChat(avatar, file);
}

/** Open (or with no `file`, create) a chat of `avatar`. */
export async function openChat(avatar: string, file?: string): Promise<void> {
  const seq = ++openSeq;
  useApp.setState({ opening: true });
  try {
    const switching = st.character?.avatar !== avatar;
    await closeCurrent();
    st.groupId = null;
    if (switching) stopAllAudio();

    const character = await getCharacterFull(avatar);
    if (seq !== openSeq) return;
    let chat: ChatFile;
    let isNew = false;
    if (file) chat = await api.chat(avatar, file);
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

    // card scripts (and the MVU bundle among them) must be listening before the chat events fire
    await runtime.reload();
    if (seq !== openSeq) return;

    chatRenderer.attach(session);
    await eventSource.emit(event_types.CHAT_CHANGED, session.file);
    if (isNew) await eventSource.emit(event_types.CHAT_CREATED);
    if (session.messages.length === 1 && !session.messages[0].is_user) {
      await eventSource.emit(event_types.MESSAGE_RECEIVED, 0, 'first_message');
      await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, 0, 'first_message');
    }
    await eventSource.emit(event_types.CHAT_LOADED);
    if (isNew) await session.flush();
    rememberLast(avatar, session.file);
    useApp.setState({ chats: await api.chats(avatar).catch(() => []) });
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
    runtime.stopAll(); stopAllAudio();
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
    localStorage.removeItem('mytavern:last');
    await runtime.reload();
    if (seq !== openSeq) return;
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
  runtime.stopAll();
  stopAllAudio();
  await runtime.reload();
  await eventSource.emit(event_types.CHAT_CHANGED, undefined);
  localStorage.removeItem('mytavern:last');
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
  if (!s || s.generating) {
    bump();
    return;
  }
  if (st.character) s.character = st.character;
  await configureSessionCharacter(s, s.character);
  s.notify();
  bump();
}

/** Re-derive the session config after the live preset / settings objects were edited in place. */
export function applyLiveEdits(): void {
  const s = st.session;
  if (s && st.preset && !s.generating) { s.config = buildConfig(s.character, st.preset, st.presetName); s.config.groupNames = st.groups.find(g => g.id === st.groupId)?.members.map(avatar => st.characters.find(c => c.avatar === avatar)?.name).filter((name): name is string => !!name); }
  bump();
}

export async function refreshCharacters(): Promise<void> {
  const list = await api.characters();
  syncCharacters(list);
  useApp.setState({ characters: list });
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
    st.groupId = group.id; stopAllAudio();
    const member = group.members.find(avatar => st.characters.some(c => c.avatar === avatar));
    const character = member ? await getCharacterFull(member) : normalizeCard({ name: group.name }, '');
    const selected = file ?? group.chat_id ?? ''; const list = await api.groupChats(group.id);
    const isNew = !selected || !list.some(c => c.file === selected); file = selected || uuidv4();
    const chat = isNew ? { header: newChatHeader(currentPersona()?.name ?? st.boot?.stUserName ?? 'User', group.name), messages: [] } : await api.groupChat(group.id, file);
    group.chat_id = file; if (!group.chats.includes(file)) group.chats.push(file); await api.saveGroup(group);
    if (seq !== openSeq) return;
    st.character = character; st.thisChid = undefined;
    const { preset, name } = await loadPreset(st.settings!.presetName); st.preset = preset; st.presetName = name;
    const session = new ChatSession(character, chat.header, chat.messages, file, [], buildConfig(character, preset, name), { ...sessionDeps(''), persist: async s => { if (!s.closed) await api.saveGroupChat(group.id, s.file, s.header, s.messages); } });
    await configureSessionCharacter(session, character);
    const { generateGroup } = await import('./st/groups');
    session.groupGenerate = (type, opts) => generateGroup(session, group.id, type, opts);
    st.session = session;
    if (isNew) for (const avatar of group.members.filter(a => !group.disabled_members.includes(a) && st.characters.some(c => c.avatar === a))) {
      const card = await getCharacterFull(avatar); const greeting = createGreetingMessage(card, text => substituteMacros(text, session.macroEnv({ char: card.name })), text => text);
      if (greeting) { greeting.original_avatar = avatar; greeting.force_avatar = api.avatarUrl(avatar); session.messages.push(greeting); }
    }
    session.subscribe(() => { if (st.session === session) { useApp.setState({ generating: session.generating || session.groupBusy }); scheduleBump(); } });
    useApp.setState({ session, editing: `group:${group.id}` });
    await runtime.reload(); if (seq !== openSeq) return;
    chatRenderer.attach(session); await eventSource.emit(event_types.CHAT_CHANGED, file);
    if (isNew) { await eventSource.emit(event_types.CHAT_CREATED); await session.flush(); }
    await eventSource.emit(event_types.CHAT_LOADED);
    useApp.setState({ chats: await api.groupChats(group.id) });
    localStorage.setItem('mytavern:last', JSON.stringify({ groupId: group.id, file }));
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
    const name = `Branch #${index} - ${newChatFileName(s.character.name).split(' - ').pop()}`;
    // what the tool calls of the messages left out changed: the branch's own variables, and the files everyone shares
    const header = structuredClone(s.header);
    const vars: ChatVars = { get: () => header.chat_metadata.variables ?? {}, set: v => { header.chat_metadata.variables = v; }, live: false };
    if (!(await offerRollback(s.messages.slice(index + 1), { action: t('branch'), swipes: true, vars }))) return;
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
  showPrompt: () => void import('./ui/th-tools').then(m => m.thTools.open('prompt')),
  notify: (kind, text) => notify(kind, text),
};

// ---- presets / personas -----------------------------------------------------------------------------

export async function selectPreset(name: string): Promise<void> {
  await saveSettings({ presetName: name });
  const { preset, name: n } = await loadPreset(name);
  st.preset = preset;
  st.presetName = n;
  await refreshSession();
  await runtime.reload();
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

export async function boot(): Promise<void> {
  const opensBefore = openSeq;
  // back from OpenRouter's authorization page (/callback/openrouter?code=)
  const openRouterCode = takeOpenRouterCode();
  try {
    installTokenizers();
    const [b] = await Promise.all([api.bootstrap(), loadLocale()]);
    applyLocale();
    st.boot = b;
    st.settings = b.settings;
    const tokenizerReady = preloadTokenizer();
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
    try {
      const { preset, name } = await loadPreset(b.settings.presetName);
      st.preset = preset;
      st.presetName = name;
    } catch (err) {
      notify('warning', (err as Error).message);
    }
    // the first screen counts tokens for the preset and chat; never wait long for it, the server still answers
    await Promise.race([tokenizerReady, new Promise(resolve => setTimeout(resolve, 30000))]);
    applyTheme();
    applyToastrPosition();
    useApp.setState({ ready: true, settings: b.settings, characters: b.characters });
    if (openRouterCode !== null) void import('./ui/api-panel').then(m => m.finishOpenRouterAuth(openRouterCode));
    // third-party extensions, like ST: after the settings, before the app is announced and a chat opens
    await loadExtensions();
    await eventSource.emit(event_types.APP_INITIALIZED);
    await runtime.reload();
    await eventSource.emit(event_types.APP_READY);

    // a play-test's sandboxed app waits for the page that opened it (st/sandbox.ts)
    if (SANDBOX) {
      (await import('./st/sandbox')).serveSandbox();
      return;
    }
    // a chat opened while the app was loading (by the user or a script) stays: reopening it would drop unsaved changes
    if (openSeq !== opensBefore) return;
    let last: { avatar: string; file: string; groupId?: string } | null = null;
    try {
      last = JSON.parse(localStorage.getItem('mytavern:last') ?? 'null');
    } catch {
      last = null;
    }
    if (last?.groupId && b.settings.powerUser.auto_load_chat !== false && st.groups.some(g => g.id === last!.groupId)) await openGroupChat(last.groupId, last.file);
    else if (last && b.settings.powerUser.auto_load_chat !== false && b.characters.some(c => c.avatar === last!.avatar)) {
      const chats = await api.chats(last.avatar).catch(() => []);
      await openChat(last.avatar, chats.some(c => c.file === last!.file) ? last.file : undefined);
    }
  } catch (err) {
    console.error(err);
    useApp.setState({ error: (err as Error).message });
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
    }
  } catch (err) {
    notify('error', (err as Error).message, t('Generation failed'));
  }
  if (s.lastError) notify('error', s.lastError, t('Generation failed'));
}

export function stopGeneration(): void {
  st.session?.stop();
}

export async function branchChat(index: number): Promise<string> {
  const s = st.session;
  if (!s) throw new Error('No chat open');
  const name = `Branch #${index} - ${newChatFileName(s.character.name).split(' - ').pop()}`;
  await forkChat(index, name, true);
  return name;
}
