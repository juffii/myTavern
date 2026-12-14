/**
 * What a floor plan is drawn with, the same for every module: floors by what they are made of (`ground`), and
 * the things of a room as top-down shapes (`shape`). A module picks which floor each room has, which shape each
 * thing is, where it stands and how large it is, and the colours (`map.look`); names choose for it when it does not.
 *
 * A shape is drawn in a box of w × h pixels centred on 0,0 with its back at the top (−y): turned 90° its back is
 * to the right, 180° to the bottom, 270° to the left. Parts carry classes the stylesheet colours: b body, d dark,
 * c cushion, w wood, w2 light wood, w3 red wood, m metal, g glass or water, p paper or linen, f cloth, k black,
 * o and o2 paper bags, fw fy fr flowers and fish, sc scratches, l lines.
 */
import type { Place, Thing } from '../data';

export interface ShapeDef {
  /** width and depth in grid units */
  size: [number, number];
  /** has a back: set against the nearest wall when it is not turned */
  backed?: boolean;
  draw: (w: number, h: number) => string;
}

const n1 = (v: number) => +v.toFixed(1);
const R = (x: number, y: number, w: number, h: number, c: string, rx = 0, rot?: number) =>
  `<rect class="${c}" x="${n1(x)}" y="${n1(y)}" width="${n1(Math.max(0.5, w))}" height="${n1(Math.max(0.5, h))}"${rx ? ` rx="${n1(rx)}"` : ''}${rot ? ` transform="rotate(${rot} ${n1(x + w / 2)} ${n1(y + h / 2)})"` : ''}/>`;
const C = (x: number, y: number, r: number, c: string) => `<circle class="${c}" cx="${n1(x)}" cy="${n1(y)}" r="${n1(Math.max(0.4, r))}"/>`;
const E = (x: number, y: number, rx: number, ry: number, c: string) => `<ellipse class="${c}" cx="${n1(x)}" cy="${n1(y)}" rx="${n1(rx)}" ry="${n1(ry)}"/>`;
const L = (x1: number, y1: number, x2: number, y2: number, c = 'l') => `<line class="${c}" x1="${n1(x1)}" y1="${n1(y1)}" x2="${n1(x2)}" y2="${n1(y2)}"/>`;
const box = (w: number, h: number, c: string, rx = 1.5) => R(-w / 2, -h / 2, w, h, c, rx);
/** n chairs of size s set round a table of radius r, facing it */
const around = (n: number, r: number, s: number) => Array.from({ length: n }, (_, i) => {
  const deg = (i / n) * 360 + (n === 4 ? 45 : 22.5);
  return `<g transform="rotate(${n1(deg)})">${R(-s / 2, -r - s * 0.95, s, s, 'c', 2)}${R(-s / 2, -r - s * 0.95, s, s * 0.28, 'd', 1.5)}</g>`;
}).join('');

