/**
 * Prompt plan: the structured, layout-independent result of assembling a generation.
 *
 * Assembly resolves *what* goes into the prompt (preset entries, card fields, activated
 * lore, chat history, in-chat injections, state). The layout (layout.ts) then turns it into
 * messages, following the preset's structure.
 */
import type { Role } from '../st/types';
import type { ScannedEntry, WIScanResult } from '../worldinfo/scan';

export type SectionKind =
  | 'instruction'
  | 'character'
  | 'persona'
  | 'lore'
  | 'examples'
  | 'history'
  | 'note'
  | 'injection'
  | 'state'
  | 'tools'
  | 'control';

/** One preset entry (or marker) in prompt-order, already macro-substituted. */
export interface PlanSection {
  /** preset identifier, e.g. `main`, `charDescription`, or a custom uuid */
  identifier: string;
  name: string;
  kind: SectionKind;
  role: Role;
  content: string;
  marker: boolean;
  /** true for ST's built-in system prompts (main/nsfw/jailbreak/markers) */
  systemPrompt: boolean;
  /** dynamic sections change between turns (triggered lore, random macros) */
  dynamic: boolean;
  /** lore entries that produced this section's content, for the inspector */
  lore?: ScannedEntry[];
}

export interface PlanMessage {
  toolMessages?: import('../llm/types').LLMMessage[];
  attachedLore?: import('../st/types').InjectedLore[];
  sourceId?: string;
  role: Role;
  content: string;
  name?: string;
  /** index into the chat array; -1 for synthetic messages */
  index: number;
  /**
   * Depth in units from the end of the completed history (0 = newest); -1 for the response
   * being generated (continued, or between tool steps), as ST gives a continued message.
   */
  depth: number;
  /** depth unit (see `depthUnits`); messages of one model response share it */
  unit: number;
  isUser: boolean;
  /** stored reasoning for providers that replay it */
  reasoning?: string;
  /** its signature, from the same model and API */
  reasoningSignature?: string;
  /** tool invocations recorded on this message (agent traces), oldest first */
  toolSteps?: import('../st/types').AgentStep[];
  /** lore persisted into history before this message (tail layout) */
  injectedLore?: import('../st/types').InjectedLore[];
  /** pictures, video and audio sent with the message (the preset's media_inlining) */
  images?: Array<{ url: string; detail?: string; type?: 'image' | 'video' | 'audio' }>;
  /** sent as it is, never evaluated as a template (the context summary: it may quote EJS source) */
  frozen?: boolean;
}

export interface PlanInjection {
  /** stable key; ST sorts extension prompts by key within a depth/role bucket */
  key: string;
  label: string;
  role: Role;
  depth: number;
  /** ST injection_order; prompt manager default is 100 */
  order: number;
  content: string;
  kind: SectionKind;
  /** extension prompts (AN, depth prompt, scripts) are merged into the order-100 bucket; in-chat world info keeps its own order */
  extension: boolean;
}

export interface PlanExample {
  messages: Array<{ role: 'system'; content: string; name: 'example_user' | 'example_assistant' }>;
}

export interface PromptPlan {
  tokenizerModel?: string;
  type: GenerationType;
  userName: string;
  charName: string;
  /** prompt-order sections; `chatHistory` / `dialogueExamples` appear as placeholder sections */
  sections: PlanSection[];
  /** Saved history snapshots plus entries first evaluated in the current turn. */
  historyEntries: Array<{ owner: number; entry: import('../st/types').HistoryEntry; fresh: boolean }>;
  /** pictures of image entries by `<book>#<uid>`, sent with the user message each is placed in (none when the preset does not inline media) */
  loreImages: Record<string, { url: string; detail: string }>;
  history: PlanMessage[];
  examples: PlanExample[];
  injections: PlanInjection[];
  /** author's note set to "before / after main prompt" */
  aroundMain: Array<{ position: 'before' | 'after'; role: Role; content: string; label: string; key?: string }>;
  newChatPrompt: string;
  newExampleChatPrompt: string;
  continueNudge?: string;
  impersonatePrompt?: string;
  quietPrompt?: string;
  groupNudge?: string;
  /** text to continue from (continue generation) */
  continueFrom?: string;
  assistantPrefill?: string;
  lore: WIScanResult;
  budget: { maxContext: number; maxTokens: number };
  squashSystem: boolean;
  namesBehavior: number;
}

export type GenerationType = 'normal' | 'continue' | 'regenerate' | 'swipe' | 'impersonate' | 'quiet';

/** Final, provider-neutral prompt plus a map back to the sources for the inspector. */
export interface RenderedBlock {
  label: string;
  kind: SectionKind;
  role: import('../llm/types').LLMRole;
  tokens: number;
  /** index of the message (in `messages`) the block ended up in */
  message: number;
  source?: string;
}
