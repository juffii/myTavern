/**
 * Assembly: gather every prompt source into a PromptPlan.
 *
 * Evaluation order follows SillyTavern so macro side effects ({{setvar}}) line up:
 *   card fields → world info scan (entry contents) → preset prompts in prompt order →
 *   chat history (newest first).
 */
import type { Character, ChatMessage, ChatMetadata, HistoryEntry, Persona, Preset, PresetPrompt, RegexScript, Role } from '../st/types';
import { RegexPlacement } from '../st/types';
import { substituteMacros, escapeRegexMacro, type MacroEnv, type MacroChatInfo } from '../macros/engine';
import { applyRegexScripts, type RegexMacroHooks } from '../regex';
import { checkWorldInfo, type LoreBookRef, type WIScanSettings, type WIScanResult, type WIScanTrace } from '../worldinfo/scan';
import { entryImage } from '../worldinfo/file-types';
import { countTokens, getTokenizerModel } from '../tokens';
import type { VariableStore } from '../vars';
import { swipeIndex } from '../st/chat';
import { chatDepths, toolHistory } from '../st/history';
import type { GenerationType, PlanExample, PlanInjection, PlanMessage, PlanSection, PromptPlan, SectionKind } from './plan';
import { lifecycleOf, messageDepth, migratePromptLifecycle, roleFromNumber } from './lifecycle';
import { SUMMARY_MESSAGE_ID } from '../context/compress';

export interface ScriptInjection {
  id: string;
  position: 'in_chat' | 'none';
  depth: number;
  role: Role;
  content: string;
  should_scan?: boolean;
}

/** ST power_user.reasoning: the reasoning template and Add to Prompts */
export interface PromptReasoningSettings {
  addToPrompts: boolean;
  maxAdditions: number;
  prefix: string;
  suffix: string;
  separator: string;
}

export interface AssembleInput {
  groupNames?: string[];
  promptReasoning?: PromptReasoningSettings;
  /**
   * Stored reasoning sent back natively with the history's replies. all: every reply's (APIs that sign their
   * thinking), signedOnly: only signed thinking (Claude, OpenRouter's reasoning_details); signatures: the replies'
   * signatures (ST isReasoningSignatureSupported: Google, Gemini through OpenRouter).
   */
  replayReasoning?: { all?: boolean; signedOnly?: boolean; signatures?: boolean };
  reuseConditional?: string[];
  type: GenerationType;
  character: Character;
  userName: string;
  persona: Persona | null;
  /** chat as it should be seen by the model (regenerate/swipe target already removed) */
  chat: ChatMessage[];
  /**
   * `chat` with each message the generation interceptors copied replaced by the stored one: ST's chat
   * macros (`{{lastUserMessage}}`, `{{lastMessage}}`…) read the stored messages, not the interceptors'
   * edits to their copies (messages an interceptor left out stay out).
   */
  macroChat?: ChatMessage[];
  metadata: ChatMetadata;
  chatId: string;
  preset: Preset;
  books: LoreBookRef[];
  /** regex scripts in priority order (global → preset → character), already filtered to allowed ones */
  regex: RegexScript[];
  vars: VariableStore;
  wiSettings: WIScanSettings;
  /** text of a file attached to a message, by its url (when the file entry carries none) */
  fileText?: (url: string) => string | undefined;
  injections?: ScriptInjection[];
  forcedLore?: Array<{ world: string; uid: number; content?: string }>;
  model?: string;
  tokenizerModel?: string;
  api?: string;
  quietPrompt?: string;
  input?: string;
  maxContext?: number;
  maxTokens?: number;
  customMacros?: MacroEnv['custom'];
  isDryRun?: boolean;
  random?: () => number;
  preferCharacterPrompt?: boolean;
  /** hook to preprocess lore entries before the scan (EJS decorators etc.) */
  prepareBooks?: (books: LoreBookRef[]) => LoreBookRef[];
  /** filled with why each world info entry was or was not activated */
  loreTrace?: WIScanTrace;
  /** right after the scan: ST WORLDINFO_SCAN_DONE, synchronous so listeners may edit the result */
  onLoreScan?: (lore: WIScanResult) => void;
  /**
   * ST prepareOpenAIMessages's arguments (extensions that build a prompt themselves, such as Tavern Helper's
   * generate): the card fields, persona, world info and examples are taken as given, `chat` is already
   * regexed for the prompt, and the author's note, character note, persona and world info at a depth come
   * from the extension prompts, as in ST.
   */
  prepared?: PreparedPrompt;
}

