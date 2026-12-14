/**
 * What the engine script does in SillyTavern that myTavern does itself (engine-script.ts sets it up only there):
 *
 * - Undo (history.ts). A tool call's changes are collected while it runs and kept on the tool message
 *   SillyTavern adds after the calls of a step; a message deleted or regenerated, a swipe changed, a branch
 *   opened undo the changes no message holds any more, and a swipe brought back makes its own again.
 * - A reply's steps. SillyTavern carries out at most ROUNDS rounds of tool calls in a reply, then still offers
 *   the tools and drops a call made after them. The last round's results tell the model to write the story now,
 *   and the request after it goes with tool_choice none.
 * - {{骇夜状态}} once a reply. SillyTavern builds the prompt again for each step of a reply; myTavern keeps the
 *   in-chat entries of the turn, and the 工具 entry tells the model so: the macro keeps what it said first.
 * - The world's request (worldReply, worldToolChoice). SillyTavern's request services hand back only the text
 *   and the reasoning of a reply, so the world's call is read from the reply as the backend sent it; and
 *   SillyTavern turns tool_choice into Claude's form only from a word.
 */
import { ctx, g, type ChatMessage, type ToolDef, type ToolHost } from './env';
import { plan, redo, undo, LEDGER, RECORDS, type Change, type Entry } from './history';
import { CHANGED, collectChanges, keepOnMessage, REVERTED } from './store';
import type { WorldReply } from './world';

/** SillyTavern's ToolManager.RECURSE_LIMIT: the rounds of tool calls it carries out in one reply */
export const ROUNDS = 5;
/** added to the results of the last round a reply can have */
export const LAST_ROUND = '【这次回复的工具调用到此为止：照以上结果写正文，不再调用工具】';

/** every change seen on a message, by id: undoing needs the changes of messages that are gone */
const known = new Map<string, Change>();
/** the changes of this step's tool calls, until SillyTavern adds the step's tool message */
let pending: Change[] = [];
let replying = false, afterTools = false, rounds = 0, noticed = false;
/** {{骇夜状态}} as this reply first read it */
let frozen: string | undefined;

function swipes(m: ChatMessage): Array<[number, Record<string, unknown> | undefined]> {
  const v = m.variables;
  if (Array.isArray(v)) return v.map((x, i) => [i, x]);
  if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => [Number(k), x]);
  return [];
}

/** Learns the changes on the messages; returns those of the swipes shown, in the chat's order. */
function scan(): Change[] {
  const present: Change[] = [];
  for (const m of ctx().chat) {
    for (const [i, vars] of swipes(m)) {
      const list = vars?.[RECORDS];
      if (!Array.isArray(list)) continue;
      for (const c of list as Change[]) {
        if (!c?.id) continue;
        known.set(c.id, c);
        if (i === (m.swipe_id ?? 0)) present.push(c);
      }
    }
  }
  return present;
}

/** Makes the changes in effect those on the messages (history.ts, plan). */
async function settle(): Promise<void> {
  const present = scan();
  const onMessages = new Set([...present.map(c => c.id), ...pending.map(c => c.id)]);
  let changed = false;
  await g.updateVariablesWith(vars => {
    const ledger = Array.isArray(vars[LEDGER]) ? (vars[LEDGER] as Entry[]) : undefined;
    const p = plan(ledger, present, pending.map(c => c.id));
    const set = (name: string, value: unknown) => { if (value === undefined) delete vars[name]; else vars[name] = value; };
    for (const e of p.revert) {
      const c = typeof e === 'string' ? known.get(e) : e;
      // a change not known here (its message went before this page was opened) cannot be undone, nor the ones before it
      if (!c) break;
      set(c.v, undo(vars[c.v], c.ops));
      changed = true;
    }
    for (const c of p.apply) { set(c.v, redo(vars[c.v], c.ops)); changed = true; }
    // a change that stays in effect after its message went is kept whole, to be undone later
    vars[LEDGER] = p.ledger.map(e => (typeof e === 'string' && !onMessages.has(e) && known.has(e) ? known.get(e)! : e));
    return vars;
  }, { type: 'chat' });
  if (changed) {
    void g.eventEmit(REVERTED);
    void g.eventEmit(CHANGED);
  }
}

let settling: Promise<void> = Promise.resolve();
/** settle, one at a time */
function reconcile(): Promise<void> {
  settling = settling.then(settle).catch(err => console.error('[骇夜] 撤销改动失败', err));
  return settling;
}

async function keepPending() {
  const changes = pending;
  pending = [];
  for (const c of changes) known.set(c.id, c);
  await keepOnMessage(changes, ctx().chat.length - 1);
}

/** The tools as SillyTavern runs them: their changes collected, the last round's results ending with LAST_ROUND. */
export function stTools(tools: ToolDef[]): ToolDef[] {
  return tools.map(t => ({
    ...t,
    action: async (args: unknown, host?: ToolHost) => {
      collectChanges(pending);
      try {
        const out = await t.action(args, host);
        if (!replying || rounds + 1 < ROUNDS || noticed) return out;
        noticed = true;
        return `${typeof out === 'string' ? out : JSON.stringify(out)}\n\n${LAST_ROUND}`;
      } finally {
        collectChanges(undefined);
        // called outside a reply (/tools-invoke): no tool message follows, the changes go on the last message
        if (!replying && pending.length) await keepPending();
      }
    },
  }));
}

