/**
 * ChatSession — one open chat with one character.
 *
 * Owns the ST-format chat (header + messages) and runs generations through
 * assemble → layout → agent loop. Every step emits SillyTavern's events in ST's order and
 * with ST's payloads, so extensions written for ST (Tavern Helper scripts, MVU, Prompt
 * Template) can hook generation exactly as they do there. State frameworks such as MVU are not part of
 * the session: as in ST, they are the card's Tavern Helper scripts and work through these events.
 *
 *   GENERATION_STARTED → GENERATION_AFTER_COMMANDS → MESSAGE_SENT → USER_MESSAGE_RENDERED →
 *   WORLDINFO_ENTRIES_LOADED → WORLD_INFO_ACTIVATED → CHAT_COMPLETION_PROMPT_READY →
 *   GENERATE_AFTER_DATA → CHAT_COMPLETION_SETTINGS_READY → STREAM_TOKEN_RECEIVED… →
 *   MESSAGE_RECEIVED → CHARACTER_MESSAGE_RENDERED → GENERATION_ENDED
 *
 * The UI is told when to (re)render through `SessionUI`, always before the matching
 * *_RENDERED event, because listeners of those events read the rendered DOM.
 */
import { cloneDeep, debounce } from 'lodash-es';
import { copyMessage, fromSTMessage, keepToolRecords, toSTMessage } from './llm/content';
import type { Character, ChatHeader, ChatMessage, Persona, Preset, RegexScript, WorldEntry, AgentStep, AgentToolCall, InjectedLore, Role } from './st/types';
import { RegexPlacement } from './st/types';
import { addSwipe, ensureSwipes, getMessageVariables, keepCurrentSwipe, selectSwipe, setMessageVariables, swipeIndex, syncSwipe } from './st/chat';
import { applyRegexScripts, type RegexMacroHooks } from './regex';
import { substituteMacros, escapeRegexMacro, type MacroEnv } from './macros/engine';
import { EventBus, tavern_events } from './events';
import { VariableStore, type VarScope } from './vars';
import type { LoreBookRef, LoreSource, WIScanResult, WIScanSettings, WIScanTrace } from './worldinfo/scan';
import { applyActivatedEdits, checkWorldInfo as scanLore, newScanTrace, sortEntries, type WIGlobalScanData } from './worldinfo/scan';
import { assemble, type ScriptInjection, type AssembleInput, type AssembleResult, type PromptReasoningSettings } from './prompt/assemble';
import type { GenerationType, PromptPlan } from './prompt/plan';
import { layoutPrompt, loreId, type LayoutMode, type LayoutResult } from './prompt/layout';
import { dropEmptyMessages, postProcess, postProcessingAllowsTools, type PostProcessing } from './prompt/postprocess';
import { runAgent, stepRequest, type AgentEvent, type StepInfo, type StreamFn } from './agent/loop';
import type { ReplyStep } from './generation-job';
import { toolGuide, type AgentTool, type ToolHost } from './agent/tools';
import type { LLMMessage, LLMRequest, LLMStreamEvent } from './llm/types';
import { messageContext, isActiveMessage, replyRecords } from './st/history';
import { CHAT_VARS, diffValues, recordChange } from './agent/changes';
import { countMessagesTokens, countTokens, estimateMisses, getTokenizerModel, type TokenMisses } from './tokens';

export type { LayoutMode };

export interface SessionConfig {
  stoppingStringsMacro?: boolean;
  replyPrefix?: string;
  /** the reasoning template; stored reasoning added to prompts (ST Add to Prompts) */
  promptReasoning?: PromptReasoningSettings;
  groupNames?: string[];
  messageAvatar?: string;
  generationId?: number;
  tokenizerModel?: string;
  userName: string;
  persona: Persona | null;
  preset: Preset;
  presetName: string;
  wi: WIScanSettings;
  regex: { global: RegexScript[]; preset: RegexScript[]; character: RegexScript[] };
  layout: LayoutMode;
  toolMode: 'native' | 'text' | 'off';
  postProcessing: PostProcessing;
  maxSteps: number;
  request: Omit<LLMRequest, 'messages' | 'tools'>;
  maxContext: number;
  maxTokens: number;
  continuePrefill?: boolean;
  /** separator between a continued message and its continuation (ST continue_postfix) */
  continuePostfix?: string;
  sendIfEmpty?: string;
  model: string;
  api: string;
  /** ST chat_completion_source of the connection (openrouter, claude, makersuite …) */
  completionSource?: string;
  /**
   * The connection the requests go to: `request` holds its model and the parameters for it, so a request
   * is sent to this one, whichever connection the settings name by then.
   */
  connection?: string;
}

/** Rendering callbacks. The UI renders synchronously; events that read the DOM fire afterwards. */
export interface SessionUI {
  /** a message was appended or inserted at `index` */
  added(index: number): void;
  /** message `index` changed (text, swipe, variables) */
  updated(index: number): void;
  /** a message was inserted at `index` (later messages shift down by one) */
  inserted(index: number): void;
  /** `count` messages starting at `from` were removed (later messages shift up) */
  removed(from: number, count: number): void;
  /** message `from` moved to position `to` */
  moved(from: number, to: number): void;
  /** structural change of unknown shape: re-render the whole chat */
  reloaded(): void;
  /** streaming text of message `index` changed */
  streaming(index: number): void;
  /** a generation started / stopped */
  generating(on: boolean): void;
}

export interface SessionHooks {
  /** slash commands typed into the input; return true when the input was consumed */
  processCommands?: (text: string, session: ChatSession) => Promise<boolean>;
}

export interface SessionDeps {
  configureCharacter?: (session: ChatSession, index: number) => Promise<void>;
  stream: StreamFn;
  /** persist the chat file; called debounced after every change */
  persist: (s: ChatSession) => Promise<void>;
  events: EventBus;
  globals: () => Record<string, any>;
  varsChanged?: (scope: VarScope) => void;
  customMacros?: () => MacroEnv['custom'];
  hooks?: SessionHooks;
  ui?: SessionUI;
  extraTools?: () => AgentTool[] | Promise<AgentTool[]>;
  /** Scope compatibility globals during prompt preparation; reject reentry instead of deadlocking. */
  enterPromptContext?: (session: ChatSession) => () => void;
  /** Extensions' generation interceptors (ST manifest `generate_interceptor`), in loading order. */
  interceptors?: () => GenerationInterceptor[];
  /** ST's PromptManager step after the interceptors: drains what extensions added by wrapping
   *  `promptManager.getPromptCollection` into this request's prompts. */
  promptManagerInjections?: (type: GenerationType) => void | Promise<void>;
  /** a generation's prompt is ready to send (ST records its itemized prompt here); `mesId` is the reply's index */
  /** messages left the chat (their indices before, ascending), as ST's deleteItemizedPromptForMessage follows */
  messagesDropped?: (indices: number[], session: ChatSession) => void;
  /** two neighbouring messages swapped places (ST swapItemizedPrompts) */
  messagesSwapped?: (a: number, b: number, session: ChatSession) => void;
  promptBuilt?: (info: { snapshot: PromptSnapshot; type: GenerationType; mesId: number; session: ChatSession }) => void | Promise<void>;
  /** Store pictures a reply came with (data URLs) as the message's media; without it they stay inline. */
  saveReplyImages?: (message: ChatMessage, urls: string[]) => Promise<void>;
  /**
   * Counts the texts in `misses` off the main thread (a worker, the server) and keeps the counts where
   * countTokens finds them. Prompt building then counts nothing itself, as ST's asynchronous counting.
   */
  countMissing?: (misses: TokenMisses) => Promise<void>;
  /**
   * The chat is saved with the reply's last step in it (or its end): the server's copy of that step's answer
   * (a job, core/generation-job.ts) can go.
   */
  replySaved?: (session: ChatSession) => void;
}

/** ST interceptor signature: may edit `chat` (this prompt's copy of the messages); `abort()` cancels the generation. */
export type GenerationInterceptor = (chat: ChatMessage[], contextSize: number, abort: (immediately?: boolean) => void, type: GenerationType) => unknown;

export interface StreamingState {
  index: number;
  swipe: number;
  text: string;
  reasoning: string;
  /** when the first reasoning token arrived, for STREAM_REASONING_DONE's duration */
  reasoningStarted?: number;
  /** STREAM_REASONING_DONE already fired for this reply */
  reasoningDone?: boolean;
  steps: AgentStep[];
  /** the newest of the calls running now (read-only calls run several at a time) */
  activeTool?: AgentToolCall;
  /** every call running now, oldest first */
  runningTools?: AgentToolCall[];
  /** tool calls of this step as the model writes them (streaming), then waiting for their turn to run (pending) */
  drafts?: Array<{ index: number; id?: string; name: string; args: unknown; status: 'streaming' | 'pending' }>;
  type: GenerationType;
  /** text the reply continues (continue generation) */
  base: string;
  /** the step's text is saved and received (its tools run now): the message shows what listeners made of it */
  committed?: boolean;
}

/** One world info scan's trace (core/worldinfo/scan.ts). */
export interface LoreTraceRecord {
  at: number;
  type: GenerationType;
  /** a scan asked for to look at, nothing sent */
  dryRun: boolean;
  /** the user message whose turn it scanned */
  messageId?: string;
  trace: WIScanTrace;
}
const LORE_TRACES_KEPT = 20;

export interface PromptSnapshot {
  type: GenerationType;
  layout: LayoutMode;
  plan: PromptPlan;
  result: LayoutResult;
  messages: LLMMessage[];
  /**
   * The messages as built, before request hooks (CHAT_COMPLETION_PROMPT_READY and on) edit them: what a
   * dry run (a preview) gives, so a preview compares with a sent request like with like.
   */
  built: LLMMessage[];
  tools: string[];
  availableTools?: AgentTool[];
  at: number;
}

/** ST `extension_prompts` entry (setExtensionPrompt / injectPrompts). */
export interface ExtensionPrompt {
  value: string;
  /** -1 none (scan only), 0 in prompt (after story string), 1 in chat @ depth, 2 before prompt */
  position: number;
  depth: number;
  scan: boolean;
  /** 0 system, 1 user, 2 assistant */
  role: number;
  filter?: (() => boolean | Promise<boolean>) | null;
}

export interface GenerateOptions {
  responseLength?: number;
  stoppingStrings?: string[];
  prefill?: string;
  trimToSentence?: boolean;
  groupSingle?: boolean;
  forceChid?: number;
  /** text from the input box (normal / continue) */
  userInput?: string;
  /** what the input box attached (pictures in `media`, files in `files`), merged into the new user message */
  userExtra?: Record<string, unknown>;
  quietPrompt?: string;
  quietToLoud?: boolean;
  quietName?: string;
  automatic_trigger?: boolean;
  skipWIAN?: boolean;
  signal?: AbortSignal;
  jsonSchema?: unknown;
  /** re-enter a reply at a step its page left (see ResumedReply) */
  resume?: ResumedReply;
}

/**
 * A reply whose page went while a step's answer was being received: the server received it (a job,
 * core/generation-job.ts), and the page that opens the chat next carries the reply on from that step.
 * `events` is the step's answer as the server has it; no request is sent for that step.
 */
export interface ResumedReply {
  reply: ReplyStep;
  events: (signal: AbortSignal) => AsyncIterable<LLMStreamEvent>;
}

/** ST world info "entries loaded" payload entry: a world entry tagged with its book. */
export type FlatLoreEntry = WorldEntry & { world: string };

const ROLE_NUM: Record<Role, number> = { system: 0, user: 1, assistant: 2 };
/** extension prompt keys ST's Generate sets itself: author's note, character notes, persona at a depth, world info at a depth */
const GENERATION_PROMPT_KEYS = /^(2_floating_prompt|DEPTH_PROMPT(_\d+)?|PERSONA_DESCRIPTION|customDepthWI-.*)$/;

