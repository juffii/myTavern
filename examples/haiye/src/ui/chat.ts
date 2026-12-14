/**
 * Tool calls in the chat. The card's calls are the GM's work, their arguments and results full of what the
 * player has not found yet: each shows as a quiet line of what it did (calls.ts), which opens on nothing.
 *
 * SillyTavern keeps each step of a reply as messages of their own: what the model wrote in the step (often
 * nothing but its thinking), then a message of the step's tool calls ("Tool calls: …", which opens on their
 * arguments and results as JSON), then the next step. Here a reply reads as one message: only its first piece
 * shows the avatar, the name and the time, the pieces after it follow on without them (their buttons show on
 * hover), a piece with no text keeps only its thinking, and the message of the calls is their lines.
 *
 * myTavern draws a reply as one message itself, and its calls as boxes in the look the user chose (the one
 * running open on its arguments). Here the boxes give way to the lines, a step's thinking in them to a fold of
 * its own, and the call running shows as a line under the text, as the engine says (CALLING). Calls the user
 * chose to hide stay hidden.
 */
import { CALLING, callLine } from '../calls';
import { $, ctx, g, inMyTavern, win, type ChatMessage } from '../env';
import { addStyle } from '../theme';

const LINE_CSS = `
#chat .mes .hy-calls,#chat .mes .hy-call-lives{text-align:start}
#chat .hy-call-line{padding:2px 0;font-size:calc(var(--mainFontSize,15px) * .85);opacity:.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#chat .hy-call-live{animation:hy-call-pulse 1.6s ease-in-out infinite}
@keyframes hy-call-pulse{50%{opacity:.25}}
`;

const ST_CSS = `
#chat .mes.hy-r .mes_text:empty{display:none}
#chat .mes.hy-cont{padding-top:0}
#chat .mes.hy-cont .mesAvatarWrapper .avatar{visibility:hidden;height:0!important;min-height:0;overflow:hidden}
#chat .mes.hy-cont .mesAvatarWrapper .mesIDDisplay,#chat .mes.hy-cont .mesAvatarWrapper .mes_timer,#chat .mes.hy-cont .mesAvatarWrapper .tokenCounterDisplay{display:none}
#chat .mes.hy-cont .ch_name{position:absolute;top:0;right:10px;z-index:3}
#chat .mes.hy-cont .ch_name>.flex-container.flex1{display:none}
#chat .mes.hy-cont .mes_buttons{opacity:0;transition:opacity .15s}
#chat .mes.hy-cont:hover .mes_buttons,#chat .mes.hy-cont .mes_buttons:focus-within{opacity:1}
#chat .mes.hy-call{padding:3px 10px!important}
#chat .mes.hy-call .mes_text,#chat .mes.hy-call .mes_reasoning_details{display:none}
#chat .mes.hy-call .mes_block{margin-left:var(--avatar-base-width,50px)}
`;

const BOXES = ':is(.mt_process,.mt_cc,.mt_st)';
const MT_CSS = `
#chat .mes .mt_agent>${BOXES},#chat .mes .mes_text>${BOXES}{display:none}
#chat .mes.hy-call .mes_text{display:none}
#chat .mes .hy-calls{margin:2px 0}
#chat .hy-think>summary{display:inline-flex;align-items:center;gap:.4em;padding:3px 0;cursor:pointer;list-style:none;color:var(--mt-muted,inherit);font-size:calc(var(--mainFontSize,15px) * .85);transition:color .15s}
#chat .hy-think>summary::-webkit-details-marker{display:none}
#chat .hy-think>summary:hover,#chat .hy-think[open]>summary{color:var(--SmartThemeBodyColor)}
#chat .hy-think>summary>i{font-size:.7em;opacity:.7;transition:transform .15s}
#chat .hy-think[open]>summary>i{transform:rotate(90deg)}
#chat .hy-think>div{margin:4px 0 10px;padding:.6em .9em;max-height:320px;overflow:auto;border:1px solid var(--mt-line,rgba(127,127,127,.2));border-radius:12px;background-color:color-mix(in srgb,var(--SmartThemeBlurTintColor,#000) 30%,transparent);font-size:calc(var(--mainFontSize,15px) * .85)}
`;

