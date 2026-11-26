/**
 * Port of SillyTavern's world info activation (`checkWorldInfo` in world-info.js).
 *
 * Behaviour that cards rely on is kept: keyword/regex keys, secondary-key logic,
 * constant entries, recursion (incl. delayUntilRecursion levels), probability,
 * inclusion groups (prio / weighted / group scoring), sticky / cooldown / delay,
 * token budget, min activations, decorators (@@activate / @@dont_activate),
 * position buckets (before/after/AN/EM/@depth/outlet).
 */
import { parseRegexFromString } from '../regex';
import type { ChatMetadata, TimedEffect, WorldEntry } from '../st/types';
import { WILogic, WIPosition } from '../st/types';
import { DEFAULT_WEIGHT, DEFAULT_DEPTH } from '../st/card';
import { entryImage, imageCaption } from './file-types';

export type LoreSource = 'chat' | 'persona' | 'character' | 'global';

export interface LoreBookRef {
  name: string;
  source: LoreSource;
  entries: WorldEntry[];
}

export interface ScannedEntry extends WorldEntry {
  world: string;
  source: LoreSource;
  hash: number;
  decorators: string[];
  /** final text as it appears in the prompt (after macros and WORLD_INFO regex) */
  promptContent?: string;
  /** entry text before macro substitution (used to detect per-turn dynamic content) */
  rawContent?: string;
}

export interface WIScanSettings {
  depth: number;
  budgetPercent: number;
  budgetCap: number;
  maxContext: number;
  recursive: boolean;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  useGroupScoring: boolean;
  maxRecursionSteps: number;
  minActivations: number;
  minActivationsDepthMax: number;
  includeNames: boolean;
  /** 0 evenly, 1 character first, 2 global first */
  characterStrategy: number;
}

export const DEFAULT_WI_SETTINGS: WIScanSettings = {
  depth: 2,
  budgetPercent: 25,
  budgetCap: 0,
  maxContext: 32000,
  recursive: false,
  caseSensitive: false,
  matchWholeWords: false,
  useGroupScoring: false,
  maxRecursionSteps: 0,
  minActivations: 0,
  minActivationsDepthMax: 0,
  includeNames: true,
  characterStrategy: 1,
};

export interface WIGlobalScanData {
  personaDescription: string;
  characterDescription: string;
  characterPersonality: string;
  characterDepthPrompt: string;
  scenario: string;
  creatorNotes: string;
  trigger: string;
}

export interface WIScanInput {
  /** Reuse the keyword activation for this user; blue/outlet/explicit activations still run. */
  reuseConditional?: string[];
  frozenConditional?: Record<string, string>;
  /** This input's blue in-chat snapshots. Green snapshots use frozenConditional. */
  frozenInChat?: Record<string, string>;
  books: LoreBookRef[];
  /** chat messages to scan, newest first (ST passes the chat reversed) */
  chat: string[];
  /** completed depth units, the clock of timed effects (sticky/cooldown/delay); defaults to `chat.length` */
  chatLength?: number;
  globalScanData: WIGlobalScanData;
  settings: WIScanSettings;
  /** chat_metadata.timedWorldInfo; mutated unless isDryRun */
  timed?: ChatMetadata['timedWorldInfo'];
  isDryRun?: boolean;
  /** text from prompt injections that should be visible to the scan */
  injections?: string[];
  /** entries forced active from outside (scripts, EJS activewi, tools) */
  forced?: Array<{ world: string; uid: number; content?: string }>;
  characterFileName?: string;
  characterTags?: string[];
  substitute: (text: string) => string;
  countTokens: (text: string) => number;
  /** applied to entry content when building the prompt (regex placement WORLD_INFO) */
  formatContent?: (content: string, depth: number | null) => string;
  random?: () => number;
  /** called for each loop for observability */
  onLoop?: (info: { loop: number; activated: ScannedEntry[] }) => void;
  /** filled with why each entry was or was not activated (worldinfo/trace) */
  trace?: WIScanTrace;
}

// ---- activation trace -------------------------------------------------------------------------------

/** How an activated entry got in. */
export type WITraceVia = 'constant' | 'decorator' | 'forced' | 'sticky' | 'keyword' | 'reused' | 'extension';
/** Why an entry stayed out. */
export type WITraceReason =
  | 'disabled' | 'trigger' | 'character_filter' | 'delay' | 'cooldown' | 'delay_recursion' | 'exclude_recursion'
  | 'dont_activate' | 'no_keys' | 'vector' | 'no_match' | 'secondary' | 'group' | 'group_score' | 'probability'
  | 'budget' | 'not_reused' | 'removed';

/** Where a key matched: a message of the scanned chat (0 the newest), a card or persona field, an injection or recursion. */
export interface WITraceMatch {
  key: string;
  where: string;
  snippet: string;
}

export interface WITraceEntry {
  world: string;
  uid: number;
  comment: string;
  activated: boolean;
  via?: WITraceVia;
  reason?: WITraceReason;
  /** the reason's particulars: the losing group and its winner, the probability, the triggers, … */
  detail?: string;
  /** the scan loop that decided it (1 the first; higher ones are recursion or min activations) */
  loop: number;
  /** messages scanned for the entry */
  scanDepth?: number;
  matches?: WITraceMatch[];
}

