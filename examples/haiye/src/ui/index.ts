/**
 * The 骇夜·界面 script: the HUD at the top left (minimap, panel buttons, time, condition), the floating
 * windows, the action list above the input box, the notes when something is found, and the system's
 * notices. It draws from the chat variable and redraws when it changes: after the engine's tools (an
 * event), and after anything else that can change it (a regenerate undoing tool calls, the variables
 * edited by hand), which a light poll catches.
 *
 * It also lends the opening page in the first message (built from src/opening/) what it needs to make the
 * character, as the Tavern Helper global 骇夜开局.
 */
import { BOOK, type GameData } from '../data';
import { Engine, YOU } from '../engine';
import { $, g, win } from '../env';
import { CHANGED, gameData, loadState, reloadData, saveRecorded, saveState } from '../store';
import { emptyState, type GameState, type PlayerProfile } from '../state';
import { addStyle } from '../theme';
import { catchSend, drawActions, queueAction, unqueue } from './actions';
import { UI_CSS } from './css';
import { hudHtml, PANELS, toast } from './hud';
import { showDeath, showSettlement } from './notices';
import { charBody, clueBody, itemBody, logBody, mapBody, shopBody, type Ui } from './panels';
import { closeAllWindows, defineWindow, drawWindow, drawWindows, fitWindows, isOpen, onWindowsChange, openWindow, openWindows, toggleWindow } from './windows';

const RETRY = '（从副本入口重来）';
export const START = '（开始游戏）';

let data: GameData | undefined;
let lastKey = '', busy = false;
/** notices the player closed in this chat, so a redraw does not bring them back */
let deathSeen = '';

const ui: Ui = { data: undefined as unknown as GameData, state: loadState, sel: {}, fresh: new Set() };

function chatId(): string {
  try { return String(g.SillyTavern.getContext().chatId ?? ''); } catch { return ''; }
}

// ———————————————————————————— what is new: red dots on the buttons, 新 in the windows

interface Seen { clues: string[]; items: string[]; people: string[] }
const seenKey = () => `hy-seen:${chatId()}`;
function current(s: GameState) {
  return {
    clues: [...s.rules.map(r => `规则:${r}`), ...s.clues],
    items: (s.carry[YOU]?.items ?? []).map(h => `物:${h.id}`),
    people: Object.entries(s.people).filter(([id, st]) => id !== YOU && st.met).map(([id]) => id),
  };
}
function loadSeen(s: GameState): Seen {
  try {
    const raw = win().localStorage.getItem(seenKey());
    if (raw) return JSON.parse(raw);
  } catch { /* none kept */ }
  // a chat opened for the first time here: what is already there is not new
  const all = current(s);
  saveSeen(all);
  return all;
}
function saveSeen(x: Seen) { try { win().localStorage.setItem(seenKey(), JSON.stringify(x)); } catch { /* private mode */ } }
const PANEL_OF: Record<string, keyof Seen> = { 线索: 'clues', 物品: 'items', 角色: 'people' };
function unseen(s: GameState, panel: string): string[] {
  const k = PANEL_OF[panel];
  if (!k) return [];
  const seen = new Set(loadSeen(s)[k]);
  return current(s)[k].filter(x => !seen.has(x));
}
function markSeen(s: GameState, panel: string) {
  const k = PANEL_OF[panel];
  if (!k) return;
  const x = loadSeen(s);
  x[k] = [...new Set([...x[k], ...current(s)[k]])];
  saveSeen(x);
}
function dots(s: GameState | undefined): Set<string> {
  const out = new Set<string>();
  if (!s?.player) return out;
  for (const p of PANELS) if (!isOpen(p) && unseen(s, p).length) out.add(p);
  return out;
}

// ———————————————————————————— the notes when something is found

