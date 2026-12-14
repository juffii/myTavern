/**
 * The action list: what the player picked in the windows (去厨房, 对蒋明燃说：「……」, 拿起尖刀), shown
 * above the input box in the order picked, each removable. It is kept in the state (queue) and goes with
 * the player's next message, typed or not: on send, the list is added to the message as a block
 *
 *   <行动>
 *   ▸ 去厨房
 *   ✓ 在售卖机买了压缩饼干×3（60元）
 *   </行动>
 *
 * which the model reads in order (✓: the engine has done it already) and the card's regexes show under
 * the message as tags. The send button and Enter are caught before the page's own handlers, which then
 * send the box's text as they always do.
 */
import { YOU } from '../engine';
import { $, ctx, win } from '../env';
import { editState, loadState } from '../store';
import type { GameState } from '../state';
import { esc } from '../theme';

/** Whether the player can do anything: in play and alive. */
export const canAct = (s: GameState | undefined): boolean => s?.phase === 'play' && !!s.people[YOU]?.alive;

/** Checked out: the story is over. */
function overHtml(): string {
  return '<div class="hy-ql hy-wait"><div class="hy-qh"><span>已 退 房</span><span>故事在这里结束了</span></div></div>';
}

export function actionsHtml(s: GameState | undefined): string {
  if (s?.phase === 'dead') return overHtml();
  const q = canAct(s) ? s!.queue ?? [] : [];
  if (!q.length) return '';
  let n = 0;
  return `<div class="hy-ql"><div class="hy-qh"><span>行 动 列 表</span><span>按发送交给模型；输入框里可以再写别的，也可以空着</span></div>
    <div class="hy-qa">${q.map((x, i) => x.done
      ? `<span class="hy-qc done" title="已经办好，发送时告诉模型">✓ ${esc(x.text)}</span>`
      : `<span class="hy-qc"><span class="hy-qn">${++n}</span>${esc(x.text)}<button data-unqueue="${i}" title="不做了" aria-label="去掉">✕</button></span>`).join('')}</div></div>`;
}

/** Shows the list above the input box (where the page puts its own notices), or takes it away. */
export function drawActions(s: GameState | undefined) {
  const html = actionsHtml(s);
  let $box = $('#hy-actions');
  if (!html) { $box.remove(); return; }
  if (!$box.length) {
    $('#send_form').before('<div id="hy-actions" class="hy"></div>');
    $box = $('#hy-actions');
  }
  if ($box.html() !== html) $box.html(html);
}

/** Adds an action to the list; with `go`, the walk there first, unless the list's last walk already goes there. */
export async function queueAction(text: string, go?: string) {
  await editState(s => {
    const q = (s.queue ??= []);
    const walk = go ? `去${go}` : '';
    if (walk && [...q].reverse().find(x => x.text.startsWith('去'))?.text !== walk) q.push({ text: walk });
    q.push({ text });
  });
}
export async function unqueue(i: number) {
  await editState(s => { s.queue?.splice(i, 1); });
}

/** Whether this Enter sends, by the page's setting (0 auto: not on a phone, 1 always, 2 Ctrl+Enter). */
function enterSends(ev: KeyboardEvent): boolean {
  let mode = 0;
  try { mode = Number((ctx() as unknown as { powerUserSettings?: { send_on_enter?: number } }).powerUserSettings?.send_on_enter ?? 0); } catch { /* the default */ }
  const phone = win().matchMedia('(pointer: coarse)').matches;
  if (mode === 2 || (mode === 0 && phone)) return ev.ctrlKey;
  return !ev.shiftKey && !ev.ctrlKey;
}

/** Puts the list into the box just before the page sends it, and empties the list. */
function attach() {
  const s = loadState(), q = s?.queue ?? [];
  if (!q.length || !canAct(s)) return;
  const ta = win().document.getElementById('send_textarea') as HTMLTextAreaElement | null;
  if (!ta || ta.value.trimStart().startsWith('/')) return;
  const block = `<行动>\n${q.map(x => `${x.done ? '✓' : '▸'} ${x.text}`).join('\n')}\n</行动>`;
  ta.value = ta.value.trim() ? `${ta.value.trimEnd()}\n${block}` : block;
  void editState(st => { st.queue = []; });
}

/** Catches the send button and Enter ahead of the page; returns the undo for the page going away. */
export function catchSend(): () => void {
  const doc = win().document;
  const onClick = (ev: MouseEvent) => { if ((ev.target as Element | null)?.closest?.('#send_but')) attach(); };
  const onKey = (ev: KeyboardEvent) => {
    if ((ev.target as HTMLElement | null)?.id !== 'send_textarea' || ev.key !== 'Enter' || ev.isComposing) return;
    if (enterSends(ev)) attach();
  };
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKey, true);
  return () => { doc.removeEventListener('click', onClick, true); doc.removeEventListener('keydown', onKey, true); };
}