export const SHAPES: Record<string, ShapeDef> = {
  沙发: { size: [1.3, 0.55], backed: true, draw: (w, h) => {
    const a = Math.min(w * 0.14, h * 0.34), back = h * 0.32, gap = 1.2;
    const n = w / h >= 1.9 ? 3 : 2, iw = w - a * 2, cw = (iw - gap * (n - 1)) / n;
    let out = R(-w / 2, -h / 2, w, h, 'b', h * 0.2) + R(-w / 2, -h / 2, w, back, 'd', h * 0.16);
    for (let i = 0; i < n; i++) out += R(-w / 2 + a + i * (cw + gap), -h / 2 + back, cw, h - back - h * 0.08, 'c', 2);
    return out + R(-w / 2, -h / 2, a, h, 'd', h * 0.16) + R(w / 2 - a, -h / 2, a, h, 'd', h * 0.16);
  } },
  床: { size: [1.0, 1.35], backed: true, draw: (w, h) => {
    const n = w > h * 0.6 ? 2 : 1, pw = (w - 6 - (n - 1) * 3) / n;
    let out = box(w, h, 'w', 2) + R(-w / 2 + 1.5, -h / 2 + h * 0.06, w - 3, h * 0.92, 'p', 2);
    for (let i = 0; i < n; i++) out += R(-w / 2 + 3 + i * (pw + 3), -h / 2 + h * 0.1, pw, h * 0.14, 'c', 3);
    return out + R(-w / 2 + 1, -h / 2 + h * 0.32, w - 2, h * 0.66, 'f', 2) + L(-w / 2 + 2, -h / 2 + h * 0.4, w / 2 - 2, -h / 2 + h * 0.4) + R(-w / 2, -h / 2, w, h * 0.06, 'd', 1.5);
  } },
  行军床: { size: [0.5, 1.15], backed: true, draw: (w, h) =>
    box(w, h, 'm', 1) + R(-w / 2 + 2, -h / 2 + 2, w - 4, h - 4, 'f', 1) + R(-w / 2 + 3.5, -h / 2 + 3.5, w - 7, h * 0.14, 'p', 2) + L(-w / 2 + 2, h * 0.1, w / 2 - 2, h * 0.1) },
  桌: { size: [0.8, 0.55], draw: (w, h) => box(w, h, 'w', 2) + R(-w / 2 + 3, -h / 2 + 3, w - 6, h - 6, 'l', 1) },
  圆桌: { size: [0.7, 0.7], draw: (w, h) => E(0, 0, w / 2, h / 2, 'w') + E(0, 0, w / 2 - 3, h / 2 - 3, 'l') },
  茶几: { size: [0.7, 0.38], draw: (w, h) => box(w, h, 'w', 2) + R(-w * 0.34, -h * 0.28, w * 0.68, h * 0.56, 'g', 1) },
  书桌: { size: [0.85, 0.5], backed: true, draw: (w, h) =>
    R(-w * 0.18, -h / 2 + h * 0.6, w * 0.36, h * 0.4, 'c', 3) + R(-w * 0.18, h / 2 - h * 0.1, w * 0.36, h * 0.1, 'd', 1.5)
    + R(-w / 2, -h / 2, w, h * 0.68, 'w', 1.5) + R(-w * 0.38, -h * 0.4, w * 0.22, h * 0.3, 'p', 0, -8) + R(w * 0.08, -h * 0.36, w * 0.18, h * 0.22, 'p', 0, 6) },
  柜: { size: [0.85, 0.38], backed: true, draw: (w, h) =>
    box(w, h, 'w', 1) + L(-w / 2 + 2, -h / 2 + 2, w / 2 - 2, h / 2 - 2) + L(-w / 2 + 2, h / 2 - 2, w / 2 - 2, -h / 2 + 2) + L(-w / 2, h / 2 - 2.5, w / 2, h / 2 - 2.5) },
  床头柜: { size: [0.32, 0.32], backed: true, draw: (w, h) => box(w, h, 'w', 1.5) + R(-w / 2 + 3, -h / 2 + 3, w - 6, h - 6, 'l', 1) },
  冰箱: { size: [0.48, 0.45], backed: true, draw: (w, h) =>
    box(w, h, 'm', 2) + L(-w / 2 + 2, h / 2 - h * 0.24, w / 2 - 2, h / 2 - h * 0.24) + R(w * 0.18, h / 2 - h * 0.2, w * 0.18, 2, 'k', 1) },
  灶台: { size: [0.65, 0.42], backed: true, draw: (w, h) => {
    const r = Math.min(w, h) * 0.2;
    return box(w, h, 'b', 1.5) + C(-w * 0.22, 0, r, 'k') + C(-w * 0.22, 0, r * 0.55, 'm') + C(w * 0.22, 0, r, 'k') + C(w * 0.22, 0, r * 0.55, 'm');
  } },
  案板: { size: [0.8, 0.42], backed: true, draw: (w, h) =>
    box(w, h, 'b', 1.5) + R(-w * 0.34, -h * 0.3, w * 0.5, h * 0.6, 'w2', 1.5, -5) + L(-w * 0.26, -h * 0.12, -w * 0.04, -h * 0.18) + L(-w * 0.22, h * 0.08, -w * 0.02, 0) },
  洗手池: { size: [0.38, 0.32], backed: true, draw: (w, h) => box(w, h, 'b', 2) + E(0, h * 0.08, w * 0.32, h * 0.3, 'g') + C(0, -h * 0.36, Math.max(1, h * 0.06), 'm') },
  马桶: { size: [0.3, 0.45], backed: true, draw: (w, h) => R(-w / 2, -h / 2, w, h * 0.3, 'p', 1.5) + E(0, h * 0.14, w * 0.42, h * 0.32, 'p') + E(0, h * 0.16, w * 0.26, h * 0.2, 'g') },
  浴缸: { size: [0.55, 1.1], backed: true, draw: (w, h) => box(w, h, 'p', Math.min(w, h) * 0.2) + R(-w / 2 + 3, -h / 2 + 3, w - 6, h - 6, 'g', Math.min(w, h) * 0.18) },
  垃圾桶: { size: [0.22, 0.22], draw: (w, h) => { const r = Math.min(w, h) / 2; return C(0, 0, r, 'm') + C(0, 0, r * 0.7, 'k') + R(-r * 0.4, -r * 0.3, r * 0.5, r * 0.4, 'p', 0, 20); } },
  座钟: { size: [0.3, 0.22], backed: true, draw: (w, h) => box(w, h, 'w', 1) + C(0, h * 0.06, Math.min(w, h) * 0.3, 'p') + L(0, h * 0.06, w * 0.08, -h * 0.06) },
  灵堂: { size: [0.85, 0.32], backed: true, draw: (w, h) => {
    const r = h * 0.15;
    const flowers = (x: number) => C(x, -h * 0.14, r, 'fw') + C(x - r * 1.3, h * 0.12, r, 'fy') + C(x + r * 1.1, h * 0.14, r, 'fw') + C(x + r * 0.2, h * 0.02, r * 0.9, 'fy');
    return box(w, h, 'w3', 1) + flowers(-w * 0.36) + flowers(w * 0.33) + R(-w * 0.21, h * 0.06, w * 0.08, h * 0.22, 'p', 1) + R(w * 0.13, h * 0.06, w * 0.08, h * 0.22, 'p', 1)
      + E(0, -h * 0.08, w * 0.13, h * 0.28, 'g') + C(-w * 0.04, -h * 0.12, Math.max(0.8, h * 0.05), 'fr') + C(w * 0.04, -h * 0.02, Math.max(0.8, h * 0.05), 'fr') + C(0, h * 0.34, h * 0.1, 'm');
  } },
  收音机: { size: [0.26, 0.17], draw: (w, h) => box(w, h, 'w', 2) + C(-w * 0.2, 0, h * 0.3, 'k') + L(w * 0.04, -h * 0.15, w * 0.36, -h * 0.15) + L(w * 0.04, h * 0.12, w * 0.36, h * 0.12) },
  纸袋: { size: [0.6, 0.55], draw: (w, h) => {
    const bags: Array<[number, number, number, number, number]> = [[-0.3, -0.28, 0.36, 0.3, -12], [0.06, -0.32, 0.34, 0.28, 8], [-0.36, 0.02, 0.34, 0.3, 6], [0.02, -0.04, 0.38, 0.3, -6], [-0.12, 0.22, 0.36, 0.26, 14], [0.18, 0.2, 0.3, 0.26, -10], [-0.14, -0.12, 0.3, 0.26, 18]];
    return bags.map(([x, y, bw, bh, rot], i) => R(x * w, y * h, bw * w, bh * h, i % 2 ? 'o2' : 'o', 1, rot)).join('');
  } },
  垃圾袋: { size: [0.75, 0.5], draw: (w, h) => {
    const bags: Array<[number, number, number, number]> = [[-0.26, -0.12, 0.26, 0.36], [0.06, -0.18, 0.28, 0.32], [0.3, 0.1, 0.2, 0.3], [-0.06, 0.16, 0.26, 0.3], [-0.36, 0.2, 0.16, 0.24]];
    return bags.map(([x, y, rx, ry]) => E(x * w, y * h, rx * w, ry * h, 'k') + E(x * w - rx * w * 0.3, y * h - ry * h * 0.35, rx * w * 0.3, ry * h * 0.18, 'hl')).join('');
  } },
  售卖机: { size: [0.6, 0.42], backed: true, draw: (w, h) => box(w, h, 'm', 1.5) + R(-w * 0.42, h * 0.08, w * 0.58, h * 0.34, 'g', 1) + R(w * 0.24, h * 0.1, w * 0.12, h * 0.3, 'lit', 1) },
  架: { size: [0.8, 0.3], backed: true, draw: (w, h) => box(w, h, 'w', 1) + L(-w / 2 + 2, 0, w / 2 - 2, 0) + L(-w * 0.2, -h / 2, -w * 0.2, h / 2) + L(w * 0.2, -h / 2, w * 0.2, h / 2) },
  椅: { size: [0.3, 0.3], backed: true, draw: (w, h) => box(w, h, 'c', 3) + R(-w / 2, -h / 2, w, h * 0.24, 'd', 2) },
  箱: { size: [0.45, 0.4], draw: (w, h) => box(w, h, 'w', 1) + R(-w / 2 + 2.5, -h / 2 + 2.5, w - 5, h - 5, 'l') + L(-w / 2 + 2.5, -h / 2 + 2.5, w / 2 - 2.5, h / 2 - 2.5) },
  镜: { size: [0.5, 0.06], backed: true, draw: (w, h) => box(w, Math.max(2.5, h), 'g', 1) },
  门: { size: [0.5, 0.07], backed: true, draw: (w, h) => {
    const t = Math.max(2.5, h);
    return R(-w / 2, -t / 2, w, t, 'w', 0.8) + `<path class="sw" d="M${n1(w / 2)},${n1(-t / 2)} A${n1(w)},${n1(w)} 0 0 1 ${n1(-w / 2)},${n1(w - t / 2)}"/>`;
  } },
  刻痕: { size: [0.36, 0.24], draw: (w, h) =>
    R(-w / 2, -h / 2, w, h, 'hit0') + L(-w * 0.42, -h * 0.25, -w * 0.18, h * 0.05, 'sc') + L(-w * 0.12, -h * 0.32, -w * 0.02, h * 0.2, 'sc') + L(w * 0.06, -h * 0.1, w * 0.3, -h * 0.22, 'sc')
    + L(w * 0.14, -h * 0.2, w * 0.2, h * 0.28, 'sc') + L(-w * 0.34, h * 0.24, w * 0.4, h * 0.2, 'sc') },
  茶桌: { size: [1.1, 1.1], draw: (w, h) => {
    const R = Math.min(w, h) * 0.3;
    return around(4, R, Math.min(w, h) * 0.17) + C(0, 0, R, 'w') + C(0, 0, R - 2.5, 'l')
      + [[-0.4, -0.3], [0.35, -0.25], [0.05, 0.42]].map(([x, y]) => C(x * R, y * R, R * 0.17, 'p') + C(x * R, y * R, R * 0.09, 'g')).join('');
  } },
  饭桌: { size: [1.5, 1.5], draw: (w, h) => {
    const R = Math.min(w, h) * 0.32;
    let out = around(8, R, Math.min(w, h) * 0.12) + C(0, 0, R, 'w') + C(0, 0, R * 0.35, 'w2');
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; out += C(Math.cos(a) * R * 0.72, Math.sin(a) * R * 0.72, R * 0.14, 'p') + C(Math.cos(a) * R * 0.72, Math.sin(a) * R * 0.72, R * 0.08, 'o'); }
    return out;
  } },
  双椅: { size: [0.7, 0.32], backed: true, draw: (w, h) => {
    const cw = w * 0.46;
    return [-1, 1].map(k => R(k * w * 0.26 - cw / 2, -h / 2, cw, h, 'c', 3) + R(k * w * 0.26 - cw / 2, -h / 2, cw, h * 0.24, 'd', 2)).join('');
  } },
  窗: { size: [0.6, 0.1], draw: () => '' },
  物: { size: [0.45, 0.35], draw: (w, h) => box(w, h, 'b', 2) + R(-w / 2 + 3, -h / 2 + 3, w - 6, h - 6, 'l', 1) },
};

