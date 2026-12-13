/**
 * The floor plan, drawn for the minimap and for the map window. Rooms are boxes on their area's grid
 * (`box` in the data; a place with only `pos` gets a box of its own, joined by paths). Where two boxes
 * touch, the way between them is a door on the wall, coloured by its state, or an opening; ways between
 * places that do not touch are dashed paths. The player sees what they have been to, and the outlines of
 * the places a door or a path leads to; nothing else. Only the people where the player stands are drawn.
 */
import type { Area, Place } from '../data';
import { YOU, type Engine } from '../engine';
import type { GameState } from '../state';
import { esc } from '../theme';

export type Box = [number, number, number, number];
const SHUT = new Set(['锁', '反锁', '堵死']);
const OPEN = new Set(['开', '半开', '虚掩', '坏']);
const EPS = 0.01;

/** Where a place is drawn, in grid units. */
export function boxOf(p: Place): Box | undefined {
  if (p.box) return p.box;
  if (p.pos) return [p.pos[0] * 1.9, p.pos[1] * 1.3, 1.4, 0.8];
  return undefined;
}

export interface PlanView {
  svg: string;
  /** the areas to choose between when they are drawn one at a time */
  areas: Array<{ id: string; label: string }>;
  area?: string;
}

interface Opts {
  /** grid unit in pixels */
  unit: number;
  /** the minimap: a square of this size centred on the player */
  mini?: number;
  /** the area to draw when they are drawn one at a time */
  area?: string;
  /** the room picked in the map window */
  picked?: string;
}

/** Which places the player has been to (seen) and which a way from those leads to (known). */
export function knownPlaces(e: Engine, s: GameState): { seen: Set<string>; known: Set<string> } {
  const here = e.where();
  const seen = new Set([...s.seen, ...(here ? [here] : [])]);
  const known = new Set<string>();
  for (const a of e.mod.map.areas) {
    for (const p of a.places) {
      if (!seen.has(p.id)) continue;
      for (const x of e.edges(p)) if (x.how !== '楼梯' && !seen.has(x.to.id)) known.add(x.to.id);
    }
  }
  return { seen, known };
}

const label = (a: Area) => a.name?.replace(/（.*$/, '') ?? a.id;