/** {{骇夜状态}}: worked out once a reply, while one is being written. */
export function nowOnce(work: () => string): string {
  if (!replying) return work();
  return (frozen ??= work());
}

/** The tool_choice that makes the world's model call its tool, in the form SillyTavern hands on for the source. */
export function worldToolChoice(source: string | undefined, name: string): unknown {
  // SillyTavern makes Claude's tool_choice { type: <the word> }
  return source === 'claude' ? 'any' : { type: 'function', function: { name } };
}

/** The world's reply from what the backend sent (OpenAI-style, Claude, Gemini or Cohere), as worldReply reads it. */
export function worldReply(raw: unknown): WorldReply | null {
  const r = raw as any;
  if (!r || typeof r !== 'object') return typeof raw === 'string' ? { content: raw } : null;
  const msg = r.choices?.[0]?.message;
  if (msg) {
    return {
      content: typeof msg.content === 'string' ? msg.content : '',
      reasoning: msg.reasoning_content ?? msg.reasoning ?? '',
      tool_calls: Array.isArray(msg.tool_calls) ? msg.tool_calls : undefined,
    };
  }
  if (Array.isArray(r.content)) {
    const blocks = r.content as Array<{ type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }>;
    return {
      content: blocks.filter(b => b.type === 'text').map(b => b.text ?? '').join(''),
      reasoning: blocks.filter(b => b.type === 'thinking').map(b => b.thinking ?? '').join(''),
      tool_calls: blocks.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, function: { name: b.name, arguments: b.input } })),
    };
  }
  const parts = r.responseContent?.parts ?? r.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return {
      content: parts.filter((p: any) => typeof p.text === 'string' && !p.thought).map((p: any) => p.text).join(''),
      reasoning: parts.filter((p: any) => p.thought && typeof p.text === 'string').map((p: any) => p.text).join(''),
      tool_calls: parts.filter((p: any) => p.functionCall).map((p: any) => ({ function: { name: p.functionCall.name, arguments: p.functionCall.args } })),
    };
  }
  if (r.message && typeof r.message === 'object') {
    const calls = r.message.tool_calls;
    const text = Array.isArray(r.message.content) ? r.message.content.map((c: any) => c.text ?? '').join('') : r.message.content;
    return { content: typeof text === 'string' ? text : '', tool_calls: Array.isArray(calls) ? calls : calls ? [calls] : undefined };
  }
  return null;
}

/** Sets up what SillyTavern needs. */
export function setupST(): void {
  const ev = g.tavern_events;
  g.eventOn(ev.GENERATION_STARTED, (type?: string, _options?: unknown, dryRun?: boolean) => {
    if (dryRun || type === 'quiet') return;
    // the next step of the same reply, after its tool calls
    if (replying && afterTools) { afterTools = false; return; }
    replying = true;
    afterTools = false;
    rounds = 0;
    noticed = false;
    frozen = undefined;
  });
  g.eventOn(ev.TOOL_CALLS_PERFORMED, async () => {
    rounds++;
    afterTools = true;
    noticed = false;
    await keepPending();
  });
  const end = async () => {
    replying = false;
    afterTools = false;
    frozen = undefined;
    if (pending.length) await keepPending();
  };
  g.eventOn(ev.GENERATION_ENDED, end);
  g.eventOn(ev.GENERATION_STOPPED, end);
  // past the last round SillyTavern would drop the call: the model writes instead
  g.eventOn(ev.CHAT_COMPLETION_SETTINGS_READY, (data: { tools?: unknown[]; tool_choice?: unknown }) => {
    if (replying && rounds >= ROUNDS && Array.isArray(data?.tools) && data.tools.length) data.tool_choice = 'none';
  });
  for (const name of [ev.MESSAGE_DELETED, ev.MESSAGE_SWIPED, ev.MESSAGE_SWIPE_DELETED, ev.CHAT_CHANGED]) {
    if (name) g.eventOn(name, () => reconcile());
  }
  // a button's change, kept on the last message by the interface's script: learnt before that message can go
  g.eventOn(CHANGED, () => { scan(); });
  void reconcile();
}

/** Says once a session when the connection cannot call tools, without which the card cannot be played. */
export function warnNoTools(): void {
  let can: boolean | undefined;
  try { can = ctx().isToolCallingSupported?.(); } catch { /* unknown */ }
  if (can !== false || sessionStorage.getItem('hy-no-tools')) return;
  sessionStorage.setItem('hy-no-tools', '1');
  g.toastr.warning('骇夜要用工具调用：在「AI 响应配置」里勾选「启用函数调用」，连接的「提示词后处理」不选带 no tools 的项，并使用能调用工具的聊天补全模型。', '骇夜');
}