/**
 * A thing's shape by its name, when the data does not give one: by the word that ends last in the name, as the
 * thing a Chinese name names comes last (书桌下垃圾桶 is a 垃圾桶); between words ending at the same place, the first here.
 */
const GUESS: Array<[RegExp, string]> = [
  [/床头柜/, '床头柜'], [/行军床|折叠床/, '行军床'], [/床/, '床'], [/沙发/, '沙发'], [/茶几/, '茶几'], [/书桌|写字台|抽屉/, '书桌'],
  [/冰箱/, '冰箱'], [/灶台|炉台|灶|炉/, '灶台'], [/案板|砧板|台面|操作台/, '案板'], [/洗手池|水池|洗手台|洗脸池|水槽/, '洗手池'], [/马桶/, '马桶'], [/浴缸/, '浴缸'],
  [/垃圾桶|纸篓/, '垃圾桶'], [/垃圾袋/, '垃圾袋'], [/纸袋|麻袋|袋子/, '纸袋'], [/钟/, '座钟'], [/灵堂|供桌|祭台|神龛/, '灵堂'], [/收音机/, '收音机'],
  [/售卖机|售货机|贩卖机/, '售卖机'], [/窗/, '窗'], [/门/, '门'], [/地板|地面|刻痕|刻字/, '刻痕'], [/镜/, '镜'],
  [/圆桌/, '圆桌'], [/桌|台/, '桌'], [/柜|橱/, '柜'], [/架/, '架'], [/椅|凳/, '椅'], [/箱/, '箱'],
];

