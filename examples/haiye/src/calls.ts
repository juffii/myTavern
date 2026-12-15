/**
 * What a call of the card's tools does, in a few words: the toast or card text while it runs (the tools'
 * formatMessage), and the quiet line that stands for the call in the chat (ui/chat.ts). Only what the player
 * chose or knows: never what someone else did, a person's name or the GM's data.
 */

/**
 * The engine's event around each call, (line, true) as it starts and (line, false) when it ends: ui/chat.ts shows it
 * running. (line, true, status) while it runs: what it is doing now (the world running), shown after the line.
 */
export const CALLING = '骇夜:调用';

export interface CallWords {
  /** the tool as the player sees it: 变动, 判定, 查阅资料, 抉择 */
  tool: string;
  parts: string[];
}

export function callWords(name: string, a: Record<string, any> | undefined): CallWords | undefined {
  a ??= {};
  switch (name) {
    case 'update': {
      // the player's own doings: another's are the GM's
      const mine = (x: any) => x && typeof x === 'object' && (!x.who || x.who === '你');
      const list = (v: unknown) => (Array.isArray(v) ? v.filter(mine) : []);
      const parts = [
        a.move && `去${a.move}`,
        // an attack is on a person, whose name the player may not know: only that it was made
        ...list(a.acts).map(x => (x.act === '攻击' ? '攻击' : `${x.act ?? ''}${x.on ?? ''}`)),
        a.open && `打开${a.open}`,
        a.look && `查看${a.look}`,
        ...list(a.take).filter(x => !x.from).map(x => `拿起${x.item ?? ''}`),
        ...list(a.buy).map(x => `购买${x.item ?? ''}`),
        a.minutes && `${a.minutes}分钟`,
        a.enter && '进电梯',
        a.end && '结局',
      ].filter(Boolean) as string[];
      return { tool: '变动', parts: parts.length ? parts : ['记录'] };
    }
    case 'check': return { tool: '判定', parts: a.action ? [String(a.action)] : [] };
    case 'lookup': return { tool: '查阅资料', parts: [] };
    case 'ask': return { tool: '抉择', parts: [String(a.question ?? '')] };
    default: return undefined;
  }
}

/** The text a running call shows (formatMessage): 变动：去厨房，2分钟. */
export function callMessage(name: string, a: Record<string, any> | undefined): string {
  const w = callWords(name, a);
  if (!w) return name;
  return w.parts.length ? `${w.tool}：${w.parts.join('，')}` : w.tool;
}

/** The line in the chat: 变动 · 去厨房 · 2分钟, a long part cut short, past four parts an ellipsis. */
export function callLine(name: string, a: Record<string, any> | undefined): string | undefined {
  const w = callWords(name, a);
  if (!w) return undefined;
  const clip = (t: string) => (t.length > 24 ? `${t.slice(0, 23)}…` : t);
  const parts = w.parts.filter(Boolean).map(clip);
  return [w.tool, ...parts.slice(0, 4), ...(parts.length > 4 ? ['…'] : [])].join(' · ');
}
