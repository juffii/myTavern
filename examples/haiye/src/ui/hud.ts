/**
 * The HUD at the top left: the round minimap (a click opens the map), the panel buttons riding a ring
 * round it (the wheel or a drag slides them) with a red dot when something new is in them, the time and
 * place, the player's condition, and the notes that slide in when something is found.
 *
 * On a phone it is folded: a small minimap with the time and place beside it. A tap on the minimap unfolds
 * it to full size, with every button fanned out round it and the condition below; a button, or a tap
 * anywhere else, folds it again.
 */
import type { GameData } from '../data';
import { Engine, YOU } from '../engine';
import { $, win } from '../env';
import type { GameState } from '../state';
import { esc } from '../theme';
import { drawPlan } from './plan';
import { narrow } from './windows';

export const PANELS = ['角色', '地图', '物品', '线索', '记录', '设置'] as const;
const GLYPHS: Record<string, string> = { 角色: '角', 地图: '图', 物品: '物', 线索: '线', 记录: '记', 设置: '设' };
const MINI = 172;

// ———————————————————————————— the ring of buttons

/**
 * The buttons ride a ring round the minimap, a slot apart, as one chain longer than the arc they show in:
 * `show` degrees either side of the minimap's right (0 is to the right, 90 straight down), fading out over a
 * slot past either end. At first the chain sits level, as much of it above as below; the wheel or a drag
 * slides it, as far up as down, until its first or last button stands at the end of the arc. `turn` is how
 * far the chain's middle has slid down.
 */
const RING = { cx: MINI / 2, cy: MINI / 2, r: 104, show: 36, step: 22.4, button: 32 };
const SLIDE = Math.max(0, (RING.step * (PANELS.length - 1)) / 2 - RING.show);
const RING_KEY = 'hy-ring-turn';
const clampTurn = (t: number) => Math.max(-SLIDE, Math.min(SLIDE, Number.isFinite(t) ? t : 0));
let turn = 0;
try { turn = clampTurn(Number(win().localStorage.getItem(RING_KEY))); } catch { /* no storage */ }

/** Where button `i` sits for a turn, and how much of it shows. */
function spot(i: number, t = turn): { left: number; top: number; show: number } {
  const deg = (i - (PANELS.length - 1) / 2) * RING.step + t, a = (deg * Math.PI) / 180;
  const show = Math.max(0, Math.min(1, (RING.show + RING.step - Math.abs(deg)) / RING.step));
  return { left: RING.cx + RING.r * Math.cos(a) - RING.button / 2, top: RING.cy + RING.r * Math.sin(a) - RING.button / 2, show };
}
/**
 * On a phone, where button `i` stands when the HUD is unfolded: all of them in a fixed arc round the
 * minimap (`size` across), from the upper right down round to the lower left, clear of the screen's edges.
 */
const FAN = { size: 128, r: 92, from: -32, step: 29, button: 40 };
function fan(i: number): [number, number] {
  const a = ((FAN.from + i * FAN.step) * Math.PI) / 180, c = FAN.size / 2;
  return [c + FAN.r * Math.cos(a) - FAN.button / 2, c + FAN.r * Math.sin(a) - FAN.button / 2];
}
/** the stylesheet takes the ring's place or the fan's, by the screen */
const spotStyle = (i: number, t = turn) => {
  const p = spot(i, t), [fx, fy] = fan(i);
  return `left:${p.left.toFixed(1)}px;top:${p.top.toFixed(1)}px;opacity:${p.show.toFixed(2)}${p.show < 0.5 ? ';pointer-events:none' : ''};--fx:${fx.toFixed(1)}px;--fy:${fy.toFixed(1)}px`;
};
/** the band the ring runs along, where the wheel and a drag slide it */
const BAND = (() => {
  const pt = (a: number) => [RING.cx + RING.r * Math.cos((a * Math.PI) / 180), RING.cy + RING.r * Math.sin((a * Math.PI) / 180)].map(v => v.toFixed(1)).join(' ');
  return `<svg class="hy-band" width="${MINI + 80}" height="${MINI + 80}" viewBox="-40 -40 ${MINI + 80} ${MINI + 80}" aria-hidden="true"><path d="M ${pt(-RING.show - RING.step / 2)} A ${RING.r} ${RING.r} 0 0 1 ${pt(RING.show + RING.step / 2)}"/></svg>`;
})();

/**
 * Slides the ring with the wheel (a slot a notch, the wheel down brings the lower buttons in, as a list scrolls) or a drag along it (it
 * follows the pointer and stays where it is let go); at either stop it stops. A drag is not a click. Where
 * it was left is kept for the next time.
 */