export interface WIScanTrace {
  /** by `${world}#${uid}` */
  entries: Record<string, WITraceEntry>;
  loops: number;
  budget: number;
  overflowed: boolean;
  /** keyword activations were carried over from the turn's first scan */
  reused: boolean;
}

export const newScanTrace = (): WIScanTrace => ({ entries: {}, loops: 0, budget: 0, overflowed: false, reused: false });

const traceKey = (e: { world: string; uid: number }) => `${e.world}#${e.uid}`;

/**
 * ST WORLDINFO_SCAN_DONE lets listeners add or remove activated entries and have the prompt follow.
 * myTavern rebuilds the position buckets from the edited list; entries without a position go before
 * the prompt and are treated as constant, as an extension's synthetic entry expects.
 */
export function applyActivatedEdits(lore: WIScanResult, entries: ScannedEntry[]): void {
  if (!Array.isArray(entries)) return;
  // Listeners usually edit the list in place, so there is no identity change to detect: rebuild always.
  const before: ScannedEntry[] = [], after: ScannedEntry[] = [], inChat: ScannedEntry[] = [], conditional: ScannedEntry[] = [];
  const examples: WIScanResult['examples'] = [], anTop: string[] = [], anBottom: string[] = [];
  const outlets: Record<string, string[]> = {};
  const beforeText: string[] = [], afterText: string[] = [];
  for (const entry of [...entries].reverse()) {
    if (!entry || typeof entry !== 'object' || entry.disable) continue;
    const content = String(entry.promptContent ?? entry.content ?? '');
    const position = Number.isFinite(Number(entry.position)) ? Number(entry.position) : WIPosition.before;
    const constant = entry.constant !== false;
    const image = !!entryImage(entry as any);
    if (constant && (position === WIPosition.atDepth || image)) { inChat.unshift(entry); continue; }
    if (!content) continue;
    if (!constant && position !== WIPosition.outlet) { conditional.unshift(entry); continue; }
    switch (position) {
      case WIPosition.before: beforeText.unshift(content); before.unshift(entry); break;
      case WIPosition.after: afterText.unshift(content); after.unshift(entry); break;
      case WIPosition.EMTop: examples.unshift({ position: 'before', content }); break;
      case WIPosition.EMBottom: examples.unshift({ position: 'after', content }); break;
      case WIPosition.ANTop: anTop.unshift(content); break;
      case WIPosition.ANBottom: anBottom.unshift(content); break;
      case WIPosition.outlet: {
        const name = String(entry.outletName ?? '');
        if (name) (outlets[name] ??= []).push(content);
        break;
      }
    }
  }
  lore.before = before;
  lore.after = after;
  lore.inChat = inChat;
  lore.conditional = conditional;
  lore.examples = examples;
  lore.anTop = anTop;
  lore.anBottom = anBottom;
  lore.outlets = outlets;
  lore.worldInfoBefore = beforeText.join('\n');
  lore.worldInfoAfter = afterText.join('\n');
  lore.activated = entries;
}

export interface WIScanResult {
  conditional: ScannedEntry[];
  /** Activated in-chat entries, retaining individual depth, role and lifecycle. */
  inChat: ScannedEntry[];
  worldInfoBefore: string;
  worldInfoAfter: string;
  before: ScannedEntry[];
  after: ScannedEntry[];
  examples: Array<{ position: 'before' | 'after'; content: string }>;
  depthEntries: Array<{ depth: number; role: number; entries: string[]; sources: ScannedEntry[] }>;
  anTop: string[];
  anBottom: string[];
  outlets: Record<string, string[]>;
  /** every activated entry, in final prompt order */
  activated: ScannedEntry[];
  budget: number;
  overflowed: boolean;
}

import { getStringHash } from '../hash';
export { getStringHash };

const KNOWN_DECORATORS = ['@@activate', '@@dont_activate'];

export function parseDecorators(content: string): [string[], string] {
  if (!content.startsWith('@@')) return [[], content];
  const isKnown = (data: string) => {
    if (data.startsWith('@@@')) data = data.substring(1);
    return KNOWN_DECORATORS.some(d => data.startsWith(d));
  };
  const lines = content.split('\n');
  const decorators: string[] = [];
  let fallbacked = false;
  let newContent = content;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('@@')) {
      if (lines[i].startsWith('@@@') && !fallbacked) continue;
      if (isKnown(lines[i])) {
        decorators.push(lines[i].startsWith('@@@') ? lines[i].substring(1) : lines[i]);
        fallbacked = false;
      } else fallbacked = true;
    } else {
      newContent = lines.slice(i).join('\n');
      break;
    }
  }
  return [decorators, newContent];
}

const sortFn = (a: { order: number }, b: { order: number }) => b.order - a.order;

