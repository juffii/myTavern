/**
 * SillyTavern on-disk data formats.
 *
 * These mirror what ST writes so that files round-trip unchanged: unknown fields are
 * preserved through the index signatures and never dropped on save.
 */

export type Role = 'system' | 'user' | 'assistant';

// ---------------------------------------------------------------------------
// Regex scripts (extensions/regex)

export const RegexPlacement = {
  MD_DISPLAY: 0,
  USER_INPUT: 1,
  AI_OUTPUT: 2,
  SLASH_COMMAND: 3,
  WORLD_INFO: 5,
  REASONING: 6,
} as const;
export type RegexPlacementValue = (typeof RegexPlacement)[keyof typeof RegexPlacement];

export interface RegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  runOnEdit: boolean;
  /** 0 = none, 1 = raw, 2 = escaped */
  substituteRegex: number | boolean;
  minDepth: number | null;
  maxDepth: number | null;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// World info / lorebooks

export const WIPosition = {
  before: 0,
  after: 1,
  ANTop: 2,
  ANBottom: 3,
  atDepth: 4,
  EMTop: 5,
  EMBottom: 6,
  outlet: 7,
} as const;

export const WILogic = { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 } as const;

/** Entry as stored in `worlds/<name>.json` (`entries` is keyed by uid). */
export interface WorldEntry {
  uid: number;
  key: string[];
  keysecondary: string[];
  comment: string;
  content: string;
  constant: boolean;
  vectorized?: boolean;
  selective: boolean;
  selectiveLogic: number;
  addMemo?: boolean;
  order: number;
  position: number;
  disable: boolean;
  ignoreBudget?: boolean;
  excludeRecursion: boolean;
  preventRecursion: boolean;
  delayUntilRecursion: boolean | number;
  probability: number;
  useProbability: boolean;
  depth: number;
  outletName?: string;
  group: string;
  groupOverride: boolean;
  groupWeight: number;
  scanDepth: number | null;
  caseSensitive: boolean | null;
  matchWholeWords: boolean | null;
  useGroupScoring: boolean | null;
  automationId?: string;
  role: number | null;
  sticky: number | null;
  cooldown: number | null;
  delay: number | null;
  displayIndex?: number;
  triggers?: string[];
  matchPersonaDescription?: boolean;
  matchCharacterDescription?: boolean;
  matchCharacterPersonality?: boolean;
  matchCharacterDepthPrompt?: boolean;
  matchScenario?: boolean;
  matchCreatorNotes?: boolean;
  characterFilter?: { isExclude: boolean; names: string[]; tags: string[] };
  [key: string]: unknown;
}

