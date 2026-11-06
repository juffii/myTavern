/** The next prompt by category against the context window, from a dry run with compression applied. */
import { st } from '../state';
import type { ChatSession, PromptSnapshot } from '@core/session';
import { countTokens, isEstimating } from '@core/tokens';
import { estimating, settle } from '../token-counts';
import { SUMMARY_MESSAGE_ID } from '@core/context/compress';
import { changed, live } from './core';
import { predictCache, type CachePrediction } from './cache';
import { applyCompression, INJECTION_KEY, syncInjection } from './compress';
import { previewPromptTemplates } from '../ejs';

export interface ContextCategory { id: string; label: string; tokens: number }

export interface ContextPreview {
  at: number;
  chat: string;
  tokens: number;
  maxContext: number;
  maxTokens: number;
  categories: ContextCategory[];
  includedHistory: number;
  totalHistory: number;
  /** history messages left out to fit the context budget */
  omittedHistory: number;
  messages: number;
  /** chat messages a summary stands for */
  removed: number;
  cache: CachePrediction | null;
}

// ---- context breakdown -------------------------------------------------------------------------------------

const CATEGORY: Record<string, [string, string]> = {
  instruction: ['system', 'System and preset'], control: ['system', 'System and preset'], character: ['character', 'Character card'], persona: ['persona', 'Persona'],
  lore: ['lore', 'Lorebook'], examples: ['examples', 'Example dialogue'], history: ['history', 'Chat history'], note: ['injection', 'Injections and notes'],
  injection: ['injection', 'Injections and notes'], state: ['injection', 'Injections and notes'], tools: ['tools', 'Tools'],
};
const CATEGORY_ORDER = ['system', 'character', 'persona', 'lore', 'examples', 'injection', 'summary', 'history', 'tools'];

/** Local count of a built prompt, the tool definitions it offers included. */
function estimateTokens(session: ChatSession, snap: PromptSnapshot): number {
  const tools = snap.availableTools ?? [];
  return snap.result.tokens + (tools.length ? toolTokens(session, tools) : 0);
}

const estimates = new WeakMap<PromptSnapshot, number>();
/**
 * How far the local count of the last prompt sent was from the provider's: the tokenizers here are
 * approximations (Claude's has changed since), so a prompt is counted as that prompt's real size plus
 * the estimated change since. Only for the model that answered it.
 */
function correction(session: ChatSession): number {
  const u = session.promptUsage;
  if (!u || u.model !== (session.config.request.model || session.config.model)) return 0;
  let sent = estimates.get(u.prompt);
  if (sent === undefined) {
    sent = estimateTokens(session, u.prompt);
    if (!isEstimating()) estimates.set(u.prompt, sent);
  }
  return u.input - sent;
}

/** Tokens of a built prompt, the tool definitions it offers included, corrected by the provider's count of the last one. */
export function promptTokens(session: ChatSession, snap: PromptSnapshot): number {
  return Math.max(0, estimateTokens(session, snap) + correction(session));
}

const toolTokens = (session: ChatSession, tools: NonNullable<PromptSnapshot['availableTools']>) =>
  countTokens(JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters }))), session.config.tokenizerModel);

/** `templated`: the prompt with its templates evaluated, as it will be sent (what the cache prediction compares). */
function describe(session: ChatSession, snap: PromptSnapshot, removed: number, templated?: PromptSnapshot['messages'] | null): ContextPreview {
  const sums = new Map<string, ContextCategory>();
  const add = (id: string, label: string, tokens: number) => {
    const cat = sums.get(id) ?? { id, label, tokens: 0 };
    cat.tokens += tokens;
    sums.set(id, cat);
  };
  for (const b of snap.result.blocks) {
    const message = snap.result.messages[b.message];
    if (message?.sourceId === SUMMARY_MESSAGE_ID || `${b.label} ${b.source}`.includes(INJECTION_KEY)) add('summary', 'Summary', b.tokens);
    else { const [id, label] = CATEGORY[b.kind] ?? ['system', 'System and preset']; add(id, label, b.tokens); }
  }
  const tools = snap.availableTools ?? [];
  if (tools.length) add('tools', 'Tools', toolTokens(session, tools));
  const tokens = promptTokens(session, snap);
  // the categories are local counts: spread the correction over them, so they add up to the total
  const counted = [...sums.values()].reduce((n, c) => n + c.tokens, 0);
  if (counted && counted !== tokens) for (const c of sums.values()) c.tokens = Math.round(c.tokens * tokens / counted);
  return {
    at: Date.now(), chat: session.file, tokens, maxContext: session.config.maxContext, maxTokens: session.config.maxTokens,
    categories: [...sums.values()].sort((a, b) => CATEGORY_ORDER.indexOf(a.id) - CATEGORY_ORDER.indexOf(b.id)),
    includedHistory: snap.result.includedHistory, totalHistory: snap.result.totalHistory, omittedHistory: snap.result.omittedHistory.length, messages: snap.result.messages.length, removed,
    cache: (() => { try { return predictCache(session, templated ? { ...snap, messages: templated } : snap); } catch (err) { console.warn('[context-manager] cache prediction failed', err); return null; } })(),
  };
}

let previewRunning: Promise<ContextPreview | null> | null = null;

async function buildPreview(): Promise<ContextPreview | null> {
  const session = st.session;
  if (!session) return live.preview;
  // while a reply is generated (an agent's reply may run many tool steps), its latest step's prompt
  if (session.generating) {
    if (session.lastPrompt) live.preview = describe(session, session.lastPrompt, applyCompression(session, session.messages).removed);
    return live.preview;
  }
  try {
    syncInjection(session);
    // counting a long prompt takes seconds: each step runs with estimates first while the worker counts (token-counts.ts)
    const applied = await settle(estimate => estimating(estimate, () => applyCompression(session, session.messages)));
    const snap = await settle(estimate => session.buildPrompt('normal', applied.chat, { isDryRun: true, estimate }));
    // templates (EJS) run when a prompt is sent, not in a dry run: evaluate them here without side effects
    const templated = await previewPromptTemplates(snap.messages);
    const preview = await settle(estimate => estimating(estimate, () => describe(session, snap, applied.removed, templated)));
    if (st.session === session) live.preview = preview;
  } catch (err) {
    console.warn('[context-manager] preview failed', err);
  }
  return live.preview;
}

let previewAgain = false;

/**
 * Dry-run the next prompt with compression applied (no events, nothing changes); during a reply, the
 * prompt of its latest step. A call while one
 * runs joins it and runs once more after it: the running one may have started before the change
 * (another model or connection) the caller wants to see.
 */
export function refreshPreview(): Promise<ContextPreview | null> {
  if (previewRunning) {
    previewAgain = true;
    return previewRunning;
  }
  // cleared in a later microtask, never before it is stored (an early return resolves synchronously)
  previewRunning = buildPreview().finally(() => {
    previewRunning = null;
    changed();
    if (previewAgain) {
      previewAgain = false;
      void refreshPreview();
    }
  });
  return previewRunning;
}

let previewTimer: ReturnType<typeof setTimeout> | undefined;
export function schedulePreview(delay = 1200): void {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => void refreshPreview(), delay);
}
