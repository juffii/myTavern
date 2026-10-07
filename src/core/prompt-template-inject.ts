/** @INJECT positions follow the extension's documented one-based positions and role indices. */
export interface TemplateInjectionEntry { comment: string; content: string; order?: number }
export interface TemplateInjection {
  role: 'user' | 'assistant' | 'system';
  mode: 'pos' | 'target' | 'regex';
  position?: number;
  target?: string;
  index?: number;
  regex?: RegExp;
  after: boolean;
}

export function parseTemplateInjection(comment: string): TemplateInjection | null {
  if (!/^@INJECT\b/.test(comment)) return null;
  const argumentsByName = new Map<string, string>();
  for (const match of comment.slice('@INJECT'.length).matchAll(/(?:^|[\s,])(\w+)=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g)) {
    if (!argumentsByName.has(match[1])) argumentsByName.set(match[1], match[2] ?? match[3] ?? match[4]);
  }
  const argument = (name: string) => argumentsByName.get(name);
  const role = argument('role');
  const base = { role: role === 'user' || role === 'assistant' ? role : 'system', after: argument('at') === 'after' } as const;
  const position = argument('pos');
  if (position !== undefined) return /^-?\d+$/.test(position) && Number.isSafeInteger(Number(position)) ? { ...base, mode: 'pos', position: Number(position) } : null;
  const target = argument('target');
  if (target !== undefined) {
    if (!['system', 'user', 'assistant'].includes(target)) return null;
    const index = argument('index') ?? '1';
    if (!/^-?\d+$/.test(index) || !Number.isSafeInteger(Number(index))) return null;
    return { ...base, mode: 'target', target, index: Number(index) || 1 };
  }
  const regex = argument('regex');
  if (regex) {
    try { return { ...base, mode: 'regex', regex: new RegExp(regex) }; } catch { return null; }
  }
  return null;
}

export function applyTemplateInjections<T extends { role: string; content: unknown }>(messages: T[], entries: TemplateInjectionEntry[]): Array<T | { role: string; content: string }> {
  const result: Array<T | { role: string; content: string }> = [...messages];
  const parsed = entries.flatMap((entry, sequence) => {
    const instruction = parseTemplateInjection(entry.comment);
    return instruction && entry.content.trim() ? [{ entry, instruction, sequence }] : [];
  });
  type Queued = { slot: number; entry: TemplateInjectionEntry; sequence: number };
  const insert = (queue: Queued[]) => {
    // Reverse insertion at each slot preserves ascending order and the original order of ties.
    queue.sort((a, b) => b.slot - a.slot || (b.entry.order ?? 0) - (a.entry.order ?? 0) || b.sequence - a.sequence);
    for (const item of queue) {
      const instruction = parseTemplateInjection(item.entry.comment)!;
      result.splice(item.slot, 0, { role: instruction.role, content: item.entry.content });
    }
  };
  const queue: Queued[] = [];
  for (const { entry, instruction, sequence } of parsed) {
    let slot: number;
    if (instruction.mode === 'pos') {
      const pos = instruction.position!;
      slot = pos < 0 ? messages.length + pos : pos === 0 ? 0 : pos - 1;
      slot = Math.max(0, Math.min(messages.length, slot));
    } else if (instruction.mode === 'target') {
      const targets = messages.flatMap((m, i) => m.role === instruction.target ? [i] : []);
      const index = instruction.index!;
      const target = targets[index < 0 ? targets.length + index : index - 1];
      if (target === undefined) continue;
      slot = target + Number(instruction.after);
    } else continue;
    queue.push({ slot, entry, sequence });
  }
  insert(queue);
  const regexQueue: Queued[] = [];
  for (const { entry, instruction, sequence } of parsed) {
    if (instruction.mode !== 'regex') continue;
    const match = result.findIndex(m => typeof m.content === 'string' && instruction.regex!.test(m.content));
    if (match !== -1) regexQueue.push({ slot: match + Number(instruction.after), entry, sequence });
  }
  insert(regexQueue);
  return result;
}
