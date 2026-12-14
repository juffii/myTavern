/**
 * The map, drawn for the minimap and for the map window. An area is drawn by the shape of its space:
 *
 * - a floor plan, seen from above: rooms are boxes on the area's grid (`box`) with floors of what they are made
 *   of, walls between them, and where two boxes touch, a gap with its door drawn open, ajar or shut, or an
 *   opening. In the rooms the player has been in, the things stand as furniture (decor.ts: at `at`, else along a
 *   wall), windows sit in the walls, items lie on what holds them or
 *   on the floor, and every one is named. The room where the player is has its lamp on, the others are dimmer,
 *   dark rooms darker, and rooms not yet entered are fog. The people there are tokens around the player; the
 *   stairs to another floor are marks in their room. A plan on several floors is drawn one floor at a time.
 * - a region map: places are markers at `pos`, the routes between them bend and carry their minutes; trails
 *   are dashed, ways by boat or car dotted; the area's terrain (sea, hills) lies under them, and an area set
 *   inside this one (`in`/`at`) is a block to click.
 *
 * The player sees what they have been to and what is in view now (engine inView: no door between or an open
 * one, not dark), and the outlines of the places a way from there leads to; nothing else. The people are drawn
 * where the player stands and in the places in view. Every mark that can be clicked carries data-pop and has an anchor, where the window
 * puts its popup; the names beside the marks are only text.
 */
import type { Area, Place, Thing } from '../data';
import { YOU, type Engine } from '../engine';
import type { GameState } from '../state';
import { esc } from '../theme';
import { SHAPES, groundDefs, groundOf, shapeOf } from './decor';

export type Box = [number, number, number, number];
const SHUT = new Set(['锁', '反锁', '堵死']);
const OPEN = new Set(['开', '半开', '虚掩', '坏']);
const EPS = 0.01;
/** a region map's pos units, in grid units */
const SX = 2, SY = 1.6;

export const styleOf = (a: Area): 'plan' | 'region' => a.style ?? (a.places.some(p => p.box) ? 'plan' : 'region');

/** Where a place is drawn on a floor plan, in grid units. */
export function boxOf(p: Place): Box | undefined {
  if (p.box) return p.box;
  if (p.pos) return [p.pos[0] * 1.9, p.pos[1] * 1.3, 1.4, 0.8];
  return undefined;
}

export interface PlanView {
  svg: string;
  width: number;
  height: number;
  /** the maps to choose between when areas are drawn one at a time */
  areas: Array<{ id: string; label: string }>;
  area?: string;
  /** the floors of the drawn plan, when it has several, and the one drawn */
  floors: number[];
  floor?: number;
  style: 'plan' | 'region';
  /** where each clickable part is drawn (room:, thing:, person:, door:, block:, stub:, stair:), for the popup */
  anchors: Record<string, [number, number]>;
  /** where the player is drawn, to scroll to */
  you?: [number, number];
}

interface Opts {
  /** grid unit in pixels */
  unit: number;
  /** the minimap: a square of this size centred on the player, without things or labels to click */
  mini?: number;
  /** the area and floor picked in the window */
  area?: string;
  floor?: number;
  /** the popup open in the window (its target is drawn picked) */
  picked?: string;
}

/** Which places the player has been to or sees now (seen) and which a way from those leads to (known). */
export function knownPlaces(e: Engine, s: GameState): { seen: Set<string>; known: Set<string> } {
  const here = e.where();
  const seen = new Set([...s.seen, ...(here ? [here] : []), ...e.inView()]);
  const known = new Set<string>();
  for (const a of e.mod.map.areas) {
    for (const p of a.places) {
      if (!seen.has(p.id)) continue;
      for (const x of e.edges(p)) if (x.how !== '楼梯' && !seen.has(x.to.id)) known.add(x.to.id);
    }
  }
  return { seen, known };
}

export const areaLabel = (a: Area) => a.name?.replace(/（.*$/, '') ?? a.id;
const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

export function drawPlan(e: Engine, s: GameState, o: Opts): PlanView {
  const m = e.mod, here = e.where();
  const { seen, known } = knownPlaces(e, s);
  const shown = (id: string) => seen.has(id) || known.has(id);
  const areaOf = new Map<string, Area>();
  for (const a of m.map.areas) for (const p of a.places) areaOf.set(p.id, a);
  const visible = m.map.areas.filter(a => a.places.some(p => shown(p.id)));
  // floor plans not set inside another area are drawn together when they do not overlap, else one at a time
  const boxes = (a: Area) => a.places.filter(p => shown(p.id)).map(boxOf).filter(Boolean) as Box[];
  const overlaps = (x: Box, y: Box) => x[0] < y[0] + y[2] - EPS && y[0] < x[0] + x[2] - EPS && x[1] < y[1] + y[3] - EPS && y[1] < x[1] + x[3] - EPS;
  let together = visible.length > 0 && visible.every(a => styleOf(a) === 'plan' && !a.in && new Set(a.places.map(p => p.floor)).size <= 1);
  for (let i = 0; together && i < visible.length; i++) {
    for (let j = i + 1; together && j < visible.length; j++) {
      if (boxes(visible[i]).some(x => boxes(visible[j]).some(y => overlaps(x, y)))) together = false;
    }
  }
  const current = together ? visible[0] : visible.find(a => a.id === o.area) ?? (here ? areaOf.get(here) : undefined) ?? visible[0];
  const areas = together ? [] : visible.map(a => ({ id: a.id, label: areaLabel(a) }));
  const empty: PlanView = { svg: '', width: 0, height: 0, areas, area: current?.id, floors: [], style: 'plan', anchors: {} };
  if (!current) return empty;
  const ctx: Ctx = { e, s, o, here, seen, known, shown, areaOf };
  const v = styleOf(current) === 'region' && !together
    ? drawRegion(ctx, current)
    : drawRooms(ctx, together ? visible : [current], !together);
  return { ...v, areas, area: together ? undefined : current.id };
}

interface Ctx {
  e: Engine; s: GameState; o: Opts; here: string | undefined;
  seen: Set<string>; known: Set<string>; shown: (id: string) => boolean; areaOf: Map<string, Area>;
}
type Drawn = Omit<PlanView, 'areas' | 'area'>;

// ———————————————————————————— floor plans

/** The width of a text in pixels, at font size f: CJK full width, Latin about half. */
const textWidth = (t: string, f: number) => [...t].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x2e80 ? f * 0.56 : f), 0);
/** what a line does not start with: it stays at the end of the line before */
const CLOSING = new Set([...'，。、；：！？）」』”’…,.;:!?)']);
/** Text broken into lines no wider than w, at most n of them, the last cut short with … when there is more. */
function wrap(text: string, font: number, w: number, n: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const ch of text) {
    if (line && !CLOSING.has(ch) && textWidth(line + ch, font) > w) {
      if (lines.length === n - 1) {
        while (line && textWidth(`${line}…`, font) > w) line = [...line].slice(0, -1).join('');
        return [...lines, `${line}…`];
      }
      lines.push(line);
      line = '';
    }
    line += ch;
  }
  return line ? [...lines, line] : lines;
}
/** The same, with its lines as even as they go: as narrow as it can be without taking another line or cutting. */
function wrapEven(text: string, font: number, w: number, n: number): string[] {
  let lines = wrap(text, font, w, n);
  if (lines.length < 2 || lines[lines.length - 1].endsWith('…')) return lines;
  for (let w2 = w - 4; w2 > font * 2; w2 -= 4) {
    const again = wrap(text, font, w2, n);
    if (again.length !== lines.length || again[again.length - 1].endsWith('…')) break;
    lines = again;
  }
  return lines;
}

