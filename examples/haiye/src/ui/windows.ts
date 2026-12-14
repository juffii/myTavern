/**
 * The floating windows: one per panel (角色 地图 物品 线索 记录, and the vending machine), dragged by the
 * title bar and sized by the grip in the bottom right corner (a double click there gives back its own size),
 * several open at once, each where and as large as it was last left (kept in the browser). On a phone a window
 * is a panel over the whole chat, one at a time: a window opened from another (a card from the clues, the
 * vending machine from the map) goes back to it when it is closed.
 */
import { $, win } from '../env';
import { esc } from '../theme';

export interface WindowDef {
  /** its title, or how to tell it as things are now (the telephone: the phone's own name) */
  title: string | (() => string);
  /** the character on the round button and the title bar */
  glyph: string;
  width: number;
  /** the body, drawn again on every redraw */
  body(): string;
  /** after the body is drawn (wire inputs, scroll) */
  after?(el: HTMLElement): void;
}

/** A phone: narrow, or held sideways. The stylesheet has the same query. */
export const NARROW = '(max-width: 760px), (max-height: 500px) and (pointer: coarse)';
export const narrow = () => win().matchMedia(NARROW).matches;

const KEY = 'hy-windows';
/** over the chat and the HUD (2900), under myTavern's drawers (3000) and menus: they cover the game, not the other way */
const BASE_Z = 2910, TOP_Z = 2960;
let z = BASE_Z;
/** A window to the front; past TOP_Z the open windows are numbered again from BASE_Z, in the order they stand. */
function front(el: HTMLElement) {
  if (z >= TOP_Z) {
    const all = [...win().document.querySelectorAll<HTMLElement>('.hy-win')].filter(w => w !== el).sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex));
    z = BASE_Z;
    for (const w of all) w.style.zIndex = String(++z);
  }
  el.style.zIndex = String(++z);
}
const defs = new Map<string, WindowDef>();
const titleOf = (def: WindowDef) => (typeof def.title === 'function' ? def.title() : def.title);
const open = new Set<string>();
/** on a phone: the windows a window was opened from, the last one on top */
let behind: string[] = [];
let onChange: (() => void) | undefined;

/** where a window was left, and its size once it has been sized */
interface Spot { x: number; y: number; w?: number; h?: number }
const MIN_W = 260, MIN_H = 160;
function saved(): Record<string, Spot> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; }
}
function remember(name: string, change: Partial<Spot>) {
  const all = saved();
  all[name] = { ...(all[name] ?? home(name)), ...change };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private mode */ }
}
const home = (name: string): Spot => saved()[name] ?? { x: 236 + [...defs.keys()].indexOf(name) * 34, y: 56 + [...defs.keys()].indexOf(name) * 26 };
/** A window's size: the one it was left at, else its own width and as tall as what it shows. */
function size(el: HTMLElement, name: string) {
  const at = saved()[name];
  el.style.width = `${at?.w ?? defs.get(name)?.width ?? 400}px`;
  el.style.height = at?.h ? `${at.h}px` : '';
  if (at?.h && !narrow()) el.dataset.sized = '1';
  else delete el.dataset.sized;
}
/** The room inside a window that has been sized (to draw the map to fill it); none for one as tall as it shows. */
export function sizedBody(name: string): { width: number; height: number } | undefined {
  const body = win().document.querySelector<HTMLElement>(`.hy-win[data-win="${name}"][data-sized] .hy-wb`);
  return body && body.clientHeight > 0 ? { width: body.clientWidth, height: body.clientHeight } : undefined;
}

export function defineWindow(name: string, def: WindowDef) { defs.set(name, def); }
export const isOpen = (name: string) => open.has(name);
export const openWindows = () => [...open];
/** told when a window opens or closes (the HUD's buttons light up) */
export function onWindowsChange(fn: () => void) { onChange = fn; }

/**
 * Opens a window, or brings it to the front. On a phone it takes the place of the one open: `from` 'window'
 * (a link in a window) keeps that one to go back to, 'hud' (the HUD's buttons, a note) starts afresh.
 */