export function shapeOf(t: Thing): string {
  if (t.shape && SHAPES[t.shape]) return t.shape;
  const name = t.name ?? t.id;
  let best = '物', end = -1;
  for (const [re, shape] of GUESS) {
    const m = re.exec(name);
    if (m && m.index + m[0].length > end) { end = m.index + m[0].length; best = shape; }
  }
  return best;
}

/** What a room's floor is made of: its `ground`, else guessed from its name. */
export function groundOf(p: Place): string {
  if (p.ground) return p.ground;
  const name = p.name ?? p.id;
  if (/厨房|卫生间|浴室|洗手间|厕所/.test(name)) return /卫生间|浴室|洗手间|厕所/.test(name) ? '马赛克' : '瓷砖';
  if (/楼梯/.test(name)) return '楼梯';
  if (/走廊|门外|过道|大厅|电梯|车库|仓库/.test(name)) return '水泥';
  if (/玄关/.test(name)) return '水磨石';
  return '木地板';
}

/**
 * The floors, as patterns in grid units u, named `hy-g-<id>-<ground>`; each lies on its base colour. Specks and
 * blotches come from a fixed sequence, so the same map is drawn the same each time.
 */
export function groundDefs(u: number, id: string, grounds: Set<string>): string {
  let seed = 7;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const pat = (g: string, w: number, h: number, body: string) =>
    `<pattern id="hy-g-${id}-${g}" width="${n1(w)}" height="${n1(h)}" patternUnits="userSpaceOnUse">${body}</pattern>`;
  const out: string[] = [];
  for (const g of grounds) {
    seed = 7;
    switch (g) {
      case '木地板': case '甲板': {
        const ph = u * (g === '甲板' ? 0.24 : 0.15), w = u * 1.2;
        out.push(pat(g, w, ph * 2, `<rect class="gb wood" width="${n1(w)}" height="${n1(ph * 2)}"/><rect class="gv" y="${n1(ph)}" width="${n1(w)}" height="${n1(ph)}"/>`
          + `<path class="gl" d="M0,0H${n1(w)}M0,${n1(ph)}H${n1(w)}M${n1(w * 0.62)},0V${n1(ph)}M${n1(w * 0.18)},${n1(ph)}V${n1(ph * 2)}M${n1(w * 0.86)},${n1(ph)}V${n1(ph * 2)}"/>`
          + `<path class="gg" d="M${n1(w * 0.05)},${n1(ph * 0.45)}H${n1(w * 0.4)}M${n1(w * 0.7)},${n1(ph * 0.6)}H${n1(w * 0.95)}M${n1(w * 0.3)},${n1(ph * 1.5)}H${n1(w * 0.7)}"/>`));
        break;
      }
      case '瓷砖': case '马赛克': {
        const t = u * (g === '马赛克' ? 0.16 : 0.32);
        out.push(pat(g, t, t, `<rect class="gb tile" width="${n1(t)}" height="${n1(t)}"/><path class="gh" d="M1,${n1(t - 1)}V1H${n1(t - 1)}"/><path class="gl" d="M0,0H${n1(t)}M0,0V${n1(t)}"/>`));
        break;
      }
      case '水磨石': case '泥地': case '沙地': {
        const t = u * 0.6;
        let dots = '';
        for (let i = 0; i < (g === '沙地' ? 40 : 26); i++) dots += `<circle class="${i % 3 ? 'gs' : 'gs2'}" cx="${n1(rnd() * t)}" cy="${n1(rnd() * t)}" r="${n1(0.5 + rnd() * (g === '水磨石' ? 1.4 : 0.8))}"/>`;
        out.push(pat(g, t, t, `<rect class="gb ${g === '水磨石' ? 'terrazzo' : g === '泥地' ? 'mud' : 'sand'}" width="${n1(t)}" height="${n1(t)}"/>${dots}`));
        break;
      }
      case '水泥': case '石板': {
        const t = u * 1.3;
        let blots = '';
        for (let i = 0; i < 7; i++) blots += `<ellipse class="${i % 2 ? 'gs' : 'gs2'}" cx="${n1(rnd() * t)}" cy="${n1(rnd() * t)}" rx="${n1(u * (0.08 + rnd() * 0.18))}" ry="${n1(u * (0.05 + rnd() * 0.12))}" opacity=".5"/>`;
        const joints = g === '石板'
          ? `<path class="gl" d="M0,0H${n1(t)}M0,${n1(t * 0.45)}H${n1(t)}M${n1(t * 0.35)},0V${n1(t * 0.45)}M${n1(t * 0.8)},0V${n1(t * 0.45)}M${n1(t * 0.6)},${n1(t * 0.45)}V${n1(t)}M0,0V${n1(t)}"/>`
          : `<path class="gc" d="M${n1(t * 0.1)},${n1(t * 0.7)} l${n1(u * 0.12)},${n1(-u * 0.05)} l${n1(u * 0.08)},${n1(u * 0.07)} l${n1(u * 0.14)},${n1(-u * 0.03)}"/>`;
        out.push(pat(g, t, t, `<rect class="gb concrete" width="${n1(t)}" height="${n1(t)}"/>${blots}${joints}`));
        break;
      }
      case '地毯': {
        const t = u * 0.08;
        out.push(pat(g, t, t, `<rect class="gb carpet" width="${n1(t)}" height="${n1(t)}"/><path class="gl" d="M0,${n1(t)}L${n1(t)},0"/>`));
        break;
      }
      case '草地': {
        const t = u * 0.4;
        let blades = '';
        for (let i = 0; i < 12; i++) { const x = rnd() * t, y = rnd() * t; blades += `<path class="gs2" d="M${n1(x)},${n1(y)} l${n1(1 - rnd() * 2)},-3"/>`; }
        out.push(pat(g, t, t, `<rect class="gb grass" width="${n1(t)}" height="${n1(t)}"/>${blades}`));
        break;
      }
      case '楼梯': {
        const t = u * 0.17;
        out.push(pat(g, u, t, `<rect class="gb concrete" width="${n1(u)}" height="${n1(t)}"/><rect class="gh2" width="${n1(u)}" height="1.4"/><rect class="gd" y="${n1(t - 2.2)}" width="${n1(u)}" height="2.2"/>`));
        break;
      }
      case '水': {
        const t = u * 0.5;
        out.push(pat(g, t, t * 0.6, `<rect class="gb water" width="${n1(t)}" height="${n1(t * 0.6)}"/><path class="gw" d="M0,${n1(t * 0.3)} q${n1(t / 4)},-3 ${n1(t / 2)},0 t${n1(t / 2)},0"/>`));
        break;
      }
    }
  }
  return out.join('');
}