/** A rectangle by its corners [x0, y0, x1, y1]. */
type Rc = [number, number, number, number];
const overlap = (a: Rc, b: Rc) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const around = (x: number, y: number, w: number, h: number): Rc => [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
const r1 = (v: number) => +v.toFixed(1);

/** The spot in a room for a mark of radius r that `avoid` covers least, the nearest to `near` among equals. */
function freeSpot(room: Rc, r: number, avoid: Rc[], near: [number, number], step: number): [number, number] {
  let best: [number, number] = [(room[0] + room[2]) / 2, (room[1] + room[3]) / 2], cost = Infinity;
  for (let y = room[1] + r; y <= room[3] - r + 0.01; y += step) {
    for (let x = room[0] + r; x <= room[2] - r + 0.01; x += step) {
      const me = around(x, y, r * 2, r * 2);
      const c = avoid.reduce((sum, a) => sum + overlap(me, a), 0) * 50 + Math.hypot(x - near[0], y - near[1]);
      if (c < cost) { cost = c; best = [x, y]; }
    }
  }
  return best;
}

type Side = 'in' | 'below' | 'above' | 'right' | 'left';
/**
 * Where a label goes by what it names (t): the first of its sides, in order, that is clear of the labels placed
 * before it, of the other marks and of t itself (unless it is to go in t), else the one least in the way; always
 * inside the room. Covering another label costs most, then another mark, then a little of its own.
 */
function placeLabel(text: string, font: number, t: Rc, sides: Side[], bounds: Rc, taken: Rc[], avoid: Rc[]): Rc {
  return placeBox(textWidth(text, font) + 4, font + 3, t, sides, bounds, taken, avoid);
}
/**
 * Where a box of w × h goes anywhere in bounds, and what it costs there: the spot where it covers least, by what
 * covering each thing costs (`weighed`: the boxes and their cost per pixel), nearest `near` among equals.
 */
function placeFree(w: number, h: number, near: [number, number], bounds: Rc, weighed: Array<[Rc[], number]>): { box: Rc; cost: number } {
  const x0 = bounds[0] + w / 2, x1 = Math.max(x0, bounds[2] - w / 2), y0 = bounds[1] + h / 2, y1 = Math.max(y0, bounds[3] - h / 2);
  let box = around(Math.max(x0, Math.min(x1, near[0])), Math.max(y0, Math.min(y1, near[1])), w, h), cost = Infinity;
  for (let y = y0; y <= y1 + EPS; y += 5) {
    for (let x = x0; x <= x1 + EPS; x += 5) {
      const b = around(x, y, w, h);
      const sc = weighed.reduce((a, [rs, k]) => a + rs.reduce((t, r) => t + overlap(b, r), 0) * k, 0) + Math.hypot(x - near[0], y - near[1]) * 0.6;
      if (sc < cost) { cost = sc; box = b; }
    }
  }
  return { box, cost };
}
/** Where a box of w × h goes by what it belongs to (t), the same way as a label. */
function placeBox(w: number, h: number, t: Rc, sides: Side[], bounds: Rc, taken: Rc[], avoid: Rc[]): Rc {
  const cx = (t[0] + t[2]) / 2, cy = (t[1] + t[3]) / 2;
  const at: Record<Side, [number, number]> = {
    in: [cx, cy], below: [cx, t[3] + h / 2 + 1], above: [cx, t[1] - h / 2 - 1], right: [t[2] + w / 2 + 3, cy], left: [t[0] - w / 2 - 3, cy],
  };
  const fits = w <= t[2] - t[0] + 2 && h <= t[3] - t[1] + 6;
  const tries: Array<[number, number, boolean]> = sides.filter(s => s !== 'in' || fits).map(s => [...at[s], s === 'in']);
  tries.push([cx, t[3] + h * 1.5 + 2, false], [cx, t[1] - h * 1.5 - 2, false], [t[2] + w / 2 + 3, cy + h, false], [t[0] - w / 2 - 3, cy + h, false], [t[2] + w / 2 + 3, cy - h, false]);
  const others = avoid.filter(r => r !== t && overlap(r, t) < (t[2] - t[0]) * (t[3] - t[1]) * 0.9 + 1e-6 || overlap(r, t) === 0);
  let best = around(cx, cy, w, h), score = Infinity;
  tries.forEach(([x0, y0, inside], i) => {
    const x = Math.max(bounds[0] + w / 2, Math.min(bounds[2] - w / 2, x0)), y = Math.max(bounds[1] + h / 2, Math.min(bounds[3] - h / 2, y0));
    const b = around(x, y, w, h);
    const sc = taken.reduce((a, r) => a + overlap(b, r), 0) * 6 + others.reduce((a, r) => a + overlap(b, r), 0) * 3 + (inside ? 0 : overlap(b, t) * 1.5) + i * 8 + Math.hypot(x - x0, y - y0) * 3;
    if (sc < score) { score = sc; best = b; }
  });
  return best;
}

/**
 * A door in its gap, as a floor plan draws it: swung open (the leaf and its arc), ajar, or shut across the gap,
 * red when locked. L is the gap's width; the hinge is at its first end.
 */
function doorSymbol(x: number, y: number, vertical: boolean, L: number, state: string, arcs: boolean): string {
  const [hx, hy] = vertical ? [x, y - L / 2] : [x - L / 2, y];
  const [ex, ey] = vertical ? [x, y + L / 2] : [x + L / 2, y];
  if (!OPEN.has(state)) return `<line class="hy-leaf${SHUT.has(state) ? ' shut' : ' closed'}" x1="${r1(hx)}" y1="${r1(hy)}" x2="${r1(ex)}" y2="${r1(ey)}"/>`;
  const shut = vertical ? 90 : 0, deg = state === '开' || state === '坏' ? 90 : 38;
  const a = ((vertical ? shut - deg : shut + deg) * Math.PI) / 180;
  const tx = hx + L * Math.cos(a), ty = hy + L * Math.sin(a);
  const arc = arcs ? `<path class="hy-swing" d="M${r1(tx)},${r1(ty)} A${r1(L)},${r1(L)} 0 0 ${vertical ? 1 : 0} ${r1(ex)},${r1(ey)}"/>` : '';
  return `${arc}<line class="hy-leaf" x1="${r1(hx)}" y1="${r1(hy)}" x2="${r1(tx)}" y2="${r1(ty)}"/>`;
}

/** A way between two rooms whose boxes touch: an opening in the wall on line `at`, from lo to hi (grid units). */
interface Way { v: boolean; at: number; lo: number; hi: number; door?: string; rooms: [string, string] }
/** A piece of wall, in grid units; `inner` between two drawn rooms, `fog` when no room beside it has been seen. */
interface Seg { v: boolean; at: number; lo: number; hi: number; inner: boolean; fog: boolean; rail?: boolean }
/** A thing laid out in its room, in grid units: its centre, its size before turning, its turn and the box it covers. */
interface Laid { t: Thing; shape: string; c: [number, number]; size: [number, number]; turn: number; box: Rc }

/** Which wall of a box a point is nearest, for a thing of depth d: the turn that sets its back there. */
function backTo(b: Box, c: [number, number], d: number): number {
  const gaps: Array<[number, number]> = [[c[1] - b[1] - d / 2, 0], [b[0] + b[2] - c[0] - d / 2, 90], [b[1] + b[3] - c[1] - d / 2, 180], [c[0] - b[0] - d / 2, 270]];
  return gaps.reduce((a, g) => (g[0] < a[0] - 1e-6 ? g : a))[1];
}
const turned = (size: [number, number], turn: number): [number, number] => (turn % 180 ? [size[1], size[0]] : size);

/**
 * The things of a room, laid out: where the data puts them (`at`), else along the walls, each clear of the
 * ones before it and of the ways in (`keep`).
 */
function layOut(b: Box, things: Thing[], keep: Rc[]): Laid[] {
  const out: Laid[] = [];
  const lay = (t: Thing, shape: string, size: [number, number], c: [number, number], turn: number) => {
    const [w, h] = turned(size, turn);
    out.push({ t, shape, c, size, turn, box: around(c[0], c[1], w, h) });
  };
  // nothing larger than the room it stands in
  const fit = (size: [number, number]): [number, number] => {
    const k = Math.min(1, (Math.max(b[2], b[3]) - 0.12) / Math.max(size[0], size[1]), (Math.min(b[2], b[3]) - 0.12) / Math.min(size[0], size[1]));
    return [size[0] * k, size[1] * k];
  };
  for (const t of things.filter(t => t.at)) {
    const shape = shapeOf(t), def = SHAPES[shape], size = fit(t.size ?? def.size);
    lay(t, shape, size, t.at!, t.turn ?? (def.backed ? backTo(b, t.at!, size[1]) : 0));
  }
  for (const t of things.filter(t => !t.at)) {
    const shape = shapeOf(t), def = SHAPES[shape], size = fit(t.size ?? def.size);
    let best: { c: [number, number]; turn: number } | undefined, cost = Infinity, i = 0;
    for (const turn of t.turn !== undefined ? [t.turn] : [0, 90, 180, 270]) {
      const [w, h] = turned(size, turn), v = turn % 180 !== 0, len = v ? b[3] : b[2], span = v ? h : w;
      for (let along = span / 2 + 0.06; along <= len - span / 2 - 0.06 + 1e-6; along += 0.1, i++) {
        const off = 0.04;
        const c: [number, number] = turn === 0 ? [b[0] + along, b[1] + h / 2 + off] : turn === 180 ? [b[0] + along, b[1] + b[3] - h / 2 - off]
          : turn === 90 ? [b[0] + b[2] - w / 2 - off, b[1] + along] : [b[0] + w / 2 + off, b[1] + along];
        const me = around(c[0], c[1], w + 0.06, h + 0.06);
        const k = [...out.map(x => x.box), ...keep].reduce((a, r) => a + overlap(me, r), 0) * 100 + i * 0.001;
        if (k < cost) { cost = k; best = { c, turn }; }
      }
    }
    if (best) lay(t, shape, size, best.c, best.turn);
    else lay(t, shape, size, [b[0] + b[2] / 2, b[1] + b[3] / 2], 0);
  }
  return out;
}

function drawRooms(c: Ctx, drawnAreas: Area[], single: boolean): Drawn {
  const { e, s, o, here, seen, shown } = c;
  const u = o.unit, pad = o.mini ? 18 : 28, mini = !!o.mini;
  // one floor at a time, for a plan on several floors
  const floors = single ? [...new Set(drawnAreas[0].places.filter(p => shown(p.id) && p.floor !== undefined).map(p => p.floor!))].sort((a, b) => a - b) : [];
  const hereFloor = here ? drawnAreas[0].places.find(p => p.id === here)?.floor : undefined;
  const floor = floors.length > 1 ? (mini ? hereFloor : o.floor !== undefined && floors.includes(o.floor) ? o.floor : hereFloor ?? floors[0]) : undefined;
  const onFloor = (p: Place) => floor === undefined || p.floor === floor;
  const places = drawnAreas.flatMap(a => a.places.filter(p => shown(p.id) && onFloor(p)));
  if (!places.length) return { svg: '', width: 0, height: 0, floors, floor, style: 'plan', anchors: {} };

  // places without a position go in a row below
  const pos = new Map<string, Box>();
  let bottom = Math.max(0, ...places.map(p => { const b = boxOf(p); return b ? b[1] + b[3] : 0; }));
  let spare = 0;
  for (const p of places) pos.set(p.id, boxOf(p) ?? [spare++ * 1.9, bottom + 0.6, 1.4, 0.8]);
  if (spare) bottom += 1.4;

  const all = [...pos.values()];
  const x0 = Math.min(...all.map(b => b[0])), y0 = Math.min(...all.map(b => b[1]));
  const x1 = Math.max(...all.map(b => b[0] + b[2])), y1 = Math.max(...all.map(b => b[1] + b[3]));
  const labelled = drawnAreas.length > 1 && !mini ? 16 : 0;
  let W = (x1 - x0) * u + pad * 2, H = (y1 - y0) * u + pad * 2 + labelled + 14;
  let tx = pad - x0 * u, ty = pad - y0 * u + labelled;
  if (o.mini) {
    const hb = here ? pos.get(here) : undefined;
    const [cx, cy] = hb ? [hb[0] + hb[2] / 2, hb[1] + hb[3] / 2] : [(x0 + x1) / 2, (y0 + y1) / 2];
    W = H = o.mini;
    tx = o.mini / 2 - cx * u;
    ty = o.mini / 2 - cy * u;
  }
  const P = (x: number, y: number): [number, number] => [tx + x * u, ty + y * u];
  const px = (r: Rc): Rc => [tx + r[0] * u, ty + r[1] * u, tx + r[2] * u, ty + r[3] * u];
  const roomPx = (id: string): Rc => { const b = pos.get(id)!; return px([b[0], b[1], b[0] + b[2], b[1] + b[3]]); };
  const centre = (id: string): [number, number] => { const b = pos.get(id)!; return P(b[0] + b[2] / 2, b[1] + b[3] / 2); };
  const anchors: Record<string, [number, number]> = {};
  const pick = (key: string) => (o.picked === key ? ' picked' : '');
  const pop = (key: string) => (mini ? '' : ` data-pop="${esc(key)}"`);
  /** this drawing's patterns and gradients */
  const id = `${u}${mini ? 'm' : ''}`;
  /** wall thickness in pixels, outer and between rooms */
  const T = mini ? Math.max(2.5, u * 0.1) : Math.max(4, Math.min(9, u * 0.12)), Ti = T * 0.7;
  const F = Math.max(10, Math.min(12, u * 0.19));
  const looked = new Set(s.looked ?? []);

  // ——— the ways between rooms: openings where boxes touch, paths where they do not, stairs and ways out
  const ways: Way[] = [], paths: string[] = [], marks: string[] = [], doors: string[] = [];
  const done = new Set<string>(), withStairs = new Set<string>();
  for (const p of places) {
    const stairs: string[] = [];
    for (const x of e.edges(p)) {
      if (x.how === '楼梯') continue;
      const key = [p.id, x.to.id].sort().join('\u0000');
      if (done.has(key)) continue;
      done.add(key);
      const a = pos.get(p.id)!, b = pos.get(x.to.id);
      if (!b) {
        if (!shown(x.to.id) || !seen.has(p.id)) continue;
        const other = c.areaOf.get(x.to.id);
        // stairs to another floor of this plan: a mark in the room; a way into an area not drawn now: a label
        if (floor !== undefined && other === drawnAreas[0] && x.to.floor !== undefined) stairs.push(`${x.to.floor > floor ? '↑' : '↓'}${x.to.floor}楼|${x.to.id}`);
        else if (single) {
          const [cx] = centre(p.id), yy = ty + (a[1] + a[3]) * u + 14 + marks.filter(t => t.includes(`data-from="${esc(p.id)}"`)).length * 13;
          anchors[`stub:${p.id}>${x.to.id}`] = [cx, yy];
          marks.push(`<text class="hy-stub${pick(`stub:${p.id}>${x.to.id}`)}" data-from="${esc(p.id)}" x="${r1(cx)}" y="${r1(yy)}"${pop(`stub:${p.id}>${x.to.id}`)}>→ ${esc(x.to.id)}</text>`);
        }
        continue;
      }
      // touching walls: a door or an opening where they meet
      const vx = Math.abs(a[0] + a[2] - b[0]) < EPS ? a[0] + a[2] : Math.abs(b[0] + b[2] - a[0]) < EPS ? a[0] : undefined;
      const hy = Math.abs(a[1] + a[3] - b[1]) < EPS ? a[1] + a[3] : Math.abs(b[1] + b[3] - a[1]) < EPS ? a[1] : undefined;
      const cut = (v: boolean, at: number, lo: number, hi: number) => {
        if (hi - lo <= 0.2) return false;
        const mid = (lo + hi) / 2, half = (x.door ? Math.min(hi - lo - 0.16, 0.56) : Math.min(hi - lo - 0.16, Math.max(0.56, (hi - lo) * 0.7))) / 2;
        ways.push({ v, at, lo: mid - half, hi: mid + half, door: x.door, rooms: [p.id, x.to.id] });
        return true;
      };
      if (vx !== undefined && cut(true, vx, Math.max(a[1], b[1]), Math.min(a[1] + a[3], b[1] + b[3]))) continue;
      if (hy !== undefined && cut(false, hy, Math.max(a[0], b[0]), Math.min(a[0] + a[2], b[0] + b[2]))) continue;
      const [ax, ay] = centre(p.id), [bx, by] = centre(x.to.id);
      paths.push(`<line class="hy-path${x.how ? ' rough' : ''}" x1="${r1(ax)}" y1="${r1(ay)}" x2="${r1(bx)}" y2="${r1(by)}"/>`);
      if (x.door) {
        const state = String(s.flags[x.door] ?? '关'), mx = (ax + bx) / 2, my = (ay + by) / 2;
        anchors[`door:${x.door}`] = [mx, my];
        doors.push(`<g class="hy-dm${pick(`door:${x.door}`)}"${pop(`door:${x.door}`)}><title>${esc(`${x.door}：${state}`)}</title><rect class="hy-door${SHUT.has(state) ? ' shut' : OPEN.has(state) ? ' open' : ''}" x="${r1(mx - 4)}" y="${r1(my - 4)}" width="8" height="8"/>${mini ? '' : `<rect class="hy-hit" x="${r1(mx - 9)}" y="${r1(my - 9)}" width="18" height="18"/>`}</g>`);
      }
    }
    // the stairs of this room, in its top right corner
    if (stairs.length) withStairs.add(p.id);
    if (!mini) stairs.forEach((st, i) => {
      const [text, to] = st.split('|'), b = pos.get(p.id)!;
      const [sx, sy] = P(b[0] + b[2], b[1]), low = b[3] * u < 20 * stairs.length + 12;
      const x = sx - 24 - (low ? i * 38 : 0), y = low ? sy + (b[3] * u) / 2 : sy + 14 + i * 16;
      anchors[`stair:${p.id}>${to}`] = [x, y];
      marks.push(`<g class="hy-stair${pick(`stair:${p.id}>${to}`)}"${pop(`stair:${p.id}>${to}`)}><title>楼梯：通往${esc(to)}</title><rect x="${r1(x - 18)}" y="${r1(y - 8)}" width="36" height="16" rx="2"/><text x="${r1(x)}" y="${r1(y + 0.5)}">${esc(text)}</text></g>`);
    });
  }
  // doors in their gaps; a door that is also a thing of the room (防盗门) is that thing's mark
  for (const w of ways) {
    if (!w.door) continue;
    const state = String(s.flags[w.door] ?? '关');
    const [x, y] = w.v ? P(w.at, (w.lo + w.hi) / 2) : P((w.lo + w.hi) / 2, w.at);
    const L = (w.hi - w.lo) * u, key = `door:${w.door}`;
    anchors[key] = [x, y];
    const hit = mini ? '' : `<rect class="hy-hit" x="${r1(x - (w.v ? 9 : L / 2))}" y="${r1(y - (w.v ? L / 2 : 9))}" width="${r1(w.v ? 18 : L)}" height="${r1(w.v ? L : 18)}"/>`;
    doors.push(`<g class="hy-dm${pick(key)}"${pop(key)}><title>${esc(`${w.door}：${state}`)}</title>${doorSymbol(x, y, w.v, L, state, !mini)}${hit}</g>`);
  }

  // ——— the things of the rooms the player has been in, laid out, and the windows in their walls
  const laid = new Map<string, Laid[]>(), windows: Array<{ p: Place; t: Thing; v: boolean; at: number; lo: number; hi: number; side: number }> = [];
  const doorThings = new Map<string, string>();
  for (const p of places) {
    if (!seen.has(p.id)) continue;
    const b = pos.get(p.id)!;
    const things = (p.things ?? []).filter(t => e.conditions(t.if));
    const doorsHere = new Set(e.edges(p).map(x => x.door).filter(Boolean) as string[]);
    // in front of each way in, a space kept free
    const keep: Rc[] = ways.filter(w => w.rooms.includes(p.id)).map(w => {
      const d = 0.42;
      if (w.v) return w.at <= b[0] + EPS ? [w.at, w.lo, w.at + d, w.hi] as Rc : [w.at - d, w.lo, w.at, w.hi] as Rc;
      return w.at <= b[1] + EPS ? [w.lo, w.at, w.hi, w.at + d] as Rc : [w.lo, w.at - d, w.hi, w.at] as Rc;
    });
    const furniture: Thing[] = [];
    for (const t of things) {
      if (doorsHere.has(t.id)) { doorThings.set(t.id, p.id); continue; }
      if (shapeOf(t) !== '窗') { furniture.push(t); continue; }
      // a window sits in the wall nearest its `at`, else in the middle of the longest wall without a way in
      const [ww] = t.size ?? SHAPES['窗'].size;
      const sides: Array<[boolean, number, number, number, number]> = [[false, b[1], b[0], b[0] + b[2], 0], [true, b[0] + b[2], b[1], b[1] + b[3], 90], [false, b[1] + b[3], b[0], b[0] + b[2], 180], [true, b[0], b[1], b[1] + b[3], 270]];
      const shared = (sd: [boolean, number, number, number, number]) => places.some(q => {
        if (q === p) return false;
        const k = pos.get(q.id)!;
        return sd[0] ? (Math.abs(k[0] - sd[1]) < EPS || Math.abs(k[0] + k[2] - sd[1]) < EPS) && Math.min(sd[3], k[1] + k[3]) - Math.max(sd[2], k[1]) > 0.2
          : (Math.abs(k[1] - sd[1]) < EPS || Math.abs(k[1] + k[3] - sd[1]) < EPS) && Math.min(sd[3], k[0] + k[2]) - Math.max(sd[2], k[0]) > 0.2;
      });
      const sd = t.at
        ? sides.reduce((a, x) => (Math.abs((x[0] ? t.at![0] : t.at![1]) - x[1]) < Math.abs((a[0] ? t.at![0] : t.at![1]) - a[1]) ? x : a))
        : [...sides].sort((a, x) => Number(shared(a)) - Number(shared(x)) || (x[3] - x[2]) - (a[3] - a[2]))[0];
      const mid = t.at ? (sd[0] ? t.at[1] : t.at[0]) : (sd[2] + sd[3]) / 2;
      const cm = Math.max(sd[2] + ww / 2 + 0.08, Math.min(sd[3] - ww / 2 - 0.08, mid));
      windows.push({ p, t, v: sd[0], at: sd[1], lo: cm - ww / 2, hi: cm + ww / 2, side: sd[4] });
    }
    laid.set(p.id, layOut(b, furniture, keep));
  }

  // ——— walls: every side of every room, split where another room shares it, less the ways through it
  const segs = new Map<string, Seg>();
  for (const p of places) {
    const b = pos.get(p.id)!;
    const sides: Array<[boolean, number, number, number]> = [[false, b[1], b[0], b[0] + b[2]], [false, b[1] + b[3], b[0], b[0] + b[2]], [true, b[0], b[1], b[1] + b[3]], [true, b[0] + b[2], b[1], b[1] + b[3]]];
    for (const [v, at, lo, hi] of sides) {
      const share: Array<{ q: Place; lo: number; hi: number }> = [];
      for (const q of places) {
        if (q === p) continue;
        const k = pos.get(q.id)!;
        const on = v ? Math.abs(k[0] - at) < EPS || Math.abs(k[0] + k[2] - at) < EPS : Math.abs(k[1] - at) < EPS || Math.abs(k[1] + k[3] - at) < EPS;
        const [a, z] = v ? [Math.max(lo, k[1]), Math.min(hi, k[1] + k[3])] : [Math.max(lo, k[0]), Math.min(hi, k[0] + k[2])];
        if (on && z - a > EPS) share.push({ q, lo: a, hi: z });
      }
      const cuts = [...new Set([lo, hi, ...share.flatMap(x => [x.lo, x.hi])].map(n => +n.toFixed(4)))].sort((a, z) => a - z);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const a = cuts[i], z = cuts[i + 1], m = (a + z) / 2, q = share.find(x => x.lo <= m && m <= x.hi)?.q;
        const fog = !seen.has(p.id) && (!q || !seen.has(q.id));
        const key = `${v}|${at.toFixed(3)}|${a}|${z}`, old = segs.get(key);
        segs.set(key, { v, at, lo: a, hi: z, inner: !!q, fog: old ? old.fog && fog : fog, rail: !q && !!p.rail });
      }
    }
  }
  const walls: string[] = [], fogWalls: string[] = [];
  for (const sg of segs.values()) {
    // the pieces of this wall between the ways through it
    let pieces: Array<[number, number, boolean, boolean]> = [[sg.lo, sg.hi, true, true]];
    for (const w of ways) {
      if (w.v !== sg.v || Math.abs(w.at - sg.at) > EPS) continue;
      pieces = pieces.flatMap(([a, z, ca, cz]): Array<[number, number, boolean, boolean]> => {
        if (w.hi <= a || w.lo >= z) return [[a, z, ca, cz]];
        return [...(w.lo > a ? [[a, w.lo, ca, false] as [number, number, boolean, boolean]] : []), ...(w.hi < z ? [[w.hi, z, false, cz] as [number, number, boolean, boolean]] : [])];
      });
    }
    const t = sg.inner ? Ti : T;
    for (const [a, z, ca, cz] of pieces) {
      if (sg.fog) {
        const [p1, p2] = sg.v ? [P(sg.at, a), P(sg.at, z)] : [P(a, sg.at), P(z, sg.at)];
        fogWalls.push(`<line class="hy-wall-fog" x1="${r1(p1[0])}" y1="${r1(p1[1])}" x2="${r1(p2[0])}" y2="${r1(p2[1])}"/>`);
        continue;
      }
      if (sg.rail) {
        // a railing: a thin rail on posts
        const [p1, p2] = sg.v ? [P(sg.at, a), P(sg.at, z)] : [P(a, sg.at), P(z, sg.at)];
        walls.push(`<line class="hy-rail" x1="${r1(p1[0])}" y1="${r1(p1[1])}" x2="${r1(p2[0])}" y2="${r1(p2[1])}"/><line class="hy-rail-p" x1="${r1(p1[0])}" y1="${r1(p1[1])}" x2="${r1(p2[0])}" y2="${r1(p2[1])}"/>`);
        continue;
      }
      const lo = a * u - (ca ? t / 2 : 0), len = (z - a) * u + (ca ? t / 2 : 0) + (cz ? t / 2 : 0);
      walls.push(sg.v
        ? `<rect class="hy-wall" x="${r1(tx + sg.at * u - t / 2)}" y="${r1(ty + lo)}" width="${r1(t)}" height="${r1(len)}"/>`
        : `<rect class="hy-wall" x="${r1(tx + lo)}" y="${r1(ty + sg.at * u - t / 2)}" width="${r1(len)}" height="${r1(t)}"/>`);
    }
  }

  // ——— floors, light and fog
  const grounds = new Set(places.filter(p => seen.has(p.id)).map(groundOf));
  const floorsSvg: string[] = [], shade: string[] = [], spill: string[] = [];
  for (const p of places) {
    const [rx, ry, rx2, ry2] = roomPx(p.id), w = rx2 - rx, h = ry2 - ry;
    const cls = p.id === here ? 'here' : seen.has(p.id) ? 'seen' : 'known';
    anchors[`room:${p.id}`] = [rx + w / 2, ry + Math.min(h / 2, 18)];
    const fill = cls === 'known' ? `url(#hy-fog-${id})` : `url(#hy-g-${id}-${groundOf(p)})`;
    floorsSvg.push(`<g class="hy-room ${cls}${e.isDark(p) ? ' dark' : ''}${pick(`room:${p.id}`)}"${pop(`room:${p.id}`)}><title>${esc(p.name ?? p.id)}${p.floor !== undefined ? `（${p.floor}楼）` : ''}</title><rect x="${r1(rx)}" y="${r1(ry)}" width="${r1(w)}" height="${r1(h)}" fill="${fill}"/></g>`);
    if (cls === 'known') continue;
    // shadow along the walls; the lamp in the room where the player is; dimmer where they have only been
    const d = Math.min(u * 0.16, w / 3, h / 3);
    shade.push(`<rect x="${r1(rx)}" y="${r1(ry)}" width="${r1(w)}" height="${r1(d)}" fill="url(#hy-ao-${id}-t)"/><rect x="${r1(rx)}" y="${r1(ry2 - d)}" width="${r1(w)}" height="${r1(d)}" fill="url(#hy-ao-${id}-b)"/><rect x="${r1(rx)}" y="${r1(ry)}" width="${r1(d)}" height="${r1(h)}" fill="url(#hy-ao-${id}-l)"/><rect x="${r1(rx2 - d)}" y="${r1(ry)}" width="${r1(d)}" height="${r1(h)}" fill="url(#hy-ao-${id}-r)"/>`);
    shade.push(`<rect class="hy-tint" x="${r1(rx)}" y="${r1(ry)}" width="${r1(w)}" height="${r1(h)}"/>`);
    if (p.id === here && !e.isDark(p)) shade.push(`<rect x="${r1(rx)}" y="${r1(ry)}" width="${r1(w)}" height="${r1(h)}" fill="url(#hy-lamp-${id})"/>`);
    else shade.push(`<rect class="hy-dim${e.isDark(p) ? ' dark' : ''}${p.id === here ? ' here' : ''}" x="${r1(rx)}" y="${r1(ry)}" width="${r1(w)}" height="${r1(h)}"/>`);
  }
  // the night through each window, a little way into the room
  for (const wn of windows) {
    const [rx, ry, rx2, ry2] = roomPx(wn.p.id);
    const a = wn.lo * u, z = wn.hi * u, spread = (z - a) * 0.45;
    const deep = Math.min(u * 1.1, (wn.v ? rx2 - rx : ry2 - ry) * 0.7);
    const line = wn.v ? tx + wn.at * u : ty + wn.at * u, inward = wn.side === 0 || wn.side === 270 ? 1 : -1, far = line + deep * inward;
    const pts = wn.v ? [[line, ty + a], [line, ty + z], [far, ty + z + spread], [far, ty + a - spread]] : [[tx + a, line], [tx + z, line], [tx + z + spread, far], [tx + a - spread, far]];
    const clip = (q: number[]) => [Math.max(rx, Math.min(rx2, q[0])), Math.max(ry, Math.min(ry2, q[1]))];
    spill.push(`<polygon class="hy-spill" points="${pts.map(q => clip(q).map(r1).join(',')).join(' ')}" fill="url(#hy-sp-${id}-${wn.side})"/>`);
  }

  // ——— furniture, items, people and their labels
  const furn: string[] = [], items: string[] = [], tokens: string[] = [], labels: string[] = [];
  const taken: Rc[] = [], marksPx: Rc[] = [], furnPx: Rc[] = [];
  /** where each clickable mark is drawn, to outline the picked one */
  const boxes: Record<string, Rc> = {};
  const keyOf = (p: Place, t: Thing) => `thing:${p.id}/${t.id}`;
  // a name only names its mark: the mark is what is clicked
  const label = (text: string, cls: string, b: Rc, font: number) => {
    labels.push(`<text class="hy-lb ${cls}" x="${r1(cls.includes('lft') ? b[0] : (b[0] + b[2]) / 2)}" y="${r1((b[1] + b[3]) / 2 + 0.5)}" font-size="${r1(font)}">${esc(text)}</text>`);
    taken.push(b);
  };
  const inner = (id: string): Rc => { const [a, b, c2, d] = roomPx(id); return [a + T / 2 + 1, b + T / 2 + 1, c2 - T / 2 - 1, d - T / 2 - 1]; };
  // room names first, in the top left corner (in the middle of rooms not yet entered)
  for (const p of places) {
    const name = p.id.length > 6 ? `${p.id.slice(0, 5)}…` : p.id, [rx, ry, rx2, ry2] = roomPx(p.id);
    const fs = mini ? 9 : Math.max(9.5, Math.min(11, u * 0.19));
    if (!seen.has(p.id)) {
      if (mini) continue;
      labels.push(`<text class="hy-rn known" x="${r1((rx + rx2) / 2)}" y="${r1((ry + ry2) / 2)}" font-size="${r1(fs)}">${esc(name)}</text>`);
      continue;
    }
    if (mini && p.id !== here) continue;
    const w = textWidth(name, fs) + name.length * 1.5 + 4, x = rx + T / 2 + 4, y = ry + T / 2 + 3;
    labels.push(`<text class="hy-rn${p.id === here ? ' here' : ''}" x="${r1(x)}" y="${r1(y + fs * 0.85)}" font-size="${r1(fs)}">${esc(name)}</text>`);
    taken.push([x, y, x + w, y + fs + 2]);
  }
  for (const p of places) {
    const list = laid.get(p.id);
    if (!list) continue;
    const far = p.id === here ? '' : ' far';
    for (const l of list) {
      const key = keyOf(p, l.t), [cx, cy] = P(l.c[0], l.c[1]), b = px(l.box);
      anchors[key] = [cx, cy];
      boxes[key] = b;
      marksPx.push(b);
      furnPx.push(b);
      const seenIt = looked.has(`${p.id}/${l.t.id}`);
      furn.push(`<g class="hy-fn s-${l.shape}${far}${seenIt ? ' looked' : ''}${l.t.shop ? ' shop' : ''}${pick(key)}"${pop(key)} transform="translate(${r1(cx)} ${r1(cy)})${l.turn ? ` rotate(${l.turn})` : ''}"><title>${esc(l.t.name ?? l.t.id)}</title>${SHAPES[l.shape].draw(l.size[0] * u, l.size[1] * u)}</g>`);
    }
  }
  for (const wn of windows) {
    const key = keyOf(wn.p, wn.t), a = wn.lo * u, z = wn.hi * u, line = wn.v ? tx + wn.at * u : ty + wn.at * u;
    const [x, y, w, h] = wn.v ? [line - T / 2, ty + a, T, z - a] : [tx + a, line - T / 2, z - a, T];
    anchors[key] = [x + w / 2, y + h / 2];
    const seenIt = looked.has(`${wn.p.id}/${wn.t.id}`);
    const glass = wn.v ? `<line x1="${r1(line)}" y1="${r1(y + 1)}" x2="${r1(line)}" y2="${r1(y + h - 1)}"/>` : `<line x1="${r1(x + 1)}" y1="${r1(line)}" x2="${r1(x + w - 1)}" y2="${r1(line)}"/>`;
    furn.push(`<g class="hy-win-m${wn.p.id === here ? '' : ' far'}${seenIt ? ' looked' : ''}${pick(key)}"${pop(key)}><title>${esc(wn.t.name ?? wn.t.id)}</title><rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}"/>${glass}${mini ? '' : `<rect class="hy-hit" x="${r1(x - 5)}" y="${r1(y - 5)}" width="${r1(w + 10)}" height="${r1(h + 10)}"/>`}</g>`);
  }
  // the items the player can see: dots on what they lie on or in, spread along it, else on the floor
  const itemSpots: Array<{ id: string; p: Place; x: number; y: number; sides: Side[] }> = [];
  const IF = F - 0.5;
  for (const p of places) {
    if (!seen.has(p.id)) continue;
    const list = laid.get(p.id) ?? [], ids = e.itemsIn(p.id).filter(i => !e.carrying(i));
    const byThing = new Map<string, string[]>();
    for (const i of ids) { const at = e.itemAt(i), k = at?.thing && list.some(l => l.t.id === at.thing) ? at.thing : ''; byThing.set(k, [...(byThing.get(k) ?? []), i]); }
    for (const [thingId, group] of byThing) {
      const l = list.find(x => x.t.id === thingId);
      if (l) {
        // along the thing, in two lines when it holds more than two and is deep enough; each named on its way out
        const b = px(l.box), w = b[2] - b[0], h = b[3] - b[1], wide = w >= h;
        const rows = group.length > 2 && Math.min(w, h) >= 20 ? 2 : 1, cols = Math.ceil(group.length / rows);
        group.forEach((i, k) => {
          // where it is from the middle of the thing (-0.5 … 0.5 across and down), and how far that is drawn out
          const al = ((k % cols) + 0.5) / cols - 0.5, ac = rows === 1 ? 0 : Math.floor(k / cols) ? 0.25 : -0.25;
          const [lx, ly] = wide ? [al, ac] : [ac, al], [sx, sy] = wide ? [0.76, 1.12] : [1.12, 0.76];
          const x = (b[0] + b[2]) / 2 + w * lx * sx, y = (b[1] + b[3]) / 2 + h * ly * sy;
          const hz: Side = lx < 0 ? 'left' : 'right', vt: Side = ly < 0 ? 'above' : 'below';
          const out: Side[] = lx || ly ? (Math.abs(lx) >= Math.abs(ly) ? [hz, vt] : [vt, hz]) : [];
          const sides = [...out, ...(wide ? ['below', 'above', 'right', 'left'] as Side[] : ['right', 'left', 'below', 'above'] as Side[]).filter(sd => !out.includes(sd))];
          itemSpots.push({ id: i, p, x, y, sides });
        });
        continue;
      }
      for (const i of group) {
        const [x, y] = freeSpot(inner(p.id), 6, [...marksPx, ...itemSpots.map(sp => around(sp.x, sp.y, 12, 12))], centre(p.id), Math.max(5, u * 0.1));
        itemSpots.push({ id: i, p, x, y, sides: ['right', 'left', 'below', 'above'] });
      }
    }
  }
  for (const sp of itemSpots) {
    const key = `item:${sp.id}`, seenIt = looked.has(`物:${sp.id}`), r = mini ? 2 : 4;
    anchors[key] = [sp.x, sp.y];
    boxes[key] = around(sp.x, sp.y, 12, 12);
    marksPx.push(around(sp.x, sp.y, r * 2 + 2, r * 2 + 2));
    items.push(`<g class="hy-it${sp.p.id === here ? '' : ' far'}${seenIt ? ' looked' : ''}${pick(key)}"${pop(key)}><title>${esc(sp.id)}</title><circle class="dot" cx="${r1(sp.x)}" cy="${r1(sp.y)}" r="${r}"/></g>`);
  }
  // the people where the player stands: the player in the clearest spot near the middle, the others around;
  // the people in the places in view, in their own rooms
  let you: [number, number] | undefined;
  const people: Array<{ id: string; x: number; y: number; alive: boolean; at: string }> = [];
  if (here && pos.has(here)) {
    const room = inner(here), R = mini ? 4.5 : 8;
    const busy = () => [...marksPx, ...people.map(q => around(q.x, q.y, R * 2 + 4, R * 2 + 4)), ...(you ? [around(you[0], you[1], R * 2 + 4, R * 2 + 4)] : [])];
    // with room around each for its name
    you = freeSpot(room, mini ? R : R + 5, busy(), centre(here), Math.max(4, u * 0.08));
    for (const [pid, st] of Object.entries(s.people)) {
      if (pid === YOU || st.place !== here) continue;
      const [x, y] = freeSpot(room, mini ? R : R + 9, busy(), [you[0] + R * 3, you[1]], Math.max(4, u * 0.08));
      people.push({ id: pid, x, y, alive: st.alive, at: here });
    }
    for (const at of e.inView().filter(id => id !== here && pos.has(id))) {
      for (const [pid, st] of Object.entries(s.people)) {
        if (pid === YOU || st.place !== at) continue;
        const [x, y] = freeSpot(inner(at), mini ? R : R + 9, busy(), centre(at), Math.max(4, u * 0.08));
        people.push({ id: pid, x, y, alive: st.alive, at });
      }
    }
    for (const q of people) {
      const name = e.shown(q.id), key = `person:${q.id}`;
      anchors[key] = [q.x, q.y];
      boxes[key] = around(q.x, q.y, R * 2 + 2, R * 2 + 2);
      marksPx.push(around(q.x, q.y, R * 2, R * 2));
      tokens.push(`<g class="hy-tok${q.alive ? '' : ' dead'}${pick(key)}"${pop(key)}><title>${esc(name)}${q.alive ? '' : '（尸体）'}</title><circle cx="${r1(q.x)}" cy="${r1(q.y)}" r="${R}"/>${mini ? '' : `<text x="${r1(q.x)}" y="${r1(q.y + 0.5)}">${esc([...name][0] ?? '')}</text>`}</g>`);
    }
    tokens.push(`<circle class="hy-you-ring" cx="${r1(you[0])}" cy="${r1(you[1])}" r="${R}"/><circle class="hy-you" cx="${r1(you[0])}" cy="${r1(you[1])}" r="${mini ? R : R - 1.5}"/>`);
    marksPx.push(around(you[0], you[1], R * 2, R * 2));
  }
  if (!mini) {
    for (const [door, pid] of doorThings) {
      const at = anchors[`door:${door}`];
      if (!at) continue;
      const b = placeLabel(door, IF, around(at[0], at[1], 14, 14), ['below', 'above', 'left', 'right'], inner(pid), taken, marksPx);
      label(door, `door${looked.has(`${pid}/${door}`) ? ' looked' : ''}${pid === here ? '' : ' far'}`, b, IF);
    }
    // an item's name keeps off the dots and the people as it keeps off the other names (small, but lost when
    // covered), and may lie over furniture, as its outline keeps it legible there
    const small = marksPx.filter(r => !furnPx.includes(r));
    for (const sp of itemSpots) {
      const text = sp.id.length > 6 ? short(sp.id, 6) : sp.id;
      const b = placeLabel(text, IF, around(sp.x, sp.y, 10, 10), sp.sides, inner(sp.p.id), [...taken, ...small], []);
      label(text, `it${looked.has(`物:${sp.id}`) ? ' looked' : ''}${sp.p.id === here ? '' : ' far'}`, b, IF);
    }
    for (const p of places) {
      for (const l of laid.get(p.id) ?? []) {
        const name = l.t.name ?? l.t.id, text = name.length > 6 ? short(name, 6) : name, own = px(l.box);
        const b = placeLabel(text, F, own, ['in', 'below', 'above', 'right', 'left'], inner(p.id), taken, marksPx);
        label(text, `fn${looked.has(`${p.id}/${l.t.id}`) ? ' looked' : ''}${p.id === here ? '' : ' far'}${l.t.shop ? ' shop' : ''}`, b, F);
      }
    }
    for (const wn of windows) {
      const key = keyOf(wn.p, wn.t), at = anchors[key], name = wn.t.name ?? wn.t.id, text = name.length > 6 ? short(name, 6) : name;
      const b = placeLabel(text, IF, around(at[0], at[1], wn.v ? T : (wn.hi - wn.lo) * u, wn.v ? (wn.hi - wn.lo) * u : T), wn.v ? (wn.side === 90 ? ['left'] : ['right']) : (wn.side === 0 ? ['below'] : ['above']), inner(wn.p.id), taken, marksPx);
      label(text, `win${looked.has(`${wn.p.id}/${wn.t.id}`) ? ' looked' : ''}${wn.p.id === here ? '' : ' far'}`, b, IF);
    }
    for (const q of people) {
      const name = e.shown(q.id);
      const b = placeLabel(name, IF, around(q.x, q.y, 16, 16), ['below', 'above', 'right', 'left'], inner(q.at), taken, marksPx);
      label(name, `pp${q.alive ? '' : ' dead'}${q.at === here ? '' : ' far'}`, b, IF);
    }
  }
  // the picked one, outlined
  const sb = o.picked && !mini ? boxes[o.picked] : undefined;
  const sel = sb ? `<rect class="hy-sel" x="${r1(sb[0] - 3)}" y="${r1(sb[1] - 3)}" width="${r1(sb[2] - sb[0] + 6)}" height="${r1(sb[3] - sb[1] + 6)}" rx="3"/>` : '';

  // what the player hears, as ripples in the room it comes from, with what it is but not who: small and faint, in
  // that room, in the clear spot nearest the ripple (off the names, and the people and the dots most of all; over
  // furniture if it must), in a few short lines (four, or five in a narrow gap), written over everything else
  const ripples: string[] = [], heardWords: string[] = [];
  const dotsAndPeople = marksPx.filter(r => !furnPx.includes(r));
  const heard = new Map<string, string[]>();
  for (const h of e.heard()) if (pos.has(h.place)) heard.set(h.place, [...(heard.get(h.place) ?? []), h.text]);
  const SF = 9.5, lineH = SF + 2.5;
  for (const [pid, texts] of heard) {
    const [x, y, x2, y2] = roomPx(pid), w = x2 - x, h = y2 - y;
    const cx = x + w / 2, cy = y + h * 0.5, r = Math.max(5, Math.min(w, h) * 0.24);
    if (!mini) {
      // as wide as fits best: a narrower block, in more lines, finds a gap a wide one does not
      const room = inner(pid), text = texts.join('、');
      let best: { box: Rc; cost: number; lines: string[] } | undefined;
      for (const width of [128, 104, 84, 64]) {
        const lines = wrapEven(text, SF * 1.05, Math.min(room[2] - room[0] - 6, width), width < 80 ? 5 : 4);
        const bw = Math.max(...lines.map(l => textWidth(l, SF * 1.05))) + 4, bh = lines.length * lineH + 2;
        const at = placeFree(bw, bh, [cx, cy + r + bh / 2 + 2], room, [[taken, 6], [dotsAndPeople, 12], [furnPx, 1]]);
        const cost = at.cost + lines.length * 15;
        if (!best || cost < best.cost) best = { ...at, cost, lines };
      }
      const { box: b, lines } = best!;
      taken.push(b);
      heardWords.push(`<g class="hy-sound"><text>${lines.map((l, i) => `<tspan x="${r1((b[0] + b[2]) / 2)}" y="${r1(b[1] + 1 + lineH * (i + 0.5))}">${esc(l)}</tspan>`).join('')}</text></g>`);
    }
    ripples.push(`<g class="hy-sound"><title>听到：${esc(texts.join('、'))}</title>${[0, 1, 2].map(i => `<circle cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(r)}" style="animation-delay:${(i * 0.8).toFixed(1)}s"/>`).join('')}</g>`);
  }
  const areaLabels = labelled ? drawnAreas.map(a => {
    const bs = a.places.filter(p => pos.has(p.id)).map(p => pos.get(p.id)!);
    if (!bs.length) return '';
    const [lx, ly] = P(Math.min(...bs.map(b => b[0])), Math.min(...bs.map(b => b[1])));
    return `<text class="hy-arealabel" x="${r1(lx)}" y="${r1(ly - T / 2 - 6)}">${esc(areaLabel(a))}</text>`;
  }) : [];

  const look = e.mod.map.look ?? {};
  const vars = [look.light ? `--hy-light:${look.light}` : '', look.wall ? `--hy-wall:${look.wall}` : '', look.tint ? `--hy-tint:${look.tint}` : ''].filter(Boolean).join(';');
  /** a gradient from the side named, strong there and gone at the other */
  const grad = (name: string, cls: string, [x1, y1, x2, y2]: number[]) => `<linearGradient id="${name}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" class="${cls}0"/><stop offset="1" class="${cls}1"/></linearGradient>`;
  const FROM: Record<string, number[]> = { t: [0, 0, 0, 1], b: [0, 1, 0, 0], l: [0, 0, 1, 0], r: [1, 0, 0, 0], 0: [0, 0, 0, 1], 180: [0, 1, 0, 0], 270: [0, 0, 1, 0], 90: [1, 0, 0, 0] };
  const defs = `<defs>${groundDefs(u, id, grounds)}
    <pattern id="hy-fog-${id}" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hy-fogb" width="7" height="7"/><line class="hy-fogl" x1="0" y1="0" x2="0" y2="7"/></pattern>
    ${['t', 'b', 'l', 'r'].map(k => grad(`hy-ao-${id}-${k}`, 'hy-ao', FROM[k])).join('')}${['0', '90', '180', '270'].map(k => grad(`hy-sp-${id}-${k}`, 'hy-sp', FROM[k])).join('')}
    <radialGradient id="hy-lamp-${id}" cx=".5" cy=".45" r=".75"><stop offset="0" class="hy-lamp0"/><stop offset=".6" class="hy-lamp1"/><stop offset="1" class="hy-lamp2"/></radialGradient>
    <filter id="hy-sh-${id}" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="${mini ? 0.6 : 1.4}" dy="${mini ? 0.9 : 2}" stdDeviation="${mini ? 0.6 : 1.3}" flood-color="#000" flood-opacity=".6"/></filter></defs>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="hy-planv${mini ? ' mini' : ''}" width="${r1(W)}" height="${r1(H)}" viewBox="0 0 ${r1(W)} ${r1(H)}" role="img" aria-label="地图"${vars ? ` style="${vars}"` : ''}>
    ${defs}<rect class="hy-plan-bg" width="${r1(W)}" height="${r1(H)}"/>${areaLabels.join('')}${paths.join('')}
    <g class="hy-floors">${floorsSvg.join('')}</g><g class="hy-spills">${spill.join('')}</g>
    <g class="hy-furn" filter="url(#hy-sh-${id})">${furn.filter(f => f.startsWith('<g class="hy-fn')).join('')}</g>
    <g class="hy-shade">${shade.join('')}</g>
    <g class="hy-walls">${fogWalls.join('')}${walls.join('')}</g>${furn.filter(f => f.startsWith('<g class="hy-win-m')).join('')}${doors.join('')}
    ${items.join('')}${ripples.join('')}${tokens.join('')}${labels.join('')}${heardWords.join('')}${sel}${marks.join('')}</svg>`;
  return { svg, width: W, height: H, floors, floor, style: 'plan', anchors, you };
}

