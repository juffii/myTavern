/**
 * Preset entry anchors: where a relative preset entry is placed and how long its rendering lives.
 *
 * An anchor is a pair of values, not a code path. Layout implements the slots; the snapshot rules
 * follow from `evaluate`. A new anchor is usually a new entry in ANCHORS. The setting is stored as
 * `prompt.mytavern.anchor` on the preset entry, which SillyTavern keeps when it edits the entry.
 */
import type { PresetPrompt, Role } from '../st/types';

export type AnchorStrategy =
  /** `inline`: the entry's prompt-order position, rendered for every request (SillyTavern's behaviour) */
  | { id: string; slot: 'inline'; evaluate: 'request'; roles?: Role[] }
  /** `latestInput`: after the latest real user input. `turn` renders once per input and saves the
   * result on it; the saving is reused while the entries' signature matches. */
  | { id: string; slot: 'latestInput'; evaluate: 'request' | 'turn'; roles?: Role[] };

export const ANCHORS: Record<string, AnchorStrategy> = {
  request: { id: 'request', slot: 'inline', evaluate: 'request' },
  // An assistant message here would read as a reply before the model's own tool calls.
  input: { id: 'input', slot: 'latestInput', evaluate: 'turn', roles: ['system', 'user'] },
};

export const DEFAULT_ANCHOR = ANCHORS.request;

/** Markers that are layout positions themselves, and Main, which carries the prompts placed
 * before/after it (author's note, extension prompts), always stay inline. */
const FIXED = new Set(['chatHistory', 'dialogueExamples', 'main']);

const roleOf = (r: unknown): Role => (r === 'user' || r === 'assistant' ? r : 'system');

/** Whether an entry can take an anchor other than the default: relative entries, except FIXED ones. */
export const anchorable = (p: PresetPrompt) => !FIXED.has(p.identifier) && Number(p.injection_position) !== 1;

/** The anchor configured on an entry; unknown values, in-chat entries and disallowed roles use the default. */
export function promptAnchor(p: PresetPrompt): AnchorStrategy {
  const id = (p.mytavern as { anchor?: unknown } | undefined)?.anchor;
  const a = typeof id === 'string' && Object.hasOwn(ANCHORS, id) ? ANCHORS[id] : DEFAULT_ANCHOR;
  if (!anchorable(p)) return DEFAULT_ANCHOR;
  return !a.roles || a.roles.includes(roleOf(p.role)) ? a : DEFAULT_ANCHOR;
}

/** Store an anchor on an entry; the default is stored as no setting, so ST presets stay unchanged. */
export function setPromptAnchor(p: PresetPrompt, id: string): void {
  const own = { ...(p.mytavern as Record<string, unknown> | undefined) };
  if (id === DEFAULT_ANCHOR.id) delete own.anchor;
  else own.anchor = id;
  if (Object.keys(own).length) p.mytavern = own;
  else delete p.mytavern;
}
