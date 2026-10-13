/**
 * Context manager, a built-in extension with three views:
 *
 * - context occupancy: the next prompt by category against the context window, and (in the status
 *   bar) the expected prompt cache hit — the next request compared with the last one sent on the same
 *   connection and model (preview.ts, cache.ts);
 * - usage statistics: every request through the proxy lands in the server's ledger, tagged with its
 *   source, chat and character; costs come from the server's pricing file (pricing.ts);
 * - compression, keeping the prompt cache (compress.ts).
 */
import { api, observeStreams } from '../../api';
import { st } from '../state';
import { eventSource, event_types } from '../bus';
import { customMacros } from '../context';
import { registerSlashCommand } from '../slash';
import { changed, cmSettings, live, toast } from './core';
import { currentItemKey, observe, renewing, renewTick, RENEW_TICK } from './cache';
import { afterReply, cancelCompression, chatContext, compress, compressionStatus, currentSummary, syncInjection } from './compress';
import { scheduleMark } from './marks';
import { refreshPreview, schedulePreview } from './preview';
import { t } from '../../i18n';

export { CONTEXT_MANAGER, cmSettings, contextRevision, live, onContextManager } from './core';
export { resetCmSettings, saveCmSettings } from './settings';
export * from './cache';
export * from './compress';
export * from './pricing';
export * from './preview';

// ---- console --------------------------------------------------------------------------------------------------

export type ContextView = 'occupancy' | 'usage' | 'compress' | 'cache';
const VIEW_ALIASES: Record<string, ContextView> = { occupancy: 'occupancy', context: 'occupancy', usage: 'usage', stats: 'usage', compress: 'compress', compression: 'compress', cache: 'cache', renewal: 'cache' };
export function openContextView(view: ContextView = 'occupancy'): void {
  window.dispatchEvent(new CustomEvent('mytavern:context-manager', { detail: { view } }));
}

// ---- install ---------------------------------------------------------------------------------------------------

function installSlashCommands(): void {
  registerSlashCommand('compact', async (args, text) => {
    const apply = !['false', 'off', '0', 'no'].includes(String(args.apply ?? '').toLowerCase());
    const made = await compress({ instructions: text.trim() || undefined, apply });
    if (!made) { toast('info', t('No new messages to compress')); return ''; }
    if (cmSettings().compression.notify) toast('success', apply ? t`Replaced ${made.messages} messages with the summary` : t`Summarized ${made.messages} messages, waiting to apply`);
    return made.text;
  }, ['ctx-compact']);
  registerSlashCommand('ctx-apply', () => String(!!chatContext.apply()));
  registerSlashCommand('ctx-summary', () => currentSummary());
  registerSlashCommand('ctx-undo', () => String(!!chatContext.undo()));
  registerSlashCommand('ctx-open', (_args, text) => { openContextView(VIEW_ALIASES[text.trim().toLowerCase()] ?? 'occupancy'); return ''; });
  registerSlashCommand('ctx-stats', async () => {
    const preview = await refreshPreview();
    const status = compressionStatus();
    const cache = preview?.cache;
    return JSON.stringify({
      promptTokens: preview?.tokens ?? null,
      contextWindow: preview?.maxContext ?? null,
      historyIncluded: preview?.includedHistory ?? null,
      historyTotal: preview?.totalHistory ?? null,
      compressedMessages: status?.cov.summary?.messages ?? 0,
      pendingSummary: status?.pending ? { messages: status.pending.messages, applyProgress: status.apply } : null,
      prepareProgress: status?.prepare ?? null,
      predictedCacheTokens: cache && cache.expiresAt > Date.now() ? cache.hitTokens : 0,
      cacheSecondsLeft: cache?.expiresAt ? Math.max(0, Math.round((cache.expiresAt - Date.now()) / 1000)) : null,
      lastCacheHitRate: cache?.lastHitRate ?? null,
    });
  });
}

let installed = false;

export function installContextManager(): void {
  if (installed) return;
  installed = true;
  observeStreams(observe);
  setInterval(() => void renewTick(), RENEW_TICK);
  // a new request reads the cache itself
  eventSource.on(event_types.GENERATION_STARTED, () => { if (renewing?.key === currentItemKey()) renewing.controller.abort(); });
  customMacros.set('context_summary', () => currentSummary());
  installSlashCommands();
  eventSource.on(event_types.GENERATION_ENDED, () => setTimeout(() => void afterReply(), 300));
  eventSource.on(event_types.CHAT_CHANGED, () => {
    if (live.job && live.job.chat !== st.session?.file) cancelCompression();
    live.preview = null;
    if (st.session) syncInjection(st.session);
    scheduleMark();
    schedulePreview();
    changed();
  });
  for (const e of [event_types.MESSAGE_DELETED, event_types.MESSAGE_EDITED, event_types.MESSAGE_SWIPED, event_types.MESSAGE_RECEIVED, event_types.MESSAGE_SENT]) {
    eventSource.on(e, () => { scheduleMark(); changed(); if (!st.session?.generating) schedulePreview(); });
  }
  // each tool step of a reply sends a larger prompt: show the one the next step sent
  eventSource.on(event_types.TOOL_CALLS_PERFORMED, () => schedulePreview());
  const chat = document.getElementById('chat');
  if (chat) new MutationObserver(scheduleMark).observe(chat, { childList: true });
  const days = cmSettings().usage.retentionDays;
  if (days > 0) void api.clearUsage(Date.now() - days * 86400000).catch(() => {});
}
