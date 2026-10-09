/** The next prompt by category against the context window, from a dry run with compression applied. */
import { st } from '../state';
import type { ChatSession, PromptSnapshot } from '@core/session';
import { countTokens } from '@core/tokens';
import { SUMMARY_MESSAGE_ID } from '@core/context/compress';
import { changed, live } from './core';
import { predictCache, type CachePrediction } from './cache';
import { applyCompression, INJECTION_KEY, syncInjection } from './compress';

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
  messages: number;
  /** chat messages a summary stands for */
  removed: number;
  cache: CachePrediction | null;
}

// ---- context breakdown -------------------------------------------------------------------------------------

const CATEGORY: Record<string, [string, string]> = {
  instruction: ['system', '系统与预设'], control: ['system', '系统与预设'], character: ['character', '角色卡'], persona: ['persona', '用户角色'],
  lore: ['lore', '世界书'], examples: ['examples', '示例对话'], history: ['history', '聊天记录'], note: ['injection', '注入与注释'],
  injection: ['injection', '注入与注释'], state: ['injection', '注入与注释'], tools: ['tools', '工具'],
};
const CATEGORY_ORDER = ['system', 'character', 'persona', 'lore', 'examples', 'injection', 'summary', 'history', 'tools'];

function describe(session: ChatSession, snap: PromptSnapshot, removed: number): ContextPreview {
  const sums = new Map<string, ContextCategory>();
  const add = (id: string, label: string, tokens: number) => {
    const cat = sums.get(id) ?? { id, label, tokens: 0 };
    cat.tokens += tokens;
    sums.set(id, cat);
  };
  for (const b of snap.result.blocks) {
    const message = snap.result.messages[b.message];
    if (message?.sourceId === SUMMARY_MESSAGE_ID || `${b.label} ${b.source}`.includes(INJECTION_KEY)) add('summary', '压缩摘要', b.tokens);
    else { const [id, label] = CATEGORY[b.kind] ?? ['system', '系统与预设']; add(id, label, b.tokens); }
  }
  let tokens = snap.result.tokens;
  const tools = snap.availableTools ?? [];
  if (tools.length) {
    const n = countTokens(JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters }))), session.config.tokenizerModel);
    add('tools', '工具', n);
    tokens += n;
  }
  return {
    at: Date.now(), chat: session.file, tokens, maxContext: session.config.maxContext, maxTokens: session.config.maxTokens,
    categories: [...sums.values()].sort((a, b) => CATEGORY_ORDER.indexOf(a.id) - CATEGORY_ORDER.indexOf(b.id)),
    includedHistory: snap.result.includedHistory, totalHistory: snap.result.totalHistory, messages: snap.result.messages.length, removed,
    cache: (() => { try { return predictCache(session, snap); } catch (err) { console.warn('[context-manager] cache prediction failed', err); return null; } })(),
  };
}

let previewRunning: Promise<ContextPreview | null> | null = null;

async function buildPreview(): Promise<ContextPreview | null> {
  const session = st.session;
  if (!session || session.generating) return live.preview;
  try {
    syncInjection(session);
    const applied = applyCompression(session, session.messages);
    const snap = await session.buildPrompt('normal', applied.chat, { isDryRun: true });
    if (st.session === session) live.preview = describe(session, snap, applied.removed);
  } catch (err) {
    console.warn('[context-manager] preview failed', err);
  }
  return live.preview;
}

/** Dry-run the next prompt with compression applied (no events, nothing changes). */
export function refreshPreview(): Promise<ContextPreview | null> {
  // cleared in a later microtask, never before it is stored (an early return resolves synchronously)
  previewRunning ??= buildPreview().finally(() => {
    previewRunning = null;
    changed();
  });
  return previewRunning;
}

let previewTimer: ReturnType<typeof setTimeout> | undefined;
export function schedulePreview(delay = 1200): void {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => void refreshPreview(), delay);
}
