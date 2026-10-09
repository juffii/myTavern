/**
 * ST's MessageFormatter (scripts/message-formatter.js): hooks extensions add to the message formatting
 * pipeline, run by messageFormatting (format.ts) before regex, after regex and after Markdown.
 */
export const formatting_stage = {
  BEFORE_REGEX: 'beforeRegex',
  AFTER_REGEX: 'afterRegex',
  AFTER_MARKDOWN: 'afterMarkdown',
} as const;

export const hook_order = { EARLIEST: 0, EARLY: 10, NORMAL: 50, LATE: 90, LATEST: 100 } as const;

type Stage = (typeof formatting_stage)[keyof typeof formatting_stage];
type Hook = (mes: string, ctx: Readonly<Record<string, unknown>>) => string;

class MessageFormatterImpl {
  readonly #hooks = new Map<string, Array<{ fn: Hook; order: number }>>(Object.values(formatting_stage).map(stage => [stage, []]));
  stage = formatting_stage;
  order = hook_order;

  addHook(fn: Hook, { stage = formatting_stage.AFTER_MARKDOWN, order = hook_order.NORMAL }: { stage?: Stage; order?: number } = {}): void {
    if (typeof fn !== 'function') throw new TypeError('MessageFormatter: hook must be a function');
    if (fn.constructor?.name === 'AsyncFunction') throw new TypeError(`MessageFormatter: hook registered for stage '${stage}' must be synchronous — async functions are not supported`);
    const bucket = this.#hooks.get(stage);
    if (!bucket) throw new RangeError(`MessageFormatter: unknown stage '${stage}'`);
    bucket.push({ fn, order });
  }

  runStage(stage: Stage, mes: string, base: Record<string, unknown>): string {
    const bucket = this.#hooks.get(stage);
    if (!bucket?.length) return mes;
    const ctx = Object.freeze({ ...base, stage });
    for (const { fn } of bucket.slice().sort((a, b) => a.order - b.order)) {
      try {
        const result = fn(mes, ctx);
        if (typeof result !== 'string') console.warn(`[MessageFormatter] Hook at stage '${stage}' returned ${(result as unknown) instanceof Promise ? 'a Promise (hook may be async)' : typeof result} instead of a string. The hook's return value has been ignored.`);
        else mes = result;
      } catch (e) {
        console.error(`[MessageFormatter] Hook error at stage '${stage}':`, e);
      }
    }
    return mes;
  }

  format(mes: string, characterName: string, isSystem: boolean, isUser: boolean, messageId: number, sanitizerOverrides: Record<string, unknown> = {}, isReasoning = false): string {
    return formatMessage(mes, characterName, isSystem, isUser, messageId, sanitizerOverrides, isReasoning);
  }
}

// format.ts imports this module, so it hands its messageFormatting over instead of being imported back
let formatMessage: (...args: [string, string, boolean, boolean, number, Record<string, unknown>, boolean]) => string = mes => mes;
export function setMessageFormatting(fn: typeof formatMessage): void {
  formatMessage = fn;
}

export const MessageFormatter = new MessageFormatterImpl();