let ringOff: AbortController | undefined;
export function setupRing(hud: HTMLElement) {
  // the page's listeners of an earlier mount go
  ringOff?.abort();
  ringOff = new AbortController();
  const signal = ringOff.signal;
  let anim = 0, drag: { a: number; t: number; x: number; y: number; moved: boolean } | undefined, swallow = false;
  const keep = () => { try { win().localStorage.setItem(RING_KEY, turn.toFixed(1)); } catch { /* no storage */ } };
  const place = (t: number) => {
    turn = clampTurn(t);
    hud.querySelectorAll<HTMLElement>('.hy-rb[data-i]').forEach(el => el.setAttribute('style', spotStyle(Number(el.dataset.i), turn)));
  };
  const glide = (target: number) => {
    cancelAnimationFrame(anim);
    const start = turn, end = clampTurn(target), t0 = performance.now();
    if (end === start) { anim = 0; return; }
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 180);
      place(start + (end - start) * (1 - (1 - k) ** 3));
      if (k < 1) anim = requestAnimationFrame(step);
      else { anim = 0; keep(); }
    };
    anim = requestAnimationFrame(step);
  };
  const angle = (ev: PointerEvent) => {
    const box = hud.querySelector('.hy-mm')!.getBoundingClientRect();
    return (Math.atan2(ev.clientY - box.top - RING.cy, ev.clientX - box.left - RING.cx) * 180) / Math.PI;
  };
  // a phone's buttons stand still
  const onRing = (t: EventTarget | null) => !narrow() && !!(t as Element | null)?.closest?.('.hy-rb[data-i], .hy-band');
  let aim = turn;
  hud.addEventListener('wheel', ev => {
    if (!onRing(ev.target)) return;
    ev.preventDefault();
    if (!anim) aim = turn;
    aim = clampTurn(aim + (ev.deltaY > 0 ? -RING.step : RING.step));
    glide(aim);
  }, { passive: false, signal });
  hud.addEventListener('pointerdown', ev => {
    if (!onRing(ev.target) || ev.button !== 0) return;
    cancelAnimationFrame(anim);
    anim = 0;
    drag = { a: angle(ev), t: turn, x: ev.clientX, y: ev.clientY, moved: false };
  }, { signal });
  win().addEventListener('pointermove', ev => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) > 5) {
      drag.moved = true;
      hud.classList.add('hy-turning');
    }
    if (!drag.moved) return;
    let d = angle(ev) - drag.a;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    // the buttons follow the pointer round
    place(drag.t + d);
  }, { signal });
  win().addEventListener('pointerup', () => {
    if (!drag) return;
    if (drag.moved) { swallow = true; hud.classList.remove('hy-turning'); keep(); }
    drag = undefined;
  }, { signal });
  // the click that ends a drag opens nothing
  hud.addEventListener('click', ev => { if (swallow) { swallow = false; ev.stopPropagation(); ev.preventDefault(); } }, { capture: true, signal });
}

export function hudHtml(data: GameData | undefined, s: GameState | undefined, dots: Set<string>, lit: Set<string>): string {
  if (!data || !s || s.phase === 'creation' || !s.player) return '';
  const e = new Engine(data, s), here = e.where();
  const mini = e.mod.id === '即兴' ? '' : drawPlan(e, s, { unit: 30, mini: MINI }).svg;
  const area = here ? e.mod.map.areas.find(a => a.places.some(p => p.id === here)) : undefined;
  const c = s.carry[YOU];
  const hunger = e.hunger(YOU), hstep = data.roles.condition.hunger.steps.filter(x => x.at <= hunger).pop();
  const w = e.wound(YOU), wn = Math.min(w.n, 3), life = e.life(YOU);
  const status = [
    // dead while the others live, nothing says so: the story tells the death
    s.phase === 'dead'
      ? `<div class="hy-sr"><span class="hy-sl">状况</span><span class="hy-red">已退房</span></div>`
      : `<div class="hy-sr"><span class="hy-sl">生命</span><span class="hy-mtr hy-life w${wn}"><i style="width:${Math.round((life / e.maxLife(YOU)) * 100)}%"></i></span><span class="hy-w${wn}">${life}${wn ? `　${esc(w.id)}` : ''}</span></div>`,
    hunger >= 2 && hstep ? `<div class="hy-sr"><span class="hy-sl">饥饿</span><span class="hy-w${hunger >= 4 ? 2 : 1}">${esc(hstep.effect.replace(/。$/, '').replace(/[：:].*$/, ''))}</span></div>` : '',
    c.pollution > 0 ? `<div class="hy-sr"><span class="hy-sl">污染</span><span class="hy-mtr"><i style="width:${c.pollution}%"></i></span><span class="${c.pollution >= 50 ? 'hy-red' : 'hy-dim'}">${c.pollution}%</span></div>` : '',
    `<div class="hy-sr"><span class="hy-sl">余额</span><span class="hy-money">¥${c.money}</span></div>`,
  ].join('');
  const buttons = PANELS.map((name, i) => `<button class="hy-rb${lit.has(name) ? ' on' : ''}" data-open="${name}" data-i="${i}" style="${spotStyle(i)}" title="${name}">${GLYPHS[name]}${dots.has(name) ? '<i></i>' : ''}</button>`).join('');
  return `<div class="hy-mm">
      <div class="hy-disc" data-open="地图" title="打开地图">${mini}</div>
      <div class="hy-ring"></div>
      ${BAND}
      ${area ? `<div class="hy-area">${esc(area.name?.replace(/（.*$/, '') ?? area.id)}</div>` : ''}
      ${buttons}
      ${dots.size ? '<i class="hy-mdot"></i>' : ''}
    </div>
    <div class="hy-clock"><b>${esc(e.now().replace(/^第\d+天 /, ''))}</b><span>${esc(here ?? '')}</span></div>
    <div class="hy-stat">${status}</div>`;
}

/** A note that slides in under the HUD; a click opens the panel it is about. */
export function toast(kind: string, text: string, panel: string | undefined, open: (name: string) => void) {
  const $t = $(`<div class="hy-toast"${panel ? ' role="button"' : ''}><span class="hy-tk">${esc(kind)}</span><b>${esc(text)}</b></div>`);
  if (panel) $t.on('click', () => { open(panel); $t.remove(); });
  $('#hy-toasts').append($t);
  setTimeout(() => $t.addClass('out'), 6500);
  setTimeout(() => $t.remove(), 7000);
}