/** What ST's prepareOpenAIMessages takes besides the chat (already substituted, as ST's Generate passes them). */
export interface PreparedPrompt {
  charDescription: string;
  charPersonality: string;
  scenario: string;
  personaDescription: string;
  worldInfoBefore: string;
  worldInfoAfter: string;
  /** example blocks, each its messages (ST setOpenAIMessageExamples) */
  messageExamples: PlanExample['messages'][];
  /** the card's main prompt and post-history instructions, which replace the preset's unless it forbids overrides */
  systemPromptOverride?: string;
  jailbreakPromptOverride?: string;
}

/** A scan that found nothing: world info is given (`prepared`). */
const noLore = (before: string, after: string): WIScanResult => ({
  conditional: [], inChat: [], worldInfoBefore: before, worldInfoAfter: after, before: [], after: [], examples: [],
  depthEntries: [], anTop: [], anBottom: [], outlets: {}, activated: [], budget: 0, overflowed: false,
});

export interface AssembleResult {
  plan: PromptPlan;
  env: MacroEnv;
  substitute: (text: string) => string;
}

export const PRESET_DEFAULTS = {
  new_chat_prompt: '[Start a new Chat]',
  new_example_chat_prompt: '[Example Chat]',
  continue_nudge_prompt: '[Continue your last message without repeating its original content.]',
  impersonation_prompt:
    "[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don't write as {{char}} or system. Don't describe actions of {{char}}.]",
  wi_format: '{0}',
  scenario_format: '{{scenario}}',
  personality_format: '{{personality}}',
};

