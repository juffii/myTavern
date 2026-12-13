/**
 * The HUD at the top left: the round minimap (a click opens the map), the five panel buttons around it
 * with a red dot when something new is in them, the time and place, the player's condition, and the
 * notes that slide in when something is found.
 */
import type { GameData } from '../data';
import { Engine, WOUNDS, YOU } from '../engine';
import { $ } from '../env';
import type { GameState } from '../state';
import { esc } from '../theme';
import { drawPlan } from './plan';

export const PANELS = ['角色', '地图', '物品', '线索', '记录'] as const;
const GLYPHS: Record<string, string> = { 角色: '角', 地图: '图', 物品: '物', 线索: '线', 记录: '记' };
/** where each button sits on the minimap's right edge */
const SPOTS = [[148, 4], [170, 42], [174, 86], [160, 128], [126, 158]];
const MINI = 172;

export function hudHtml(data: GameData | undefined, s: GameState | undefined, dots: Set<string>, lit: Set<string>): string {
  if (!data || !s || s.phase === 'creation' || !s.player) return '';
  const e = new Engine(data, s), here = e.where();
  const mini = e.mod.id === '即兴' ? '' : drawPlan(e, s, { unit: 30, mini: MINI }).svg;
  const area = here ? e.mod.map.areas.find(a => a.places.some(p => p.id === here)) : undefined;
  const you = s.people[YOU], c = s.carry[YOU];
  const hunger = e.hunger(YOU), hstep = data.roles.condition.hunger.steps.filter(x => x.at <= hunger).pop();
  const w = Math.min(you?.wound ?? 0, 3);
  const status = [
    s.phase === 'dead'
      ? '<div class="hy-sr"><span class="hy-sl">状况</span><span class="hy-red">已退房</span></div>'
      : `<div class="hy-sr"><span class="hy-sl">伤势</span><span class="hy-pips">${[0, 1, 2].map(i => `<i class="${i < w ? `w${w}` : ''}"></i>`).join('')}</span><span class="hy-w${w}">${WOUNDS[w]}</span></div>`,
    hunger >= 2 && hstep ? `<div class="hy-sr"><span class="hy-sl">饥饿</span><span class="hy-w${hunger >= 4 ? 2 : 1}">${esc(hstep.effect.replace(/。$/, '').replace(/[：:].*$/, ''))}</span></div>` : '',
    c.pollution > 0 ? `<div class="hy-sr"><span class="hy-sl">污染</span><span class="hy-mtr"><i style="width:${c.pollution}%"></i></span><span class="${c.pollution >= 50 ? 'hy-red' : 'hy-dim'}">${c.pollution}%</span></div>` : '',
    `<div class="hy-sr"><span class="hy-sl">余额</span><span class="hy-money">¥${c.money}</span></div>`,
  ].join('');
  const buttons = PANELS.map((name, i) => `<button class="hy-rb${lit.has(name) ? ' on' : ''}" data-open="${name}" style="left:${SPOTS[i][0]}px;top:${SPOTS[i][1]}px" title="${name}">${GLYPHS[name]}${dots.has(name) ? '<i></i>' : ''}</button>`).join('');
  return `<div class="hy-mm">
      <div class="hy-disc" data-open="地图" title="打开地图">${mini}</div>
      <div class="hy-ring"></div>
      ${area ? `<div class="hy-area">${esc(area.name?.replace(/（.*$/, '') ?? area.id)}</div>` : ''}
      ${buttons}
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