export function drawPlan(e: Engine, s: GameState, o: Opts): PlanView {
  const m = e.mod, here = e.where();
  const { seen, known } = knownPlaces(e, s);
  const shown = (id: string) => seen.has(id) || known.has(id);
  const areaOf = new Map<string, Area>();
  for (const a of m.map.areas) for (const p of a.places) areaOf.set(p.id, a);
  const visible = m.map.areas.filter(a => a.places.some(p => shown(p.id)));
  // areas drawn together when they are all floor plans that do not overlap, else one at a time
  const boxes = (a: Area) => a.places.filter(p => shown(p.id)).map(boxOf).filter(Boolean) as Box[];
  const overlaps = (x: Box, y: Box) => x[0] < y[0] + y[2] - EPS && y[0] < x[0] + x[2] - EPS && x[1] < y[1] + y[3] - EPS && y[1] < x[1] + x[3] - EPS;
  let together = visible.every(a => a.places.every(p => !p.pos || p.box));
  for (let i = 0; together && i < visible.length; i++) {
    for (let j = i + 1; together && j < visible.length; j++) {
      if (boxes(visible[i]).some(x => boxes(visible[j]).some(y => overlaps(x, y)))) together = false;
    }
  }
  const current = together ? undefined : visible.find(a => a.id === o.area) ?? (here ? areaOf.get(here) : undefined) ?? visible[0];
  const drawnAreas = together ? visible : current ? [current] : [];
  const list = together ? [] : visible.map(a => ({ id: a.id, label: label(a) }));
  const places = drawnAreas.flatMap(a => a.places.filter(p => shown(p.id)));
  if (!places.length) return { svg: '', areas: list, area: current?.id };

  // places without a position go in a row below
  const pos = new Map<string, Box>();
  let bottom = Math.max(0, ...places.map(p => { const b = boxOf(p); return b ? b[1] + b[3] : 0; }));
  let spare = 0;
  for (const p of places) pos.set(p.id, boxOf(p) ?? [spare++ * 1.9, bottom + 0.6, 1.4, 0.8]);
  if (spare) bottom += 1.4;

  const u = o.unit, pad = 18;
  const all = [...pos.values()];
  const x0 = Math.min(...all.map(b => b[0])), y0 = Math.min(...all.map(b => b[1]));
  const x1 = Math.max(...all.map(b => b[0] + b[2])), y1 = Math.max(...all.map(b => b[1] + b[3]));
  let W = (x1 - x0) * u + pad * 2, H = (y1 - y0) * u + pad * 2 + (together && drawnAreas.length > 1 ? 14 : 0);
  let tx = pad - x0 * u, ty = pad - y0 * u + (together && drawnAreas.length > 1 ? 14 : 0);
  if (o.mini) {
    const hb = here ? pos.get(here) : undefined;
    const [cx, cy] = hb ? [hb[0] + hb[2] / 2, hb[1] + hb[3] / 2] : [(x0 + x1) / 2, (y0 + y1) / 2];
    W = H = o.mini;
    tx = o.mini / 2 - cx * u;
    ty = o.mini / 2 - cy * u;
  }
  const P = (x: number, y: number): [number, number] => [tx + x * u, ty + y * u];
  const centre = (id: string): [number, number] => { const b = pos.get(id)!; return P(b[0] + b[2] / 2, b[1] + b[3] / 2); };

  const paths: string[] = [], rooms: string[] = [], doors: string[] = [], stubs: string[] = [], dots: string[] = [];
  const done = new Set<string>();
  const doorMark = (x: number, y: number, vertical: boolean, door: string | undefined, len: number) => {
    const state = door ? String(s.flags[door] ?? '关') : '';
    const T = 4, L = Math.min(len, 16);
    const rect = (cls: string) => vertical
      ? `<rect class="${cls}" x="${x - T / 2}" y="${y - L / 2}" width="${T}" height="${L}"/>`
      : `<rect class="${cls}" x="${x - L / 2}" y="${y - T / 2}" width="${L}" height="${T}"/>`;
    const tip = door ? `<title>${esc(`${door}：${state}`)}</title>` : '';
    if (!door || OPEN.has(state)) return `<g>${tip}${rect('hy-gap')}</g>`;
    return `<g>${tip}${rect('hy-gap')}${rect(SHUT.has(state) ? 'hy-door shut' : 'hy-door')}</g>`;
  };
  for (const p of places) {
    for (const x of e.edges(p)) {
      if (x.how === '楼梯') continue;
      const key = [p.id, x.to.id].sort().join('\u0000');
      if (done.has(key)) continue;
      done.add(key);
      const a = pos.get(p.id)!, b = pos.get(x.to.id);
      if (!b) {
        // a way into an area not drawn now
        if (!together && shown(x.to.id) && seen.has(p.id)) {
          const [cx, cy] = centre(p.id);
          stubs.push(`<text class="hy-stub" x="${cx}" y="${cy + (a[3] * u) / 2 + 12}">→ ${esc(x.to.id)}</text>`);
        }
        continue;
      }
      // touching walls: a door or an opening where they meet
      const vx = Math.abs(a[0] + a[2] - b[0]) < EPS ? a[0] + a[2] : Math.abs(b[0] + b[2] - a[0]) < EPS ? a[0] : undefined;
      const hy = Math.abs(a[1] + a[3] - b[1]) < EPS ? a[1] + a[3] : Math.abs(b[1] + b[3] - a[1]) < EPS ? a[1] : undefined;
      const ov = (lo1: number, hi1: number, lo2: number, hi2: number) => [Math.max(lo1, lo2), Math.min(hi1, hi2)];
      if (vx !== undefined) {
        const [lo, hi] = ov(a[1], a[1] + a[3], b[1], b[1] + b[3]);
        if (hi - lo > 0.2) { const [px, py] = P(vx, (lo + hi) / 2); doors.push(doorMark(px, py, true, x.door, (hi - lo) * u * 0.5)); continue; }
      }
      if (hy !== undefined) {
        const [lo, hi] = ov(a[0], a[0] + a[2], b[0], b[0] + b[2]);
        if (hi - lo > 0.2) { const [px, py] = P((lo + hi) / 2, hy); doors.push(doorMark(px, py, false, x.door, (hi - lo) * u * 0.5)); continue; }
      }
      const [ax, ay] = centre(p.id), [bx, by] = centre(x.to.id);
      paths.push(`<line class="hy-path${x.how ? ' rough' : ''}" x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}"/>`);
      if (x.door) {
        const state = String(s.flags[x.door] ?? '关');
        doors.push(`<g><title>${esc(`${x.door}：${state}`)}</title><rect class="hy-door${SHUT.has(state) ? ' shut' : OPEN.has(state) ? ' open' : ''}" x="${(ax + bx) / 2 - 4}" y="${(ay + by) / 2 - 4}" width="8" height="8"/></g>`);
      }
    }
  }
  for (const p of places) {
    const b = pos.get(p.id)!, [x, y] = P(b[0], b[1]), w = b[2] * u, h = b[3] * u;
    const cls = p.id === here ? 'here' : seen.has(p.id) ? 'seen' : 'known';
    const name = p.id.length > 6 ? `${p.id.slice(0, 5)}…` : p.id;
    const fs = Math.max(9.5, Math.min(13, u * 0.3, (w / Math.max(2, name.length)) * 0.95));
    rooms.push(`<g class="hy-room ${cls}${o.picked === p.id && p.id !== here ? ' picked' : ''}" data-room="${esc(p.id)}"><title>${esc(p.name ?? p.id)}${p.floor !== undefined ? `（${p.floor}楼）` : ''}</title>
      <rect x="${x}" y="${y}" width="${w}" height="${h}"/>
      <text x="${x + w / 2}" y="${y + h / 2}" font-size="${fs}">${esc(name)}</text></g>`);
  }
  // the people where the player stands
  if (here && pos.has(here)) {
    const b = pos.get(here)!, [x, y] = P(b[0], b[1]), w = b[2] * u, h = b[3] * u;
    const with_ = Object.entries(s.people).filter(([id, st]) => id !== YOU && st.place === here);
    const n = with_.length + 1, step = Math.min(18, (w - 12) / Math.max(1, n));
    const yy = y + h - Math.min(12, h / 4);
    const start = x + w / 2 - ((n - 1) * step) / 2;
    dots.push(`<circle class="hy-you-ring" cx="${start}" cy="${yy}" r="5"/><circle class="hy-you" cx="${start}" cy="${yy}" r="4.5"/>`);
    with_.forEach(([id, st], i) => {
      const cx = start + (i + 1) * step, name = e.shown(id);
      dots.push(`<g class="hy-dot${st.alive ? '' : ' dead'}"><title>${esc(name)}${st.alive ? '' : '（尸体）'}</title><circle cx="${cx}" cy="${yy}" r="${o.mini ? 3.5 : 7.5}"/>${o.mini ? '' : `<text x="${cx}" y="${yy + 0.5}">${esc(name.slice(0, 1))}</text>`}</g>`);
    });
  }
  const labels = together && drawnAreas.length > 1 && !o.mini ? drawnAreas.map(a => {
    const bs = a.places.filter(p => pos.has(p.id)).map(p => pos.get(p.id)!);
    if (!bs.length) return '';
    const [lx, ly] = P(Math.min(...bs.map(b => b[0])), Math.min(...bs.map(b => b[1])));
    return `<text class="hy-arealabel" x="${lx}" y="${ly - 6}">${esc(label(a))}</text>`;
  }) : [];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="地图">
    <rect class="hy-plan-bg" width="${W}" height="${H}"/>${labels.join('')}${paths.join('')}${rooms.join('')}${doors.join('')}${stubs.join('')}${dots.join('')}</svg>`;
  return { svg, areas: list, area: current?.id };
}