const MARKERS = new Set(['worldInfoBefore', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription', 'dialogueExamples', 'chatHistory']);

const markerKind: Record<string, SectionKind> = {
  worldInfoBefore: 'lore',
  worldInfoAfter: 'lore',
  charDescription: 'character',
  charPersonality: 'character',
  scenario: 'character',
  personaDescription: 'persona',
  dialogueExamples: 'examples',
  chatHistory: 'history',
};

const DYNAMIC_MACRO = /\{\{\s*(?:random|roll|pick|time|date|weekday|isotime|isodate|datetimeformat|idle_?duration|lastMessage|lastUserMessage|lastCharMessage|lastMessageId|getvar|getglobalvar|[.$]|get_\w+_variable|format_\w+_variable)|<%/i;

const roleFromString = (s: unknown): Role => (s === 'user' || s === 'assistant' ? s : 'system');

/** The prompt order ST uses: the global order (character_id 100001) unless a per-character order exists. */
export function getPromptOrder(preset: Preset): Array<{ identifier: string; enabled: boolean }> {
  const orders = Array.isArray(preset.prompt_order) ? preset.prompt_order : [];
  const global = orders.find(o => Number(o.character_id) === 100001) ?? orders.find(o => Number(o.character_id) === 100000) ?? orders[0];
  return global?.order ?? [];
}

export function stringFormat(format: string, ...args: string[]): string {
  return format.replace(/{(\d+)}/g, (m, n) => (args[Number(n)] !== undefined ? args[Number(n)] : m));
}

/** ST `parseMesExamples` for chat completion: split on <START>, keep the block heading. */
export function parseMesExamples(examples: string): string[] {
  if (!examples || examples === '<START>') return [];
  let s = examples;
  if (!s.startsWith('<START>')) s = '<START>\n' + s.trim();
  return s
    .split(/<START>/gi)
    .slice(1)
    .map(block => `<START>\n${block.trim()}\n`);
}

/** ST `parseExampleIntoIndividual` */
export function parseExampleIntoIndividual(block: string, userName: string, charName: string): PlanExample['messages'] {
  const result: PlanExample['messages'] = [];
  const lines = block.split('\n');
  let cur: string[] = [];
  let inUser = false;
  let inBot = false;
  const add = (name: string, systemName: 'example_user' | 'example_assistant') => {
    const content = cur.join('\n').replace(name + ':', '').trim();
    result.push({ role: 'system', content, name: systemName });
    cur = [];
  };
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith(userName + ':')) {
      inUser = true;
      if (inBot) add(charName, 'example_assistant');
      inBot = false;
    } else if (line.startsWith(charName + ':')) {
      inBot = true;
      if (inUser) add(userName, 'example_user');
      inUser = false;
    }
    cur.push(line);
  }
  if (inUser) add(userName, 'example_user');
  else if (inBot) add(charName, 'example_assistant');
  return result;
}

export function assemble(input: AssembleInput): AssembleResult {
  const { character, preset, chat, metadata, vars, regex } = input;
  const card = character.data;
  const charName = character.name;
  const userName = input.userName;
  const isContinue = input.type === 'continue';

  const maxContext = Number(input.maxContext ?? preset.openai_max_context ?? 32000);
  const maxTokens = Number(input.maxTokens ?? preset.openai_max_tokens ?? 1024);
  const maxPrompt = Math.max(1024, maxContext - maxTokens);

  // ---- macro environment -------------------------------------------------
  const chatInfo = (): MacroChatInfo => {
    const source = input.macroChat ?? chat;
    const lastIdx = source.length - 1;
    const last = source[lastIdx];
    const lastUser = [...source].reverse().find(m => m.is_user);
    const lastChar = [...source].reverse().find(m => !m.is_user && !m.is_system);
    return {
      lastMessage: last?.mes ?? '',
      lastMessageId: lastIdx,
      lastUserMessage: lastUser?.mes ?? '',
      lastCharMessage: lastChar?.mes ?? '',
      lastSwipeId: last?.swipes?.length ?? 0,
      currentSwipeId: last ? swipeIndex(last) + 1 : 0,
      firstIncludedMessageId: 0,
      lastUserMessageDate: lastUser?.send_date,
    };
  };

  const personaText = input.persona?.description ?? '';
  const env: MacroEnv = {
    group: input.groupNames?.join(', '),
    pickRerollSeed: Number(input.metadata.pick_reroll_seed ?? 0),
    user: userName,
    char: charName,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    persona: personaText,
    mesExamplesRaw: card.mes_example,
    charPrompt: card.system_prompt,
    charInstruction: card.post_history_instructions,
    charDepthPrompt: (card.extensions?.depth_prompt as any)?.prompt ?? '',
    creatorNotes: card.creator_notes,
    firstMessage: card.first_mes,
    charVersion: card.character_version,
    model: input.model,
    input: input.input ?? '',
    maxPrompt,
    maxContext,
    maxResponse: maxTokens,
    lastGenerationType: input.type,
    chatId: input.chatId,
    chat: chatInfo,
    vars: vars.macroVariables(),
    custom: input.customMacros,
    random: input.random,
  };
  const sub = (text: string) => substituteMacros(text ?? '', env);
  const subEscaped = (text: string) => substituteMacros(text ?? '', { ...env, sanitize: escapeRegexMacro });
  const hooks: RegexMacroHooks = { substitute: sub, substituteEscaped: subEscaped };

  // ---- card fields ------------------------------------------------------
  const prepared = input.prepared;
  const description = prepared ? prepared.charDescription : sub(card.description?.trim() ?? '');
  const personality = prepared ? prepared.charPersonality : sub(card.personality?.trim() ?? '');
  const scenario = prepared ? prepared.scenario : sub(card.scenario?.trim() ?? '');
  const persona = prepared ? prepared.personaDescription : sub(personaText.trim());
  const creatorNotes = card.creator_notes ?? '';
  const depthPrompt = card.extensions?.depth_prompt as { prompt?: string; depth?: number; role?: string } | undefined;
  const depthPromptText = depthPrompt?.prompt ? sub(depthPrompt.prompt.trim()) : '';
  // mesExamples macro gets the substituted text
  env.mesExamples = card.mes_example;

  // ---- chat history (regexed for prompt) ---------------------------------
  // hidden messages (is_system === true) never reach the model; narrator messages are sent as system
  // Depth counts units back from the end of the completed history. The response being generated
  // (a continued reply, or the steps of a tool operation) is not counted: it sits at depth -1.
  const depths = chatDepths(chat, { completed: true, continuing: isContinue });
  // ST media_inlining (image_inlining before 1.19): a message's pictures, video and audio go with it; a gallery
  // sends the one shown. The server leaves out what the connection or model cannot take.
  const inlineImages = (preset.media_inlining ?? preset.image_inlining ?? true) !== false;
  const imageDetail = String(preset.inline_image_quality ?? 'auto');
  const imagesOf = (m: ChatMessage) => {
    const media = Array.isArray(m.extra?.media) ? m.extra.media : [];
    if (!inlineImages || !media.length) return undefined;
    const index = Number(m.extra?.media_index ?? 0);
    const shown = m.extra?.media_display === 'gallery' ? [media[index >= 0 && index < media.length ? index : 0]] : media;
    const images = shown.filter(x => x?.url && ['image', 'video', 'audio'].includes(x.type ?? 'image'))
      .map(x => ({ url: x.url, detail: imageDetail, type: (x.type ?? 'image') as 'image' | 'video' | 'audio' }));
    return images.length ? images : undefined;
  };
  const unitOf = new Map(depths.units.flatMap((unit, u) => unit.map(i => [i, u] as const)));
  const core = depths.units.flat().map(i => ({ m: chat[i], i }));
  // Stored reasoning goes back natively for the current turn (tool steps after the latest user message), and
  // with `all` for earlier replies too, those the same model wrote: another model's thinking is not this one's.
  // Signatures only to the model and API that made them.
  const replay = input.replayReasoning ?? {};
  const lastUser = chat.findLastIndex(m => m.is_user && !m.is_system);
  const otherModel = (m: ChatMessage) => !!((input.model && m.extra?.model && m.extra.model !== input.model) || (input.api && m.extra?.api && m.extra.api !== input.api));
  const storedReasoning = (m: ChatMessage) => (typeof m.extra?.reasoning === 'string' && m.extra.reasoning ? m.extra.reasoning : undefined);
  const signatureOf = (m: ChatMessage) => (!otherModel(m) && typeof m.extra?.reasoning_signature === 'string' && m.extra.reasoning_signature ? m.extra.reasoning_signature : undefined);
  const sentNatively = (m: ChatMessage) => !!replay.all && !otherModel(m) && !!storedReasoning(m) && (!replay.signedOnly || !!signatureOf(m));
  // ST PromptReasoning: from the newest message back, the stored reasoning goes before the text in the
  // reasoning template, for at most max_additions messages; a continued message always takes its own.
  // A continued reply with no text yet would continue the reasoning itself, which is not supported.
  const reasoningPrefix = new Map<number, string>();
  const pr = input.promptReasoning;
  if (pr) {
    let added = 0;
    for (let k = core.length - 1; k >= 0; k--) {
      const { m, i } = core[k];
      const isPrefix = isContinue && k === core.length - 1;
      if (!isPrefix && (!pr.addToPrompts || added >= pr.maxAdditions)) break;
      // in group chats, only the reasoning of the character generating now
      if (input.groupNames?.length && m.name !== charName) continue;
      // already sent as the reply's own thinking (All Messages)
      if ((isPrefix && !m.mes) || sentNatively(m)) continue;
      const stored = String(m.extra?.reasoning ?? '');
      const reasoning = stored && applyRegexScripts(stored, regex, RegexPlacement.REASONING, { isPrompt: true, depth: depths.depthOf(i) }, hooks);
      // ST's legacy placeholder for an empty reasoning block
      if (!reasoning || reasoning === '\u200B') continue;
      added++;
      reasoningPrefix.set(i, `${sub(pr.prefix)}${reasoning}${sub(pr.suffix)}${sub(pr.separator)}`);
    }
  }
  const history: PlanMessage[] = core.map(({ m, i }) => {
    const placement = m.is_user ? RegexPlacement.USER_INPUT : RegexPlacement.AI_OUTPUT;
    const unit = unitOf.get(i)!;
    const regexDepth = depths.depthOf(i);
    // a prepared chat was regexed by whoever prepared it
    const regexed = prepared ? m.mes ?? '' : applyRegexScripts(m.mes ?? '', regex, placement, { isPrompt: true, depth: regexDepth }, hooks);
    // ST appendFileContent: the texts of attached files go before the message
    const fileTexts = (Array.isArray(m.extra?.files) ? m.extra.files : []).map(f => (typeof f?.text === 'string' ? f.text : f?.url ? input.fileText?.(f.url) : undefined)).filter(Boolean);
    const content = ((reasoningPrefix.get(i) ?? '') + (fileTexts.length ? `${fileTexts.join('\n\n')}\n\n${regexed}` : regexed)).replace(/\r/g, '');
    const role: Role = m.is_user ? 'user' : m.extra?.type === 'narrator' ? 'system' : 'assistant';
    const toolMessages = toolHistory(m);
    // another model's: no signatures, and before the current turn, no thinking
    if (otherModel(m)) for (const block of toolMessages) { delete block.reasoningSignature; if (i <= lastUser) delete block.reasoning; }
    const signature = replay.all || replay.signatures ? signatureOf(m) : undefined;
    return {
      toolMessages,
      attachedLore: m.extra?.mytavern?.lore,
      sourceId: m.extra?.mytavern?.id,
      role,
      content: m.extra?.tool_invocations?.length ? '' : content,
      name: m.name,
      index: i,
      depth: regexDepth,
      unit,
      isUser: !!m.is_user,
      reasoning: i > lastUser || (replay.all && !otherModel(m)) ? storedReasoning(m) : undefined,
      ...(signature ? { reasoningSignature: signature } : {}),
      toolSteps: m.extra?.agent?.steps,
      injectedLore: m.extra?.agent?.injected,
      images: imagesOf(m),
      ...(m.extra?.mytavern?.id === SUMMARY_MESSAGE_ID ? { frozen: true } : {}),
    };
  });

  const historyUnits = depths.units.map((_, u) => history.filter(h => h.unit === u));
  // In-chat entries are evaluated once per input, then replayed at their original message boundary.
  const latestInput = history.findLast(h => h.isUser);
  const historyEntries: PromptPlan['historyEntries'] = history.flatMap(h =>
    (chat[h.index].extra?.mytavern?.historyEntries ?? [])
      .filter(e => e.lifecycle === 'persistent' || h.index === latestInput?.index)
      .map(entry => ({ owner: h.index, entry, fresh: false })));
  // what this input already has, and the world entries the history still holds (persistent ones of earlier turns):
  // neither is added again
  const currentEntries = new Set(historyEntries.filter(e => e.owner === latestInput?.index || e.entry.key.startsWith('lore:')).map(e => e.entry.key));
  const addHistoryEntry = (key: string, label: string, role: Role, content: string, depth: number, order: number, kind: HistoryEntry['kind'], config: { [key: string]: unknown; mytavern?: unknown }) => {
    if (currentEntries.has(key)) return;
    const done = historyUnits.filter(u => u[0].depth >= 0);
    const target = depth === 0 ? done.at(-1)?.at(-1) : done[Math.max(0, done.length - depth)]?.[0];
    if (!latestInput || !target) {
      injections.push({ key, label, role, content, depth, order, kind, extension: false });
      return;
    }
    historyEntries.push({ owner: latestInput.index, fresh: true, entry: {
      key, label, kind, lifecycle: lifecycleOf(config), order,
      target: { id: target.sourceId, index: target.index, side: depth === 0 ? 'after' : 'before' },
      messages: content ? [{ role, content, sourceId: `history-entry:${latestInput.sourceId ?? latestInput.index}:${key}:0` }] : [],
    } });
    currentEntries.add(key);
  };

  // ---- world info -------------------------------------------------------
  metadata.timedWorldInfo ??= { sticky: {}, cooldown: {} };
  // One scan buffer item per depth unit; a pending response is scanned with the newest unit.
  const chatForWI = historyUnits.map(u => u.map(h => (input.wiSettings.includeNames ? `${h.name}: ${h.content}` : h.content)).filter(Boolean).join('\n'));
  if (chatForWI.length > 1 && historyUnits.at(-1)![0].depth < 0) chatForWI.push([chatForWI.pop(), chatForWI.pop()].reverse().join('\n'));
  chatForWI.reverse();
  const injectionsForScan = (input.injections ?? []).filter(x => x.should_scan).map(x => x.content);
  const books = input.prepareBooks ? input.prepareBooks(input.books) : input.books;
  const lore: WIScanResult = prepared ? noLore(prepared.worldInfoBefore, prepared.worldInfoAfter) : checkWorldInfo({
    reuseConditional: input.reuseConditional,
    // entries the history still holds keep the text they were sent with
    frozenConditional: Object.fromEntries(history.flatMap(h => [...(h.attachedLore ?? []), ...(h.injectedLore ?? [])]
      .filter(l => h.index === latestInput?.index || l.via === 'tool' || l.lifecycle !== 'turn')).map(l => [l.id, l.content])),
    frozenInChat: Object.fromEntries(historyEntries.filter(e => e.entry.key.startsWith('lore:'))
      .map(e => [e.entry.key.slice(5), e.entry.messages.map(m => m.content).join('\n')])),
    books,
    chat: chatForWI,
    chatLength: depths.completed,
    globalScanData: {
      personaDescription: persona,
      characterDescription: description,
      characterPersonality: personality,
      characterDepthPrompt: depthPromptText,
      scenario,
      creatorNotes,
      trigger: ['normal', 'continue', 'impersonate', 'swipe', 'regenerate', 'quiet'].includes(input.type) ? input.type : 'normal',
    },
    settings: { ...input.wiSettings, maxContext: maxPrompt },
    timed: metadata.timedWorldInfo,
    isDryRun: input.isDryRun,
    injections: injectionsForScan,
    forced: input.forcedLore,
    characterFileName: character.avatar.replace(/\.[^.]+$/, ''),
    characterTags: card.tags,
    substitute: sub,
    countTokens: text => countTokens(text, input.tokenizerModel ?? getTokenizerModel(input.model, input.api)),
    formatContent: (content, depth) =>
      applyRegexScripts(content, regex, RegexPlacement.WORLD_INFO, { isPrompt: true, depth: depth ?? undefined }, hooks),
    random: input.random,
    trace: input.loreTrace,
  });
  input.onLoreScan?.(lore);
  env.outlets = Object.fromEntries(Object.entries(lore.outlets).map(([k, v]) => [k, v.join('\n')]));

  // ---- dialogue examples --------------------------------------------------
  const exampleBlocks = prepared ? [] : parseMesExamples(sub(card.mes_example ?? ''));
  for (const ex of lore.examples) {
    const cleaned = parseMesExamples(sub(ex.content));
    if (ex.position === 'before') exampleBlocks.unshift(...cleaned);
    else exampleBlocks.push(...cleaned);
  }
  if (!prepared) env.mesExamples = exampleBlocks.join('');
  const examples: PlanExample[] = prepared
    ? prepared.messageExamples.map(messages => ({ messages })).filter(e => e.messages.length)
    : exampleBlocks.map(b => ({ messages: parseExampleIntoIndividual(b, userName, charName) })).filter(e => e.messages.length);

  // ---- extension prompts: author's note, depth prompt, WI@depth, persona, scripts
  const injections: PlanInjection[] = [];
  const aroundMain: PromptPlan['aroundMain'] = [];
  // image entries' pictures (core/worldinfo/file-types.ts); most APIs take pictures only in user messages
  const loreImages: PromptPlan['loreImages'] = {};
  if (inlineImages) {
    for (const b of books) for (const e of b.entries) {
      const url = entryImage(e);
      if (url) loreImages[`${b.name}#${e.uid}`] = { url, detail: imageDetail };
    }
  }
  for (const e of lore.inChat) addHistoryEntry(`lore:${e.world}#${e.uid}`, e.comment || e.key[0] || `#${e.uid}`,
    loreImages[`${e.world}#${e.uid}`] ? 'user' : roleFromNumber(e.role), e.promptContent ?? e.content, messageDepth(e.depth, 4), e.order, 'lore', e);

  const notePrompt = String(metadata.note_prompt ?? '');
  const noteInterval = Number(metadata.note_interval ?? 1);
  const userMessages = chat.filter(m => m.is_user).length;
  // prepared: the author's note, notes and persona at a depth are extension prompts (input.injections)
  const anActive = !prepared && noteInterval > 0 && (noteInterval <= 1 || userMessages % noteInterval === 0);
  const personaPosition = input.persona?.position ?? 0;
  if (anActive) {
    const top = [...lore.anTop];
    const bottom = [...lore.anBottom];
    if (persona && personaPosition === 2) top.unshift(persona);
    if (persona && personaPosition === 3) bottom.push(persona);
    const an = `${top.join('\n')}\n${sub(notePrompt)}\n${bottom.join('\n')}`.replace(/(^\n)|(\n$)/g, '');
    if (an.trim()) {
      const position = Number(metadata.note_position ?? 1);
      const role = roleFromNumber(metadata.note_role ?? 0);
      if (position === 1) {
        injections.push({ key: '2_floating_prompt', label: "Author's Note", role, depth: Number(metadata.note_depth ?? 4), order: 100, content: an, kind: 'note', extension: true });
      } else if (position === 0 || position === 2) {
        aroundMain.push({ position: position === 2 ? 'before' : 'after', role, content: an, label: "Author's Note", key: '2_floating_prompt' });
      }
    }
  }
  const groupDepthPrompts = card.extensions?.__groupDepthPrompts;
  if (!prepared && Array.isArray(groupDepthPrompts)) for (const [index, note] of groupDepthPrompts.entries()) {
    if (note?.prompt) injections.push({ key: `DEPTH_PROMPT_${index}`, label: 'Character Note', role: roleFromString(note.role), depth: Number(note.depth ?? 4), order: 100, content: String(note.prompt), kind: 'note', extension: true });
  }
  if (!prepared && depthPromptText && !Array.isArray(groupDepthPrompts)) {
    injections.push({
      key: 'DEPTH_PROMPT',
      label: 'Character Note',
      role: roleFromString(depthPrompt?.role),
      depth: Number(depthPrompt?.depth ?? 4),
      order: 100,
      content: depthPromptText,
      kind: 'note',
      extension: true,
    });
  }
  if (!prepared && persona && personaPosition === 4) {
    injections.push({
      key: 'PERSONA_DESCRIPTION',
      label: 'Persona',
      role: roleFromNumber(input.persona?.role ?? 0),
      depth: Number(input.persona?.depth ?? 2),
      order: 100,
      content: persona,
      kind: 'persona',
      extension: true,
    });
  }
  for (const d of lore.depthEntries) {
    injections.push({
      key: `customDepthWI-${d.depth}-${d.role}`,
      label: `World Info @${d.depth}`,
      role: roleFromNumber(d.role),
      depth: d.depth,
      order: 100,
      content: d.entries.join('\n'),
      kind: 'lore',
      extension: true,
    });
  }
  for (const inj of input.injections ?? []) {
    if (inj.position !== 'in_chat' || !inj.content) continue;
    injections.push({ key: inj.id, label: `Injected: ${inj.id}`, role: inj.role, depth: inj.depth, order: 100, content: inj.content, kind: 'injection', extension: true });
  }

  // ---- preset prompts in prompt order ------------------------------------
  const prompts = new Map<string, PresetPrompt>((preset.prompts ?? []).map(p => [p.identifier, migratePromptLifecycle(p)]));
  const order = getPromptOrder(preset);
  const sections: PlanSection[] = [];
  const promptOf = (id: string) => prompts.get(id) ?? (MARKERS.has(id) ? ({ identifier: id, marker: true, system_prompt: true } as PresetPrompt) : undefined);
  const scenarioFormat = preset.scenario_format ?? PRESET_DEFAULTS.scenario_format;
  const personalityFormat = preset.personality_format ?? PRESET_DEFAULTS.personality_format;
  const wiFormat = preset.wi_format ?? PRESET_DEFAULTS.wi_format;
  const formatWI = (v: string) => (!v ? '' : !wiFormat.trim() ? v : stringFormat(wiFormat, v));
  const preferChar = input.preferCharacterPrompt ?? true;

  const markerContent = (id: string): string => {
    switch (id) {
      case 'worldInfoBefore':
        return formatWI(lore.worldInfoBefore);
      case 'worldInfoAfter':
        return formatWI(lore.worldInfoAfter);
      case 'charDescription':
        return description;
      case 'charPersonality':
        return personality && personalityFormat ? sub(personalityFormat.replace(/{{personality}}/gi, personality)) : personality;
      case 'scenario':
        return scenario && scenarioFormat ? sub(scenarioFormat.replace(/{{scenario}}/gi, scenario)) : scenario;
      case 'personaDescription':
        return personaPosition === 0 ? persona : '';
      default:
        return '';
    }
  };
  for (const entry of order) {
    const id = entry.identifier;
    const p = promptOf(id);
    if (!p) continue;
    if (id === 'chatHistory' || id === 'dialogueExamples') {
      if (!entry.enabled) continue;
      const isHistory = id === 'chatHistory';
      sections.push({
        identifier: id,
        name: isHistory ? 'Chat History' : 'Chat Examples',
        kind: isHistory ? 'history' : 'examples',
        role: 'system',
        content: '',
        marker: true,
        systemPrompt: true,
        dynamic: isHistory,
      });
      continue;
    }
    const triggers = Array.isArray(p.injection_trigger) ? p.injection_trigger : [];
    const triggerOk = !triggers.length || triggers.includes(input.type);
    const enabled = entry.enabled && triggerOk;
    if (!enabled && id !== 'main') continue;
    if (Number(p.injection_position) === 1 && currentEntries.has(`preset:${id}`)) continue;

    const isMarker = !!p.marker || MARKERS.has(id);
    let content: string;
    let label = p.name ?? id;
    if (!enabled) content = '';
    else if (isMarker) content = markerContent(id);
    else {
      content = sub(p.content ?? '');
      const systemOverride = prepared ? prepared.systemPromptOverride : card.system_prompt;
      const jailbreakOverride = prepared ? prepared.jailbreakPromptOverride : card.post_history_instructions;
      if (id === 'main' && preferChar && systemOverride?.trim() && p.forbid_overrides !== true) {
        content = substituteMacros(systemOverride, { ...env, original: content });
        label = `${label} (card override)`;
      }
      if (id === 'jailbreak' && preferChar && jailbreakOverride?.trim() && p.forbid_overrides !== true) {
        content = substituteMacros(jailbreakOverride, { ...env, original: content });
        label = `${label} (card override)`;
      }
    }
    const role: Role = roleFromString(p.role);

    if (Number(p.injection_position) === 1) {
      addHistoryEntry(`preset:${id}`, label, role, content, messageDepth(p.injection_depth, 4),
        Number(p.injection_order ?? 100), 'instruction', p);
      continue;
    }

    const kind: SectionKind = isMarker ? markerKind[id] ?? 'instruction' : 'instruction';
    sections.push({
      identifier: id,
      name: label,
      kind,
      role,
      content,
      marker: isMarker,
      systemPrompt: !!p.system_prompt,
      dynamic: kind === 'lore' || DYNAMIC_MACRO.test(p.content ?? ''),
      lore: id === 'worldInfoBefore' ? lore.before : id === 'worldInfoAfter' ? lore.after : undefined,
    });
  }

  // history macros are substituted newest → oldest, like ST's populateChatHistory
  for (let i = history.length - 1; i >= 0; i--) history[i].content = sub(history[i].content);

  // ---- control prompts ------------------------------------------------------
  const plan: PromptPlan = {
    tokenizerModel: input.tokenizerModel ?? getTokenizerModel(input.model, input.api),
    type: input.type,
    userName,
    charName,
    sections,
    historyEntries,
    loreImages,
    history,
    examples,
    injections,
    aroundMain,
    newChatPrompt: input.groupNames?.length ? sub(preset.new_group_chat_prompt ?? '[Start a new group chat. Group members: {{group}}]') : sub(preset.new_chat_prompt ?? PRESET_DEFAULTS.new_chat_prompt),
    newExampleChatPrompt: sub(preset.new_example_chat_prompt ?? PRESET_DEFAULTS.new_example_chat_prompt),
    groupNudge: input.groupNames?.length ? sub(String(preset.group_nudge_prompt ?? '[Write the next reply only as {{char}}.]')) : undefined,
    lore,
    budget: { maxContext, maxTokens },
    squashSystem: !!preset.squash_system_messages,
    namesBehavior: Number(preset.names_behavior ?? 0),
  };
  if (input.type === 'impersonate') plan.impersonatePrompt = sub(preset.impersonation_prompt ?? PRESET_DEFAULTS.impersonation_prompt);
  if (input.quietPrompt) plan.quietPrompt = sub(input.quietPrompt);
  if (isContinue && history.length) {
    const last = history[history.length - 1];
    // without the reasoning before it (ST removePrefix)
    const lastText = last.content.slice(reasoningPrefix.get(last.index)?.length ?? 0);
    plan.continueFrom = lastText;
    plan.continueNudge = substituteMacros(preset.continue_nudge_prompt ?? PRESET_DEFAULTS.continue_nudge_prompt, {
      ...env,
      custom: new Map([...(env.custom ?? new Map()), ['lastchatmessage', () => String(lastText).trim()]]),
    });
  }
  // ST: impersonation has its own prefill, and quiet generations get none
  const prefill = input.type === 'impersonate' ? preset.assistant_impersonation : input.type === 'quiet' ? undefined : preset.assistant_prefill;
  if (prefill) plan.assistantPrefill = sub(prefill);

  return { plan, env, substitute: sub };
}