/** ST getSortedEntries: chat lore, persona lore, then character/global per strategy. */
export function sortEntries(books: LoreBookRef[], strategy: number): ScannedEntry[] {
  const seen = new Set<string>();
  const bySource: Record<LoreSource, ScannedEntry[]> = { chat: [], persona: [], character: [], global: [] };
  const order: LoreSource[] = ['chat', 'persona', 'character', 'global'];
  for (const src of order) {
    for (const book of books.filter(b => b.source === src)) {
      if (seen.has(book.name)) continue;
      seen.add(book.name);
      for (const e of book.entries) {
        const [decorators, content] = parseDecorators(e.content || '');
        const entry = { ...e, content, rawContent: content, decorators, world: book.name, source: src } as ScannedEntry;
        entry.hash = getStringHash(JSON.stringify(entry));
        bySource[src].push(entry);
      }
    }
  }
  let rest: ScannedEntry[];
  switch (Number(strategy)) {
    case 0:
      rest = [...bySource.global, ...bySource.character].sort(sortFn);
      break;
    case 2:
      rest = [...bySource.global.sort(sortFn), ...bySource.character.sort(sortFn)];
      break;
    default:
      rest = [...bySource.character.sort(sortFn), ...bySource.global.sort(sortFn)];
  }
  return [...bySource.chat.sort(sortFn), ...bySource.persona.sort(sortFn), ...rest];
}

