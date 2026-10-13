/**
 * The tool call a write to a card, book or preset is recorded on (st/changes.ts): the one running,
 * or one set for writes made outside it — a save delayed past the call's end, a rollback's own writes.
 */
import type { AgentToolCall } from '@core/st/types';
import { st } from './state';

let owner: AgentToolCall | null = null;

/** The call writes are recorded on now, if any. */
export const writeOwner = (): AgentToolCall | undefined => owner ?? st.session?.activeToolCall;

/** Run `fn` with its writes recorded on `call` (without one, as usual). */
export async function asWriteOwner<T>(call: AgentToolCall | undefined, fn: () => Promise<T>): Promise<T> {
  if (!call) return fn();
  const previous = owner;
  owner = call;
  try {
    return await fn();
  } finally {
    owner = previous;
  }
}