export function openWindow(name: string, from: 'window' | 'hud' = 'window') {
  const def = defs.get(name);
  if (!def) return;
  if (narrow()) {
    const others = [...open].filter(o => o !== name);
    behind = from === 'hud' ? [] : [...behind.filter(o => o !== name && !others.includes(o)), ...others];
    for (const other of others) closeWindow(other, true);
  }
  let $w = $(`.hy-win[data-win="${name}"]`);
  if (!$w.length) {
    const title = titleOf(def);
    $('body').append(`<div class="hy hy-win" data-win="${esc(name)}" role="dialog" aria-label="${esc(title)}">
      <div class="hy-wh"><span class="hy-wg">${esc(def.glyph)}</span><span class="hy-wt">${esc(title)}</span><button class="hy-wx" data-act="close-win" aria-label="关闭">✕</button></div>
      <div class="hy-wb"></div><div class="hy-wr" title="拖动调整大小，双击还原"></div></div>`);
    $w = $(`.hy-win[data-win="${name}"]`);
    const el = $w[0] as HTMLElement;
    const at = home(name);
    size(el, name);
    place(el, at.x, at.y);
    wire(el, name);
    open.add(name);
    drawWindow(name);
    onChange?.();
  }
  front($w[0] as HTMLElement);
}

/** Closes a window; on a phone the window it was opened from comes back, unless `quiet`. */
export function closeWindow(name: string, quiet = false) {
  $(`.hy-win[data-win="${name}"]`).remove();
  open.delete(name);
  if (quiet) return;
  const back = narrow() ? behind.pop() : undefined;
  if (back && defs.has(back)) openWindow(back, 'window');
  else onChange?.();
}

export function toggleWindow(name: string) {
  if (open.has(name)) {
    const el = $(`.hy-win[data-win="${name}"]`)[0] as HTMLElement | undefined;
    // a window under others comes to the front first
    if (el && Number(el.style.zIndex) < z) { front(el); return; }
    closeWindow(name);
  } else openWindow(name);
}

/** Draws a window's body again, keeping its scroll and what has focus. */
export function drawWindow(name: string) {
  const def = defs.get(name), el = $(`.hy-win[data-win="${name}"]`)[0] as HTMLElement | undefined;
  if (!def || !el) return;
  if (typeof def.title === 'function') {
    const title = def.title();
    el.setAttribute('aria-label', title);
    el.querySelector<HTMLElement>('.hy-wt')!.textContent = title;
  }
  const body = el.querySelector<HTMLElement>('.hy-wb')!;
  const scroll = body.scrollTop;
  const focused = win().document.activeElement as HTMLInputElement | null;
  const keep = focused && body.contains(focused) && focused.dataset.keep ? { key: focused.dataset.keep, value: focused.value, at: focused.selectionStart } : undefined;
  body.innerHTML = def.body();
  body.scrollTop = scroll;
  def.after?.(el);
  if (keep) {
    const again = body.querySelector<HTMLInputElement>(`[data-keep="${keep.key}"]`);
    if (again) { again.value = keep.value; again.focus(); if (keep.at !== null) again.setSelectionRange(keep.at, keep.at); }
  }
}
export function drawWindows() { for (const name of open) drawWindow(name); fitWindows(); }

/**
 * Each window ends above the action list, or the input box when there is none, wherever it stands; on a
 * phone it covers the chat. A window that was laid out for the other kind of screen is laid out again.
 */
