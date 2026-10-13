import type { PresetPrompt, Role, WorldEntry } from '../st/types';

/** Lifecycle never chooses a position: in-chat prompts and scanned green entries use it. */
export type Lifecycle = 'persistent' | 'turn';
type Configured = { [key: string]: unknown; mytavern?: unknown };
export const lifecycleOf = (entry: Configured): Lifecycle =>
  (entry.mytavern as { lifecycle?: unknown } | undefined)?.lifecycle === 'persistent' ? 'persistent' : 'turn';

export function setLifecycle(entry: Configured, lifecycle: string): void {
  const own = { ...(entry.mytavern as Record<string, unknown> | undefined) };
  delete own.anchor;
  if (lifecycle === 'persistent') own.lifecycle = 'persistent';
  else delete own.lifecycle;
  if (Object.keys(own).length) entry.mytavern = own;
  else delete entry.mytavern;
}

export const roleFromNumber = (n: unknown): Role => (n === 1 || n === '1' ? 'user' : n === 2 || n === '2' ? 'assistant' : 'system');

export const messageDepth = (value: unknown, fallback = 0): number => {
  const n = value == null ? fallback : Number(value);
  return Number.isFinite(n) ? Math.min(9999, Math.max(0, Math.floor(n))) : fallback;
};

/** Read legacy settings as ordinary in-chat position + lifecycle, without changing the source. */
export function migratePromptLifecycle(entry: PresetPrompt): PresetPrompt {
  const own = entry.mytavern as { anchor?: unknown } | undefined;
  if (!own || !('anchor' in own)) return entry;
  const copy = { ...entry };
  const eligible = !['main', 'chatHistory', 'dialogueExamples'].includes(entry.identifier)
    && Number(entry.injection_position) !== 1 && entry.role !== 'assistant';
  if (own.anchor === 'input' && eligible) {
    copy.injection_position = 1;
    copy.injection_depth = 0;
    setLifecycle(copy, 'turn');
  } else setLifecycle(copy, lifecycleOf(entry));
  return copy;
}

export function migrateWorldLifecycle<T extends Partial<WorldEntry>>(entry: T): T {
  const own = entry.mytavern as Record<string, unknown> | undefined;
  if (!own || (!('anchor' in own) && !('historyPosition' in own))) return entry;
  const copy: T = { ...entry, mytavern: { ...own } };
  if (own.anchor === 'input' && entry.position !== 7) {
    copy.position = 4;
    copy.depth = 0;
    setLifecycle(copy, 'turn');
  } else {
    if (entry.position === 4 && own.historyPosition === 'after') copy.depth = 0;
    setLifecycle(copy, lifecycleOf(entry));
  }
  const settings = copy.mytavern as Record<string, unknown> | undefined;
  if (settings) {
    delete settings.historyPosition;
    if (!Object.keys(settings).length) delete copy.mytavern;
  }
  return copy;
}