export interface WorldBook {
  entries: Record<string, WorldEntry>;
  name?: string;
  extensions?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Character Card V2 `character_book` entry (embedded in cards). */
export interface CardBookEntry {
  id?: number;
  keys: string[];
  secondary_keys?: string[];
  comment?: string;
  content: string;
  constant?: boolean;
  selective?: boolean;
  insertion_order?: number;
  enabled?: boolean;
  position?: 'before_char' | 'after_char' | string;
  use_regex?: boolean;
  extensions?: Record<string, any>;
  [key: string]: unknown;
}

export interface CardBook {
  name?: string;
  entries: CardBookEntry[];
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Characters

export interface TavernHelperScript {
  type: 'script' | 'folder' | string;
  enabled: boolean;
  name: string;
  id: string;
  content?: string;
  info?: string;
  button?: { enabled?: boolean; buttons: { name: string; visible: boolean }[] };
  data?: Record<string, unknown>;
  scripts?: TavernHelperScript[];
  [key: string]: unknown;
}

export interface CharacterExtensions {
  talkativeness?: string | number;
  fav?: boolean;
  world?: string;
  depth_prompt?: { prompt: string; depth: number; role: Role | string };
  regex_scripts?: RegexScript[];
  tavern_helper?: { scripts?: TavernHelperScript[]; variables?: Record<string, unknown> } | unknown;
  [key: string]: unknown;
}

export interface CharacterData {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  creator_notes: string;
  system_prompt: string;
  post_history_instructions: string;
  alternate_greetings: string[];
  tags: string[];
  creator: string;
  character_version: string;
  extensions: CharacterExtensions;
  character_book?: CardBook;
  [key: string]: unknown;
}

/** A character as exposed by the server: file name + normalized V2/V3 data. */
export interface Character {
  /** File name in `characters/`, e.g. `Seraphina.png`. This is ST's character key. */
  avatar: string;
  name: string;
  data: CharacterData;
  spec?: string;
  spec_version?: string;
  create_date?: string;
  /** Last chat file name (without extension) as recorded by ST. */
  chat?: string;
}

export interface CharacterSummary {
  avatar: string;
  name: string;
  tags: string[];
  creator_notes: string;
  fav: boolean;
  dateLastChat: number;
  chatCount: number;
  creator?: string;
  version?: string;
  create_date?: string;
  date_added?: number;
  /** size of the card data (ST sorts "Most / Least tokens" by it) */
  data_size?: number;
  /** total size of the character's chats (ST chat_size) */
  chat_size?: number;
  /** the card's main world book (ST keeps data.extensions.world on shallow characters) */
  world?: string;
}

// ---------------------------------------------------------------------------
// Chat completion presets (`OpenAI Settings/*.json`)

export interface PresetPrompt {
  identifier: string;
  name?: string;
  role?: Role;
  content?: string;
  system_prompt?: boolean;
  marker?: boolean;
  /** 0 = relative (placed by prompt order), 1 = absolute (in-chat @depth) */
  injection_position?: number;
  injection_depth?: number;
  injection_order?: number;
  injection_trigger?: string[];
  forbid_overrides?: boolean;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface PromptOrderEntry {
  identifier: string;
  enabled: boolean;
  /** extensions store their own data on order rows and entries (ST saves presets as they came) */
  [key: string]: unknown;
}

export interface PromptOrderRow {
  character_id: number;
  order: PromptOrderEntry[];
  /** extensions store their own data on order rows, e.g. LittleWhiteBox's `xiaobai_ext` */
  [key: string]: unknown;
}

export interface Preset {
  prompts: PresetPrompt[];
  prompt_order: PromptOrderRow[];
  temperature?: number;
  top_p?: number;
  top_k?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  openai_max_context?: number;
  openai_max_tokens?: number;
  wi_format?: string;
  scenario_format?: string;
  personality_format?: string;
  new_chat_prompt?: string;
  new_group_chat_prompt?: string;
  new_example_chat_prompt?: string;
  continue_nudge_prompt?: string;
  impersonation_prompt?: string;
  assistant_prefill?: string;
  /** ST: the prefill of impersonation */
  assistant_impersonation?: string;
  /** ST: false = system messages go as user messages (Claude, Google) */
  use_sysprompt?: boolean;
  continue_prefill?: boolean;
  squash_system_messages?: boolean;
  names_behavior?: number;
  send_if_empty?: string;
  reasoning_effort?: string;
  /** myTavern: 'long' asks for a longer prompt cache where the connection offers one */
  cache_retention?: string;
  stream_openai?: boolean;
  extensions?: { regex_scripts?: RegexScript[]; tavern_helper?: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Chats (`chats/<character>/<name>.jsonl`)

export interface ChatMessageExtra {
  tool_invocations?: ToolInvocation[];
  mytavern?: MessageContext;
  type?: string;
  api?: string;
  model?: string;
  reasoning?: string;
  reasoning_duration?: number | null;
  token_count?: number;
  bias?: string | null;
  isSmallSys?: boolean;
  /** myTavern: agent trace for this message (tool calls, prompt digest). Ignored by ST. */
  agent?: AgentTrace;
  /** ST 1.19 attachments: pictures, videos and audio, shown as a list or a gallery */
  media?: Array<{ url: string; type?: string; title?: string; source?: string }>;
  media_display?: string;
  media_index?: number;
  files?: Array<{ url: string; name?: string; size?: number; text?: string }>;
  [key: string]: unknown;
}

export interface ChatMessage {
  name: string;
  is_user: boolean;
  is_system?: boolean;
  send_date?: string;
  mes: string;
  extra?: ChatMessageExtra;
  swipes?: string[];
  swipe_id?: number;
  swipe_info?: Array<{ send_date?: string; gen_started?: string; gen_finished?: string; extra?: ChatMessageExtra; [key: string]: unknown }>;
  /** Tavern Helper message variables, indexed by swipe id. */
  variables?: Array<Record<string, any>> | Record<string, Record<string, any>>;
  force_avatar?: string;
  gen_started?: string;
  gen_finished?: string;
  [key: string]: unknown;
}

export interface ChatMetadata {
  integrity?: string;
  variables?: Record<string, any>;
  note_prompt?: string;
  note_interval?: number;
  note_position?: number;
  note_depth?: number;
  note_role?: number;
  timedWorldInfo?: { sticky: Record<string, TimedEffect>; cooldown: Record<string, TimedEffect> };
  world_info?: string;
  [key: string]: unknown;
}

export interface TimedEffect {
  hash: number;
  start: number;
  end: number;
  protected: boolean;
}

export interface ChatHeader {
  user_name: string;
  character_name: string;
  create_date?: string;
  chat_metadata: ChatMetadata;
  [key: string]: unknown;
}

export interface ChatFile {
  header: ChatHeader;
  messages: ChatMessage[];
}

export interface ChatSummary {
  file: string;
  messageCount: number;
  lastMessage: string;
  lastDate: number;
  size: number;
  /** the chat's working directory (chat_metadata.mytavern_cwd), when it has one */
  cwd?: string;
}

// ---------------------------------------------------------------------------
// Agent trace stored per message

export interface AgentToolCall {
  id: string;
  name: string;
  args: unknown;
  result?: string;
  /** pictures the tool returned with its result (links to files the server keeps, or data URLs) */
  images?: string[];
  error?: string;
  stealth?: boolean;
  status?: 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  /** what the call changed in world books, presets, cards and the chat's variables, kept to undo it */
  changes?: ResourceChange[];
  /** what the user was asked to allow while it ran, with the answers (web/st/permissions.ts) */
  access?: AccessRecord[];
  /** what the app tells the model along with the call's result: parts of a write the user did not apply */
  notes?: string[];
  /** while it runs a subagent: how many calls the subagent made, and the one running (its label) */
  progress?: { calls: number; current?: string };
  /** while it runs: what the tool says it is doing (ToolHost.status); not kept once it ends */
  activity?: string;
}

/**
 * What the AI's tool calls are asked about (core/agent/permissions.ts): world books, presets and
 * character cards by name (a card without one: creating new cards), slash commands by name, the
 * messages of the chat (name ''), commands on this computer (shell, name ''), the web: a site's pages
 * by its host name, searching by name ''; and files on this computer by folder (an absolute slash path:
 * what is allowed for a folder is allowed for everything under it).
 */
export type PermissionKind = 'world' | 'preset' | 'character' | 'command' | 'messages' | 'shell' | 'web' | 'plugin' | 'files';
/** read / write (changing, creating, renaming, deleting; reading included) books, presets and cards; write / delete messages; run commands */
export type PermissionAccess = 'read' | 'write' | 'delete' | 'run';
export interface PermissionTarget {
  kind: PermissionKind;
  name: string;
}

/** An access a tool call asked for while it ran, and whether the user allowed it. */
export interface AccessRecord {
  resource: PermissionTarget;
  access: PermissionAccess;
  allowed: boolean;
}

/** A world book, preset or character card (by avatar file), or the chat's own variables. */
export interface ResourceRef {
  kind: 'world' | 'preset' | 'character' | 'chatvars';
  name: string;
}

/** One changed value: where it is, what it was (`had` false: it did not exist) and a hash of what it became. */
export interface ValueChange {
  path: Array<string | number>;
  had: boolean;
  before?: unknown;
  after: string;
}

/** A change a tool call made, as needed to undo it. */
export interface ResourceChange {
  id: string;
  /** when it was made; changes are undone newest first */
  at: number;
  resource: ResourceRef;
  /** image: a card's picture was replaced (not kept, so it cannot be undone) */
  type: 'edit' | 'create' | 'delete' | 'rename' | 'image';
  /** edit: the values it changed */
  values?: ValueChange[];
  /** create: hash of the resource as created */
  after?: string;
  /** delete: the resource as it was */
  content?: unknown;
  /** rename: the new name (`resource.name` is the old one) */
  to?: string;
}

export interface AgentStep {
  signature?: string;
  /** text the model produced in this step (before any tool calls) */
  text?: string;
  reasoning?: string;
  /** thinking tokens the provider reported for this step (the text may be only a summary of them) */
  reasoningTokens?: number;
  /** pictures the model made in this step (Gemini image output), as data URLs */
  images?: string[];
  toolCalls?: AgentToolCall[];
}

export interface ToolInvocation {
  id: string;
  name: string;
  displayName?: string;
  parameters: string;
  result: string;
  /** myTavern: pictures that came with the result (SillyTavern sees the text) */
  images?: string[];
  reasoning?: string;
  signature?: string;
  /** thinking tokens of the step that made the call: what a signed thinking replay costs */
  reasoningTokens?: number;
  error?: boolean;
}

/** Additive metadata; ST fields remain the editable source of truth. */
export interface MessageContext {
  schemaVersion: 1;
  id: string;
  responseId?: string;
  operationId?: string;
  intermediate?: boolean;
  lore?: InjectedLore[];
  loreScanned?: boolean;
  activeLore?: string[];
  /** Legacy snapshots retained for file compatibility. New snapshots use historyEntries. */
  anchored?: Record<string, { sig: string; messages: import('../llm/types').LLMMessage[] }>;
  /** In-chat snapshots created in this input's turn. Persistent snapshots also replay in later turns. */
  historyEntries?: HistoryEntry[];
  audit?: AgentToolCall[];
  /** what scripts changed and recorded on this message (Tavern Helper `recordChanges`), undone with it like its tool calls' */
  changes?: ResourceChange[];
}

export interface HistoryEntry {
  /** Stable source key, e.g. preset:<identifier> or lore:<book>#<uid>. */
  key: string;
  label: string;
  kind: 'instruction' | 'lore';
  lifecycle: import('../prompt/lifecycle').Lifecycle;
  order: number;
  /** The insertion boundary when this turn began; depth is not reapplied on later requests. */
  target: { id?: string; index: number; side: 'before' | 'after' };
  messages: import('../llm/types').LLMMessage[];
}

/** A lore entry persisted into history: rendered verbatim before the message that carries it. */
export interface InjectedLore {
  /** `<book>#<uid>` */
  id: string;
  title: string;
  content: string;
  /** message role it is sent with (the entry's @depth role); defaults to system */
  role?: Role;
  /** scan = keyword/constant activation, tool = read by the model via lore_read */
  via?: 'scan' | 'tool';
  /** Scanned attachments expire by turn or persist; tools and legacy snapshots retain their original behavior. */
  lifecycle?: import('../prompt/lifecycle').Lifecycle;
  /** Identifies this turn's occurrence when the same entry persists across multiple inputs. */
  sourceId?: string;
}

export interface AgentTrace {
  layout?: string;
  steps?: AgentStep[];
  usage?: { input?: number; output?: number; cached?: number };
  /** ids of every lore entry active for this reply (inspector only) */
  lore?: string[];
  /** lore persisted into history by this reply (tail layout) */
  injected?: InjectedLore[];
}

/**
 * Tail layout, @depth lore: `once` is sent after the last message on the turns it is
 * active and never stored; `persist` is written into history the first time and kept.
 */
export type LorePlacement = 'once' | 'persist';

// ---------------------------------------------------------------------------
// Persona

export interface Persona {
  avatar: string;
  name: string;
  description: string;
  position?: number;
  depth?: number;
  role?: number;
  lorebook?: string;
  title?: string;
  /** ST persona connections: characters (avatar file) or groups this persona is locked to */
  connections?: Array<{ type: 'character' | 'group'; id: string }>;
}
/** Native SillyTavern groups/<id>.json. Unknown extension fields are preserved. */
export interface ChatGroup {
  id: string;
  name: string;
  members: string[];
  disabled_members: string[];
  chat_id: string;
  chats: string[];
  avatar_url?: string;
  activation_strategy: number;
  generation_mode: number;
  allow_self_responses?: boolean;
  generation_mode_join_prefix?: string;
  generation_mode_join_suffix?: string;
  auto_mode_delay?: number;
  fav?: boolean;
  [key: string]: any;
}

/** ST's usage stats; message counts exclude swipes, which are counted separately. */
export interface UsageStats {
  total_gen_time: number;
  user_msg_count: number;
  non_user_msg_count: number;
  user_word_count: number;
  non_user_word_count: number;
  total_swipe_count: number;
  /** ms; 0 when there are no chats */
  date_first_chat: number;
  date_last_chat: number;
}