const enum ScanState {
  NONE = 0,
  INITIAL = 1,
  RECURSION = 2,
  MIN_ACTIVATIONS = 3,
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class Buffer {
  private depthBuffer: string[] = [];
  private recurseBuffer: string[] = [];
  private injectBuffer: string[] = [];
  private skew = 0;
  constructor(
    messages: string[],
    private global: WIGlobalScanData,
    private settings: WIScanSettings,
  ) {
    for (let d = 0; d < Math.min(messages.length, 1000); d++) {
      if (messages[d]) this.depthBuffer[d] = messages[d].trim();
    }
  }

  get(entry: ScannedEntry, state: ScanState): string {
    let depth = entry.scanDepth ?? this.getDepth();
    if (depth <= 0) return '';
    if (depth > 1000) depth = 1000;
    const MATCHER = '\x01';
    const JOINER = '\n' + MATCHER;
    let result = MATCHER + this.depthBuffer.slice(0, depth).join(JOINER);
    const g = this.global;
    if (entry.matchPersonaDescription && g.personaDescription) result += JOINER + g.personaDescription;
    if (entry.matchCharacterDescription && g.characterDescription) result += JOINER + g.characterDescription;
    if (entry.matchCharacterPersonality && g.characterPersonality) result += JOINER + g.characterPersonality;
    if (entry.matchCharacterDepthPrompt && g.characterDepthPrompt) result += JOINER + g.characterDepthPrompt;
    if (entry.matchScenario && g.scenario) result += JOINER + g.scenario;
    if (entry.matchCreatorNotes && g.creatorNotes) result += JOINER + g.creatorNotes;
    if (this.injectBuffer.length) result += JOINER + this.injectBuffer.join(JOINER);
    if (this.recurseBuffer.length && state !== ScanState.MIN_ACTIVATIONS) result += JOINER + this.recurseBuffer.join(JOINER);
    return result;
  }

  matchKeys(haystack: string, needle: string, entry: ScannedEntry): boolean {
    return this.findKey(haystack, needle, entry) >= 0;
  }

  /** Where `needle` matches in `haystack` as matchKeys tests it, -1 if not. */
  findKey(haystack: string, needle: string, entry: ScannedEntry): number {
    const keyRegex = parseRegexFromString(needle);
    if (keyRegex) {
      keyRegex.lastIndex = 0;
      return keyRegex.exec(haystack)?.index ?? -1;
    }
    const cs = entry.caseSensitive ?? this.settings.caseSensitive;
    const h = cs ? haystack : haystack.toLowerCase();
    const n = cs ? needle : needle.toLowerCase();
    const whole = entry.matchWholeWords ?? this.settings.matchWholeWords;
    if (whole) {
      if (n.split(/\s+/).length > 1) return h.indexOf(n);
      const m = new RegExp(`(?:^|\\W)(${escapeRegex(n)})(?:$|\\W)`).exec(h);
      return m ? m.index + m[0].indexOf(m[1]) : -1;
    }
    return h.indexOf(n);
  }

  /** The parts of what get() scans, each with where it comes from (for the trace). */
  parts(entry: ScannedEntry, state: ScanState): Array<{ where: string; text: string }> {
    let depth = entry.scanDepth ?? this.getDepth();
    if (depth <= 0) return [];
    if (depth > 1000) depth = 1000;
    const out: Array<{ where: string; text: string }> = [];
    this.depthBuffer.slice(0, depth).forEach((text, i) => text && out.push({ where: `message:${i}`, text }));
    const g = this.global;
    if (entry.matchPersonaDescription && g.personaDescription) out.push({ where: 'persona', text: g.personaDescription });
    if (entry.matchCharacterDescription && g.characterDescription) out.push({ where: 'description', text: g.characterDescription });
    if (entry.matchCharacterPersonality && g.characterPersonality) out.push({ where: 'personality', text: g.characterPersonality });
    if (entry.matchCharacterDepthPrompt && g.characterDepthPrompt) out.push({ where: 'depth_prompt', text: g.characterDepthPrompt });
    if (entry.matchScenario && g.scenario) out.push({ where: 'scenario', text: g.scenario });
    if (entry.matchCreatorNotes && g.creatorNotes) out.push({ where: 'creator_notes', text: g.creatorNotes });
    for (const text of this.injectBuffer) out.push({ where: 'injection', text });
    if (state !== ScanState.MIN_ACTIVATIONS) for (const text of this.recurseBuffer) out.push({ where: 'recursion', text });
    return out;
  }

  /** Where a key that matched get()'s text matches, with the text around it. */
  locate(entry: ScannedEntry, state: ScanState, key: string): WITraceMatch {
    const snippet = (text: string, at: number) => {
      const start = Math.max(0, at - 30);
      return (start > 0 ? '…' : '') + text.slice(start, at + key.length + 30).replace(/\s+/g, ' ') + (at + key.length + 30 < text.length ? '…' : '');
    };
    for (const part of this.parts(entry, state)) {
      const at = this.findKey(part.text, key, entry);
      if (at >= 0) return { key, where: part.where, snippet: snippet(part.text, at) };
    }
    // a regex across the parts' joins
    const text = this.get(entry, state).replace(/\x01/g, '');
    return { key, where: 'scan', snippet: snippet(text, Math.max(0, this.findKey(text, key, entry))) };
  }

  getScore(entry: ScannedEntry, state: ScanState, substitute: (s: string) => string): number {
    const text = this.get(entry, state);
    let primary = 0;
    let secondary = 0;
    const pk = entry.key ?? [];
    const sk = entry.keysecondary ?? [];
    for (const k of pk) if (this.matchKeys(text, substitute(k).trim(), entry)) primary++;
    for (const k of sk) if (this.matchKeys(text, substitute(k).trim(), entry)) secondary++;
    if (!pk.length) return 0;
    if (sk.length) {
      if (entry.selectiveLogic === WILogic.AND_ANY) return primary + secondary;
      if (entry.selectiveLogic === WILogic.AND_ALL) return secondary === sk.length ? primary + secondary : primary;
    }
    return primary;
  }

  addRecurse(text: string) {
    this.recurseBuffer.push(text);
  }
  addInject(text: string) {
    this.injectBuffer.push(text);
  }
  hasRecurse() {
    return this.recurseBuffer.length > 0;
  }
  advanceScan() {
    this.skew++;
  }
  getDepth() {
    return this.settings.depth + this.skew;
  }
}

type TimedType = 'sticky' | 'cooldown' | 'delay';

class TimedEffects {
  private buffer: Record<TimedType, ScannedEntry[]> = { sticky: [], cooldown: [], delay: [] };
  constructor(
    private chatLength: number,
    private entries: ScannedEntry[],
    private timed: NonNullable<ChatMetadata['timedWorldInfo']>,
    private isDryRun: boolean,
  ) {}

  private key(e: ScannedEntry) {
    return `${e.world}.${e.uid}`;
  }
  private effect(type: 'sticky' | 'cooldown', e: ScannedEntry, prot: boolean): TimedEffect {
    return { hash: e.hash, start: this.chatLength, end: this.chatLength + Number(e[type]), protected: prot };
  }

  private checkType(type: 'sticky' | 'cooldown', onEnded?: (e: ScannedEntry) => void) {
    for (const [key, value] of Object.entries(this.timed[type])) {
      const entry =
        this.entries.find(x => String(x.hash) === String(value.hash)) ?? this.entries.find(x => this.key(x) === key);
      if (this.chatLength < Number(value.start) && !value.protected) {
        delete this.timed[type][key];
        continue;
      }
      if (!entry) {
        if (this.chatLength >= Number(value.end)) delete this.timed[type][key];
        continue;
      }
      if (!entry[type]) {
        delete this.timed[type][key];
        continue;
      }
      if (this.chatLength >= Number(value.end)) {
        delete this.timed[type][key];
        onEnded?.(entry);
        continue;
      }
      this.buffer[type].push(entry);
    }
  }

  check() {
    {
      this.checkType('sticky', entry => {
        if (!entry.cooldown) return;
        this.timed.cooldown[this.key(entry)] = this.effect('cooldown', entry, true);
        this.buffer.cooldown.push(entry);
      });
      this.checkType('cooldown');
    }
    for (const e of this.entries) if (e.delay && this.chatLength < e.delay) this.buffer.delay.push(e);
  }

  isActive(type: TimedType, entry: ScannedEntry) {
    return this.buffer[type].some(x => x.hash === entry.hash);
  }

  set(activated: ScannedEntry[]) {
    if (this.isDryRun) return;
    for (const e of activated) {
      for (const type of ['sticky', 'cooldown'] as const) {
        if (!e[type]) continue;
        const k = this.key(e);
        if (!this.timed[type][k]) this.timed[type][k] = this.effect(type, e, false);
      }
    }
  }
}

/**
 * An upper bound on a text's token count: no tokenizer splits finer than UTF-8 bytes (byte-level BPE, SentencePiece
 * byte fallback), plus a few special tokens. While it stays under the budget the exact count, which for many models
 * is a request to the server, cannot change the outcome and is skipped.
 */
function tokensAtMost(text: string): number {
  let bytes = 16;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    // a surrogate pair is 4 bytes, 2 per half
    bytes += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 2 : 3;
  }
  return bytes;
}