// ———————————————————————————— region maps

/** A closed (or open) curve through the points, for terrain with soft edges. */
function smooth(pts: Array<[number, number]>, closed: boolean): string {
  const n = pts.length;
  if (n < 3) return `M${pts.map(p => p.map(r1).join(',')).join(' L')}${closed ? ' Z' : ''}`;
  const Q = (i: number) => pts[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
  let d = `M${r1(pts[0][0])},${r1(pts[0][1])}`;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p0 = Q(i - 1), p1 = Q(i), p2 = Q(i + 1), p3 = Q(i + 2);
    d += ` C${r1(p1[0] + (p2[0] - p0[0]) / 6)},${r1(p1[1] + (p2[1] - p0[1]) / 6)} ${r1(p2[0] - (p3[0] - p1[0]) / 6)},${r1(p2[1] - (p3[1] - p1[1]) / 6)} ${r1(p2[0])},${r1(p2[1])}`;
  }
  return d + (closed ? ' Z' : '');
}

/** A small number from a name, to vary the drawings of places a little and the same each time. */
const hash = (t: string) => [...t].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

/** A place on a region map, seen from above, by its icon: a house, trees, rocks, a boat, water, else a clearing. r is its size. */
function placeIcon(icon: string | undefined, x: number, y: number, r: number, seed: number): string {
  const f = (v: number) => r1(v);
  switch (icon) {
    case '屋': {
      const w = r * 2.2, h = r * 1.6, tilt = ((seed % 7) - 3) * 2;
      return `<g transform="translate(${f(x)} ${f(y)}) rotate(${tilt})"><rect class="ic-wall" x="${f(-w / 2)}" y="${f(-h / 2)}" width="${f(w)}" height="${f(h)}" rx="1"/>`
        + `<path class="ic-roof" d="M${f(-w / 2)},${f(-h / 2)} H${f(w / 2)} L${f(w / 2 - h * 0.2)},0 H${f(-w / 2 + h * 0.2)} Z"/><path class="ic-roof2" d="M${f(-w / 2)},${f(h / 2)} H${f(w / 2)} L${f(w / 2 - h * 0.2)},0 H${f(-w / 2 + h * 0.2)} Z"/>`
        + `<line class="ic-ridge" x1="${f(-w / 2 + h * 0.2)}" y1="0" x2="${f(w / 2 - h * 0.2)}" y2="0"/></g>`;
    }
    case '林': {
      const t = [[-0.7, 0.2, 0.85], [0.55, 0.35, 0.8], [-0.05, -0.55, 0.95], [0.2, 0.75, 0.6]];
      return t.map(([dx, dy, k]) => `<circle class="ic-tree" cx="${f(x + dx * r)}" cy="${f(y + dy * r)}" r="${f(r * k)}"/><circle class="ic-leaf" cx="${f(x + dx * r - r * k * 0.25)}" cy="${f(y + dy * r - r * k * 0.25)}" r="${f(r * k * 0.5)}"/>`).join('');
    }
    case '石': {
      const rock = (dx: number, dy: number, k: number) => `<path class="ic-rock" d="M${f(x + dx - k)},${f(y + dy + k * 0.5)} l${f(k * 0.3)},${f(-k)} l${f(k * 0.9)},${f(-k * 0.35)} l${f(k * 0.8)},${f(k * 0.7)} l${f(-k * 0.25)},${f(k * 0.75)} Z"/>`;
      return rock(-r * 0.4, 0, r * 1.05) + rock(r * 0.7, r * 0.45, r * 0.65) + rock(-r * 0.2, r * 0.9, r * 0.5);
    }
    case '船': return `<g transform="translate(${f(x)} ${f(y)}) rotate(${-18 + (seed % 5) * 6})"><path class="ic-boat" d="M${f(-r * 1.7)},0 Q${f(-r * 1.2)},${f(-r * 0.75)} ${f(r * 0.4)},${f(-r * 0.7)} L${f(r * 1.8)},0 L${f(r * 0.4)},${f(r * 0.7)} Q${f(-r * 1.2)},${f(r * 0.75)} ${f(-r * 1.7)},0 Z"/><path class="ic-deck" d="M${f(-r * 1.1)},0 L${f(r * 0.9)},0"/><rect class="ic-cabin" x="${f(-r * 0.6)}" y="${f(-r * 0.35)}" width="${f(r * 0.7)}" height="${f(r * 0.7)}" rx="1"/></g>`;
    case '水': return `<circle class="ic-ring" cx="${f(x)}" cy="${f(y)}" r="${f(r * 1.5)}"/><circle class="ic-buoy" cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.6)}"/>`;
    default: return `<circle class="ic-ground" cx="${f(x)}" cy="${f(y)}" r="${f(r * 1.1)}"/><circle class="ic-dot" cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.35)}"/>`;
  }
}

