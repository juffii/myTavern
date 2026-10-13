import type { ChatMessage, MessageContext, ToolInvocation } from './types';
import type { LLMMessage } from '../llm/types';
import { toolResultBlocks } from '../agent/tools';

export function messageContext(m: ChatMessage): MessageContext {
  m.extra ??= {};
  return m.extra.mytavern ??= { schemaVersion: 1, id: crypto.randomUUID() };
}

/** Records of inactive reply candidates stay in the file, not in the active context. */
export function isActiveMessage(m: ChatMessage, chat: ChatMessage[]): boolean {
  const meta = m.extra?.mytavern;
  if (!meta?.intermediate || !meta.responseId) return true;
  const owner = chat.find(x => x.extra?.mytavern?.id === meta.responseId && !x.extra?.mytavern?.intermediate);
  // without its reply (between two steps of a swipe, or deleted), the reply's latest operation is the one shown
  const shown = owner ? owner.extra?.mytavern?.operationId
    : chat.findLast(x => x.extra?.mytavern?.intermediate && x.extra.mytavern.responseId === meta.responseId)?.extra?.mytavern?.operationId;
  return shown === meta.operationId;
}

/** The steps and tool floors of the reply `responseId`, of the swipes (operations) `which` accepts. */
export function replyRecords(chat: ChatMessage[], responseId: string | undefined, which: (operationId: string | undefined) => boolean = () => true): ChatMessage[] {
  if (!responseId) return [];
  return chat.filter(m => !!m.extra?.mytavern?.intermediate && m.extra.mytavern.responseId === responseId && which(m.extra.mytavern.operationId));
}

/** Messages that reach the prompt and count toward depth: active, not hidden (tool records count). */
export function isDepthMessage(m: ChatMessage, chat: ChatMessage[]): boolean {
  return isActiveMessage(m, chat) && (!m.is_system || !!m.extra?.tool_invocations?.length);
}

const responseOf = (m: ChatMessage) => m.extra?.mytavern?.responseId;
/** An ST tool record (no myTavern response id) belongs to the response around it. */
const isLooseRecord = (m: ChatMessage) => !!m.extra?.tool_invocations?.length && !responseOf(m);

/**
 * Depth units, oldest first: every message of one model response (prose steps, tool records,
 * the final reply) forms one unit; any other message is a unit of its own.
 */
export function depthUnits<T>(items: T[], message: (item: T) => ChatMessage): T[][] {
  const units: T[][] = [];
  let prev: ChatMessage | undefined;
  for (const item of items) {
    const m = message(item);
    const key = responseOf(m);
    const join = !!prev && !m.is_user && !prev.is_user && (key ? key === responseOf(prev)
      : isLooseRecord(prev) || (isLooseRecord(m) && !responseOf(prev) && prev.extra?.type !== 'narrator'));
    if (join) units[units.length - 1].push(item);
    else units.push([item]);
    prev = m;
  }
  return units;
}

/** A response whose final reply is not yet in the chat is still being generated. */
export function isPendingUnit(unit: ChatMessage[]): boolean {
  const last = unit.at(-1);
  if (!last || unit.some(m => m.is_user)) return false;
  return !!last.extra?.tool_invocations?.length || unit.every(m => m.extra?.mytavern?.intermediate && responseOf(m));
}

export interface ChatDepths {
  /** depth units of the depth-counted messages, as chat indices, oldest first */
  units: number[][];
  /** completed units: the depth base, and the clock of world-info timed effects */
  completed: number;
  /** depth of a chat index; a hidden message takes the depth of the unit before it; -1 = in progress */
  depthOf(index: number): number;
  /** chat index of the last message at a depth, if any */
  indexAt(depth: number): number | undefined;
}

/**
 * The single definition of depth: units counted back from the end of the chat. With `completed`,
 * as when building a prompt, a response still being generated (between tool steps, or the reply
 * being continued) is left out and sits at depth -1.
 */
export function chatDepths(chat: ChatMessage[], { completed = false, continuing = false } = {}): ChatDepths {
  const units = depthUnits(chat.flatMap((m, i) => (isDepthMessage(m, chat) ? [i] : [])), i => chat[i]);
  const last = units.at(-1)?.map(i => chat[i]) ?? [];
  const pending = completed && (isPendingUnit(last) || (continuing && last.length > 0 && !last.some(m => m.is_user)));
  const count = units.length - (pending ? 1 : 0);
  const unitOf = new Map(units.flatMap((u, n) => u.map(i => [i, n] as const)));
  return {
    units,
    completed: count,
    depthOf(index) {
      const n = unitOf.get(index) ?? units.filter(u => u[0] < index).length - 1;
      return Math.max(-1, count - n - 1);
    },
    indexAt(depth) {
      return units[count - depth - 1]?.at(-1);
    },
  };
}

export function invocationMessages(invocations: ToolInvocation[]): LLMMessage[] {
  if (!invocations.length) return [];
  return [
    { role: 'assistant', content: '', tool_calls: invocations.map(i => ({ id: i.id, name: i.name, arguments: i.parameters })),
      ...(invocations[0].reasoning ? { reasoning: invocations[0].reasoning } : {}),
      ...(invocations[0].signature ? { reasoningSignature: invocations[0].signature, reasoningTokens: invocations[0].reasoningTokens } : {}) },
    ...invocations.map(i => {
      const blocks = toolResultBlocks(i.result, i.images);
      return { role: 'tool' as const, content: i.result, tool_call_id: i.id, ...(blocks ? { blocks } : {}) };
    }),
  ];
}

/** Recover old traces without pretending their merged prose has precise step boundaries. */
export function toolHistory(m: ChatMessage): LLMMessage[] {
  if (m.extra?.tool_invocations?.length) return invocationMessages(m.extra.tool_invocations);
  // A crash can leave the durable pre-execution audit without a committed tool floor.
  // Replay an explicit unknown result; never retry the action on load.
  const audit = m.extra?.mytavern?.audit;
  if (audit?.length && !audit.some(c => c.stealth)) return invocationMessages(audit.map(c => ({
    id: c.id, name: c.name, parameters: JSON.stringify(c.args), result: c.result ?? 'Error: execution outcome unknown; do not repeat automatically', error: !!c.error,
  })));
  return (m.extra?.agent?.steps ?? []).flatMap(step => invocationMessages((step.toolCalls ?? []).filter(c => !c.stealth && c.result !== undefined).map(c => ({
    id: c.id, name: c.name, parameters: JSON.stringify(c.args), result: c.result!, reasoning: step.reasoning,
  }))));
}

export function branchMessages(chat: ChatMessage[], index: number): ChatMessage[] {
  if (!Number.isInteger(index) || index < 0 || index >= chat.length) throw new RangeError('Invalid branch message');
  return structuredClone(chat.slice(0, index + 1).filter(m => isActiveMessage(m, chat)));
}