export function checkWorldInfo(input: WIScanInput): WIScanResult {
  const { settings, substitute, countTokens } = input;
  const random = input.random ?? Math.random;
  const buffer = new Buffer(input.chat, input.globalScanData, settings);
  for (const inj of input.injections ?? []) if (inj) buffer.addInject(inj);

  const timedStore = input.isDryRun ? structuredClone(input.timed ?? { sticky: {}, cooldown: {} }) : input.timed ?? { sticky: {}, cooldown: {} };
  timedStore.sticky ??= {};
  timedStore.cooldown ??= {};

  let budget = Math.round((settings.budgetPercent * settings.maxContext) / 100) || 1;
  if (settings.budgetCap > 0 && budget > settings.budgetCap) budget = settings.budgetCap;

  const sortedEntries = sortEntries(input.books, settings.characterStrategy);
  const timed = new TimedEffects(input.chatLength ?? input.chat.length, sortedEntries, timedStore, !!input.isDryRun);
  timed.check();

  const trace = input.trace;
  let loop = 0;
  /** what the trace says about an entry, overwritten by later loops until it is activated */
  const note = (entry: ScannedEntry, patch: Partial<WITraceEntry>) => {
    if (!trace) return;
    const k = traceKey(entry);
    const prev = trace.entries[k];
    if (prev?.activated && !patch.activated) return;
    trace.entries[k] = { world: entry.world, uid: entry.uid, comment: entry.comment ?? '', activated: false, loop, ...patch };
  };
  const via = new Map<ScannedEntry, Pick<WITraceEntry, 'via' | 'matches' | 'scanDepth'>>();
  if (trace) {
    trace.budget = budget;
    trace.reused = !!input.reuseConditional;
  }

  const empty: WIScanResult = {
    conditional: [], inChat: [],
    worldInfoBefore: '',
    worldInfoAfter: '',
    before: [],
    after: [],
    examples: [],
    depthEntries: [],
    anTop: [],
    anBottom: [],
    outlets: {},
    activated: [],
    budget,
    overflowed: false,
  };
  if (sortedEntries.length === 0) return empty;

  const forcedKeys = new Map<string, { content?: string }>();
  for (const f of input.forced ?? []) forcedKeys.set(`${f.world}.${f.uid}`, f);

  const delayLevels = [
    ...new Set(
      sortedEntries.filter(e => e.delayUntilRecursion).map(e => (e.delayUntilRecursion === true ? 1 : Number(e.delayUntilRecursion))),
    ),
  ].sort((a, b) => a - b);
  let currentDelayLevel = delayLevels.shift() ?? 0;

  let scanState: ScanState = ScanState.INITIAL;
  let overflowed = false;
  let count = 0;
  const allActivated = new Map<string, ScannedEntry>();
  const failedProbability = new Set<ScannedEntry>();
  let allActivatedText = '';

  while (scanState) {
    if (settings.maxRecursionSteps && settings.maxRecursionSteps <= count) break;
    count++;
    loop = count;
    let nextState: ScanState = ScanState.NONE;
    const activatedNow = new Set<ScannedEntry>();
    const activate = (entry: ScannedEntry, how: WITraceVia, extra?: Pick<WITraceEntry, 'matches' | 'scanDepth'>) => {
      activatedNow.add(entry);
      if (trace) via.set(entry, { via: how, ...extra });
    };
    const reusedKey = (entry: ScannedEntry) => input.reuseConditional!.includes(traceKey(entry));

    for (const entry of sortedEntries) {
      if (failedProbability.has(entry) || allActivated.has(`${entry.world}.${entry.uid}`)) continue;
      if (entry.disable) {
        note(entry, { reason: 'disabled' });
        continue;
      }
      if (input.reuseConditional && !entry.constant && entry.position !== WIPosition.outlet && !forcedKeys.has(`${entry.world}.${entry.uid}`) && !entry.decorators.includes('@@activate')) {
        if (reusedKey(entry)) activate(entry, 'reused');
        else note(entry, { reason: 'not_reused' });
        continue;
      }
      if (Array.isArray(entry.triggers) && entry.triggers.length && !entry.triggers.includes(input.globalScanData.trigger)) {
        note(entry, { reason: 'trigger', detail: `${input.globalScanData.trigger} ∉ ${entry.triggers.join(', ')}` });
        continue;
      }

      const cf = entry.characterFilter;
      if (cf?.names?.length) {
        const included = cf.names.includes(input.characterFileName ?? '');
        if (cf.isExclude ? included : !included) {
          note(entry, { reason: 'character_filter', detail: input.characterFileName ?? '' });
          continue;
        }
      }
      if (cf?.tags?.length && input.characterTags) {
        const includes = input.characterTags.some(t => cf.tags.includes(t));
        if (cf.isExclude ? includes : !includes) {
          note(entry, { reason: 'character_filter', detail: cf.tags.join(', ') });
          continue;
        }
      }

      const isSticky = timed.isActive('sticky', entry);
      const isCooldown = timed.isActive('cooldown', entry);
      const isDelay = timed.isActive('delay', entry);
      if (isDelay) {
        note(entry, { reason: 'delay', detail: `${input.chatLength ?? input.chat.length} < ${entry.delay}` });
        continue;
      }
      if (isCooldown && !isSticky) {
        const end = timedStore.cooldown[`${entry.world}.${entry.uid}`]?.end;
        note(entry, { reason: 'cooldown', ...(end != null ? { detail: `${input.chatLength ?? input.chat.length} → ${end}` } : {}) });
        continue;
      }
      if (scanState !== ScanState.RECURSION && entry.delayUntilRecursion && !isSticky) {
        note(entry, { reason: 'delay_recursion' });
        continue;
      }
      if (
        scanState === ScanState.RECURSION &&
        entry.delayUntilRecursion &&
        Number(entry.delayUntilRecursion === true ? 1 : entry.delayUntilRecursion) > currentDelayLevel &&
        !isSticky
      ) {
        note(entry, { reason: 'delay_recursion', detail: String(entry.delayUntilRecursion === true ? 1 : entry.delayUntilRecursion) });
        continue;
      }
      if (scanState === ScanState.RECURSION && settings.recursive && entry.excludeRecursion && !isSticky) {
        // keeps what the first loop found
        if (!trace?.entries[traceKey(entry)]) note(entry, { reason: 'exclude_recursion' });
        continue;
      }

      if (entry.decorators.includes('@@activate')) {
        activate(entry, 'decorator');
        continue;
      }
      if (entry.decorators.includes('@@dont_activate')) {
        note(entry, { reason: 'dont_activate' });
        continue;
      }

      const forced = forcedKeys.get(`${entry.world}.${entry.uid}`);
      if (forced) {
        if (forced.content !== undefined) entry.content = forced.content;
        activate(entry, 'forced');
        continue;
      }
      if (entry.constant) {
        activate(entry, 'constant');
        continue;
      }
      if (input.reuseConditional && entry.position !== WIPosition.outlet) {
        if (reusedKey(entry)) activate(entry, 'reused');
        else note(entry, { reason: 'not_reused' });
        continue;
      }
      if (isSticky) {
        activate(entry, 'sticky');
        continue;
      }
      if (!Array.isArray(entry.key) || !entry.key.length) {
        note(entry, { reason: entry.vectorized ? 'vector' : 'no_keys' });
        continue;
      }

      const textToScan = buffer.get(entry, scanState);
      const scanDepth = Math.min(entry.scanDepth ?? buffer.getDepth(), 1000);
      let primaryKey = '';
      const primary = entry.key.find(k => {
        const s = substitute(k);
        const hit = !!s && buffer.matchKeys(textToScan, s.trim(), entry);
        if (hit) primaryKey = s.trim();
        return hit;
      });
      if (!primary) {
        note(entry, { reason: entry.vectorized ? 'vector' : 'no_match', scanDepth });
        continue;
      }

      const hasSecondary = entry.selective && Array.isArray(entry.keysecondary) && entry.keysecondary.length;
      const matches = () => trace ? [buffer.locate(entry, scanState, primaryKey)] : undefined;
      if (!hasSecondary) {
        activate(entry, 'keyword', { matches: matches(), scanDepth });
        continue;
      }
      const logic = entry.selectiveLogic ?? 0;
      let hasAny = false;
      let hasAll = true;
      let matched = false;
      const secondaryHits: string[] = [];
      for (const k of entry.keysecondary) {
        const s = substitute(k);
        const m = !!s && buffer.matchKeys(textToScan, s.trim(), entry);
        if (m) {
          hasAny = true;
          secondaryHits.push(s.trim());
        } else hasAll = false;
        if (logic === WILogic.AND_ANY && m) {
          matched = true;
          break;
        }
        if (logic === WILogic.NOT_ALL && !m) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        if (logic === WILogic.NOT_ANY && !hasAny) matched = true;
        if (logic === WILogic.AND_ALL && hasAll) matched = true;
      }
      const logicName = logic === WILogic.AND_ALL ? 'AND ALL' : logic === WILogic.NOT_ALL ? 'NOT ALL' : logic === WILogic.NOT_ANY ? 'NOT ANY' : 'AND ANY';
      const secondaryMatches = () => trace ? [...matches()!, ...secondaryHits.map(k => buffer.locate(entry, scanState, k))] : undefined;
      if (matched) {
        activate(entry, 'keyword', { matches: logic === WILogic.AND_ANY || logic === WILogic.AND_ALL ? secondaryMatches() : matches(), scanDepth });
      } else {
        note(entry, { reason: 'secondary', detail: secondaryHits.length ? `${logicName}: ${secondaryHits.join(', ')}` : logicName, matches: secondaryMatches(), scanDepth });
      }
    }

    const newEntries = [...activatedNow].sort((a, b) => {
      const as = timed.isActive('sticky', a) ? 1 : 0;
      const bs = timed.isActive('sticky', b) ? 1 : 0;
      return bs - as || sortedEntries.indexOf(a) - sortedEntries.indexOf(b);
    });

    let newContent = '';
    // exact counts only when the bound could reach the budget
    const textBound = tokensAtMost(allActivatedText);
    let newBound = 0;
    let textTokens: number | undefined;
    const reused = newEntries.filter(e => !e.constant && input.reuseConditional?.includes(`${e.world}#${e.uid}`));
    const fresh = newEntries.filter(e => !reused.includes(e));
    filterByInclusionGroups(fresh, allActivated, buffer, scanState, timed, settings, substitute, random, trace ? (entry, reason, detail) => {
      note(entry, { reason, detail, ...via.get(entry), via: undefined });
    } : undefined);
    newEntries.splice(0, newEntries.length, ...reused, ...fresh);

    let ignoresBudget = newEntries.filter(e => e.ignoreBudget).length;
    for (const [i, entry] of newEntries.entries()) {
      ignoresBudget -= entry.ignoreBudget ? 1 : 0;
      if (overflowed && !entry.ignoreBudget) {
        if (ignoresBudget > 0) {
          note(entry, { reason: 'budget', ...via.get(entry), via: undefined });
          continue;
        }
        if (trace) for (const rest of newEntries.slice(i)) if (!rest.ignoreBudget) note(rest, { reason: 'budget', ...via.get(rest), via: undefined });
        break;
      }
      const passes =
        reused.includes(entry) || !entry.useProbability || entry.probability === 100 || timed.isActive('sticky', entry) || random() * 100 <= entry.probability;
      if (!passes) {
        failedProbability.add(entry);
        note(entry, { reason: 'probability', detail: `${entry.probability}%`, ...via.get(entry), via: undefined });
        continue;
      }
      const frozen = !entry.constant ? input.frozenConditional?.[`${entry.world}#${entry.uid}`]
        : entry.position === WIPosition.atDepth ? input.frozenInChat?.[`${entry.world}#${entry.uid}`] : undefined;
      entry.content = frozen ?? substitute(entry.content);
      newContent += `${entry.content}\n`;
      newBound += tokensAtMost(`${entry.content}\n`);
      if (!entry.ignoreBudget && textBound + newBound >= budget && (textTokens ??= countTokens(allActivatedText)) + countTokens(newContent) >= budget) {
        overflowed = true;
        note(entry, { reason: 'budget', detail: String(budget), ...via.get(entry), via: undefined });
        continue;
      }
      allActivated.set(`${entry.world}.${entry.uid}`, entry);
      note(entry, { activated: true, ...via.get(entry) });
    }

    const successful = newEntries.filter(x => !failedProbability.has(x));
    const forRecursion = successful.filter(x => !x.preventRecursion);

    if (settings.recursive && !overflowed && forRecursion.length) nextState = ScanState.RECURSION;
    if (settings.recursive && !overflowed && scanState === ScanState.MIN_ACTIVATIONS && buffer.hasRecurse()) nextState = ScanState.RECURSION;

    const minNotMet = settings.minActivations > 0 && allActivated.size < settings.minActivations;
    if (!nextState && !overflowed && minNotMet) {
      const overMax =
        (settings.minActivationsDepthMax > 0 && buffer.getDepth() > settings.minActivationsDepthMax) ||
        buffer.getDepth() > input.chat.length;
      if (!overMax) {
        nextState = ScanState.MIN_ACTIVATIONS;
        buffer.advanceScan();
      }
    }
    if (nextState === ScanState.NONE && delayLevels.length) {
      nextState = ScanState.RECURSION;
      currentDelayLevel = delayLevels.shift()!;
    }

    scanState = nextState;
    if (scanState) {
      const text = forRecursion.map(x => x.content).join('\n');
      if (text) {
        buffer.addRecurse(text);
        allActivatedText = text + '\n' + allActivatedText;
      }
    }
    input.onLoop?.({ loop: count, activated: successful });
  }

  // Build prompt buckets. Sorted high→low order then unshifted, so arrays end up low→high.
  const result: WIScanResult = { ...empty, overflowed };
  const ordered = [...allActivated.values()].sort(sortFn);
  const beforeContents: string[] = [];
  const afterContents: string[] = [];
  for (const entry of ordered) {
    // a picture can only go with a message, so a constant image entry is placed in the chat at its depth
    const image = !!entryImage(entry);
    const inChat = entry.constant && (entry.position === WIPosition.atDepth || image);
    const regexDepth = inChat ? entry.depth ?? DEFAULT_DEPTH : null;
    const frozen = !entry.constant ? input.frozenConditional?.[`${entry.world}#${entry.uid}`]
      : inChat ? input.frozenInChat?.[`${entry.world}#${entry.uid}`] : undefined;
    const source = image ? imageCaption(entry) : entry.content;
    const content = frozen ?? (input.formatContent ? input.formatContent(source, regexDepth) : source);
    entry.promptContent = content;
    if (inChat) {
      result.inChat.unshift(entry);
      continue;
    }
    if (!content) continue;
    if (!entry.constant && entry.position !== WIPosition.outlet) {
      result.conditional.unshift(entry);
      continue;
    }
    switch (entry.position) {
      case WIPosition.before:
        beforeContents.unshift(content);
        result.before.unshift(entry);
        break;
      case WIPosition.after:
        afterContents.unshift(content);
        result.after.unshift(entry);
        break;
      case WIPosition.EMTop:
        result.examples.unshift({ position: 'before', content });
        break;
      case WIPosition.EMBottom:
        result.examples.unshift({ position: 'after', content });
        break;
      case WIPosition.ANTop:
        result.anTop.unshift(content);
        break;
      case WIPosition.ANBottom:
        result.anBottom.unshift(content);
        break;
      case WIPosition.outlet: {
        const name = String(entry.outletName ?? '');
        if (!name) break;
        (result.outlets[name] ??= []).push(content);
        break;
      }
    }
  }
  result.worldInfoBefore = beforeContents.join('\n');
  result.worldInfoAfter = afterContents.join('\n');
  result.activated = [...ordered].reverse();

  if (trace) {
    trace.loops = count;
    trace.overflowed = overflowed;
  }
  timed.set([...allActivated.values()].filter(e => e.constant || !input.reuseConditional?.includes(`${e.world}#${e.uid}`)));
  if (input.timed && !input.isDryRun) Object.assign(input.timed, timedStore);
  return result;
}