let before: { chat: string; s: GameState } | undefined;
let quietItems = false;
function notes(s: GameState | undefined) {
  const chat = chatId();
  if (!s || !data || s.phase === 'creation' || !before || before.chat !== chat || before.s.module !== s.module) {
    before = s ? { chat, s } : undefined;
    return;
  }
  const p = before.s, e = new Engine(data, s), m = e.mod;
  for (const r of s.rules.filter(x => !p.rules.includes(x))) toast('看 到 规 则', `「${(m.rules ?? []).find(x => x.id === r)?.text ?? r}」`, '线索', open);
  for (const c of s.clues.filter(x => !p.clues.includes(x))) toast('获 得 线 索', c.startsWith('·') ? c.slice(1) : (m.clues ?? []).find(x => x.id === c)?.name ?? c, '线索', open);
  if (!quietItems) {
    const had = (id: string) => (p.carry[YOU]?.items ?? []).filter(h => h.id === id).reduce((n, h) => n + h.qty, 0);
    const now = new Map<string, number>();
    for (const h of s.carry[YOU]?.items ?? []) now.set(h.id, (now.get(h.id) ?? 0) + h.qty);
    for (const [id, n] of now) if (n > had(id)) toast('获 得', `${id}${n - had(id) > 1 ? `×${n - had(id)}` : ''}`, '物品', open);
  }
  quietItems = false;
  for (const [id, st] of Object.entries(s.people)) if (id !== YOU && st.met && !p.people[id]?.met) toast('见 到', e.shown(id), '角色', open);
  before = { chat, s };
}

// ———————————————————————————— drawing

function open(name: string) {
  const s = loadState();
  if (s && PANEL_OF[name]) {
    for (const k of unseen(s, name)) ui.fresh.add(k);
    markSeen(s, name);
  }
  openWindow(name);
}

function mount() {
  $('#hy-hud,#hy-actions,.hy-win').remove();
  addStyle('hy-ui-style', UI_CSS);
  $('body').append('<div id="hy-hud" class="hy"><div id="hy-hud-main"></div><div id="hy-toasts"></div></div>');
  defineWindow('角色', { title: '角色', glyph: '角', width: 580, body: () => charBody(ui) });
  defineWindow('地图', { title: '地图', glyph: '图', width: 490, body: () => mapBody(ui), after: centreMap });
  defineWindow('物品', { title: '物品', glyph: '物', width: 400, body: () => itemBody(ui) });
  defineWindow('线索', { title: '线索', glyph: '线', width: 430, body: () => clueBody(ui) });
  defineWindow('记录', { title: '记录', glyph: '记', width: 450, body: () => logBody(ui), after: el => { const b = el.querySelector<HTMLElement>('.hy-wb'); if (b && !b.dataset.scrolled) { b.scrollTop = b.scrollHeight; b.dataset.scrolled = '1'; } } });
  defineWindow('售卖机', { title: '售卖机', glyph: '售', width: 540, body: () => shopBody(ui) });
  onWindowsChange(() => {
    for (const k of [...ui.fresh]) {
      const panel = k.startsWith('物:') ? '物品' : '线索';
      if (!isOpen(panel)) ui.fresh.delete(k);
    }
    const s = loadState();
    $('#hy-hud-main').html(hudHtml(data, s, dots(s), new Set(openWindows())));
  });
  const $doc = $(win().document);
  $doc.on('click.hy', '#hy-hud [data-open]', function (this: HTMLElement) {
    const name = String($(this).data('open'));
    if ($(this).hasClass('hy-disc')) open(name);
    else if (isOpen(name)) toggleWindow(name);
    else open(name);
  });
  $doc.on('click.hy', '.hy-win [data-q]', async function (this: HTMLElement) {
    ui.sel.picker = undefined;
    await queueAction(String($(this).data('q')));
  });
  $doc.on('click.hy', '.hy-win [data-pick]', function (this: HTMLElement) {
    const v = String($(this).data('pick'));
    ui.sel.picker = ui.sel.picker === v ? undefined : v;
    drawWindows();
    if (v.startsWith('talk:')) $('.hy-win [data-talk-input]').trigger('focus');
  });
  $doc.on('click.hy', '.hy-win [data-char]', function (this: HTMLElement) { ui.sel.char = String($(this).data('char')); drawWindow('角色'); });
  $doc.on('click.hy', '.hy-win .hy-plan [data-room]', function (this: Element) { ui.sel.room = this.getAttribute('data-room') ?? undefined; ui.sel.picker = undefined; drawWindow('地图'); });
  $doc.on('click.hy', '.hy-win [data-area]', function (this: HTMLElement) { ui.sel.area = String($(this).data('area')); ui.sel.room = undefined; drawWindow('地图'); });
  $doc.on('click.hy', '.hy-win [data-item]', function (this: HTMLElement) { ui.sel.item = Number($(this).data('item')); ui.sel.picker = undefined; drawWindow('物品'); });
  $doc.on('click.hy', '.hy-win [data-clue-at]', function (this: HTMLElement) { ui.sel.clueAt = String($(this).attr('data-clue-at')); drawWindow('线索'); });
  $doc.on('click.hy', '.hy-win [data-log-kind]', function (this: HTMLElement) { ui.sel.logKind = String($(this).data('log-kind')); drawWindow('记录'); });
  $doc.on('click.hy', '.hy-win [data-shop]', () => openWindow('售卖机'));
  $doc.on('click.hy', '.hy-win [data-shop-kind]', function (this: HTMLElement) { ui.sel.shopKind = String($(this).data('shop-kind')); drawWindow('售卖机'); });
  $doc.on('input.hy', '.hy-win [data-shop-query]', function (this: HTMLInputElement) { ui.sel.shopQuery = this.value; drawWindow('售卖机'); });
  $doc.on('click.hy', '.hy-win [data-buy]', function (this: HTMLElement) {
    const qty = Math.max(1, Math.min(99, Number($(this).siblings('input').val()) || 1));
    void buy(String($(this).data('buy')), qty);
  });
  const talk = async (el: HTMLElement) => {
    const $w = $(el).closest('.hy-win'), id = String($w.find('[data-talk]').data('talk')), text = String($w.find('[data-talk-input]').val() ?? '').trim();
    if (!text || !data) return;
    const s = loadState();
    const name = s ? new Engine(data, s).shown(id) : id;
    ui.sel.picker = undefined;
    await queueAction(`对${name}说：「${text}」`);
  };
  $doc.on('click.hy', '.hy-win [data-talk]', function (this: HTMLElement) { void talk(this); });
  $doc.on('keydown.hy', '.hy-win [data-talk-input]', function (this: HTMLElement, ev: KeyboardEvent) { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); void talk(this); } });
  $doc.on('click.hy', '#hy-actions [data-unqueue]', function (this: HTMLElement) { void unqueue(Number($(this).data('unqueue'))); });
}