/** A call as the chat keeps it: ST's tool_invocations, or myTavern's record of the calls (audit). */
interface Call { name: string; args: unknown; failed: boolean }

function callsOf(m: ChatMessage | undefined): Call[] {
  const audit = (m?.extra as { mytavern?: { audit?: Array<{ name?: string; args?: unknown; error?: string; status?: string }> } } | undefined)?.mytavern?.audit;
  if (Array.isArray(audit) && audit.length) {
    return audit.map(c => ({ name: String(c.name ?? ''), args: c.args, failed: !!c.error && c.status !== 'cancelled' }));
  }
  const inv = m?.extra?.tool_invocations as Array<{ name?: string; parameters?: unknown; error?: boolean }> | undefined;
  return Array.isArray(inv) ? inv.map(i => ({ name: String(i.name ?? ''), args: i.parameters, failed: !!i.error })) : [];
}

function lineText(c: Call): string {
  let args: Record<string, any> | undefined;
  try { args = typeof c.args === 'string' ? JSON.parse(c.args) : (c.args as Record<string, any>); } catch { /* unreadable */ }
  const text = callLine(c.name, args) ?? (c.name || '工具');
  return c.failed ? `${text} · 出错` : text;
}

function lineEl(text: string, live = false): HTMLElement {
  const line = win().document.createElement('div');
  line.className = live ? 'hy-call-line hy-call-live' : 'hy-call-line';
  line.textContent = text;
  return line;
}

/** SillyTavern: how each message of the chat shows, by its index: a piece after a reply's first (cont), a tool call (call). */
function pieces(chat: ChatMessage[]) {
  const out = new Map<number, { cont?: boolean; call?: boolean; reply: number }>();
  // the reply's first message, and whether a tool call followed it
  let head = -1, called = false;
  chat.forEach((m, i) => {
    if (m.is_user) { head = -1; called = false; return; }
    if (Array.isArray(m.extra?.tool_invocations)) {
      out.set(i, { call: true, reply: head });
      called = true;
      return;
    }
    const narrator = (m.extra as { type?: string } | undefined)?.type === 'narrator';
    if (head >= 0 && called && !narrator) out.set(i, { cont: true, reply: head });
    else { head = i; called = false; }
  });
  // the first message of a reply with tool calls, which keeps its header but loses an empty text
  const heads = new Set([...out.values()].map(p => p.reply).filter(i => i >= 0));
  return { out, heads };
}

const drawn = new WeakMap<HTMLElement, string>();

/** The lines (and in myTavern the step's thinking) in a box after `after`; none when there are no calls. */
function drawCalls(el: HTMLElement, after: Element | null, calls: Call[], thinking = '') {
  let box = el.querySelector<HTMLElement>('.hy-calls');
  if (!calls.length || !after) { box?.remove(); return; }
  const lines = calls.map(lineText);
  const key = `${lines.join('\n')}\u0000${thinking}`;
  if (box && box.previousElementSibling !== after) { box.remove(); box = null; }
  if (box && drawn.get(box) === key) return;
  const doc = win().document;
  if (!box) {
    box = doc.createElement('div');
    box.className = 'hy-calls';
    after.after(box);
  }
  drawn.set(box, key);
  box.innerHTML = '';
  if (thinking) {
    const fold = doc.createElement('details');
    fold.className = 'hy-think';
    const summary = doc.createElement('summary');
    summary.append('思考过程');
    const arrow = doc.createElement('i');
    arrow.className = 'fa-solid fa-chevron-right';
    summary.append(arrow);
    const body = doc.createElement('div');
    body.innerHTML = thinking;
    fold.append(summary, body);
    box.append(fold);
  }
  for (const text of lines) box.append(lineEl(text));
}