export function fitWindows() {
  for (const el of win().document.querySelectorAll<HTMLElement>('.hy-win')) {
    const phone = narrow();
    if (phone !== (el.dataset.phone === '1')) {
      const name = el.dataset.win ?? '', at = home(name);
      size(el, name);
      place(el, at.x, at.y);
    } else fit(el);
  }
}
/** The chat's box: what a window covers on a phone. */
function chatBox(): { top: number; left: number; width: number; height: number } {
  const w = win(), d = w.document;
  const chat = d.getElementById('chat')?.getBoundingClientRect();
  if (chat && chat.height > 80) return { top: chat.top, left: chat.left, width: chat.width, height: chat.height };
  const top = (parseFloat(w.getComputedStyle(d.documentElement).getPropertyValue('--topBarBlockSize')) || 40);
  const below = (d.getElementById('hy-actions') ?? d.getElementById('send_form'))?.getBoundingClientRect().top ?? w.innerHeight;
  return { top, left: 0, width: w.innerWidth, height: Math.max(160, below - top) };
}
function fit(el: HTMLElement) {
  if (narrow()) {
    const box = chatBox();
    el.dataset.phone = '1';
    delete el.dataset.sized;
    el.style.left = `${box.left}px`;
    el.style.top = `${box.top}px`;
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;
    el.style.maxHeight = '';
    return;
  }
  delete el.dataset.phone;
  const d = win().document, below = d.getElementById('hy-actions') ?? d.getElementById('send_form');
  const limit = below?.getBoundingClientRect().top ?? win().innerHeight;
  el.style.maxHeight = `${Math.max(160, limit - el.getBoundingClientRect().top - 8)}px`;
}
export function closeAllWindows() { behind = []; for (const name of [...open]) closeWindow(name, true); onChange?.(); }

function place(el: HTMLElement, x: number, y: number) {
  if (narrow()) { fit(el); return; }
  const w = win(), top = (parseFloat(w.getComputedStyle(w.document.documentElement).getPropertyValue('--topBarBlockSize')) || 40) + 4;
  const nx = Math.max(0, Math.min(x, w.innerWidth - 120));
  const ny = Math.max(top, Math.min(y, w.innerHeight - 40));
  el.style.left = `${nx}px`;
  el.style.top = `${ny}px`;
  fit(el);
}

function wire(el: HTMLElement, name: string) {
  el.addEventListener('pointerdown', () => front(el), true);
  el.querySelector('[data-act="close-win"]')!.addEventListener('click', () => closeWindow(name));
  const head = el.querySelector<HTMLElement>('.hy-wh')!;
  head.addEventListener('pointerdown', ev => {
    if (narrow() || (ev.target as HTMLElement).closest('button')) return;
    const r = el.getBoundingClientRect(), dx = ev.clientX - r.left, dy = ev.clientY - r.top;
    head.setPointerCapture(ev.pointerId);
    const move = (e: PointerEvent) => place(el, e.clientX - dx, e.clientY - dy);
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      remember(name, { x: parseFloat(el.style.left), y: parseFloat(el.style.top) });
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
  });
  // the grip: as large as it is dragged, inside the screen and above the action list; drawn again at the new size
  const grip = el.querySelector<HTMLElement>('.hy-wr')!;
  grip.addEventListener('pointerdown', ev => {
    if (narrow()) return;
    ev.preventDefault();
    // sizes as laid out, not as drawn (a window popping up is drawn a little smaller)
    const left = el.getBoundingClientRect().left, w0 = el.offsetWidth, h0 = el.offsetHeight, sx = ev.clientX, sy = ev.clientY;
    grip.setPointerCapture(ev.pointerId);
    el.dataset.sized = '1';
    el.classList.add('hy-sizing');
    const move = (e: PointerEvent) => {
      el.style.width = `${Math.round(Math.max(MIN_W, Math.min(win().innerWidth - left - 8, w0 + e.clientX - sx)))}px`;
      el.style.height = `${Math.round(Math.max(MIN_H, h0 + e.clientY - sy))}px`;
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      el.classList.remove('hy-sizing');
      el.style.height = `${el.offsetHeight}px`;
      remember(name, { w: el.offsetWidth, h: el.offsetHeight });
      drawWindow(name);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  grip.addEventListener('dblclick', () => {
    if (narrow()) return;
    remember(name, { w: undefined, h: undefined });
    size(el, name);
    fit(el);
    drawWindow(name);
  });
}