/**
 * The outdoors, seen from above like the floor plans: the area's land (`ground`), its terrain with soft edges
 * (the sea with a beach and foam along it, hatched hills, woods), roads between the places with their minutes
 * (trails as footpaths, ways by boat dotted over the water), each place drawn by its icon and named, buildings
 * set in the area as blocks to open, and fog over what the player has not reached.
 */
function drawRegion(c: Ctx, area: Area): Drawn {
  const { e, s, o, here, seen, shown } = c;
  const u = o.unit, mini = !!o.mini;
  const places = area.places.filter(p => shown(p.id));
  const at = new Map<string, [number, number]>();
  let spare = 0;
  const maxY = Math.max(0, ...places.filter(p => p.pos).map(p => p.pos![1] * SY));
  for (const p of places) at.set(p.id, p.pos ? [p.pos[0] * SX, p.pos[1] * SY] : [spare++ * SX, maxY + SY]);
  // the areas set inside this one, as blocks
  const inner = c.e.mod.map.areas.filter(a => a.in === area.id && a.at && a.places.some(p => shown(p.id)));
  const pts = [...at.values(), ...inner.map(a => [a.at![0] * SX, a.at![1] * SY] as [number, number])];
  const gx0 = Math.min(...pts.map(p => p[0])) - 1.1, gy0 = Math.min(...pts.map(p => p[1])) - 1;
  const gx1 = Math.max(...pts.map(p => p[0])) + 1.1, gy1 = Math.max(...pts.map(p => p[1])) + 1.1;
  const wide = Math.max(0, 6 - (gx1 - gx0)) / 2, tall = Math.max(0, 4 - (gy1 - gy0)) / 2;
  let W = (gx1 - gx0 + wide * 2) * u, H = (gy1 - gy0 + tall * 2) * u, tx = (wide - gx0) * u, ty = (tall - gy0) * u;
  if (o.mini) {
    const h = here ? at.get(here) : undefined;
    const [cx, cy] = h ?? [(gx0 + gx1) / 2, (gy0 + gy1) / 2];
    W = H = o.mini;
    tx = o.mini / 2 - cx * u;
    ty = o.mini / 2 - cy * u;
  }
  const P = (gx: number, gy: number): [number, number] => [tx + gx * u, ty + gy * u];
  const pt = (id: string) => P(...at.get(id)!);
  const anchors: Record<string, [number, number]> = {};
  const pick = (key: string) => (o.picked === key ? ' picked' : '');
  const pop = (key: string) => (mini ? '' : ` data-pop="${esc(key)}"`);
  const r = mini ? 4.5 : Math.max(7, Math.min(11, u * 0.13));
  const id = `r${u}${mini ? 'm' : ''}`;

  // the land, then the terrain on it: the sea over a beach, with foam along the shore
  const land = area.ground ?? '草地';
  const grounds = new Set([land, '水']);
  const terrain: string[] = [];
  for (const t of area.terrain ?? []) {
    const d = smooth(t.points.map(q => P(q[0] * SX, q[1] * SY)), true);
    if (t.type === '深海') terrain.push(`<path class="hy-ter t-深海" d="${d}"/><path class="hy-deep" d="${d}"/>`);
    else if (t.type === '海' || t.type === '水') {
      terrain.push(`<path class="hy-beach" d="${d}"/><path class="hy-sea" d="${d}" fill="url(#hy-sea-${id})"/><path class="hy-foam" d="${d}"/><path class="hy-foam2" d="${d}"/>`);
    } else terrain.push(`<path class="hy-ter t-${esc(t.type)}" d="${d}" fill="url(#hy-${t.type === '山' ? 'hill' : 'wood'}-${id})"/>`);
  }
  const roads: string[] = [], minutes: string[] = [], marks: string[] = [], labels: string[] = [], stubs: string[] = [], blocks: string[] = [];
  const done = new Set<string>();
  let bend = 0;
  for (const p of places) {
    for (const x of e.edges(p)) {
      if (x.how === '楼梯') continue;
      const key = [p.id, x.to.id].sort().join('\u0000');
      if (done.has(key)) continue;
      done.add(key);
      const exit = (p.exits ?? []).find(y => y.to === x.to.id);
      const kind = exit?.trail ? 'trail' : x.how && !/车/.test(x.how) ? 'by' : x.how ? 'drive' : 'road';
      const road = (d: string) => kind === 'road' || kind === 'drive' ? `<path class="hy-road-c ${kind}" d="${d}"/><path class="hy-road ${kind}" d="${d}"/>` : `<path class="hy-road ${kind}" d="${d}"/>`;
      const tag = (mx: number, my: number) => {
        if (mini || !x.minutes) return;
        const text = `${x.minutes}′`, w = textWidth(text, 9.5) + 8;
        minutes.push(`<g class="hy-min ${kind}"><rect x="${r1(mx - w / 2)}" y="${r1(my - 7)}" width="${r1(w)}" height="14" rx="7"/><text x="${r1(mx)}" y="${r1(my + 0.5)}">${text}</text></g>`);
      };
      if (!at.has(x.to.id)) {
        // a way into a block: a road to the block, once per place and block
        const into = inner.find(a => a.places.some(q => q.id === x.to.id));
        if (into) {
          const bk = `${p.id}\u0000block:${into.id}`;
          if (done.has(bk)) continue;
          done.add(bk);
          const [x1, y1] = pt(p.id), [x2, y2] = P(into.at![0] * SX, into.at![1] * SY);
          roads.push(road(`M${r1(x1)},${r1(y1)} L${r1(x2)},${r1(y2)}`));
          tag((x1 + x2) / 2, (y1 + y2) / 2);
          continue;
        }
        // a way out of this area: a label under the place
        if (!shown(x.to.id) || !seen.has(p.id) || mini) continue;
        const [px, py] = pt(p.id), n = stubs.filter(t => t.includes(`data-from="${esc(p.id)}"`)).length;
        const k = `stub:${p.id}>${x.to.id}`, yy = py + r * 1.9 + 26 + n * 14;
        anchors[k] = [px, yy];
        stubs.push(`<text class="hy-stub${pick(k)}" data-from="${esc(p.id)}" x="${r1(px)}" y="${r1(yy)}"${pop(k)}>→ ${esc(x.to.id)}${x.minutes ? ` ${x.minutes}′` : ''}</text>`);
        continue;
      }
      // a road with a gentle bend, its minutes at the middle
      const [x1, y1] = pt(p.id), [x2, y2] = pt(x.to.id);
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      const k = ((bend++ % 3) - 1) * Math.min(14, len * 0.1);
      const qx = mx - (dy / len) * k, qy = my + (dx / len) * k;
      roads.push(road(`M${r1(x1)},${r1(y1)} Q${r1(qx)},${r1(qy)} ${r1(x2)},${r1(y2)}`));
      tag((mx + qx) / 2, (my + qy) / 2);
    }
  }
  for (const a of inner) {
    const [bx, by] = P(a.at![0] * SX, a.at![1] * SY), k = `block:${a.id}`, w = mini ? 20 : r * 4.4, h = mini ? 15 : r * 3.2;
    const inside = here ? a.places.some(p => p.id === here) : false;
    anchors[k] = [bx, by];
    blocks.push(`<g class="hy-block${inside ? ' here' : ''}${pick(k)}"${pop(k)}><title>${esc(areaLabel(a))}</title>
      <rect class="sh" x="${r1(bx - w / 2 + 2)}" y="${r1(by - h / 2 + 3)}" width="${r1(w)}" height="${r1(h)}" rx="1.5"/><rect class="wall" x="${r1(bx - w / 2)}" y="${r1(by - h / 2)}" width="${r1(w)}" height="${r1(h)}" rx="1.5"/>
      <path class="roof" d="M${r1(bx - w / 2)},${r1(by - h / 2)} H${r1(bx + w / 2)} L${r1(bx + w / 2 - h * 0.3)},${r1(by)} H${r1(bx - w / 2 + h * 0.3)} Z"/><path class="roof2" d="M${r1(bx - w / 2)},${r1(by + h / 2)} H${r1(bx + w / 2)} L${r1(bx + w / 2 - h * 0.3)},${r1(by)} H${r1(bx - w / 2 + h * 0.3)} Z"/>
      ${mini ? '' : `<text class="hy-lb blk" x="${r1(bx)}" y="${r1(by + h / 2 + 12)}" font-size="11">${esc(areaLabel(a))} ›</text>`}</g>`);
  }
  let you: [number, number] | undefined;
  const reveal: string[] = [];
  for (const p of places) {
    const [x, y] = pt(p.id), k = `room:${p.id}`, me = p.id === here;
    const cls = me ? 'here' : seen.has(p.id) ? 'seen' : 'known';
    anchors[k] = [x, y];
    reveal.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="${r1(u * (me ? 1.5 : seen.has(p.id) ? 1.15 : 0.6))}" fill="url(#hy-rv-${id}-${seen.has(p.id) ? 'a' : 'b'})"/>`);
    const others = me ? Object.entries(s.people).filter(([pid, st]) => pid !== YOU && st.place === p.id) : [];
    if (me) you = [x, y];
    // a region map draws no people or things at a place: their popups open by its marker
    for (const [pid] of others) anchors[`person:${pid}`] = [x, y];
    if (seen.has(p.id)) for (const t of p.things ?? []) anchors[`thing:${p.id}/${t.id}`] = [x, y];
    if (seen.has(p.id)) for (const i of e.itemsIn(p.id)) anchors[`item:${i}`] = [x, y];
    const name = short(p.name ?? p.id, mini ? 5 : 8);
    marks.push(`<g class="hy-mk ${cls}${pick(k)}"${pop(k)}><title>${esc(p.name ?? p.id)}</title>
      ${me ? `<circle class="glow" cx="${r1(x)}" cy="${r1(y)}" r="${r1(r * 3.2)}" fill="url(#hy-lamp-${id})"/><circle class="ring" cx="${r1(x)}" cy="${r1(y)}" r="${r1(r * 2)}"/>` : ''}
      ${placeIcon(p.icon, x, y, r, hash(p.id))}${mini ? '' : `<rect class="hy-hit" x="${r1(x - r * 2)}" y="${r1(y - r * 2)}" width="${r1(r * 4)}" height="${r1(r * 4)}"/>`}</g>`);
    if (!mini || me) labels.push(`<text class="hy-lb pl ${cls}" x="${r1(x)}" y="${r1(y + r * 1.9 + (mini ? 8 : 10))}" font-size="${mini ? 9 : 11.5}">${esc(name)}</text>`);
    if (others.length && !mini) {
      const t = `${others.length}人`, w = textWidth(t, 9.5) + 10;
      labels.push(`<g class="hy-count"><rect x="${r1(x + r * 1.4)}" y="${r1(y - r * 1.8 - 7)}" width="${r1(w)}" height="14" rx="7"/><text x="${r1(x + r * 1.4 + w / 2)}" y="${r1(y - r * 1.8 + 0.5)}">${t}</text></g>`);
    }
  }
  for (const a of inner) if (a.places.some(p => seen.has(p.id))) { const [bx, by] = P(a.at![0] * SX, a.at![1] * SY); reveal.push(`<circle cx="${r1(bx)}" cy="${r1(by)}" r="${r1(u * 1.1)}" fill="url(#hy-rv-${id}-a)"/>`); }

  const look = e.mod.map.look ?? {};
  const vars = [look.light ? `--hy-light:${look.light}` : '', look.tint ? `--hy-tint:${look.tint}` : ''].filter(Boolean).join(';');
  const hatch = r1(Math.max(5, u * 0.09));
  const defs = `<defs>${groundDefs(u, id, grounds)}
    <pattern id="hy-sea-${id}" width="${r1(u * 0.9)}" height="${r1(u * 0.5)}" patternUnits="userSpaceOnUse"><rect class="sea-b" width="${r1(u * 0.9)}" height="${r1(u * 0.5)}"/><path class="sea-w" d="M${r1(u * 0.08)},${r1(u * 0.2)} q${r1(u * 0.1)},-3 ${r1(u * 0.2)},0 t${r1(u * 0.2)},0 M${r1(u * 0.5)},${r1(u * 0.42)} q${r1(u * 0.08)},-2.5 ${r1(u * 0.16)},0 t${r1(u * 0.16)},0"/></pattern>
    <pattern id="hy-hill-${id}" width="${hatch}" height="${hatch}" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect class="hill-b" width="${hatch}" height="${hatch}"/><line class="hill-l" x1="0" y1="0" x2="0" y2="${hatch}"/></pattern>
    <pattern id="hy-wood-${id}" width="${r1(u * 0.5)}" height="${r1(u * 0.5)}" patternUnits="userSpaceOnUse"><rect class="wood-b" width="${r1(u * 0.5)}" height="${r1(u * 0.5)}"/><circle class="wood-t" cx="${r1(u * 0.12)}" cy="${r1(u * 0.14)}" r="${r1(u * 0.1)}"/><circle class="wood-t2" cx="${r1(u * 0.36)}" cy="${r1(u * 0.32)}" r="${r1(u * 0.12)}"/><circle class="wood-t" cx="${r1(u * 0.38)}" cy="${r1(u * 0.06)}" r="${r1(u * 0.06)}"/></pattern>
    <radialGradient id="hy-lamp-${id}"><stop offset="0" class="hy-lamp0"/><stop offset=".6" class="hy-lamp1"/><stop offset="1" class="hy-lamp2"/></radialGradient>
    <radialGradient id="hy-rv-${id}-a"><stop offset="0" stop-color="#000"/><stop offset=".55" stop-color="#000"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <radialGradient id="hy-rv-${id}-b"><stop offset="0" stop-color="#000" stop-opacity=".55"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <mask id="hy-fm-${id}"><rect width="${r1(W)}" height="${r1(H)}" fill="#fff"/>${reveal.join('')}</mask>
    <filter id="hy-sh-${id}" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="1" dy="1.8" stdDeviation="1.2" flood-color="#000" flood-opacity=".7"/></filter></defs>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="hy-regionv${mini ? ' mini' : ''}" width="${r1(W)}" height="${r1(H)}" viewBox="0 0 ${r1(W)} ${r1(H)}" role="img" aria-label="地图"${vars ? ` style="${vars}"` : ''}>
    ${defs}<rect class="hy-plan-bg region" width="${r1(W)}" height="${r1(H)}" style="fill:url(#hy-g-${id}-${land})"/>${terrain.join('')}
    <rect class="hy-tint" width="${r1(W)}" height="${r1(H)}"/>
    <g class="hy-roads">${roads.join('')}</g><g filter="url(#hy-sh-${id})">${blocks.join('')}${marks.join('')}</g>
    <rect class="hy-rfog" width="${r1(W)}" height="${r1(H)}" mask="url(#hy-fm-${id})"/>
    ${minutes.join('')}${labels.join('')}${stubs.join('')}</svg>`;
  return { svg, width: W, height: H, floors: [], style: 'region', anchors, you };
}