function filterByInclusionGroups(
  newEntries: ScannedEntry[],
  allActivated: Map<string, ScannedEntry>,
  buffer: Buffer,
  state: ScanState,
  timed: TimedEffects,
  settings: WIScanSettings,
  substitute: (s: string) => string,
  random: () => number,
  onRemove?: (entry: ScannedEntry, reason: 'group' | 'group_score' | 'cooldown' | 'delay', detail: string) => void,
) {
  const grouped: Record<string, ScannedEntry[]> = {};
  for (const item of newEntries.filter(x => x.group)) {
    for (const g of item.group.split(/,\s*/).filter(Boolean)) (grouped[g] ??= []).push(item);
  }
  if (!Object.keys(grouped).length) return;

  const name = (e: ScannedEntry) => e.comment || `#${e.uid}`;
  const removeEntry = (entry: ScannedEntry, reason?: 'group' | 'group_score' | 'cooldown' | 'delay', detail = '') => {
    const i = newEntries.indexOf(entry);
    if (i === -1) return;
    newEntries.splice(i, 1);
    if (reason) onRemove?.(entry, reason, detail);
  };
  const removeAllBut = (group: ScannedEntry[], chosen: ScannedEntry | null, key: string, winner = chosen) => {
    for (const e of group) if (e !== chosen) removeEntry(e, 'group', winner ? `${key} → ${name(winner)}` : key);
  };

  // timed effects: sticky entries win; cooldown/delay entries drop out
  const hasSticky = new Map<string, boolean>();
  for (const [key, group] of Object.entries(grouped)) {
    hasSticky.set(key, false);
    const sticky = group.filter(x => timed.isActive('sticky', x));
    if (sticky.length) {
      for (const e of group) if (!sticky.includes(e)) removeEntry(e, 'group', `${key} → ${name(sticky[0])} (sticky)`);
      hasSticky.set(key, true);
    }
    for (const e of group.filter(x => timed.isActive('cooldown', x) || timed.isActive('delay', x))) removeEntry(e, timed.isActive('delay', e) ? 'delay' : 'cooldown', key);
  }

  // group scoring
  for (const [key, group] of Object.entries(grouped)) {
    if (!settings.useGroupScoring && !group.some(x => x.useGroupScoring)) continue;
    if (hasSticky.get(key)) continue;
    const scores = group.map(e => buffer.getScore(e, state, substitute));
    const max = Math.max(...scores);
    for (let i = 0; i < group.length; i++) {
      const scored = group[i].useGroupScoring ?? settings.useGroupScoring;
      if (!scored) continue;
      if (scores[i] < max) {
        removeEntry(group[i], 'group_score', `${key}: ${scores[i]} < ${max}`);
        group.splice(i, 1);
        scores.splice(i, 1);
        i--;
      }
    }
  }

  for (const [key, group] of Object.entries(grouped)) {
    if (hasSticky.get(key)) continue;
    const earlier = [...allActivated.values()].find(x => x.group === key);
    if (earlier) {
      removeAllBut(group, null, key, earlier);
      continue;
    }
    if (group.length <= 1) continue;
    const prios = group.filter(x => x.groupOverride).sort(sortFn);
    if (prios.length) {
      removeAllBut(group, prios[0], key);
      continue;
    }
    const total = group.reduce((acc, e) => acc + (e.groupWeight ?? DEFAULT_WEIGHT), 0);
    const roll = random() * total;
    let cur = 0;
    let winner: ScannedEntry | null = null;
    for (const e of group) {
      cur += e.groupWeight ?? DEFAULT_WEIGHT;
      if (roll <= cur) {
        winner = e;
        break;
      }
    }
    removeAllBut(group, winner, key);
  }
}