/** ST prepareOpenAIMessages's arguments (openai.js), as extensions pass them. */
export interface PreparedOpenAIMessages {
  type?: GenerationType;
  charDescription?: string;
  charPersonality?: string;
  scenario?: string;
  personaDescription?: string;
  worldInfoBefore?: string;
  worldInfoAfter?: string;
  bias?: string;
  quietPrompt?: string;
  systemPromptOverride?: string;
  jailbreakPromptOverride?: string;
  /** the chat newest first (ST setOpenAIMessages) */
  messages?: Array<{ role: string; content: any; name?: string; image?: string; media?: any[]; mediaDisplay?: string; mediaIndex?: number } | undefined>;
  /** example blocks (ST setOpenAIMessageExamples) */
  messageExamples?: Array<Array<{ role?: string; content?: string; name?: string }>>;
}
const roleOf = (n: number): Role => (n === 1 ? 'user' : n === 2 ? 'assistant' : 'system');
/** The tools of a request as the text their size in the context window is counted on. */
const toolDefinitionsText = (tools: AgentTool[]) => JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })));

export class ChatSession {
  groupGenerate?: (type: GenerationType, options: GenerateOptions) => Promise<string>;
  groupOperation?: Promise<string>;
  groupStop?: () => void;
  groupBusy = false;
  readonly events: EventBus;
  vars: VariableStore;
  generating = false;
  streaming: StreamingState | null = null;
  lastPrompt: PromptSnapshot | null = null;
  /** the last world info scans with why each entry was or was not activated, newest last (worldinfo panel) */
  loreTraces: LoreTraceRecord[] = [];
  /** The provider's count (`input`) of a prompt this chat sent, to calibrate local estimates against. */
  promptUsage: { prompt: PromptSnapshot; model: string; input: number } | null = null;
  private lastPromptModel = '';
  lastError: string | null = null;
  /** ST `extension_prompts` */
  extensionPrompts: Record<string, ExtensionPrompt> = {};
  private abort: AbortController | null = null;
  private listeners = new Set<() => void>();
  private forcedLore: Array<{ world: string; uid: number; content?: string }> = [];
  private persistDebounced: (() => void) & { flush: () => void; cancel: () => void };
  /** a save is scheduled (persistDebounced) and not made yet */
  private savePending = false;
  private notifyScheduled = false;
  private saving: Promise<void> = Promise.resolve();
  private settled: Promise<void> = Promise.resolve();
  private wasStopped = false;
  /** set while a chat is being closed: no more saves */
  closed = false;
  private isolated = false;
  /** one prompt preparation at a time, shared with the forks; `taken` counts holders, `waiters` are script requests waiting their turn */
  private promptGate: { busy: boolean; taken: number; waiters: Array<() => void> } = { busy: false, taken: 0, waiters: [] };
  private backgrounds = new Set<ChatSession>();
  get isBackground(): boolean { return this.isolated; }
  createRequestContext(): ChatSession { return this.fork(); }
  beginPromptPreparation(): () => void {
    if (this.promptGate.busy) throw new Error('Prompt preparation is already running; recursive generation from a prompt hook is not supported');
    return this.takePromptGate();
  }
  /**
   * For script requests (Tavern Helper's generate/generateRaw): waits its turn while another prepares, rather than
   * failing, so several can be sent at once (only their preparation goes one at a time; the replies come in side by
   * side). A browser can't tell a request a prompt hook makes from inside the preparation it waits on from one made
   * elsewhere meanwhile, so one whose holder hasn't let go for `stall` ms is refused as beginPromptPreparation would.
   */
  async queuePromptPreparation(stall = 20_000): Promise<() => void> {
    const gate = this.promptGate;
    while (gate.busy) {
      const holder = gate.taken;
      let wake!: () => void;
      const freed = await new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), stall);
        wake = () => { clearTimeout(timer); resolve(true); };
        gate.waiters.push(wake);
      });
      if (!freed) {
        gate.waiters = gate.waiters.filter(w => w !== wake);
        if (gate.busy && gate.taken === holder) throw new Error('Prompt preparation is already running; recursive generation from a prompt hook is not supported');
      }
    }
    return this.takePromptGate();
  }
  private takePromptGate(): () => void {
    const gate = this.promptGate;
    const leave = this.deps.enterPromptContext?.(this);
    gate.busy = true;
    gate.taken++;
    let released = false;
    return () => { if (released) return; released = true; gate.busy = false; leave?.(); gate.waiters.shift()?.(); };
  }

  private fork(): ChatSession {
    const copy = new ChatSession(cloneDeep(this.character), cloneDeep(this.header), cloneDeep(this.messages), this.file,
      cloneDeep(this.books), cloneDeep(this.config), { ...this.deps, persist: async () => {}, ui: undefined, varsChanged: undefined, replySaved: undefined });
    copy.vars = this.vars.fork(copy.messages, copy.header.chat_metadata);
    copy.extensionPrompts = { ...this.extensionPrompts };
    copy.isolated = true;
    copy.promptGate = this.promptGate;
    return copy;
  }

  constructor(
    public character: Character,
    public header: ChatHeader,
    public messages: ChatMessage[],
    public file: string,
    public books: LoreBookRef[],
    public config: SessionConfig,
    private deps: SessionDeps,
  ) {
    this.events = deps.events;
    for (const m of messages) {
      messageContext(m);
      for (const call of m.extra?.mytavern?.audit ?? []) if (call.status === 'running') call.status = 'unknown';
    }
    this.vars = new VariableStore({
      chat: () => this.messages,
      metadata: () => this.header.chat_metadata,
      globals: deps.globals,
      changed: scope => {
        deps.varsChanged?.(scope);
        if (scope === 'chat' || scope === 'message') this.touch();
        else this.notify();
      },
    });
    this.persistDebounced = debounce(() => void this.flush(), 600, { maxWait: 4000 }) as any;
  }

  get chatId(): string {
    return this.file;
  }

  get charName(): string {
    return this.character.name;
  }

  get ui(): SessionUI | undefined {
    return this.deps.ui;
  }

  setUI(ui: SessionUI | undefined): void {
    this.deps.ui = ui;
  }

  // ---- change notification -----------------------------------------------

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(): void {
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    queueMicrotask(() => {
      this.notifyScheduled = false;
      for (const fn of this.listeners) fn();
    });
  }

  /** mark chat dirty: notify UI and schedule a save */
  touch(): void {
    this.notify();
    if (!this.closed) { this.savePending = true; this.persistDebounced(); }
  }

  /** The chat as it is is on disk: a scheduled save is made now, one under way waited for. */
  async settle(): Promise<void> {
    if (this.savePending) await this.flush();
    else await this.saving.catch(() => {});
  }

  /** A reply's pictures (data URLs) as its media; the app stores them as files (saveReplyImages). */
  private async attachReplyImages(message: ChatMessage, urls: string[]): Promise<void> {
    if (this.deps.saveReplyImages) return this.deps.saveReplyImages(message, urls);
    message.extra ??= {};
    message.extra.media = [...(Array.isArray(message.extra.media) ? message.extra.media : []), ...urls.map(url => ({ url, type: 'image', source: 'api' }))];
    message.extra.inline_image = true;
  }

  async flush(): Promise<void> {
    if (this.closed) return;
    this.persistDebounced.cancel();
    this.savePending = false;
    // nothing changed since the last write (a step that only read, a save an extension asked for): nothing to
    // send; the write that carries this content, if still under way, is waited for
    const content = JSON.stringify([this.file, this.header, this.messages]);
    if (content === this.written) return this.saving.catch(() => {});
    this.written = content;
    const snapshot = Object.create(this) as ChatSession;
    snapshot.header = cloneDeep(this.header);
    snapshot.messages = cloneDeep(this.messages);
    snapshot.closed = false;
    const write = this.saving.catch(() => {}).then(() => this.deps.persist(snapshot));
    this.saving = write;
    this.writes++;
    try { await write; } catch (err) {
      // not on disk: the next save sends it again
      if (this.written === content) this.written = '';
      throw err;
    } finally { this.writes--; }
  }

  /** what the last write of the chat held (flush) */
  private written = '';
  private writes = 0;
  /** ST `isChatSaving`: a write of the chat file is under way. */
  get isSaving(): boolean { return this.writes > 0; }

  /** ST `cancelDebouncedChatSave`: drops the save scheduled by the last change (nothing is written for it). */
  cancelPendingSave(): void { this.persistDebounced.cancel(); this.savePending = false; }

  // ---- regex & macro helpers -------------------------------------------------

  regexScripts(): RegexScript[] {
    const r = this.config.regex;
    return [...r.global, ...r.preset, ...r.character];
  }

  macroEnv(extra: Partial<MacroEnv> = {}): MacroEnv {
    const card = this.character.data;
    const msgs = this.messages;
    const last = msgs[msgs.length - 1];
    const lastUser = [...msgs].reverse().find(m => m.is_user);
    const lastChar = [...msgs].reverse().find(m => !m.is_user && !m.is_system);
    return {
      user: this.config.userName,
      char: this.character.name,
      description: card.description,
      personality: card.personality,
      scenario: card.scenario,
      persona: this.config.persona?.description ?? '',
      mesExamples: card.mes_example,
      mesExamplesRaw: card.mes_example,
      charPrompt: card.system_prompt,
      charInstruction: card.post_history_instructions,
      charDepthPrompt: (card.extensions?.depth_prompt as any)?.prompt ?? '',
      creatorNotes: card.creator_notes,
      firstMessage: card.first_mes,
      charVersion: card.character_version,
      model: this.config.model,
      chatId: this.chatId,
      maxContext: this.config.maxContext,
      maxResponse: this.config.maxTokens,
      chat: () => ({
        lastMessage: last?.mes ?? '',
        lastMessageId: msgs.length - 1,
        lastUserMessage: lastUser?.mes ?? '',
        lastCharMessage: lastChar?.mes ?? '',
        lastSwipeId: last?.swipes?.length ?? 0,
        currentSwipeId: last ? swipeIndex(last) + 1 : 0,
        firstIncludedMessageId: 0,
        lastUserMessageDate: lastUser?.send_date,
      }),
      group: this.config.groupNames?.join(', '),
      pickRerollSeed: Number(this.header.chat_metadata.pick_reroll_seed ?? 0),
      vars: this.vars.macroVariables(),
      custom: this.deps.customMacros?.(),
      ...extra,
    };
  }

  substitute(text: string, extra: Partial<MacroEnv> = {}): string {
    return substituteMacros(text, this.macroEnv(extra));
  }

  regexHooks(): RegexMacroHooks {
    return {
      substitute: s => this.substitute(s),
      substituteEscaped: s => substituteMacros(s, { ...this.macroEnv(), sanitize: escapeRegexMacro }),
    };
  }

  /** ST getRegexedString with this session's scripts. */
  regexed(text: string, placement: number, opts: { isMarkdown?: boolean; isPrompt?: boolean; isEdit?: boolean; depth?: number; characterOverride?: string } = {}): string {
    return applyRegexScripts(text, this.regexScripts(), placement, opts, this.regexHooks());
  }

  displayReasoning(index: number): string {
    const msg = this.messages[index];
    const r = String(msg?.extra?.reasoning ?? '');
    return r ? this.regexed(r, RegexPlacement.REASONING, { isMarkdown: true }) : '';
  }

  /** ST STREAM_REASONING_DONE: (reasoning, duration ms, messageId, state) once a reply's thinking ends. */
  private emitReasoningDone(s: StreamingState): void {
    if (s.reasoningDone || !s.reasoning) return;
    s.reasoningDone = true;
    const duration = s.reasoningStarted ? Date.now() - s.reasoningStarted : 0;
    void this.events.emit(tavern_events.STREAM_REASONING_DONE, s.reasoning, duration, s.index, null);
  }

  // ---- extension prompts (ST setExtensionPrompt / Tavern Helper injectPrompts) -----------

  setExtensionPrompt(key: string, value: string, position: number, depth: number, scan = false, role = 0, filter: ExtensionPrompt['filter'] = null): void {
    this.extensionPrompts[key] = { value: String(value ?? ''), position: Number(position), depth: Number(depth), scan: !!scan, role: Number(role), filter };
  }

  /** @deprecated use setExtensionPrompt */
  inject(prompts: Array<ScriptInjection & { filter?: () => boolean | Promise<boolean> }>): () => void {
    for (const p of prompts) this.setExtensionPrompt(p.id, p.content, p.position === 'none' ? -1 : 1, p.depth, !!p.should_scan, ROLE_NUM[p.role], p.filter ?? null);
    return () => this.uninject(prompts.map(p => p.id));
  }

  uninject(ids: string[]): void {
    for (const id of ids) delete this.extensionPrompts[id];
  }

  forceLore(world: string, uid: number, content?: string): void {
    this.forcedLore.push({ world, uid, content });
  }

  /**
   * The extension prompts a prompt is built with. Those ST's Generate sets itself on every generation (the
   * author's note, the character and persona notes, world info at a depth) are made by the assembler from
   * the chat and the card; what an extension set under their keys counts only in a prompt it prepared
   * (`prepared`, ST prepareOpenAIMessages), as in ST, where Generate overwrites them.
   */
  private async activeInjections(dryRun = false, prepared = false): Promise<{ injections: ScriptInjection[]; around: Array<{ position: 'before' | 'after'; role: Role; content: string; key: string }> }> {
    const injections: ScriptInjection[] = [];
    const around: Array<{ position: 'before' | 'after'; role: Role; content: string; key: string }> = [];
    for (const [key, p] of Object.entries(this.extensionPrompts)) {
      if (!p?.value) continue;
      if (!prepared && GENERATION_PROMPT_KEYS.test(key)) continue;
      try {
        if (p.filter && (dryRun || !(await p.filter()))) continue;
      } catch {
        continue;
      }
      const role = roleOf(p.role);
      if (p.position === 1 || p.position === -1) {
        injections.push({ id: key, position: p.position === 1 ? 'in_chat' : 'none', depth: p.depth, role, content: p.value, should_scan: p.scan });
      } else if (p.position === 0 || p.position === 2) {
        around.push({ position: p.position === 2 ? 'before' : 'after', role, content: p.value, key });
        if (p.scan) injections.push({ id: key, position: 'none', depth: 0, role, content: p.value, should_scan: true });
      }
    }
    return { injections, around };
  }

  // ---- prompt building ------------------------------------------------------------

  private async tools(type: GenerationType): Promise<AgentTool[]> {
    if (this.config.toolMode === 'off' || !postProcessingAllowsTools(this.config.postProcessing) || ['impersonate', 'quiet', 'continue'].includes(type)) return [];
    const out: AgentTool[] = [];
    for (const t of await this.deps.extraTools?.() ?? []) if (!t.shouldRegister || await t.shouldRegister()) out.push(t);
    return out;
  }

  /** World books as ST passes them to WORLDINFO_ENTRIES_LOADED; listeners may edit the arrays. */
  private async loadLore(dryRun: boolean): Promise<LoreBookRef[]> {
    const bySource: Record<string, FlatLoreEntry[]> = { globalLore: [], characterLore: [], chatLore: [], personaLore: [] };
    const key = (s: LoreSource) => (s === 'global' ? 'globalLore' : s === 'chat' ? 'chatLore' : s === 'persona' ? 'personaLore' : 'characterLore');
    for (const b of this.books) for (const e of b.entries) bySource[key(b.source)].push({ ...e, world: b.name });
    if (!dryRun) await this.events.emit(tavern_events.WORLDINFO_ENTRIES_LOADED, bySource);
    const out: LoreBookRef[] = [];
    const sources: Array<[string, LoreSource]> = [['chatLore', 'chat'], ['personaLore', 'persona'], ['characterLore', 'character'], ['globalLore', 'global']];
    for (const [k, source] of sources) {
      for (const e of bySource[k] ?? []) {
        let book = out.find(b => b.name === e.world && b.source === source);
        if (!book) out.push((book = { name: e.world, source, entries: [] }));
        const { world: _w, ...entry } = e;
        book.entries.push(entry as WorldEntry);
      }
    }
    // keep empty books visible (inspector)
    for (const b of this.books) if (!out.some(x => x.name === b.name)) out.push({ ...b, entries: [] });
    return out;
  }

  /**
   * ST world-info.js `checkWorldInfo(chat, maxContext, isDryRun, globalScanData)` for scripts: scans `chat`
   * (message texts, newest first, as ST passes them) against this chat's lorebooks, with the extension
   * prompts that ask to be scanned, the entries scripts force, the timed effects of the chat (kept unless
   * a dry run) and the card's fields as the global scan data unless given.
   */
  async scanWorldInfo(chat: string[], maxContext: number, isDryRun: boolean, globalScanData?: Partial<WIGlobalScanData>): Promise<WIScanResult> {
    const books = await this.loadLore(isDryRun);
    const injections: string[] = [];
    for (const p of Object.values(this.extensionPrompts)) {
      if (!p?.scan || !p.value) continue;
      try { if (p.filter && !(await p.filter())) continue; } catch { continue; }
      const text = this.substitute(p.value);
      if (text) injections.push(text);
    }
    const card = this.character.data;
    const sub = (text: string) => this.substitute(text ?? '');
    const depthPrompt = card.extensions?.depth_prompt as { prompt?: string } | undefined;
    const metadata = isDryRun ? cloneDeep(this.header.chat_metadata) : this.header.chat_metadata;
    metadata.timedWorldInfo ??= { sticky: {}, cooldown: {} };
    const tokenizer = this.config.tokenizerModel ?? getTokenizerModel(this.config.model, this.config.api);
    const lore = scanLore({
      books,
      chat: chat.map(String),
      globalScanData: {
        personaDescription: sub(this.config.persona?.description?.trim() ?? ''),
        characterDescription: sub(card.description?.trim() ?? ''),
        characterPersonality: sub(card.personality?.trim() ?? ''),
        characterDepthPrompt: depthPrompt?.prompt ? sub(depthPrompt.prompt.trim()) : '',
        scenario: sub(card.scenario?.trim() ?? ''),
        creatorNotes: card.creator_notes ?? '',
        trigger: 'normal',
        ...globalScanData,
      },
      settings: { ...this.config.wi, maxContext: Number(maxContext) || this.config.maxContext },
      timed: metadata.timedWorldInfo,
      isDryRun,
      injections,
      forced: this.forcedLore,
      characterFileName: this.character.avatar.replace(/\.[^.]+$/, ''),
      characterTags: card.tags,
      substitute: sub,
      countTokens: text => countTokens(text, tokenizer),
      formatContent: (content, depth) => applyRegexScripts(content, this.regexScripts(), RegexPlacement.WORLD_INFO, { isPrompt: true, depth: depth ?? undefined }, this.regexHooks()),
    });
    if (!isDryRun) this.forcedLore = [];
    return lore;
  }

  /** ST world-info.js `getSortedEntries()`: every entry of the lorebooks in play, in ST's scan order. */
  async sortedLoreEntries(): Promise<Array<WorldEntry & { world: string }>> {
    const books = await this.loadLore(true);
    return sortEntries(books, this.config.wi.characterStrategy) as Array<WorldEntry & { world: string }>;
  }

  /** ST chat_completion_source of the connection */
  private get completionSource(): string {
    return this.config.completionSource ?? (this.config.api === 'anthropic' ? 'claude' : this.config.api === 'gemini' ? 'makersuite' : 'custom');
  }

  /**
   * Which stored reasoning the history sends back natively: every reply's (not only the current turn's, as ST
   * does), as the API takes it: the thinking's text, or only the signed thinking where the API signs it
   * (Claude, OpenRouter's reasoning_details, Gemini's thought signatures). The adapters leave out what an API
   * does not read.
   */
  private get replayReasoning(): AssembleInput['replayReasoning'] {
    const source = this.completionSource;
    const gemini = source === 'makersuite' || source === 'vertexai';
    return {
      all: true,
      signedOnly: source === 'claude' || source === 'openrouter' || gemini,
      signatures: gemini || (source === 'openrouter' && /google\/gemini/i.test(this.config.model)),
    };
  }

  /**
   * Build the prompt for a generation of `type` over `chat`.
   * Dry runs (inspector preview) emit only the events ST emits for its dry runs and never change state;
   * one `forRequest` (to be sent) also has the tools, conditional extension prompts and custom macros.
   */
  /**
   * Counts off the main thread what `run` (synchronous assembly that counts) would count and is not counted
   * yet, a few passes as counts change the prompt (budgets). The real pass then finds every count kept.
   */
  private async countAhead(run: () => unknown): Promise<void> {
    const count = this.deps.countMissing;
    if (!count) return;
    for (let pass = 0; pass < 3; pass++) {
      const misses: TokenMisses = new Map();
      try {
        estimateMisses(misses, run);
      } catch { /* the real pass reports it */ }
      if (!misses.size) return;
      await count(misses);
    }
  }

  async buildPrompt(type: GenerationType, chat: ChatMessage[], opts: { quietPrompt?: string; isDryRun?: boolean; skipWIAN?: boolean; forRequest?: boolean; estimate?: TokenMisses; trace?: boolean; freshLore?: boolean } = {}): Promise<PromptSnapshot & { assembled: AssembleResult }> {
    const dryRun = !!opts.isDryRun;
    // ST's chat macros read the stored messages: this prompt's messages, without the interceptors' edits to their copies
    const macroChat = chat.some(m => this.copiedFrom.has(m)) ? chat.map(m => this.copiedFrom.get(m) ?? m) : undefined;
    // a preview pass: counts not cached yet are estimated and collected (estimateMisses) around the synchronous parts that count
    const counting = <T,>(fn: () => T): T => (opts.estimate ? estimateMisses(opts.estimate, fn) : fn());
    const preview = dryRun && !opts.forRequest;
    if (dryRun) chat = cloneDeep(chat);
    const metadata = dryRun ? cloneDeep(this.header.chat_metadata) : this.header.chat_metadata;
    const tools = preview ? [] : await this.tools(type);
    const books = opts.skipWIAN ? [] : await this.loadLore(dryRun);
    const { injections, around } = await this.activeInjections(preview);
    const latestUser = chat.findLast(m => m.is_user && !m.is_system);
    const reused = latestUser?.extra?.mytavern?.loreScanned && !opts.freshLore ? latestUser.extra.mytavern.activeLore ?? [] : undefined;
    // a generation's first request (not its tool steps) and asked-for scans are traced
    const trace = (opts.trace ?? !dryRun) && !opts.skipWIAN ? newScanTrace() : undefined;
    await this.loadFileTexts(chat);
    // `ahead`: the pass that finds what is not counted yet, on copies, with no scan listeners or trace
    const assembleInput = (ahead: boolean): AssembleInput => {
      const own = ahead && !dryRun;
      const aheadChat = own ? cloneDeep(chat) : chat;
      const aheadMetadata = own ? cloneDeep(metadata) : metadata;
      return {
      groupNames: this.config.groupNames,
      promptReasoning: this.config.promptReasoning,
      replayReasoning: this.replayReasoning,
      type,
      character: this.character,
      userName: this.config.userName,
      persona: this.config.persona,
      chat: aheadChat,
      macroChat,
      metadata: opts.skipWIAN ? { ...aheadMetadata, note_prompt: '' } : aheadMetadata,
      chatId: this.chatId,
      preset: this.config.preset,
      books,
      regex: this.regexScripts(),
      vars: dryRun || ahead ? this.vars.fork(aheadChat, aheadMetadata) : this.vars,
      reuseConditional: reused,
      wiSettings: this.config.wi,
      fileText: url => this.fileTexts.get(url),
      injections,
      forcedLore: this.forcedLore,
      loreTrace: ahead ? undefined : trace,
      model: this.config.model,
      quietPrompt: opts.quietPrompt,
      tokenizerModel: this.config.tokenizerModel,
      api: this.config.api,
      maxContext: this.config.maxContext,
      maxTokens: this.config.maxTokens,
      customMacros: preview ? undefined : this.deps.customMacros?.(),
      isDryRun: dryRun,
      // ST WORLDINFO_SCAN_DONE, writable: listeners add or remove activated entries and the prompt follows
      onLoreScan: dryRun || ahead ? undefined : (lore: WIScanResult) => {
        // ST's "Alert On Overflow" (world_info_overflow_alert)
        if (lore.overflowed && (this.config.wi as { overflowAlert?: boolean }).overflowAlert) {
          const message = `World info budget reached after ${lore.activated.length} entries.`;
          console.warn(`[WI] ${message}`);
          (globalThis as { toastr?: { warning(text: string, title?: string, options?: object): void } }).toastr?.warning(message, 'World Info', { preventDuplicates: true });
        }
        if (!this.events.has(tavern_events.WORLDINFO_SCAN_DONE)) return;
        const keyOf = (entry: WIScanResult['activated'][number]) => `${entry.world}#${entry.uid}\u0000${entry.promptContent ?? entry.content}`;
        const before = [...lore.activated];
        const signature = before.map(keyOf).join('\u0001');
        const args = {
          state: { current: false, next: false, loopCount: 1 },
          new: { all: lore.activated, successful: lore.activated },
          activated: { entries: lore.activated, text: [lore.worldInfoBefore, lore.worldInfoAfter].filter(Boolean).join('\n') },
          sortedEntries: lore.activated,
          recursionDelay: { availableLevels: [], currentLevel: 0 },
          budget: { current: lore.budget, overflowed: lore.overflowed },
          timedEffects: metadata.timedWorldInfo ?? {},
        };
        this.events.emitSync(tavern_events.WORLDINFO_SCAN_DONE, args);
        const entries = args.activated.entries as WIScanResult['activated'];
        const changed = entries.length !== before.length
          || entries.some((entry, i) => entry !== before[i])
          || entries.map(keyOf).join('\u0001') !== signature;
        if (changed) applyActivatedEdits(lore, entries);
      },
      };
    };
    const layoutOptions = {
      mode: 'conversation' as const,
      continuePrefill: this.config.continuePrefill,
      sendIfEmpty: this.config.sendIfEmpty,
      // counted as the request's check counts them (generate's prepareStep)
      ...(tools.length ? { toolDefinitions: toolDefinitionsText(tools) } : {}),
    };
    const aroundOf = (plan: AssembleResult['plan']) => {
      for (const a of around) plan.aroundMain.push({ position: a.position, role: a.role, content: a.content, label: `Extension: ${a.key}`, key: a.key });
    };
    if (!opts.estimate) await this.countAhead(() => {
      const ahead = assemble(assembleInput(true));
      aroundOf(ahead.plan);
      layoutPrompt(ahead.plan, layoutOptions);
    });
    const assembled = counting(() => assemble(assembleInput(false)));
    if (!dryRun) this.forcedLore = [];
    const { plan } = assembled;
    if (trace) this.recordLoreTrace(trace, plan.lore.activated, { type, dryRun, messageId: latestUser?.extra?.mytavern?.id });
    aroundOf(plan);
    if (!dryRun) await this.events.emit(tavern_events.WORLD_INFO_ACTIVATED, plan.lore.activated);

    const toolNames = tools.map(t => t.name);
    // native tools describe themselves; only the text protocol needs explaining in the prompt
    const result = counting(() => layoutPrompt(plan, layoutOptions));
    let messages = result.messages;
    const prefix = ['normal', 'regenerate', 'swipe'].includes(type) ? assembled.substitute(this.config.replyPrefix ?? '') : '';
    if (prefix) messages.push({ role: 'assistant', content: prefix });
    // copies: a hook that edits a message in place edits the one it was given
    const built = messages.map(copyMessage);
    if (!dryRun) {
      // extensions get ST's messages (pictures as content parts) and may rewrite them
      const ready = { chat: messages.map(toSTMessage), dryRun };
      await this.events.emit(tavern_events.CHAT_COMPLETION_PROMPT_READY, ready);
      const afterData = { prompt: ready.chat };
      await this.events.emit(tavern_events.GENERATE_AFTER_DATA, afterData, dryRun);
      messages = keepToolRecords(built, afterData.prompt.map(fromSTMessage));
    }
    // Preview does not run arbitrary extension/template code in the live browser host.
    return { type, layout: 'conversation', plan, result, messages, built, tools: toolNames, availableTools: tools, at: Date.now(), assembled };
  }

  /**
   * ST prepareOpenAIMessages: the preset's prompt around what an extension prepared (Tavern Helper's
   * generate). `messages` is the chat newest first, as ST setOpenAIMessages makes it, already regexed;
   * the card fields, persona, world info and examples are used as given, and the author's note, notes and
   * world info at a depth are the extension prompts the extension set. Nothing is scanned or saved.
   */
  async prepareOpenAIMessages(data: PreparedOpenAIMessages): Promise<LLMMessage[]> {
    const chat: ChatMessage[] = [];
    for (const m of [...(data.messages ?? [])].reverse()) {
      if (!m || typeof m !== 'object') continue;
      const parts = Array.isArray(m.content) ? m.content : null;
      const text = parts ? parts.filter(p => p?.type === 'text').map(p => String(p.text ?? '')).join('\n') : String(m.content ?? '');
      const pictures = [
        ...(typeof m.image === 'string' && m.image ? [m.image] : []),
        ...(parts ?? []).filter(p => p?.type === 'image_url').map(p => String(p.image_url?.url ?? p.image_url ?? '')).filter(Boolean),
      ];
      const media = Array.isArray(m.media) && m.media.length ? m.media : pictures.map(url => ({ url, type: 'image' }));
      chat.push({
        name: m.name ?? (m.role === 'user' ? this.config.userName : this.charName),
        is_user: m.role === 'user', is_system: false, mes: text, send_date: '',
        extra: { ...(m.role === 'system' ? { type: 'narrator' } : {}), ...(media.length ? { media, media_display: m.mediaDisplay, media_index: m.mediaIndex } : {}) },
      } as ChatMessage);
    }
    const { injections, around } = await this.activeInjections(false, true);
    const metadata = cloneDeep(this.header.chat_metadata);
    // `ahead`: the pass that counts what is not counted yet, with its own copy of the variables
    const input = (ahead: boolean): AssembleInput => ({
      groupNames: this.config.groupNames,
      promptReasoning: this.config.promptReasoning,
      type: data.type ?? 'normal',
      character: this.character,
      userName: this.config.userName,
      persona: this.config.persona,
      chat,
      macroChat: this.messages,
      metadata: ahead ? cloneDeep(metadata) : metadata,
      chatId: this.chatId,
      preset: this.config.preset,
      books: [],
      regex: [],
      vars: ahead ? this.vars.fork(chat, metadata) : this.vars,
      wiSettings: this.config.wi,
      injections,
      model: this.config.model,
      quietPrompt: data.quietPrompt || undefined,
      tokenizerModel: this.config.tokenizerModel,
      api: this.config.api,
      maxContext: this.config.maxContext,
      maxTokens: this.config.maxTokens,
      customMacros: this.deps.customMacros?.(),
      isDryRun: true,
      prepared: {
        charDescription: String(data.charDescription ?? ''),
        charPersonality: String(data.charPersonality ?? ''),
        scenario: String(data.scenario ?? ''),
        personaDescription: String(data.personaDescription ?? ''),
        worldInfoBefore: String(data.worldInfoBefore ?? ''),
        worldInfoAfter: String(data.worldInfoAfter ?? ''),
        messageExamples: (data.messageExamples ?? []).map(block => (Array.isArray(block) ? block : []).map(x => ({
          role: 'system' as const, content: String(x?.content ?? ''), name: x?.name === 'example_user' ? 'example_user' as const : 'example_assistant' as const,
        }))),
        systemPromptOverride: data.systemPromptOverride,
        jailbreakPromptOverride: data.jailbreakPromptOverride,
      },
    });
    const lay = (plan: AssembleResult['plan']) => {
      for (const a of around) plan.aroundMain.push({ position: a.position, role: a.role, content: a.content, label: `Extension: ${a.key}`, key: a.key });
      return layoutPrompt(plan, { mode: 'conversation', continuePrefill: this.config.continuePrefill, sendIfEmpty: this.config.sendIfEmpty }).messages;
    };
    await this.countAhead(() => lay(assemble(input(true)).plan));
    const messages = lay(assemble(input(false)).plan);
    if (data.bias?.trim()) messages.push({ role: 'assistant', content: data.bias });
    return messages;
  }

  /** Texts of files attached to messages (ST appendFileContent reads them when it builds the prompt). */
  private readonly fileTexts = new Map<string, string>();
  private async loadFileTexts(chat: ChatMessage[]): Promise<void> {
    const urls = chat.flatMap(m => (Array.isArray(m.extra?.files) ? m.extra.files : []).filter(f => f?.url && typeof f.text !== 'string' && !this.fileTexts.has(f.url)).map(f => f.url));
    await Promise.all([...new Set(urls)].map(async url => {
      try {
        const res = await fetch(url);
        if (res.ok) this.fileTexts.set(url, await res.text());
      } catch { /* not readable here: the message goes without it */ }
    }));
  }

  /** Settles what WORLDINFO_SCAN_DONE listeners added or removed, and keeps the trace. */
  private recordLoreTrace(trace: WIScanTrace, activated: WIScanResult['activated'], info: Omit<LoreTraceRecord, 'at' | 'trace'>): void {
    const final = new Set(activated.map(e => `${e.world}#${e.uid}`));
    for (const [key, t] of Object.entries(trace.entries)) {
      if (t.activated && !final.has(key)) Object.assign(t, { activated: false, via: undefined, reason: 'removed' });
    }
    for (const e of activated) {
      const key = `${e.world}#${e.uid}`;
      if (!trace.entries[key]?.activated) trace.entries[key] = { world: e.world, uid: e.uid, comment: e.comment ?? '', activated: true, via: 'extension', loop: trace.loops };
    }
    this.loreTraces.push({ at: Date.now(), trace, ...info });
    if (this.loreTraces.length > LORE_TRACES_KEPT) this.loreTraces.splice(0, this.loreTraces.length - LORE_TRACES_KEPT);
    this.notify();
  }

  /**
   * Scans the world info for the chat as it is, as the next user input would see it (no keyword
   * activations carried over), without sending or changing anything; the trace is kept with the others.
   */
  async traceLore(): Promise<LoreTraceRecord | undefined> {
    await this.buildPrompt('normal', this.messages, { isDryRun: true, trace: true, freshLore: true });
    return this.loreTraces.at(-1);
  }

  /** the interceptors' copies of messages, and the message each was copied from */
  private readonly copiedFrom = new WeakMap<ChatMessage, ChatMessage>();
  /**
   * ST runGenerationInterceptors: extensions see a copy of the messages this prompt is built from and
   * may edit it; null when one of them aborted the generation.
   */
  private async intercept(chat: ChatMessage[], type: GenerationType): Promise<ChatMessage[] | null> {
    const interceptors = this.deps.interceptors?.() ?? [];
    if (!interceptors.length) return chat;
    const copy = chat.map(m => ({ ...m }));
    copy.forEach((m, i) => this.copiedFrom.set(m, chat[i]));
    let aborted = false;
    for (const fn of interceptors) {
      let stop = false;
      try {
        await fn(copy, this.config.maxContext - this.config.maxTokens, immediately => { aborted = true; stop = !!immediately; }, type);
      } catch (err) {
        console.error('[session] generation interceptor failed', err);
      }
      if (stop) break;
    }
    return aborted ? null : copy;
  }

  /** CHAT_COMPLETION_SETTINGS_READY for requests made outside a normal generation (Tavern Helper generate). */
  prepareRequest(messages: LLMMessage[], type: GenerationType = 'normal', jsonSchema?: unknown, overrides?: Partial<LLMRequest>) {
    return this.settingsReady(messages, type, jsonSchema, undefined, overrides);
  }

  /**
   * The request a normal generation would send for `chat` now, built as a dry run (no state changes;
   * of the events only the request hook): a request that extends it shares its cached prefix.
   */
  async dryRunRequest(chat: ChatMessage[]): Promise<{ snapshot: PromptSnapshot; request: LLMRequest }> {
    const snapshot = await this.buildPrompt('normal', chat, { isDryRun: true, forRequest: true });
    const ready = await this.settingsReady(snapshot.messages, 'normal', undefined, snapshot.availableTools ?? []);
    const messages = postProcess(ready.messages, this.config.postProcessing, { charName: this.charName, userName: this.config.userName }, true);
    return { snapshot, request: stepRequest(ready.request, messages, ready.tools ?? [], this.config.toolMode) };
  }

  get streamFn(): StreamFn {
    return this.deps.stream;
  }

  /** Prompt preview for the inspector; does not mutate chat state. */
  async preview(): Promise<PromptSnapshot> {
    const last = this.messages[this.messages.length - 1];
    const chat = last && !last.is_user ? this.messages : this.messages;
    return this.buildPrompt('normal', chat, { isDryRun: true });
  }

  /** ST's generate_data for CHAT_COMPLETION_SETTINGS_READY; listeners may rewrite `messages`. */
  private async settingsReady(messages: LLMMessage[], type: GenerationType, jsonSchema?: unknown, available?: AgentTool[], overrides?: Partial<LLMRequest>): Promise<{ messages: LLMMessage[]; tools?: AgentTool[]; request: Omit<LLMRequest, 'messages' | 'tools'> }> {
    const r = { ...this.config.request, ...overrides };
    if (r.stop && this.config.stoppingStringsMacro !== false) r.stop = r.stop.map(text => this.substitute(text));
    // listeners get the messages themselves (ST's generate_data: an extension knows its own by identity)
    // and may edit them in place: the tool records are kept from this copy
    const before = messages.map(copyMessage);
    const data: Record<string, any> = {
      type,
      messages: messages.map(toSTMessage),
      model: r.model ?? this.config.model,
      temperature: r.temperature,
      frequency_penalty: r.frequency_penalty,
      presence_penalty: r.presence_penalty,
      top_p: r.top_p,
      top_k: r.top_k,
      // source-specific settings, present like ST's only where they are sent
      ...Object.fromEntries((['min_p', 'top_a', 'repetition_penalty', 'middleout', 'use_sysprompt'] as const).filter(k => r[k] !== undefined).map(k => [k, r[k]])),
      ...(r.web_search !== undefined ? { enable_web_search: r.web_search } : {}),
      max_tokens: r.max_tokens ?? this.config.maxTokens,
      stream: true,
      logit_bias: r.logit_bias ?? {},
      stop: r.stop ?? [],
      chat_completion_source: this.completionSource,
      n: 1,
      user_name: this.config.userName,
      char_name: this.charName,
      group_names: this.config.groupNames ?? [],
      include_reasoning: true,
      reasoning_effort: r.reasoning_effort,
      json_schema: r.json_schema,
      response_format: r.response_format,
      ...(available?.length ? { tools: available.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: 'auto' } : {}),
      ...(jsonSchema ? { json_schema: jsonSchema } : {}),
    };
    await this.events.emit(tavern_events.CHAT_COMPLETION_SETTINGS_READY, data);
    // listeners such as prompt templates may render a message to nothing; it is not sent
    const out = dropEmptyMessages(keepToolRecords(before, (Array.isArray(data.messages) ? data.messages : messages).map(fromSTMessage)));
    const selectedTools = available === undefined ? undefined : (data.tools ?? []).map((def: any) => {
      const d = def.function ?? def;
      const tool = available.find(t => t.name === d.name);
      if (!tool) throw new Error(`Request hook supplied an unregistered tool: ${d.name}`);
      return { ...tool, description: d.description ?? tool.description, parameters: d.parameters ?? tool.parameters };
    });
    return {
      messages: out,
      tools: selectedTools,
      request: {
        ...r,
        model: data.model ?? r.model,
        temperature: data.temperature,
        top_p: data.top_p,
        top_k: data.top_k,
        min_p: data.min_p,
        top_a: data.top_a,
        repetition_penalty: data.repetition_penalty,
        middleout: data.middleout,
        use_sysprompt: data.use_sysprompt,
        web_search: data.enable_web_search,
        logit_bias: data.logit_bias && typeof data.logit_bias === 'object' && Object.keys(data.logit_bias).length ? data.logit_bias : undefined,
        json_schema: data.json_schema,
        response_format: data.response_format,
        tool_choice: data.tool_choice,
        frequency_penalty: data.frequency_penalty,
        presence_penalty: data.presence_penalty,
        // a listener may set the reply limit as max_completion_tokens (ST sends it for newer OpenAI models)
        max_tokens: typeof data.max_completion_tokens === 'number' ? data.max_completion_tokens : data.max_tokens,
        stop: Array.isArray(data.stop) && data.stop.length ? data.stop : r.stop,
        reasoning_effort: data.reasoning_effort ?? r.reasoning_effort,
      },
    };
  }

  // ---- chat operations ------------------------------------------------------------------

  /** ST sendMessageAsUser: regex + macros, append, MESSAGE_SENT, render, USER_MESSAGE_RENDERED. */
  async sendUserMessage(text: string, opts: { insertAt?: number; name?: string; compact?: boolean; extra?: Record<string, unknown> } = {}): Promise<number> {
    const content = this.substitute(this.regexed(text, RegexPlacement.USER_INPUT));
    const msg: ChatMessage = {
      name: opts.name ?? this.config.userName,
      is_user: true,
      is_system: false,
      send_date: new Date().toISOString(),
      mes: content,
      extra: { isSmallSys: !!opts.compact, ...opts.extra },
    };
    messageContext(msg);
    if (this.config.persona?.avatar) msg.force_avatar = `User Avatars/${this.config.persona.avatar}`;
    this.header.chat_metadata.tainted = true;
    let id: number;
    if (typeof opts.insertAt === 'number' && opts.insertAt >= 0 && opts.insertAt < this.messages.length) {
      this.messages.splice(opts.insertAt, 0, msg);
      id = opts.insertAt;
      this.touch();
      await this.events.emit(tavern_events.MESSAGE_SENT, id);
      this.ui?.inserted(id);
    } else {
      this.messages.push(msg);
      id = this.messages.length - 1;
      this.touch();
      await this.events.emit(tavern_events.MESSAGE_SENT, id);
      this.ui?.added(id);
    }
    await this.events.emit(tavern_events.USER_MESSAGE_RENDERED, id);
    return id;
  }

  /** Append a message from another source (narrator, script) and fire ST's events for it. */
  async addMessage(msg: ChatMessage, opts: { insertBefore?: number; type?: string; emit?: boolean } = {}): Promise<number> {
    messageContext(msg);
    let id: number;
    if (typeof opts.insertBefore === 'number' && opts.insertBefore < this.messages.length) {
      this.messages.splice(Math.max(0, opts.insertBefore), 0, msg);
      id = Math.max(0, opts.insertBefore);
      this.touch();
      this.ui?.inserted(id);
    } else {
      this.messages.push(msg);
      id = this.messages.length - 1;
      this.touch();
      this.ui?.added(id);
    }
    if (opts.emit !== false) {
      await this.events.emit(msg.is_user ? tavern_events.MESSAGE_SENT : tavern_events.MESSAGE_RECEIVED, id, opts.type ?? 'extension');
      await this.events.emit(msg.is_user ? tavern_events.USER_MESSAGE_RENDERED : tavern_events.CHARACTER_MESSAGE_RENDERED, id, opts.type ?? 'extension');
    }
    return id;
  }

  /**
   * Messages the user sent while a reply was generated: they go to the model before its next step (the
   * reply's tool loop), or, when it ends first, the app sends them after it (`takeQueued`).
   */
  queued: Array<{ text: string; extra?: Record<string, unknown> }> = [];

  queueUserMessage(text: string, extra?: Record<string, unknown>): void {
    this.queued.push({ text, ...(extra ? { extra } : {}) });
    this.notify();
  }

  takeQueued(): Array<{ text: string; extra?: Record<string, unknown> }> {
    const taken = this.queued.splice(0);
    if (taken.length) this.notify();
    return taken;
  }

  /** Send a message and generate a reply. Empty text just triggers a reply. */
  async send(text: string): Promise<void> {
    if (this.generating) return;
    await this.generate('normal', { userInput: text });
  }

  async generate(type: GenerationType = 'normal', opts: GenerateOptions = {}): Promise<string> {
    if (this.groupGenerate && !opts.groupSingle && !this.isBackground) return this.groupGenerate(type, opts);
    if (type === 'quiet' && !this.isolated) {
      const background = this.fork();
      this.backgrounds.add(background);
      try {
        if (opts.forceChid !== undefined) await this.deps.configureCharacter?.(background, opts.forceChid);
        const text = await background.generate(type, { ...opts, quietToLoud: false });
        if (opts.quietToLoud && text && !this.closed && !background.wasStopped) await this.addMessage({ name: opts.quietName || this.charName, is_user: false, mes: text }, { type: 'quiet' });
        return text;
      } finally { this.backgrounds.delete(background); }
    }
    if (this.generating) throw new Error('a generation is already running');
    if (this.closed) throw new Error('chat is closed');
    let finishOperation!: () => void;
    this.settled = new Promise(resolve => { finishOperation = resolve; });
    this.wasStopped = false;
    this.generating = true;
    this.lastError = null;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const externalAbort = () => this.abort?.abort();
    opts.signal?.addEventListener('abort', externalAbort);
    if (opts.signal?.aborted) externalAbort();
    const resume = opts.resume;
    const started = resume?.reply.started ?? new Date().toISOString();
    let snapshot: PromptSnapshot | undefined;
    let targetIndex = -1;
    let swipeId = 0;
    let continueBase = '';
    let continueOriginal = '';
    let releasePreparation: (() => void) | undefined;
    const stOptions = {
      automatic_trigger: !!opts.automatic_trigger,
      force_name2: false,
      quiet_prompt: opts.quietPrompt ?? '',
      quietToLoud: !!opts.quietToLoud,
      skipWIAN: !!opts.skipWIAN,
      force_chid: undefined,
      signal,
      quietImage: undefined,
      quietName: opts.quietName,
      depth: 0,
    };
    this.ui?.generating(true);
    this.notify();

    try {
      if (resume) {
        // a reply re-entered at the step its page left (the server received the step's answer meanwhile:
        // core/generation-job.ts); the chat has the step's message, saved when the step was asked for
        await this.events.emit(tavern_events.GENERATION_STARTED, type, stOptions, false);
        ({ index: targetIndex, swipe: swipeId, base: continueBase, original: continueOriginal } = resume.reply);
      } else {
        releasePreparation = this.beginPromptPreparation();
        await this.events.emit(tavern_events.GENERATION_STARTED, type, stOptions, false);
        const input = opts.userInput ?? '';
        if (input.trim().startsWith('/') && type !== 'regenerate' && type !== 'swipe' && type !== 'quiet' && this.deps.hooks?.processCommands) {
          if (await this.deps.hooks.processCommands(input, this)) return '';
        }
        await this.events.emit(tavern_events.GENERATION_AFTER_COMMANDS, type, stOptions, false);
        this.header.chat_metadata.tainted = true;

        // regenerate: like ST, the last reply is deleted and a fresh one generated
        const replaced = new Set(type === 'regenerate' ? this.regenerateTarget() : []);
        if (replaced.size) {
          this.dropMessages(m => replaced.has(m));
          this.touch();
          this.ui?.reloaded();
          await this.events.emit(tavern_events.MESSAGE_DELETED, this.messages.length);
        }

        // an attachment is sent even without text, as in ST
        if ((input || opts.userExtra) && type !== 'quiet' && type !== 'impersonate' && type !== 'swipe' && type !== 'regenerate') {
          await this.sendUserMessage(input, { extra: opts.userExtra });
        } else if (!input && type === 'normal' && this.config.sendIfEmpty?.trim() && !opts.automatic_trigger) {
          const last = this.messages[this.messages.length - 1];
          if (last && !last.is_user) await this.sendUserMessage(this.config.sendIfEmpty.trim());
        }

        // the greeting follows settings changes (ST substitutes chat[0] before every generation)
        if (this.messages.length && !this.messages[0].is_user) {
          const m0 = this.messages[0];
          const sub = this.substitute(m0.mes);
          if (sub !== m0.mes) {
            m0.mes = sub;
            syncSwipe(m0);
          }
        }

        const last = this.messages[this.messages.length - 1];
        const swiping = type === 'swipe' && !!last && !last.is_user;
        const swipedId = swiping ? messageContext(last).id : undefined;
        const chatForPrompt = await this.intercept(swiping ? this.messages.slice(0, -1).filter(m => m.extra?.mytavern?.responseId !== swipedId) : this.messages, type);
        if (!chatForPrompt) return '';
        // ST asks the PromptManager for the request's prompts here: an extension that wrapped
        // getPromptCollection (xiaobaix's prompt injection, and others like it) adds its injections
        try { await this.deps.promptManagerInjections?.(type); } catch (err) { console.error('[session] prompt manager injections failed', err); }
        if (swiping) {
          targetIndex = this.messages.length - 1;
          swipeId = addSwipe(last!, '', { api: this.config.api, model: this.config.model });
          messageContext(last!).id = swipedId!;
          // the steps and tool floors of the swipe shown until now are hidden from here on
          if (this.messages.some(m => m.extra?.mytavern?.intermediate && m.extra.mytavern.responseId === swipedId)) this.ui?.reloaded();
          else this.ui?.updated(targetIndex);
        } else if (type === 'continue' && last && !last.is_user) {
          targetIndex = this.messages.length - 1;
          swipeId = swipeIndex(last);
          continueOriginal = last.mes;
          continueBase = last.mes && !/\s$/.test(last.mes) ? last.mes + (this.config.continuePostfix ?? '') : last.mes;
        }

        snapshot = await this.buildPrompt(type, chatForPrompt, { quietPrompt: opts.quietPrompt, skipWIAN: opts.skipWIAN });
        this.lastPrompt = snapshot;
        try { await this.deps.promptBuilt?.({ snapshot, type, mesId: targetIndex >= 0 ? targetIndex : this.messages.length, session: this }); } catch (err) { console.error('[session] promptBuilt failed', err); }

        if (type === 'impersonate' || type === 'quiet') {
          const { messages, request } = await this.settingsReady(snapshot.messages, type, opts.jsonSchema, undefined, {
            ...(opts.responseLength && opts.responseLength > 0 ? { max_tokens: opts.responseLength } : {}),
            ...(opts.stoppingStrings ? { stop: [...(this.config.request.stop ?? []), ...opts.stoppingStrings] } : {}),
          });
          if (opts.prefill) messages.push({ role: 'assistant', content: this.substitute(opts.prefill) });
          releasePreparation(); releasePreparation = undefined;
          const res = await runAgent({
            tokenizerModel: this.config.tokenizerModel ?? getTokenizerModel(this.config.model, this.config.api),
            messages: postProcess(messages, this.config.postProcessing, { charName: this.charName, userName: this.config.userName }, false),
            tools: [],
            toolMode: 'off',
            host: this.toolHost(),
            stream: (req, sig) => this.deps.stream(req, sig, { source: type, connection: this.config.connection }),
            request,
            signal,
          });
          if (opts.trimToSentence) { const { trimToEndSentence } = await import('./stscript-values'); res.text = trimToEndSentence(res.text); }
          if (type === 'impersonate') await this.events.emit(tavern_events.IMPERSONATE_READY, res.text);
          if (type === 'quiet' && opts.quietToLoud && res.text) {
            await this.addMessage({ name: this.charName, is_user: false, is_system: false, send_date: new Date().toISOString(), mes: res.text, extra: { api: this.config.api, model: this.config.model } }, { type: 'quiet' });
          }
          return res.text;
        }

        // create the target message for a normal generation
        if (targetIndex === -1) {
          const msg: ChatMessage = {
            name: this.charName,
            ...(this.config.messageAvatar ? { original_avatar: this.config.messageAvatar, force_avatar: `/thumbnail?type=avatar&file=${encodeURIComponent(this.config.messageAvatar)}` } : {}),
            is_user: false,
            is_system: false,
            send_date: started,
            mes: '',
            extra: { api: this.config.api, model: this.config.model, ...(this.config.generationId ? { gen_id: this.config.generationId } : {}) },
            swipes: [''],
            swipe_id: 0,
            swipe_info: [{ send_date: started, gen_started: started, extra: {} }],
          };
          this.messages.push(msg);
          targetIndex = this.messages.length - 1;
          swipeId = 0;
          this.ui?.added(targetIndex);
        }

        if (type !== 'continue') continueBase = this.substitute(opts.prefill ?? this.config.replyPrefix ?? '');
      }

      const target = this.messages[targetIndex];
      const tools = resume
        ? (await this.tools(resume.reply.step ? 'normal' : type)).filter(t => resume.reply.tools.includes(t.name))
        : snapshot?.availableTools ?? [];
      // the step's text follows the base in the reply's first step only
      const stepBase = resume && resume.reply.step > 0 ? '' : continueBase;
      this.streaming = { index: targetIndex, swipe: swipeId, text: '', reasoning: '', steps: [], type, base: stepBase };
      this.notify();

      const onEvent = (e: AgentEvent) => {
        const s = this.streaming;
        if (!s) return;
        if (e.type === 'text') {
          s.text += e.delta;
          this.emitReasoningDone(s);
          void this.events.emit(tavern_events.STREAM_TOKEN_RECEIVED, s.base + s.text);
        } else if (e.type === 'reasoning') { if (!s.reasoningStarted) s.reasoningStarted = Date.now(); s.reasoning += e.delta; }
        else if (e.type === 'usage') {
          if (e.input && this.lastPrompt) this.promptUsage = { prompt: this.lastPrompt, model: this.lastPromptModel, input: e.input };
        } else if (e.type === 'tool_delta') {
          const drafts = s.drafts ??= [];
          const at = drafts.findIndex(d => d.index === e.index);
          const draft = { index: e.index, id: e.id, name: e.name, args: e.args, status: 'streaming' as const };
          if (at < 0) drafts.push(draft); else drafts[at] = draft;
        } else if (e.type === 'tool_start') {
          (s.runningTools ??= []).push(e.call);
          s.activeTool = e.call;
          // calls start in the order they were written: this one leaves the drafts, the rest wait
          s.drafts = s.drafts?.slice(1).map(d => ({ ...d, status: 'pending' as const }));
        } else if (e.type === 'tool_end') {
          // the guard over a tool's requests stays up while any call still runs
          s.runningTools = s.runningTools?.filter(c => c !== e.call);
          s.activeTool = s.runningTools?.at(-1);
          const step = s.steps[s.steps.length - 1] ?? (s.steps.push({}), s.steps[s.steps.length - 1]);
          (step.toolCalls ??= []).push(e.call);
        } else if (e.type === 'step') {
          s.drafts = undefined;
          if (e.index > 0) s.steps.push({});
        }
        this.ui?.streaming(s.index);
        this.notify();
      };

      const operationId = type === 'continue' || resume ? messageContext(target).operationId ?? crypto.randomUUID() : crypto.randomUUID();
      const responseId = messageContext(target).id;
      Object.assign(messageContext(target), { operationId, responseId });
      let currentTarget = target;
      let currentBase = stepBase;
      // (a re-entered reply builds the prompt of its next step before it reads this)
      let currentSnapshot = snapshot as PromptSnapshot;
      const commitLore = (snap: PromptSnapshot, sent: LLMMessage[]) => {
        const user = this.messages.findLast(m => m.is_user && !m.is_system);
        if (!user) return;
        const meta = messageContext(user);
        for (const entry of snap.result.newHistoryEntries) {
          if (meta.historyEntries?.some(e => e.key === entry.key)) continue;
          const ids = new Set(entry.messages.map(m => m.sourceId));
          const messages = sent.filter(m => m.sourceId && ids.has(m.sourceId)).map(({ cache, ...m }) => m);
          if (!entry.messages.length || messages.length) (meta.historyEntries ??= []).push(cloneDeep({ ...entry, messages }));
        }
        meta.loreScanned = true;
        // Keyword activations hold for the whole turn, including in-chat entries.
        meta.activeLore = [...snap.plan.lore.conditional, ...snap.plan.lore.inChat.filter(e => !e.constant)].map(loreId);
        meta.lore ??= [];
        for (const l of snap.result.newLore) if (!meta.lore.some(x => x.id === l.id)) {
          const rendered = sent.find(m => m.sourceId === (l.sourceId ?? `lore-${l.id}`));
          if (rendered) meta.lore.push({ ...l, content: rendered.content });
        }
      };
      const varsBefore = new WeakMap<AgentToolCall, unknown>();
      const setStepText = async (step: AgentStep) => {
        // an empty continuation leaves the message without the added postfix
        currentTarget.mes = this.regexed(step.text ? currentBase + step.text : currentBase === continueBase ? continueOriginal : currentBase, RegexPlacement.AI_OUTPUT);
        currentTarget.extra ??= {};
        currentTarget.extra.reasoning = step.reasoning;
        if (step.signature) currentTarget.extra.reasoning_signature = step.signature;
        // pictures the model made go with the step's message, as ST saves them (the message's media)
        if (step.images?.length) await this.attachReplyImages(currentTarget, step.images);
      };
      // ST finalizeIntermediaryMessage: a step's text is saved and received before its tools run, so listeners
      // (variable updates, status bars) act on it while a tool waits, for the user's answer say.
      type CommittedStep = { hasText: boolean; carried?: Pick<ChatMessage, 'swipes' | 'swipe_info' | 'swipe_id' | 'variables'> };
      let committedStep: CommittedStep | undefined;
      const commitToolStep = async (step: AgentStep): Promise<CommittedStep> => {
        if (committedStep) return committedStep;
        await setStepText(step);
        const hasText = !!currentTarget.mes || !!step.images?.length;
        // The reply's other swipes (a swipe, or continuing a swiped reply) move on to its final message:
        // a step keeps only its own text, so the candidates have a single owner.
        const carried = (currentTarget.swipes?.length ?? 0) > 1
          ? { swipes: currentTarget.swipes, swipe_info: currentTarget.swipe_info, swipe_id: currentTarget.swipe_id, variables: cloneDeep(currentTarget.variables) }
          : undefined;
        committedStep = { hasText, carried };
        if (!hasText) return committedStep;
        Object.assign(messageContext(currentTarget), { id: crypto.randomUUID(), responseId, operationId, intermediate: true });
        if (carried) keepCurrentSwipe(currentTarget); else syncSwipe(currentTarget);
        if (this.streaming) this.streaming.committed = true;
        // Each completed model/tool step is durable before its tools run.
        await this.flush();
        await this.events.emit(tavern_events.MESSAGE_RECEIVED, targetIndex, type);
        this.ui?.updated(targetIndex);
        await this.events.emit(tavern_events.CHARACTER_MESSAGE_RENDERED, targetIndex, type);
        return committedStep;
      };
      const replyLore = () => resume?.reply.lore ?? snapshot?.plan.lore.activated.map(loreId) ?? [];
      // what a page needs to take the step up again, should it go before the answer is in (core/generation-job.ts)
      const replyStep = (step: StepInfo): ReplyStep => ({
        type, step: step.index, message: messageContext(currentTarget).id, index: targetIndex, swipe: swipeId,
        base: continueBase, original: continueOriginal, started, lore: replyLore(), usage: step.usage, toolMode: step.toolMode, tools: step.tools,
      });
      const result = await runAgent({
        tokenizerModel: this.config.tokenizerModel ?? getTokenizerModel(this.config.model, this.config.api),
        messages: snapshot?.messages ?? [], tools, toolMode: resume?.reply.toolMode ?? this.config.toolMode,
        textGuide: tools.length ? toolGuide(tools) : undefined,
        host: { signal }, stream: (req, sig, meta) => this.deps.stream(req, sig, { source: 'chat', connection: this.config.connection, ...(meta?.step ? { reply: replyStep(meta.step) } : {}) }), request: this.config.request,
        maxSteps: this.config.maxSteps, contextLimit: this.config.maxContext, signal, onEvent,
        resume: resume && { step: resume.reply.step, events: resume.events, tools, usage: resume.reply.usage },
        onTool: async call => {
          // the chat's variables the call changed (writes to books, presets and cards are recorded by the app)
          const vars = () => this.header.chat_metadata.variables ?? {};
          if (call.status === 'running') varsBefore.set(call, cloneDeep(vars()));
          else if (varsBefore.has(call)) {
            const values = diffValues(varsBefore.get(call), vars());
            varsBefore.delete(call);
            if (values.length) recordChange(call, { resource: CHAT_VARS, type: 'edit', values });
          }
          // a committed step's text is what its listeners made of it
          if (!this.streaming?.committed) currentTarget.mes = currentBase + (this.streaming?.text ?? '');
          const audit = messageContext(currentTarget).audit ??= [];
          const at = audit.findIndex(c => c.id === call.id);
          if (at < 0) audit.push(cloneDeep(call)); else audit[at] = cloneDeep(call);
          await this.flush();
        },
        prepareStep: async index => {
          if (index > 0) {
            // what the user sent while the reply ran comes in before its next step, as messages of theirs
            if (this.queued.length) {
              for (const q of this.takeQueued()) await this.sendUserMessage(q.text, { insertAt: this.messages.indexOf(currentTarget), extra: q.extra });
              targetIndex = this.messages.indexOf(currentTarget);
              if (this.streaming) this.streaming.index = targetIndex;
            }
            releasePreparation = this.beginPromptPreparation();
            await this.events.emit(tavern_events.GENERATION_AFTER_COMMANDS, 'normal', { ...stOptions, depth: index }, false);
            signal.throwIfAborted();
            const stepChat = await this.intercept(this.messages.filter(m => m !== currentTarget && isActiveMessage(m, this.messages)), 'normal');
            if (!stepChat) this.abort?.abort();
            signal.throwIfAborted();
            // the PromptManager wrap sees this step like a generation of its own
            try { await this.deps.promptManagerInjections?.('normal'); } catch (err) { console.error('[session] prompt manager injections failed', err); }
            currentSnapshot = await this.buildPrompt('normal', stepChat!, { trace: false });
            if (!currentSnapshot.plan.sections.some(s => s.marker && s.kind === 'history')) throw new Error('Chat History must be enabled to continue a tool operation');
          }
          const ready = await this.settingsReady(currentSnapshot.messages, index ? 'normal' : type, opts.jsonSchema, currentSnapshot.availableTools ?? [], {
            ...(opts.responseLength && opts.responseLength > 0 ? { max_tokens: opts.responseLength } : {}),
            ...(opts.stoppingStrings ? { stop: [...(this.config.request.stop ?? []), ...opts.stoppingStrings] } : {}),
          });
          signal.throwIfAborted();
          const available = ready.tools ?? [];
          const sent = postProcess(ready.messages, this.config.postProcessing, { charName: this.charName, userName: this.config.userName }, true);
          const tokenizerModel = ready.request.model === this.config.model
            ? this.config.tokenizerModel ?? getTokenizerModel(this.config.model, this.config.api)
            : getTokenizerModel(ready.request.model, this.config.api);
          const count = countMessagesTokens(sent, tokenizerModel) + (available.length ? countTokens(toolDefinitionsText(available), tokenizerModel) : 0);
          if (count + (ready.request.max_tokens ?? this.config.maxTokens) > this.config.maxContext) throw new Error('Final prompt and tools exceed the context budget');
          commitLore(currentSnapshot, ready.messages);
          this.lastPrompt = { ...currentSnapshot, messages: sent };
          this.lastPromptModel = ready.request.model ?? '';
          // the chat is saved while the request is on its way, not before it: over a slow link the upload
          // of a long chat held every request back. A failed save is tried again by the step's next one
          void this.flush().catch(() => {});
          releasePreparation?.(); releasePreparation = undefined;
          return { messages: sent, tools: available, request: ready.request };
        },
        beforeTools: async step => { await commitToolStep(step); },
        onStep: async (step, index) => {
          const calls = step.toolCalls ?? [];
          if (!calls.length) { await setStepText(step); syncSwipe(currentTarget); this.touch(); return; }
          const { hasText, carried } = await commitToolStep(step);
          committedStep = undefined;
          delete messageContext(currentTarget).audit; // transferred to the tool record below
          if (!hasText) { this.messages.splice(targetIndex, 1); this.ui?.removed(targetIndex, 1); }
          const ordinary = calls.filter(c => !c.stealth);
          if (ordinary.length && !calls.some(c => c.stealth)) {
            const invocations = ordinary.map(c => ({ id: c.id, name: c.name, parameters: JSON.stringify(c.args), result: c.result ?? 'Error: result unavailable', ...(c.images?.length ? { images: c.images } : {}), error: !!c.error, reasoning: step.reasoning, signature: step.signature, reasoningTokens: step.reasoningTokens }));
            const record: ChatMessage = { name: 'SillyTavern System', is_user: false, is_system: true, mes: ordinary.map(c => `${c.name}: ${c.result ?? c.error ?? ''}`).join('\n'),
              extra: { isSmallSys: true, api: this.config.api, model: this.config.model, tool_invocations: invocations,
                mytavern: { schemaVersion: 1, id: crypto.randomUUID(), responseId, operationId, intermediate: true, audit: calls } } };
            this.messages.push(record);
            await this.events.emit(tavern_events.TOOL_CALLS_PERFORMED, invocations);
            this.ui?.added(this.messages.length - 1);
            await this.events.emit(tavern_events.TOOL_CALLS_RENDERED, invocations);
          }
          const last = this.messages.at(-1);
          const latest = last?.extra?.tool_invocations && last.variables ? last : currentTarget;
          const next: ChatMessage = { name: this.charName, is_user: false, mes: '', send_date: started,
            ...(this.config.messageAvatar ? { original_avatar: this.config.messageAvatar, force_avatar: `/thumbnail?type=avatar&file=${encodeURIComponent(this.config.messageAvatar)}` } : {}),
            variables: cloneDeep(latest.variables),
            extra: { ...cloneDeep(currentTarget.extra), api: this.config.api, model: this.config.model, mytavern: { schemaVersion: 1, id: responseId, responseId, operationId, audit: calls.some(c => c.stealth) ? calls : undefined } } };
          // the thinking belonged to the step just recorded, not to the next one
          delete next.extra!.reasoning; delete next.extra!.reasoning_signature; delete next.extra!.reasoning_duration;
          if (carried) {
            // every swipe's variables come along; the shown one's are the latest
            Object.assign(next, carried);
            const vars = getMessageVariables(latest);
            if (vars) setMessageVariables(next, cloneDeep(vars));
          }
          this.messages.push(next); currentTarget = next; targetIndex = this.messages.length - 1; currentBase = '';
          this.ui?.added(targetIndex);
          this.streaming = { index: targetIndex, swipe: swipeId, text: '', reasoning: '', steps: [], type, base: '' };
          await this.flush();
          // the step is in the chat on disk: what the server kept of its answer is not needed any more
          this.deps.replySaved?.(this);
        },
      });
      if (result.toolMode !== this.config.toolMode && this.config.toolMode === 'native') this.config.toolMode = result.toolMode;

      const final = this.messages[targetIndex];
      const text = final?.mes ?? '';
      if (final) {
        final.extra ??= {};
        // An empty reply (stopped, or ended by a stealth tool) is hidden, unless it holds other swipes to go back to.
        if (!text && !final.extra.inline_image && (final.swipes?.length ?? 0) <= 1) { final.is_system = true; final.name = 'SillyTavern System'; }
        final.extra.agent = { layout: 'conversation', usage: result.usage, lore: replyLore() };
        final.gen_started = started; final.gen_finished = new Date().toISOString();
        syncSwipe(final);
      }
      this.streaming = null;
      this.touch();
      if (text) {
        await this.events.emit(tavern_events.MESSAGE_RECEIVED, targetIndex, type);
        this.ui?.updated(targetIndex);
        await this.events.emit(tavern_events.CHARACTER_MESSAGE_RENDERED, targetIndex, type);
      } else this.ui?.updated(targetIndex); // drawn while it streamed: now hidden, or what it holds
      await this.flush();
      return text;
    } catch (err) {
      const aborted = signal.aborted;
      if (!aborted) this.lastError = (err as Error).message;
      // keep partial output when stopped; drop the empty placeholder on failure
      const s = this.streaming;
      // a committed step was saved and received before its tools ran: it stays as it is
      if (s && targetIndex >= 0 && !s.committed) {
        const target = this.messages[targetIndex];
        if (s.text.trim()) {
          target.mes = s.base + s.text;
          if (s.reasoning) target.extra = { ...(target.extra ?? {}), reasoning: s.reasoning };
          syncSwipe(target);
          this.ui?.updated(targetIndex);
          if (aborted) {
            await this.events.emit(tavern_events.MESSAGE_RECEIVED, targetIndex, type);
            await this.events.emit(tavern_events.CHARACTER_MESSAGE_RENDERED, targetIndex, type);
          }
        } else if ((type === 'normal' || type === 'regenerate') && !target.mes) {
          // Keep the owner of already committed tool steps, even if the final request failed.
          const id = target.extra?.mytavern?.id;
          if (id && this.messages.some(m => m.extra?.mytavern?.intermediate && m.extra.mytavern.responseId === id)) {
            target.is_system = true;
            syncSwipe(target);
          } else { this.messages.splice(targetIndex, 1); this.ui?.removed(targetIndex, 1); }
        } else if (type === 'swipe') {
          this.deleteSwipe(targetIndex, swipeId, false);
        } else if (type === 'continue') {
          target.mes = continueOriginal;
          this.ui?.updated(targetIndex);
        }
      }
      if (aborted) await this.events.emit(tavern_events.GENERATION_STOPPED);
      if (!aborted) throw err;
      return s?.text ?? '';
    } finally {
      releasePreparation?.();
      this.wasStopped = signal.aborted;
      if (this.streaming) this.emitReasoningDone(this.streaming);
      this.streaming = null;
      this.generating = false;
      this.abort = null;
      opts.signal?.removeEventListener('abort', externalAbort);
      this.touch();
      this.ui?.generating(false);
      try {
        await this.flush();
        if (!this.isolated) this.deps.replySaved?.(this);
        if (type !== 'quiet') await this.events.emit(tavern_events.GENERATION_ENDED, this.messages.length);
      } finally { finishOperation(); }
    }
  }

  stop(): void {
    this.groupStop?.();
    this.abort?.abort();
    for (const background of this.backgrounds) background.stop();
  }

  async stopAndWait(): Promise<void> { this.stop(); await Promise.all([this.settled, this.groupOperation, ...[...this.backgrounds].map(s => s.settled)]); }

  private toolHost(): ToolHost { return { signal: this.abort?.signal }; }

  // ---- swipes / edits ------------------------------------------------------------------------

  /** Whether swiping goes past the last swipe and generates a new one (only for the last reply, not the greeting, like ST). */
  swipeGenerates(index: number, direction: 'left' | 'right'): boolean {
    const msg = this.messages[index];
    return direction === 'right' && !!msg && !msg.is_user && !this.generating && index === this.messages.length - 1 && index !== 0
      && swipeIndex(msg) >= (msg.swipes?.length ?? 1) - 1;
  }

  async swipe(index: number, direction: 'left' | 'right'): Promise<void> {
    const msg = this.messages[index];
    if (!msg || msg.is_user || this.generating) return;
    ensureSwipes(msg);
    const cur = swipeIndex(msg);
    if (this.swipeGenerates(index, direction)) {
      await this.events.emit(tavern_events.MESSAGE_SWIPED, index);
      await this.generate('swipe');
      return;
    }
    if (direction === 'left') {
      if (cur === 0) return;
      selectSwipe(msg, cur - 1);
    } else if (cur < msg.swipes!.length - 1) {
      selectSwipe(msg, cur + 1);
    } else return;
    this.touch();
    this.ui?.reloaded();
    await this.events.emit(tavern_events.MESSAGE_SWIPED, index);
  }

  /** Jump to a given swipe. */
  async setSwipe(index: number, swipeId: number): Promise<void> {
    const msg = this.messages[index];
    if (!msg) return;
    ensureSwipes(msg);
    if (swipeId < 0 || swipeId >= msg.swipes!.length || swipeId === swipeIndex(msg)) return;
    selectSwipe(msg, swipeId);
    this.touch();
    this.ui?.reloaded();
    await this.events.emit(tavern_events.MESSAGE_SWIPED, index);
  }

  /** Delete a swipe; with `emit` false, ST's events are left to the caller (the view is still updated). */
  deleteSwipe(index: number, swipeId: number, emit = true): void {
    const msg = this.messages[index];
    if (!msg?.swipes || msg.swipes.length <= 1) return;
    syncSwipe(msg);
    const shown = msg.extra?.mytavern?.operationId;
    const deleted = msg.swipe_info?.[swipeId]?.extra?.mytavern;
    msg.swipes.splice(swipeId, 1);
    msg.swipe_info?.splice(swipeId, 1);
    if (Array.isArray(msg.variables)) msg.variables.splice(swipeId, 1);
    const next = Math.min(swipeId, msg.swipes.length - 1);
    msg.swipe_id = next;
    msg.mes = msg.swipes[next];
    if (msg.swipe_info?.[next]?.extra) msg.extra = cloneDeep(msg.swipe_info[next].extra);
    // the steps and tool floors of the deleted reply candidate go with it
    const records = new Set(deleted?.operationId ? replyRecords(this.messages, deleted.id, op => op === deleted.operationId) : []);
    const dropped = this.dropMessages(m => records.has(m));
    const at = this.messages.indexOf(msg);
    this.touch();
    // another candidate's steps are shown now
    if (dropped || msg.extra?.mytavern?.operationId !== shown) this.ui?.reloaded();
    else this.ui?.updated(at);
    if (emit) {
      void (async () => {
        await this.events.emit(tavern_events.MESSAGE_SWIPE_DELETED, { messageId: at, swipeId, newSwipeId: next });
        await this.events.emit(tavern_events.MESSAGE_UPDATED, at);
      })();
    }
  }

  async editMessage(index: number, text: string): Promise<void> {
    const msg = this.messages[index];
    if (!msg) return;
    const placement = msg.is_user ? RegexPlacement.USER_INPUT : RegexPlacement.AI_OUTPUT;
    msg.mes = this.regexed(text, placement, { isEdit: true });
    syncSwipe(msg);
    this.touch();
    await this.events.emit(tavern_events.MESSAGE_EDITED, index);
    this.ui?.updated(index);
    await this.events.emit(tavern_events.MESSAGE_UPDATED, index);
  }

  async editReasoning(index: number, text: string): Promise<void> {
    const msg = this.messages[index];
    if (!msg) return;
    msg.extra = { ...(msg.extra ?? {}), reasoning: text };
    if (!text) delete msg.extra.reasoning;
    syncSwipe(msg);
    this.touch();
    this.ui?.updated(index);
    await this.events.emit(text ? tavern_events.MESSAGE_REASONING_EDITED : tavern_events.MESSAGE_REASONING_DELETED, index);
    await this.events.emit(tavern_events.MESSAGE_UPDATED, index);
  }

  async deleteMessages(from: number, count = 1): Promise<void> {
    if (from < 0 || from >= this.messages.length) return;
    const n = Math.min(count, this.messages.length - from);
    const removed = new Set(this.removedBy(from, n));
    this.dropMessages(m => removed.has(m));
    this.touch();
    if (removed.size > n) this.ui?.reloaded();
    else this.ui?.removed(from, n);
    await this.events.emit(tavern_events.MESSAGE_DELETED, this.messages.length);
  }

  /**
   * The messages deleteMessages(from, count) removes. A deleted reply takes along the steps and tool
   * floors of its other swipes: with the reply gone, nothing tells them from the shown swipe's, and
   * all of them would count as active.
   */
  removedBy(from: number, count = 1): ChatMessage[] {
    if (from < 0 || from >= this.messages.length) return [];
    const range = this.messages.slice(from, from + Math.max(0, count));
    const others = range.flatMap(m => {
      const meta = m.extra?.mytavern;
      return meta && !meta.intermediate ? replyRecords(this.messages, meta.id, op => op !== meta.operationId) : [];
    });
    return [...new Set([...range, ...others])];
  }

  /** The messages regenerating replaces: the last reply, every step and swipe of it. */
  regenerateTarget(): ChatMessage[] {
    const last = this.messages.at(-1);
    if (!last || last.is_user || this.messages.length <= 1) return [];
    const id = last.extra?.mytavern?.id;
    return [last, ...(id ? this.messages.filter(m => m !== last && m.extra?.mytavern?.responseId === id) : [])];
  }

  /** The swipe of reply `index` shown: the message with its steps and tool floors. */
  shownSwipe(index: number): ChatMessage[] {
    const msg = this.messages[index];
    const meta = msg?.extra?.mytavern;
    if (!msg) return [];
    return [msg, ...(meta && !meta.intermediate ? replyRecords(this.messages, meta.id, op => op === meta.operationId) : [])];
  }

  /**
   * The tool call running now: what it writes to world books, presets and cards is recorded on it. Calls
   * that write run one at a time; read-only ones may run together, and this is the newest of them.
   */
  get activeToolCall(): AgentToolCall | undefined {
    return this.streaming?.activeTool;
  }

  /** Every tool call running now, oldest first: more than one only for read-only calls running together. */
  get runningToolCalls(): AgentToolCall[] {
    return this.streaming?.runningTools ?? [];
  }

  /** A subagent's call running inside the active tool call (runSubagent), for the user to see what asks. */
  innerToolCall: AgentToolCall | undefined;
  /** every subagent call running now (read-only ones run together) */
  private innerRunning: AgentToolCall[] = [];

  /**
   * myTavern: a subagent, run from inside the tool call running now. It is a fresh conversation —
   * `system` and `prompt`, nothing of the chat — on the chat's connection and request settings, with the
   * chat's tools (`exclude` left out), and it goes on until it answers without calling a tool, the step
   * limit, or the reply is stopped. Its calls run inside the active call: what they change is recorded on
   * that call, and undone with it. Its requests are logged with source `agent`. `onCall` hears each of
   * its calls start and end. Returns its final answer and every step.
   */
  async runSubagent(opts: { system: string; prompt: string; exclude?: string[]; maxSteps?: number; onCall?: (call: AgentToolCall) => void }): Promise<{ text: string; steps: AgentStep[]; usage: { input?: number; output?: number; cached?: number }; stopped: boolean }> {
    const parent = this.streaming?.activeTool;
    const signal = this.abort?.signal;
    if (!parent || !signal || this.innerToolCall) throw new Error('A subagent runs only from a tool call of the AI, and not from inside another subagent');
    const exclude = new Set(opts.exclude ?? []);
    const tools = this.config.toolMode === 'off' ? [] : (await this.tools('normal')).filter(t => !exclude.has(t.name));
    const s = this.streaming!;
    const refresh = () => { this.ui?.streaming(s.index); this.notify(); };
    let calls = 0;
    const progress = (current?: string) => { parent.progress = { calls, ...(current ? { current } : {}) }; refresh(); };
    progress();
    try {
      const result = await runAgent({
        tokenizerModel: this.config.tokenizerModel ?? getTokenizerModel(this.config.model, this.config.api),
        messages: [{ role: 'system', content: opts.system }, { role: 'user', content: opts.prompt }],
        tools, toolMode: this.config.toolMode,
        textGuide: tools.length ? toolGuide(tools) : undefined,
        host: { signal }, stream: (req, sig) => this.deps.stream(req, sig, { source: 'agent', connection: this.config.connection }),
        request: { ...this.config.request, max_tokens: this.config.request.max_tokens ?? this.config.maxTokens },
        maxSteps: opts.maxSteps ?? this.config.maxSteps, contextLimit: this.config.maxContext, signal,
        onEvent: e => {
          if (e.type === 'tool_start') {
            this.innerRunning.push(e.call);
            this.innerToolCall = e.call;
            calls++;
            const t = tools.find(x => x.name === e.call.name);
            let label = e.call.name;
            try { label = String(t?.formatMessage ? t.formatMessage(e.call.args) : e.call.name); } catch { /* the name will do */ }
            progress(label.slice(0, 160));
            opts.onCall?.(e.call);
          } else if (e.type === 'tool_end') {
            this.innerRunning = this.innerRunning.filter(c => c !== e.call);
            this.innerToolCall = this.innerRunning.at(-1);
            opts.onCall?.(e.call);
          } else if (e.type === 'step' && e.index > 0) progress();
        },
      });
      return { text: result.text, steps: result.steps, usage: result.usage, stopped: signal.aborted };
    } finally {
      this.innerToolCall = undefined;
      this.innerRunning = [];
      delete parent.progress;
      refresh();
    }
  }

  /** Aborts when the generation running now stops. */
  get generationSignal(): AbortSignal | undefined {
    return this.abort?.signal ?? undefined;
  }

  /** Remove the messages that match, keeping the rest in order; returns how many went. */
  private dropMessages(test: (m: ChatMessage) => boolean): number {
    const indices: number[] = [];
    const kept = this.messages.filter((m, i) => (test(m) ? (indices.push(i), false) : true));
    const dropped = indices.length;
    if (dropped) {
      this.messages.splice(0, this.messages.length, ...kept);
      try { this.deps.messagesDropped?.(indices, this); } catch (err) { console.error('[session] messagesDropped failed', err); }
    }
    return dropped;
  }

  async moveMessage(index: number, direction: -1 | 1): Promise<void> {
    const to = index + direction;
    if (to < 0 || to >= this.messages.length || index < 0 || index >= this.messages.length) return;
    const [m] = this.messages.splice(index, 1);
    this.messages.splice(to, 0, m);
    try { this.deps.messagesSwapped?.(index, to, this); } catch (err) { console.error('[session] messagesSwapped failed', err); }
    this.touch();
    this.ui?.moved(index, to);
    await this.events.emit(tavern_events.MESSAGE_UPDATED, Math.min(index, to));
    await this.events.emit(tavern_events.MESSAGE_UPDATED, Math.max(index, to));
  }

  async setHidden(index: number, hidden: boolean): Promise<void> {
    const msg = this.messages[index];
    if (!msg) return;
    msg.is_system = hidden;
    this.touch();
    this.ui?.updated(index);
    await this.events.emit(tavern_events.MESSAGE_UPDATED, index);
  }
}

/** Build the first message of a new chat from the card's greetings (ST `getFirstMessage`). */
export function createGreetingMessage(character: Character, substitute: (s: string) => string, regex: (s: string) => string): ChatMessage | null {
  const first = character.data.first_mes ?? '';
  const alts = character.data.alternate_greetings ?? [];
  if (!first && !alts.length) return null;
  const now = new Date().toISOString();
  const swipes = [first, ...alts].map(g => regex(substitute(g)));
  if (!first) swipes.shift();
  const msg: ChatMessage = {
    name: character.name,
    is_user: false,
    is_system: false,
    send_date: now,
    mes: swipes[0],
    extra: {},
  };
  if (alts.length) {
    msg.swipes = swipes;
    msg.swipe_id = 0;
    msg.swipe_info = swipes.map(() => ({ send_date: now, extra: {} }));
  }
  messageContext(msg);
  return msg;
}
