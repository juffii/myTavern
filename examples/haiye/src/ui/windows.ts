/**
 * The floating windows: one per panel (角色 地图 物品 线索 记录, and the vending machine), dragged by the
 * title bar, several open at once, each where it was last left (kept in the browser). On a narrow
 * screen a window is a sheet at the bottom instead, one at a time.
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
let onChange: (() => void) | undefined;

const narrow = () => win().matchMedia('(max-width: 760px)').matches;
function saved(): Record<string, { x: number; y: number }> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; }
}
function remember(name: string, x: number, y: number) {
  const all = saved();
  all[name] = { x, y };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private mode */ }
}

export function defineWindow(name: string, def: WindowDef) { defs.set(name, def); }
export const isOpen = (name: string) => open.has(name);
export const openWindows = () => [...open];
/** told when a window opens or closes (the HUD's buttons light up) */
export function onWindowsChange(fn: () => void) { onChange = fn; }

export function openWindow(name: string) {
  const def = defs.get(name);
  if (!def) return;
  if (narrow()) for (const other of [...open]) if (other !== name) closeWindow(other, true);
  let $w = $(`.hy-win[data-win="${name}"]`);
  if (!$w.length) {
    const i = [...defs.keys()].indexOf(name);
    const at = saved()[name] ?? { x: 236 + i * 34, y: 56 + i * 26 };
    const title = titleOf(def);
    $('body').append(`<div class="hy hy-win" data-win="${esc(name)}" role="dialog" aria-label="${esc(title)}">
      <div class="hy-wh"><span class="hy-wg">${esc(def.glyph)}</span><span class="hy-wt">${esc(title)}</span><button class="hy-wx" data-act="close-win" aria-label="关闭">✕</button></div>
      <div class="hy-wb"></div></div>`);
    $w = $(`.hy-win[data-win="${name}"]`);
    const el = $w[0] as HTMLElement;
    el.style.width = `${def.width}px`;
    place(el, at.x, at.y);
    wire(el, name);
    open.add(name);
    drawWindow(name);
    onChange?.();
  }
  front($w[0] as HTMLElement);
}

export function closeWindow(name: string, quiet = false) {
  $(`.hy-win[data-win="${name}"]`).remove();
  open.delete(name);
  if (!quiet) onChange?.();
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

/** Each window ends above the action list, or the input box when there is none, wherever it stands. */
export function fitWindows() { for (const el of win().document.querySelectorAll<HTMLElement>('.hy-win')) fit(el); }
function fit(el: HTMLElement) {
  if (narrow()) { el.style.maxHeight = ''; return; }
  const d = win().document, below = d.getElementById('hy-actions') ?? d.getElementById('send_form');
  const limit = below?.getBoundingClientRect().top ?? win().innerHeight;
  el.style.maxHeight = `${Math.max(160, limit - el.getBoundingClientRect().top - 8)}px`;
}
export function closeAllWindows() { for (const name of [...open]) closeWindow(name, true); onChange?.(); }

function place(el: HTMLElement, x: number, y: number) {
  if (narrow()) { el.style.left = ''; el.style.top = ''; return; }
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
      remember(name, parseFloat(el.style.left), parseFloat(el.style.top));
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
  });
}