function tagST(chat: ChatMessage[]) {
  const { out, heads } = pieces(chat);
  win().document.querySelectorAll<HTMLElement>('#chat > .mes[mesid]').forEach(el => {
    const i = Number(el.getAttribute('mesid'));
    const p = out.get(i);
    el.classList.toggle('hy-r', !!p || heads.has(i));
    el.classList.toggle('hy-cont', !!p?.cont);
    el.classList.toggle('hy-call', !!p?.call);
    drawCalls(el, el.querySelector('.mes_block > .mes_text'), p?.call ? callsOf(chat[i]) : []);
  });
}

function tagMT(chat: ChatMessage[]) {
  win().document.querySelectorAll<HTMLElement>('#chat > .mes[mesid]').forEach(el => {
    const calls = callsOf(chat[Number(el.getAttribute('mesid'))]);
    const floor = el.classList.contains('toolCall');
    el.classList.toggle('hy-call', floor);
    // a tool floor's calls are in its text, the record of a reply's other calls above it (.mt_agent)
    const box = floor ? el.querySelector(`.mes_text > ${BOXES}`) : el.querySelector(`.mt_agent:not(.mt_agent_live) > ${BOXES}`);
    const after = box ? (floor ? el.querySelector('.mes_block > .mes_text') : box.parentElement) : null;
    drawCalls(el, after, box ? calls : [], box?.querySelector('.mt_process_reasoning')?.innerHTML.trim() ?? '');
  });
}

function tag() {
  let chat: ChatMessage[];
  try { chat = ctx().chat; } catch { return; }
  if (inMyTavern()) tagMT(chat); else tagST(chat);
}

/** myTavern: the calls running now, as their lines (with what each says it is doing), under the reply being written. */
const running: Array<{ line: string; status?: string }> = [];

function drawLive() {
  const doc = win().document;
  doc.querySelectorAll('#chat .hy-call-lives').forEach(x => x.remove());
  if (!running.length) return;
  const shown = [...doc.querySelectorAll<HTMLElement>('#chat > .mes[mesid]')].filter(el => el.style.display !== 'none');
  const el = shown.at(-1);
  // calls the user hides stay hidden
  if (!el || el.dataset.mtRender === 'hidden') return;
  const box = doc.createElement('div');
  box.className = 'hy-call-lives';
  for (const r of running) box.append(lineEl(r.status ? `${r.line} · ${r.status}` : r.line, true));
  const live = el.querySelector('.mt_agent_live');
  if (live) live.after(box); else el.querySelector('.mes_block')?.append(box);
}

/** Sets the chat up; returns the undo for the page going away. */
export function setupChat(): () => void {
  const mt = inMyTavern();
  addStyle('hy-chat-style', LINE_CSS + (mt ? MT_CSS : ST_CSS));
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    win().requestAnimationFrame(() => {
      queued = false;
      tag();
      if (running.length && !win().document.querySelector('#chat .hy-call-lives')) drawLive();
    });
  };
  // messages added, removed or drawn again (a swipe, an edit, the chat opened): only #chat's own children
  const chatEl = win().document.getElementById('chat');
  const observer = chatEl ? new (win() as unknown as typeof globalThis).MutationObserver(soon) : undefined;
  if (chatEl) observer!.observe(chatEl, { childList: true });
  const timer = setInterval(tag, 2000);
  tag();
  if (mt) {
    g.eventOn(CALLING, (line: string, on: boolean, status?: string) => {
      const key = line || '……', at = running.findIndex(r => r.line === key);
      if (on && status !== undefined && at >= 0) running[at].status = status;
      else if (on) running.push({ line: key, status });
      else if (at >= 0) running.splice(at, 1);
      drawLive();
      soon();
    });
    const done = () => { running.length = 0; drawLive(); soon(); };
    for (const name of [g.tavern_events.GENERATION_ENDED, g.tavern_events.GENERATION_STOPPED, g.tavern_events.CHAT_CHANGED]) if (name) g.eventOn(name, done);
  }
  return () => {
    observer?.disconnect();
    clearInterval(timer);
    running.length = 0;
    $('#hy-chat-style,#chat .hy-calls,#chat .hy-call-lives').remove();
    $('#chat > .mes').removeClass('hy-r hy-cont hy-call');
  };
}
