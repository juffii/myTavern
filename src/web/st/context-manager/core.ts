/** State shared by the context manager's parts: its settings, change notification and what is live in this page. */
import { extensionSettings } from '../state';
import { normalizeSettings, type ContextManagerSettings } from '@core/context/settings';
import type { ContextPreview } from './preview';
import type { CompressionJob } from './compress';
import { t } from '../../i18n';

export const CONTEXT_MANAGER = 'context-manager';
const SETTINGS_KEY = 'context_manager';

export const toast = (kind: 'info' | 'success' | 'warning' | 'error', text: string, title = t('Context compression')) => (window as any).toastr?.[kind]?.(text, title);

// ---- settings ------------------------------------------------------------------------------------

let cached: ContextManagerSettings | null = null;

export function cmSettings(): ContextManagerSettings {
  const ext = extensionSettings();
  if (cached && ext[SETTINGS_KEY] === cached) return cached;
  cached = normalizeSettings(ext[SETTINGS_KEY]);
  ext[SETTINGS_KEY] = cached;
  return cached;
}

/** Adopt changed settings as the current ones (normalized). */
export function setCmSettings(next: ContextManagerSettings): void {
  cached = normalizeSettings(next);
  extensionSettings()[SETTINGS_KEY] = cached;
}

// ---- change notification ---------------------------------------------------------------------------

const listeners = new Set<() => void>();
let notifyScheduled = false;
let revision = 0;

export function onContextManager(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export const contextRevision = () => revision;

export function changed(): void {
  if (notifyScheduled) return;
  notifyScheduled = true;
  setTimeout(() => {
    notifyScheduled = false;
    revision++;
    for (const fn of listeners) fn();
  }, 50);
}

// ---- live state ----------------------------------------------------------------------------------------

export const live: {
  preview: ContextPreview | null;
  job: CompressionJob | null;
  lastError: string | null;
  /** requests finished in this page (usage views refresh on change) */
  finished: number;
} = { preview: null, job: null, lastError: null, finished: 0 };