/** The map window opens with the player's room in view. */
function centreMap(el: HTMLElement) {
  const box = el.querySelector<HTMLElement>('[data-plan]'), here = box?.querySelector<SVGGElement>('.hy-room.here rect');
  if (!box || !here || box.dataset.centred) return;
  box.dataset.centred = '1';
  const x = Number(here.getAttribute('x')), y = Number(here.getAttribute('y'));
  box.scrollLeft = Math.max(0, x - box.clientWidth / 2 + 40);
  box.scrollTop = Math.max(0, y - box.clientHeight / 2 + 30);
}

/** Redraws what changed; `force` also when the state did not. */
function draw(force = false) {
  const s = loadState();
  const key = JSON.stringify(s ?? null) + (data ? '' : '…');
  if (!force && key === lastKey) return;
  lastKey = key;
  if (!data) return;
  ui.data = data;
  notes(s);
  $('#hy-hud-main').html(hudHtml(data, s, dots(s), new Set(openWindows())));
  drawActions(s);
  if (!s?.player) closeAllWindows();
  else drawWindows();
  notices(s);
}

function notices(s: GameState | undefined) {
  const chat = chatId();
  if (s?.phase !== 'dead') $('#hy-dead').remove();
  if (!s?.settlement || s.settlement.shown) $('#hy-settle').remove();
  if (s?.settlement && !s.settlement.shown && !busy) {
    showSettlement(s, async () => {
      await act(e => { if (e.s.settlement) e.s.settlement.shown = true; }, { quiet: true });
    });
  }
  if (s?.phase === 'dead' && !busy && deathSeen !== `${chat}:${s.log[0]?.t ?? ''}`) {
    deathSeen = `${chat}:${s.log[0]?.t ?? ''}`;
    showDeath(s, s.checkpoint ? retry : undefined, () => {});
  }
}

