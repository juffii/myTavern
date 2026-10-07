import type { ChatMessage, MessageContext, ToolInvocation } from './types';
import type { LLMMessage } from '../llm/types';

export function messageContext(m: ChatMessage): MessageContext {
  m.extra ??= {};
  return m.extra.mytavern ??= { schemaVersion: 1, id: crypto.randomUUID() };
}

/** Records of inactive reply candidates stay in the file, not in the active context. */
export function isActiveMessage(m: ChatMessage, chat: ChatMessage[]): boolean {
  const meta = m.extra?.mytavern;
  if (!meta?.intermediate || !meta.responseId) return true;
  const owner = chat.find(x => x.extra?.mytavern?.id === meta.responseId && !x.extra?.mytavern?.intermediate);
  return !owner || owner.extra?.mytavern?.operationId === meta.operationId;
}

export function invocationMessages(invocations: ToolInvocation[]): LLMMessage[] {
  if (!invocations.length) return [];
  return [
    { role: 'assistant', content: '', tool_calls: invocations.map(i => ({ id: i.id, name: i.name, arguments: i.parameters })),
      ...(invocations[0].reasoning ? { reasoning: invocations[0].reasoning } : {}),
      ...(invocations[0].signature ? { reasoningSignature: invocations[0].signature } : {}) },
    ...invocations.map(i => ({ role: 'tool' as const, content: i.result, tool_call_id: i.id })),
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