/**
 * Runs an engine action from a button on the saved state, saves it recorded on the last message, and
 * redraws. Refused while a reply is being written, so it cannot cross the model's own tool calls.
 */
async function act(run: (e: Engine) => void, opts: { quiet?: boolean } = {}): Promise<Engine | undefined> {
  if (busy && !opts.quiet) { g.toastr.warning('等这段回复写完再操作。', '骇夜'); return undefined; }
  const s = loadState();
  if (!s || !data) return undefined;
  const e = new Engine(data, s);
  run(e);
  if (!e.refused) await saveRecorded(s);
  draw(true);
  return e;
}

/** The vending machine: the engine buys at once; the action list tells the model with the next message. */
async function buy(id: string, qty: number) {
  const item = data?.catalog.items.find(i => i.id === id);
  if (!item) return;
  const price = Math.round(item.price * qty * 100) / 100;
  quietItems = true;
  const e = await act(x => {
    x.buy(id, qty);
    if (!x.refused) (x.s.queue ??= []).push({ text: `在售卖机买了${id}${qty > 1 ? `×${qty}` : ''}（${price}元）`, done: true });
  });
  if (!e) { quietItems = false; return; }
  if (e.refused) { quietItems = false; g.toastr.warning(e.result().replace(/^【未执行】/, ''), '售卖机'); return; }
  toast('买 到', `${id}${qty > 1 ? `×${qty}` : ''}　−¥${price}`, '物品', open);
}

async function retry() {
  const s = loadState();
  if (!s?.checkpoint || !data) return;
  const back = JSON.parse(s.checkpoint) as GameState;
  back.checkpoint = s.checkpoint;
  if (back.settlement) back.settlement.shown = true;
  await saveRecorded(back);
  draw(true);
  await g.triggerSlash(`/send ${RETRY}|/trigger`);
}

/** What the opening page in the first message uses: the rules for making a character, and making it. */
function lendOpening() {
  g.initializeGlobal?.('骇夜开局', {
    roles: () => data?.roles,
    started: () => { const s = loadState(); return !!s && s.phase !== 'creation'; },
    /** Makes the character. Not recorded on a message: the opening message is deleted right after. */
    async create(p: PlayerProfile): Promise<string | undefined> {
      if (!data) return '资料还在载入，稍等再点。';
      const s = loadState() ?? emptyState();
      const e = new Engine(data, s);
      e.createCharacter(p);
      if (e.refused) return e.result().replace(/^【未执行】/, '');
      await saveState(s);
      draw(true);
      return undefined;
    },
  });
}

$(async () => {
  mount();
  try {
    data = await gameData();
  } catch (err) {
    console.error('[骇夜]', err);
    g.toastr.error(String((err as Error)?.message ?? err), `${BOOK}：资料载入失败`);
  }
  lendOpening();
  draw(true);
  const ev = g.tavern_events;
  const undoSend = catchSend();
  g.eventOn(CHANGED, () => draw());
  g.eventOn(ev.GENERATION_STARTED, () => { busy = true; });
  for (const name of [ev.GENERATION_ENDED, ev.GENERATION_STOPPED]) g.eventOn(name, () => { busy = false; draw(true); });
  for (const name of [ev.MESSAGE_SWIPED, ev.MESSAGE_DELETED, ev.MESSAGE_RECEIVED, ev.CHAT_CHANGED]) if (name) g.eventOn(name, () => setTimeout(() => draw(), 200));
  if (ev.CHAT_CHANGED) g.eventOn(ev.CHAT_CHANGED, () => { closeAllWindows(); ui.sel = {}; ui.fresh.clear(); before = undefined; });
  if (ev.WORLDINFO_UPDATED) g.eventOn(ev.WORLDINFO_UPDATED, async () => { reloadData(); try { data = await gameData(); draw(true); } catch { /* keep the old data */ } });
  // what no event reports: a rollback of tool changes, variables edited by hand
  const timer = setInterval(() => draw(), 1500);
  $(win()).on('resize.hy', fitWindows);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    undoSend();
    $(win().document).off('.hy');
    $(win()).off('.hy');
    $('#hy-hud,#hy-actions,.hy-win,#hy-settle,#hy-dead,#hy-ui-style').remove();
  });
});

