/**
 * What the windows show. Each body is drawn from the saved state; the buttons carry data-* attributes
 * that index.ts answers: data-q puts an action on the action list (the model carries it out with the
 * next message), data-buy buys at once through the engine; the others pick what the window shows.
 *
 * Only what the player knows is shown: the people they have met, by what they call them; the places they
 * have been to; the clues, rules and things they have; the record of what happened to them.
 */
import { asList, DIAL, HUB, itemDef, place, type Act, type Detail, type Doc, type GameData, type Place, type Reveal, type Rule, type Thing } from '../data';
import { Engine, YOU } from '../engine';
import type { GameState, Holding } from '../state';
import { esc } from '../theme';
import { canAct } from './actions';
import { areaLabel, drawPlan, knownPlaces, styleOf } from './plan';
import { sizedBody } from './windows';

/** What the windows remember between draws, and what they are told. */
export interface Ui {
  data: GameData;
  state(): GameState | undefined;
  /** the person, map and floor, the map's popup ("thing:客厅/沙发"), filters, and the open picker ("use", "talk:蒋明燃"…) */
  sel: { char?: string; area?: string; floor?: number; pop?: string; item?: number; picker?: string; clueAt?: string; logKind?: string; shopKind?: string; shopQuery?: string; dial?: string; card?: string; feel?: string };
  /** keys shown as new in this opening of a window: clues, rules, items */
  fresh: Set<string>;
}

const A = (q: string, label: string, cls = '', go = '') => `<button class="hy-a${cls ? ` ${cls}` : ''}" data-q="${esc(q)}"${go ? ` data-go="${esc(go)}"` : ''}>${esc(label)}</button>`;
const empty = (text: string) => `<div class="hy-empty">${esc(text)}</div>`;
const sec = (title: string) => `<div class="hy-sec">${esc(title)}</div>`;
const row = (k: string, v: string) => `<div class="hy-row"><span>${esc(k)}</span><span>${v}</span></div>`;
const avatar = (name: string, cls = '') => `<span class="hy-av${cls ? ` ${cls}` : ''}">${esc(name.slice(0, 1))}</span>`;
/** how badly someone is hurt, in a word; `life`: with the life they have left, for the player's own */
const wound = (e: Engine, id: string, life = false) => {
  const w = e.wound(id);
  return `<span class="hy-w${Math.min(w.n, 3)}">${life ? `${e.life(id)} / ${e.maxLife(id)}　` : ''}${esc(w.id)}</span>`;
};

// ———————————————————————————— people

/** The teammates the player knows: the residents after the first module, the others once met. */
function mates(e: Engine, s: GameState): string[] {
  const ids = new Set([...e.teammates(), ...Object.keys(s.carry).filter(id => id !== YOU && !s.history.dead.includes(id))]);
  return [...ids].filter(id => s.people[id]?.met || (s.carry[id] && s.history.done.length > 0));
}

/** The people standing where the player stands, the dead among them. */
export function near(e: Engine, s: GameState): string[] {
  const here = e.where();
  return Object.entries(s.people).filter(([id, st]) => id !== YOU && here && st.place === here).map(([id]) => id);
}

export function charBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s);
  const team = mates(e, s);
  const others = Object.entries(s.people).filter(([id, st]) => id !== YOU && !team.includes(id) && st.met).map(([id]) => id);
  // by the player's side: the living
  const here = new Set(near(e, s).filter(id => s.people[id].alive));
  const pick = ui.sel.char && (ui.sel.char === YOU || team.includes(ui.sel.char) || others.includes(ui.sel.char)) ? ui.sel.char : YOU;
  const item = (id: string) => {
    const st = s.people[id], name = e.shown(id);
    const sub = id === YOU ? '你' : here.has(id) ? '就在身边' : !st ? '不在这里' : !st.alive ? '死了' : st.last ? `${st.last.place}　${st.last.t}` : '';
    return `<button class="hy-ci${id === pick ? ' on' : ''}" data-char="${esc(id)}">${avatar(name, id === YOU ? 'me' : '')}${here.has(id) ? '<i class="hy-near" title="就在身边"></i>' : ''}
      <span><span class="hy-cn">${esc(name)}</span><span class="hy-cs">${esc(sub)}</span></span></button>`;
  };
  const group = (title: string, ids: string[]) => (ids.length ? `<div class="hy-grp">${esc(title)}</div>${ids.map(item).join('')}` : '');
  return `<div class="hy-chars"><div class="hy-clist">${group('你', [YOU])}${group('队友', team)}${group('见过', others)}</div>
    <div class="hy-cdetail">${pick === YOU ? you(ui, e, s) : someone(ui, e, s, pick, team.includes(pick), here.has(pick))}</div></div>`;
}

function you(ui: Ui, e: Engine, s: GameState): string {
  const p = s.player!, c = s.carry[YOU], st = s.people[YOU], roles = ui.data.roles;
  const hunger = e.hunger(YOU), hstep = roles.condition.hunger.steps.filter(x => x.at <= hunger).pop();
  const pstep = roles.condition.pollution.steps.filter(x => x.at <= c.pollution).pop();
  const memories = c.memories.map(id => Object.values(ui.data.modules).flatMap(m => m.memories ?? []).find(x => x.id === id)).filter(Boolean);
  const sub = [[p.gender, p.age, p.job].filter(Boolean).join('，'), c.number ? `编号 ${c.number}` : '', c.room ? `房间 ${c.room}` : ''].filter(Boolean).join('　');
  return `<div class="hy-chead">${avatar(p.name, 'me big')}<div><div class="hy-cname">${esc(p.name)}</div><div class="hy-csub">${esc(sub)}</div></div></div>
    ${p.look ? `<div class="hy-look">${esc(p.look)}</div>` : ''}
    ${sec('属性')}<div class="hy-attrs">${roles.attributes.map(a => {
      // as wounds, hunger and pollution leave it; what it was is in the tip
      const raw = p.attributes[a.id] ?? 0, now = st?.alive ? e.attr(YOU, a.id) : raw;
      return `<div class="hy-attr${now < raw ? ' low' : ''}" title="${esc(now < raw ? `${a.desc}（原本 ${raw}）` : a.desc)}"><b>${now}</b><span>${esc(a.id)}</span></div>`;
    }).join('')}</div>
    ${p.specialties.length ? `<div class="hy-chips" style="margin-top:8px">${p.specialties.map(x => `<span class="hy-chip">${esc(x)}</span>`).join('')}</div>` : ''}
    ${sec('状况')}
    ${row('生命', st ? (st.alive || s.phase === 'play' ? wound(e, YOU, true) : '<span class="hy-red">死亡</span>') : '—')}
    ${row('饥饿', `<span class="hy-w${hunger >= 4 ? 2 : hunger >= 2 ? 1 : 0}">${hstep ? esc(hstep.effect.replace(/。$/, '')) : '不饿'}</span>`)}
    ${row('精神污染', `${c.pollution}%${pstep ? `<span class="hy-dim">　${esc(pstep.effect.replace(/。$/, ''))}</span>` : ''}`)}
    <div class="hy-meter"><i style="width:${c.pollution}%"></i></div>
    ${c.number ? row('总收入', `¥${c.income}`) : ''}
    ${memories.length ? `${sec('回忆')}${memories.map(x => `<div class="hy-card"><div class="hy-h">${esc(x!.name)}</div><div class="hy-dim">${esc(x!.ability)}</div></div>`).join('')}` : ''}`;
}

function someone(ui: Ui, e: Engine, s: GameState, id: string, mate: boolean, isNear: boolean): string {
  const st = s.people[id], def = e.def(id), prof = ui.data.roles.companions.find(x => x.id === id);
  const name = e.shown(id);
  const look = prof?.look ?? def?.look;
  const sub = mate ? [prof?.gender, prof?.age].filter(Boolean).join('，') : def?.called && !st?.named ? '还不知道名字' : def?.name && def.name !== id ? def.name : '';
  const knows = (st?.knows ?? []).map(k => k.startsWith('规则:') ? `规则「${(e.mod.rules ?? []).find(r => r.id === k.slice(3))?.text ?? k.slice(3)}」` : k.startsWith('·') ? k.slice(1) : (e.mod.clues ?? []).find(c => c.id === k)?.name ?? k);
  return `<div class="hy-chead">${avatar(name, 'big')}<div><div class="hy-cname">${esc(name)}</div><div class="hy-csub">${esc(sub)}</div></div></div>
    ${look ? `<div class="hy-look">${esc(look)}</div>` : ''}
    ${isNear ? row('在哪', '就在你身边') : st?.last ? row('最后见到', `${esc(st.last.place)}　<span class="hy-dim">${esc(st.last.t)}</span>`) : !st ? row('在哪', '不在这里') : ''}
    ${isNear ? '<div class="hy-hint">就在身边：在地图上和他说话、给东西。</div>' : ''}
    ${st ? `${sec('状况')}${row('伤势', st.alive ? wound(e, id) : '<span class="hy-red">死亡</span>')}` : ''}
    ${mate ? `${sec('知道的线索')}${knows.length ? `<div class="hy-chips">${knows.map(k => `<span class="hy-chip">${esc(k)}</span>`).join('')}</div>` : empty('还什么都不知道。')}` : ''}
    ${st?.notes?.length ? `${sec('记下的事')}<ul class="hy-notes">${st.notes.map(n => `<li><span class="hy-t">${esc(n.t)}</span>${esc(n.text)}</li>`).join('')}</ul>` : ''}`;
}

// ———————————————————————————— the map

/** The things of a place the player can look at (in the dark too: they can feel their way). */
export function visibleThings(e: Engine, _s: GameState, p: Place): Thing[] {
  return (p.things ?? []).filter(t => e.conditions(t.if));
}

/**
 * The map window: nothing but the map. Rooms, things, people, doors, stairs and buildings are drawn on it;
 * clicking one opens a popup by it with what it is and what can be done (ui.sel.pop names it).
 */
export function mapBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s), m = e.mod, here = e.where();
  if (m.id === '即兴') {
    return `<div class="hy-pad">${sec('去过的地方')}<div class="hy-chips">${s.seen.map(id => id === here ? `<span class="hy-chip on">${esc(id)}</span>` : `<button class="hy-chip" data-q="${esc(`去${id}`)}">${esc(id)}</button>`).join('') || empty('无')}</div></div>`;
  }
  // a small map is drawn larger, to fill the window as it has been sized (marks and names keep their size)
  const opts = { unit: 80, area: ui.sel.area, floor: ui.sel.floor, picked: ui.sel.pop };
  let v = drawPlan(e, s, opts);
  const room = sizedBody('地图') ?? { width: 520, height: 440 };
  const grow = v.svg ? Math.min(1.4, room.width / v.width, room.height / v.height) : 1;
  if (grow > 1.05) v = drawPlan(e, s, { ...opts, unit: Math.round(80 * grow) });
  if (!v.svg) return `<div class="hy-pad">${empty('还没有去过任何地方。')}</div>`;
  const at = ui.sel.pop ? v.anchors[ui.sel.pop] : undefined;
  const body = at ? popBody(ui, e, s, ui.sel.pop!) : '';
  const bar = [
    v.areas.length > 1 ? v.areas.map(a => `<button class="hy-chip${a.id === v.area ? ' on' : ''}" data-area="${esc(a.id)}">${esc(a.label)}</button>`).join('') : '',
    v.floors.length > 1 ? `<span class="hy-floors">${v.floors.map(f => `<button class="hy-chip${f === v.floor ? ' on' : ''}" data-floor="${f}">${f}楼</button>`).join('')}</span>` : '',
  ].join('');
  const popup = body && at ? (() => {
    const left = Math.max(118, Math.min(v.width - 118, at[0]));
    const up = at[1] > v.height - 170 && at[1] > 170;
    return `<div class="hy-pop${up ? ' up' : ''}" style="left:${left}px;top:${at[1]}px;--ax:${Math.round(at[0] - left)}px"><div class="hy-pop-in"><button class="hy-pop-x" data-pop-close aria-label="关上">✕</button>${body}</div></div>`;
  })() : '';
  return `<div class="hy-map">${bar ? `<div class="hy-mapbar">${bar}</div>` : ''}
    <div class="hy-zoom"><button data-zoom="in" title="放大" aria-label="放大">＋</button><button data-zoom="out" title="缩小" aria-label="缩小">－</button><button data-zoom="home" title="回到自己" aria-label="回到自己">◎</button></div>
    <div class="hy-plan" data-plan data-view="${esc(`${v.area ?? ''}${v.floor ?? ''}`)}"${v.you ? ` data-cx="${Math.round(v.you[0])}" data-cy="${Math.round(v.you[1])}"` : ''}><div class="hy-plan-in" style="width:${v.width}px;height:${v.height}px">${v.svg}${popup}</div></div></div>`;
}

const head = (title: string, sub = '') => `<div class="hy-ph"><b>${esc(title)}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
const acts = (html: string) => (html.trim() ? `<div class="hy-acts hy-pa">${html}</div>` : '');
/** A menu entry that opens another popup: a person or a thing at a place of a region map. */
const more = (key: string, label: string) => `<button class="hy-a hy-more" data-pop="${esc(key)}">${esc(label)}</button>`;

function doorsOf(e: Engine, s: GameState, p: Place) {
  return e.edges(p).filter(x => x.door).map(x => ({ door: x.door!, state: String(s.flags[x.door!] ?? '关'), to: x.to.id }));
}

/** What a popup on the map says, by what was clicked: room:, thing:, person:, door:, block:, stub:, stair:. */
function popBody(ui: Ui, e: Engine, s: GameState, key: string): string {
  const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const play = canAct(s), here = e.where(), m = e.mod;
  if (kind === 'room') {
    const p = place(m, rest);
    return p ? (p.id === here ? hereRoom(ui, e, s, p) : otherRoom(e, s, p)) : '';
  }
  if (kind === 'thing' || kind === 'item' || kind === 'person') return entityCard(ui, e, s, key, 'pop');
  if (kind === 'door') {
    const sides = m.map.areas.flatMap(a => a.places).filter(p => (p.exits ?? []).some(x => x.door === rest)).map(p => p.id);
    const state = String(s.flags[rest] ?? '关'), shut = SHUT_STATES.has(state), open = OPEN_STATES.has(state);
    const mine = !!here && sides.includes(here);
    const controls = mine && play ? acts(`${open ? A(`关上${rest}`, '关上') : A(`打开${rest}`, '打开')}${!shut && state !== '坏' ? A(`锁上${rest}`, '锁上') : ''}`) : mine ? '' : '<div class="hy-hint">不在这扇门旁边。</div>';
    // a door that is also a thing of a room (防盗门): its card, then what the door is now
    const owner = sides.map(id => place(m, id)).find(p => p?.things?.some(t => t.id === rest));
    if (owner) return `${entityCard(ui, e, s, `thing:${owner.id}/${rest}`, 'pop')}<div class="hy-pm">门</div><div class="hy-dim"><span class="${shut ? 'hy-red' : ''}">${esc(state)}</span> · ${esc(sides.join(' — '))}</div>${controls}`;
    return `${head(rest, `<span class="${shut ? 'hy-red' : ''}">${esc(state)}</span>`)}
      <div class="hy-dim">${esc(sides.join(' — '))}</div>
      ${controls}`;
  }
  if (kind === 'block') {
    const a = m.map.areas.find(x => x.id === rest);
    if (!a) return '';
    const { seen } = knownPlaces(e, s);
    const ways = a.places.filter(p => (p.exits ?? []).some(x => place(m, x.to) && !a.places.some(q => q.id === x.to))).map(p => p.id);
    const more = a.name?.match(/（(.*)）$/)?.[1];
    return `${head(areaLabel(a))}${more ? `<div class="hy-dim">${esc(more)}</div>` : ''}
      ${acts(`<button class="hy-a hy-p" data-area="${esc(a.id)}">看里面</button>${play ? ways.filter(w => w !== here).map(w => A(`去${w}`, seen.has(w) ? `去${w}` : `进去（${w}）`)).join('') : ''}`)}`;
  }
  if (kind === 'stub' || kind === 'stair') {
    const [from, to] = rest.split('>'), p = place(m, to);
    const x = place(m, from) ? e.edges(place(m, from)!).find(y => y.to.id === to) : undefined;
    const other = m.map.areas.find(a => a.places.some(q => q.id === to));
    const sub = [x?.minutes ? `${x.minutes}分钟` : '', x?.how && x.how !== '楼梯' ? x.how : '', p?.floor !== undefined ? `${p.floor}楼` : ''].filter(Boolean).join('，');
    return `${head(`${kind === 'stair' ? '楼梯：' : ''}通往${to}`, esc(sub))}
      ${acts(`${play && to !== here ? A(`去${to}`, '去那里', 'hy-p') : ''}${kind === 'stair' && p?.floor !== undefined ? `<button class="hy-a" data-floor="${p.floor}">看${p.floor}楼</button>` : other ? `<button class="hy-a" data-area="${esc(other.id)}">看那边</button>` : ''}`)}`;
  }
  return '';
}

const SHUT_STATES = new Set(['锁', '反锁', '堵死']);
const OPEN_STATES = new Set(['开', '半开', '虚掩', '坏']);

function hereRoom(ui: Ui, e: Engine, s: GameState, p: Place): string {
  const play = canAct(s);
  const region = styleOf(e.mod.map.areas.find(a => a.places.some(q => q.id === p.id))!) === 'region';
  // a region map draws no things or people at its places: the popup lists them, each opening its own popup
  const people = region ? near(e, s).map(id => more(`person:${id}`, `${e.shown(id)}${s.people[id]?.alive ? '' : '（尸体）'}`)).join('') : '';
  const things = region ? [...visibleThings(e, s, p).map(t => more(`thing:${p.id}/${t.id}`, t.name ?? t.id)), ...e.itemsIn(p.id).filter(id => !e.carrying(id)).map(id => more(`item:${id}`, id))].join('') : '';
  return `${head(p.name ?? p.id, '你在这里')}
    <div class="hy-look">${esc(e.text(p.desc))}${p.night && e.isNight() ? `\n${esc(e.text(p.night))}` : ''}</div>
    ${e.isDark(p) ? '<div class="hy-hint">这里很黑。</div>' : ''}
    ${acts(`${people ? `<div class="hy-pm">在这里的人</div>${people}` : ''}${things ? `<div class="hy-pm">这里的东西</div>${things}` : ''}${p.hide && play ? `${people || things ? '<div class="hy-pm"></div>' : ''}${A(`在${p.id}找地方躲起来`, '找地方躲起来')}` : ''}`)}`;
}

function otherRoom(e: Engine, s: GameState, p: Place): string {
  const { seen } = knownPlaces(e, s), been = seen.has(p.id), play = canAct(s);
  const last = Object.entries(s.people).filter(([id, st]) => id !== YOU && st.met && st.last?.place === p.id).map(([id, st]) => `${esc(e.shown(id))}<span class="hy-dim">（${esc(st.last!.t)}）</span>`);
  const region = styleOf(e.mod.map.areas.find(a => a.places.some(q => q.id === p.id))!) === 'region';
  const things = region && been ? visibleThings(e, s, p).map(t => more(`thing:${p.id}/${t.id}`, t.name ?? t.id)).join('') : '';
  // in view without having been there: seen, not visited
  return `${head(p.name ?? p.id, s.seen.includes(p.id) ? '去过' : been ? '看得到' : '还没去过')}
    ${been ? `<div class="hy-look">${esc(e.text(p.desc))}</div>` : ''}
    ${last.length ? row('最后见到', last.join('、')) : ''}
    ${acts(`${play ? A(`去${p.id}`, '去这里', 'hy-p') : ''}${things ? `<div class="hy-pm">那里的东西</div>${things}` : ''}`)}`;
}

// ———————————————————————————— entities: one card for each, wherever it is clicked

/** The actions of an entity whose condition holds. */
const actsOf = (e: Engine, list: Act[] | undefined) => (list ?? []).filter(a => typeof a === 'string' || !a.if || e.ok(a.if)).map(a => (typeof a === 'string' ? a : a.text));
/** The details of an entity whose condition holds. */
const detailsOf = (e: Engine, list: Detail[] | undefined) => (list ?? []).filter(d => !d.if || e.ok(d.if)).map(d => `<div class="hy-detail">${esc(e.text(d.text))}</div>`).join('');
/** An entity's picture, when it has one and its condition holds. */
const pictureOf = (e: Engine, doc: Doc | undefined, name: string) => (doc && (!doc.if || e.ok(doc.if as Reveal)) ? `<div class="hy-pic">${pictureHtml(e, doc, name)}</div>` : '');

/** Where an item is, said for its card: "厨房的案板上". */
function spotOf(e: Engine, id: string): string {
  if (e.carrying(id)) return '在你身上';
  const at = e.itemAt(id);
  return at ? `${at.place}${at.thing ? `的${at.thing}${at.how === 'in' ? '里' : '上'}` : '的地上'}` : '';
}

/** The things an item can be used on: oneself, the things here, the people near. */
function useTargets(e: Engine, s: GameState, id: string): Array<[string, string]> {
  const p = place(e.mod, e.where() ?? '');
  return [
    ['自己', `使用${id}`],
    ...(p ? visibleThings(e, s, p) : []).filter(t => !t.shop).map(t => [t.id, `对${t.id}使用${id}`] as [string, string]),
    ...near(e, s).filter(x => s.people[x].alive).map(x => [e.shown(x), `对${e.shown(x)}使用${id}`] as [string, string]),
  ];
}

/**
 * The card of an entity: a thing ("thing:客厅/茶几"), an item ("item:尖刀") or a person ("person:素霞").
 * Before the player has looked at it, it offers only 查看 (an action the model carries out). `via`: in a
 * map popup what it holds opens in the popup; elsewhere in the card window.
 */
export function entityCard(ui: Ui, e: Engine, s: GameState, ref: string, via: 'pop' | 'win' = 'win'): string {
  const [kind, key] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
  if (kind === 'person') return personPop(ui, e, s, key);
  const open = (r: string, label: string) => `<button class="hy-chip" data-${via === 'pop' ? 'pop' : 'card'}="${esc(r)}">${esc(label)}</button>`;
  if (kind === 'thing') {
    const [pid, tid] = key.split('/'), p = place(e.mod, pid), t = p?.things?.find(x => x.id === tid);
    return p && t ? thingCard(e, s, p, t, open) : empty('找不到它了。');
  }
  if (kind === 'item') return itemCard(ui, e, s, key);
  return '';
}

function thingCard(e: Engine, s: GameState, p: Place, t: Thing, open: (r: string, label: string) => string): string {
  const key = `${p.id}/${t.id}`, here = e.where() === p.id, play = canAct(s);
  // the vending machine in the player's own room is theirs: known without looking
  const looked = (s.looked ?? []).includes(key) || (!!t.shop && p.home === YOU);
  const title = head(t.name ?? t.id, here ? '' : esc(p.id));
  if (!looked) {
    return `${title}<div class="hy-dim">还没查看过。</div>${!play ? '' : here ? acts(A(`查看${t.id}`, '查看', 'hy-p'))
      : `${acts(A(`查看${p.id}的${t.id}`, '查看', '', p.id))}<div class="hy-hint">先去${esc(p.id)}，到了再看：两步一起排进行动列表。</div>`}`;
  }
  const found = Object.entries(s.found ?? {}).filter(([, f]) => f.at === `${p.id}·${t.id}`).map(([k]) => clueName(e, k));
  const on = [...(t.on ?? []), ...(t.items ?? [])].filter(id => e.seesItem(id, p.id));
  const opened = (s.opened ?? []).includes(key), shut = !!t.closed && !opened;
  const inside = (t.in ?? []).filter(id => e.seesItem(id, p.id));
  const buttons = here && play ? [
    t.shop && p.home === YOU ? '<button class="hy-a hy-p" data-shop>购买</button>' : '',
    carvedAt(e, s, t).length ? `<button class="hy-a hy-p" data-feel="${esc(key)}">摸刻痕</button>` : '',
    shut && t.in?.length ? A(`打开${t.id}`, '打开') : '',
    ...actsOf(e, t.acts).map(a => A(a, a)),
  ].join('') : '';
  return `${title}
    ${pictureOf(e, t.doc, t.name ?? t.id)}
    <div class="hy-look">${esc(e.text(t.desc))}</div>
    ${detailsOf(e, t.details)}
    ${t.hide ? `<div class="hy-dim">能藏人：${esc(t.hide)}</div>` : ''}
    ${found.length ? `<div class="hy-dim">找到过：${esc(found.join('、'))}</div>` : ''}
    ${on.length ? `<div class="hy-pm">上面</div><div class="hy-chips">${on.map(id => open(`item:${id}`, id)).join('')}</div>` : ''}
    ${t.in?.length ? (shut ? '<div class="hy-dim">关着，看不到里面。</div>' : `<div class="hy-pm">里面</div>${inside.length ? `<div class="hy-chips">${inside.map(id => open(`item:${id}`, id)).join('')}</div>` : '<div class="hy-dim">空的。</div>'}`) : ''}
    ${acts(buttons)}`;
}

function itemCard(ui: Ui, e: Engine, s: GameState, id: string): string {
  const held = s.carry[YOU]?.items.find(h => h.id === id);
  const def = itemDef(ui.data, held?.from && held.from !== HUB ? held.from : s.module, id);
  const carried = !!held, here = e.where() ?? '', seen = !carried && e.seesItem(id, here), play = canAct(s);
  const looked = carried || (s.looked ?? []).includes(`物:${id}`);
  const title = head(id, esc(spotOf(e, id)));
  if (!looked) {
    // seen in another room: go there first, then look, as a thing's card does
    const at = carried ? undefined : e.itemAt(id), there = !seen && !!at && e.seesItem(id, at.place);
    return `${title}<div class="hy-dim">还没查看过。</div>${!play ? '' : seen ? acts(A(`查看${id}`, '查看', 'hy-p'))
      : there ? `${acts(A(`查看${id}`, '查看', '', at!.place))}<div class="hy-hint">先去${esc(at!.place)}，到了再看：两步一起排进行动列表。</div>` : ''}`;
  }
  const people = near(e, s).filter(x => s.people[x].alive);
  const use = ui.sel.picker === `use:${id}`, give = ui.sel.picker === `giveitem:${id}`;
  const buttons = play ? [
    seen && def?.take !== false ? A(`拿起${id}`, '拿起', 'hy-p') : '',
    seen && def?.phone ? '<button class="hy-a hy-p" data-phone>拨号</button>' : '',
    carried ? `<button class="hy-a${use ? ' on' : ''}" data-pick="use:${esc(id)}">使用</button>` : '',
    carried ? `<button class="hy-a${give ? ' on' : ''}" data-pick="giveitem:${esc(id)}" ${people.length ? '' : 'disabled title="身边没有人"'}>给……</button>` : '',
    carried ? A(`放下${id}`, '放下') : '',
    // a phone's 拨号 is its keypad
    ...(carried || seen ? actsOf(e, def?.acts).filter(a => !(def?.phone && a === DIAL)).map(a => A(a, a)) : []),
  ].join('') : '';
  return `${title}
    ${pictureOf(e, def?.doc, id)}
    ${def?.desc ? `<div class="hy-look">${esc(e.text(def.desc))}</div>` : ''}
    ${detailsOf(e, def?.details)}
    ${def?.take === false ? '<div class="hy-dim">拿不走。</div>' : ''}
    ${acts(buttons)}
    ${use ? `<div class="hy-picker"><div class="hy-plb">用在哪儿？</div><div class="hy-chips">${useTargets(e, s, id).map(([n, q]) => `<button class="hy-chip" data-q="${esc(q)}">${esc(n)}</button>`).join('')}</div></div>` : ''}
    ${give ? `<div class="hy-picker"><div class="hy-plb">给谁？</div><div class="hy-chips">${people.map(x => `<button class="hy-chip" data-q="${esc(`把${id}给${e.shown(x)}`)}">${esc(e.shown(x))}</button>`).join('')}</div></div>` : ''}`;
}

/** The card window: the card of what was opened from the clue list (or a card's contents). */
export function cardBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  return ui.sel.card ? entityCard(ui, new Engine(ui.data, s), s, ui.sel.card) : empty('没有打开的卡片。');
}

/** A person clicked on the map: who they are to the player, and the same talk, give, size up. */
function personPop(ui: Ui, e: Engine, s: GameState, id: string): string {
  const st = s.people[id];
  if (!st) return '';
  const def = e.def(id), prof = ui.data.roles.companions.find(x => x.id === id), look = st.met ? prof?.look ?? def?.look : undefined;
  const name = e.shown(id), play = canAct(s), talk = ui.sel.picker === `talk:${id}`, give = ui.sel.picker === `give:${id}`;
  const carried = [...new Set((s.carry[YOU]?.items ?? []).map(h => h.id))];
  return `${head(name, st.alive ? (e.wound(id).n ? e.wound(id).id : '') : '尸体')}
    ${look ? `<div class="hy-look">${esc(short(look, 70))}</div>` : ''}
    ${acts(`${st.alive ? `<button class="hy-a hy-p${talk ? ' on' : ''}" data-pick="talk:${esc(id)}" ${play ? '' : 'disabled'}>说话</button><button class="hy-a${give ? ' on' : ''}" data-pick="give:${esc(id)}" ${play && carried.length ? '' : 'disabled'}>给东西</button>` : ''}${play ? A(`打量${name}`, '打量') : ''}`)}
    ${talk ? `<div class="hy-picker"><div class="hy-say"><input data-keep="talk" data-talk-input placeholder="对${esc(name)}说……" maxlength="200"><button class="hy-a hy-p" data-talk="${esc(id)}">加入</button></div></div>` : ''}
    ${give ? `<div class="hy-picker"><div class="hy-pl">把什么给${esc(name)}？</div><div class="hy-chips">${carried.map(i => `<button class="hy-chip" data-q="${esc(`把${i}给${name}`)}">${esc(i)}</button>`).join('')}</div></div>` : ''}`;
}

const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

// ———————————————————————————— things carried

export function itemBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s), c = s.carry[YOU], list = c.items, play = canAct(s);
  const n = Math.max(15, Math.ceil((list.length + 1) / 5) * 5);
  const pick = list.length ? Math.min(ui.sel.item ?? 0, list.length - 1) : -1;
  const slot = (h: Holding | undefined, i: number) => h
    ? `<button class="hy-slot full${i === pick ? ' on' : ''}${h.weapon || itemDef(ui.data, h.from, h.id)?.kind === '武器' ? ' weapon' : ''}" data-item="${i}">${ui.fresh.has(`物:${h.id}`) ? '<i class="hy-new-dot"></i>' : ''}<span class="hy-ic">${esc(h.id.slice(0, 1))}</span><span class="hy-sn">${esc(h.id)}</span>${h.qty > 1 ? `<span class="hy-q">×${h.qty}</span>` : ''}</button>`
    : '<div class="hy-slot"></div>';
  const h = pick >= 0 ? list[pick] : undefined;
  const detail = h ? `<div class="hy-item">
      <div class="hy-tags" style="margin-bottom:6px">${h.qty > 1 ? `<span class="hy-tag">×${h.qty}</span>` : ''}
        ${h.from && h.from !== HUB ? '<span class="hy-tag r" title="副本里的东西，离开副本就没了">副本</span>' : ''}
        ${h.weapon ? '<span class="hy-tag r" title="进电梯时留在房间里">不能带进副本</span>' : ''}</div>
      ${itemCard(ui, e, s, h.id)}
      ${h.note ? `<div class="hy-dim">${esc(h.note)}</div>` : ''}
      ${h.got ? row('来自', `<span class="hy-dim">${esc(h.got)}</span>`) : ''}
    </div>` : '';
  return `<div class="hy-purse"><span class="hy-dim">身上的东西</span><span><span class="hy-dim" style="font-size:12px">余额 </span><b>¥${c.money}</b></span></div>
    <div class="hy-slots">${Array.from({ length: n }, (_, i) => slot(list[i], i)).join('')}</div>
    ${list.length ? detail : empty('什么都没有。')}
    ${c.stash?.length ? `${sec('留在房间里的武器')}<div class="hy-chips">${c.stash.map(x => `<span class="hy-chip">${esc(x.id)}${x.qty > 1 ? ` ×${x.qty}` : ''}</span>`).join('')}</div>` : ''}`;
}

// ———————————————————————————— clues

/** The entity a clue was found on ("次卧·剪报"): a thing of that place, or an item. */
function sourceOf(e: Engine, at: string | undefined): { ref: string; name: string } | undefined {
  const [pid, what] = (at ?? '').split('·');
  if (!pid || !what) return undefined;
  const t = place(e.mod, pid)?.things?.find(x => x.id === what);
  if (t) return { ref: `thing:${pid}/${t.id}`, name: t.name ?? t.id };
  return itemDef(e.data, e.s.module, what) ? { ref: `item:${what}`, name: what } : undefined;
}

function clueName(e: Engine, key: string): string {
  if (key.startsWith('规则:')) return '刻字';
  if (key.startsWith('·')) return key.slice(1);
  const c = (e.mod.clues ?? []).find(x => x.id === key);
  return c?.name ?? key;
}

export function clueBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s), m = e.mod, found = s.found ?? {};
  const placeOf = (key: string) => found[key]?.at.split('·')[0] ?? '';
  const keys = [...s.rules.map(r => `规则:${r}`), ...s.clues];
  const places = [...new Set(keys.map(placeOf).filter(Boolean))];
  const filter = ui.sel.clueAt && places.includes(ui.sel.clueAt) ? ui.sel.clueAt : '';
  const shown = (key: string) => !filter || placeOf(key) === filter;
  const when = (key: string) => (found[key] ? `${esc(found[key].at)}　${esc(found[key].t)}` : '');
  const mates = Object.keys(s.people).filter(id => id !== YOU && s.people[id].met);
  const knows = (key: string) => {
    const who = [YOU, ...mates.filter(id => s.people[id].knows?.includes(key))];
    return `<span class="hy-knows">知道：${who.map(id => avatar(e.shown(id), id === YOU ? 'me small' : 'small').replace('<span ', `<span title="${esc(e.shown(id))}" `)).join('')}</span>`;
  };
  const rules = s.rules.filter(r => shown(`规则:${r}`)).map(id => (m.rules ?? []).find(r => r.id === id)).filter(Boolean).map(r => `<div class="hy-rule">${esc(e.fill(r!.text))}${ui.fresh.has(`规则:${r!.id}`) ? ' <span class="hy-new">新</span>' : ''}<small>${when(`规则:${r!.id}`)}</small></div>`);
  const clues = s.clues.filter(shown).map(key => {
    const c = key.startsWith('·') ? undefined : (m.clues ?? []).find(x => x.id === key);
    const name = c ? c.name ?? c.id : '记下';
    const text = c ? e.fill(c.text.trim()) : key.slice(1);
    const from = sourceOf(e, found[key]?.at);
    const link = from ? `<button class="hy-a hy-paperb" data-card="${esc(from.ref)}" title="打开它的卡片">${esc(from.name)}</button>` : '';
    return `<div class="hy-clue"><div class="hy-h">${esc(name)}${ui.fresh.has(key) ? ' <span class="hy-new">新</span>' : ''}${link}</div><div class="hy-ct">${esc(text)}</div>
      <div class="hy-cm"><span>${when(key)}</span>${knows(key)}</div></div>`;
  });
  return `${places.length > 1 ? `<div class="hy-chips" style="margin-bottom:10px"><button class="hy-chip${filter ? '' : ' on'}" data-clue-at="">全部</button>${places.map(p => `<button class="hy-chip${p === filter ? ' on' : ''}" data-clue-at="${esc(p)}">${esc(p)}</button>`).join('')}</div>` : ''}
    ${sec('规则')}${rules.join('') || empty('还没有看到规则。')}
    ${sec('线索')}${clues.join('') || empty('还没有线索。')}`;
}

// ———————————————————————————— the record

const KINDS: Record<string, string> = { 判定: 'd', 线索: 'c', 规则: 'c', 事件: 'e', 攻击: 'h', 受伤: 'h', 死亡: 'h', 醒来: 'e', 结局: 'c', 获得: '', 购买: '' };

export function logBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const filters = ['全部', '判定', '线索', '事件'];
  const f = filters.includes(ui.sel.logKind ?? '') ? ui.sel.logKind! : '全部';
  const match = (k: string) => f === '全部' || k === f || (f === '线索' && (k === '规则' || k === '获得'));
  const entries = [...s.log].reverse().filter(l => l.kind && match(l.kind));
  // a module's name is not told in play: its kind until it is cleared
  const seenTitle = (title: string) => {
    const m = Object.values(ui.data.modules).find(x => x.title === title);
    return m && m.id !== HUB && !s.history.done.includes(m.id) ? m.kind : title;
  };
  const groups: Array<{ m: string; list: typeof entries }> = [];
  for (const l of entries) {
    const m = seenTitle(l.m ?? '');
    if (groups[groups.length - 1]?.m !== m) groups.push({ m, list: [] });
    groups[groups.length - 1].list.push(l);
  }
  const line = (l: (typeof entries)[number]) => {
    // a check: the d100, the chances of its branches, what came of it
    const dice = l.dice ? `<span class="hy-dice">${l.dice.map(d => `<i>${d}</i>`).join('')}</span>${l.mods ? ` <span class="hy-dim">${esc(l.mods)}</span>` : ''}${l.result ? `　${esc(l.result)}` : ''}` : '';
    const text = l.kind === '进入' ? seenTitle(l.text) : l.text;
    return `<div class="hy-ev ${KINDS[l.kind] ?? ''}"><span class="hy-t">${esc(l.t.replace(/^第\d+天 /, ''))}</span><span class="hy-dot"></span><span><span class="hy-k">${esc(l.kind)}</span>${esc(text)}${dice ? ` ${dice}` : ''}</span></div>`;
  };
  const runs = s.history.runs ?? [];
  return `<div class="hy-chips" style="margin-bottom:10px">${filters.map(x => `<button class="hy-chip${x === f ? ' on' : ''}" data-log-kind="${x}">${x}</button>`).join('')}</div>
    ${groups.map(g => `<div class="hy-gt">${esc(g.m)}</div><div class="hy-tl">${g.list.map(line).join('')}</div>`).join('') || empty('还没有记录。')}
    ${sec('过去的副本')}${runs.length ? runs.map(r => `<div class="hy-row"><span>${esc(r.title.replace(/^.*：/, ''))}</span><span>${esc(r.ending)}　¥${r.total}${r.memory ? `　<span class="hy-dim">${esc(r.memory)}</span>` : ''}</span></div>`).join('') : empty('还没有。通关后，结局和报酬记在这里。')}`;
}

// ———————————————————————————— the vending machine

export function shopBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s), cat = ui.data.catalog, money = s.carry[YOU]?.money ?? 0;
  const p = place(e.mod, e.where() ?? '');
  if (!e.inHub || !p?.things?.some(t => t.shop) || p.home !== YOU) return empty('售卖机在你自己房间的墙上。');
  const kinds = ['全部', ...new Set(cat.items.map(i => i.kind))];
  const kind = kinds.includes(ui.sel.shopKind ?? '') ? ui.sel.shopKind! : '全部';
  const q = (ui.sel.shopQuery ?? '').trim();
  const list = cat.items.filter(i => (kind === '全部' || i.kind === kind) && (!q || i.id.includes(q) || (i.note ?? '').includes(q)));
  return `<div class="hy-screen"><span>幸福小区7号楼　${esc(e.now())}</span><span>刷脸支付</span></div>
    <div class="hy-purse" style="margin-top:10px"><span class="hy-dim" style="font-size:12px">${esc(cat.pricing)}</span><span><span class="hy-dim" style="font-size:12px">余额 </span><b>¥${money}</b></span></div>
    <input class="hy-search" type="search" placeholder="搜索商品" value="${esc(q)}" data-keep="shop" data-shop-query>
    <div class="hy-chips" style="margin:8px 0">${kinds.map(k => `<button class="hy-chip${k === kind ? ' on' : ''}" data-shop-kind="${esc(k)}">${esc(k)}</button>`).join('')}</div>
    <div class="hy-goods">${list.map(i => `<div class="hy-good"><div class="hy-gn"><span>${esc(i.id)}</span><span class="hy-gp">¥${i.price}<small>/${esc(i.unit)}</small></span></div>
      <div class="hy-gt">${esc([i.meal ? '一顿饭' : '', i.weapon ? '武器，不能带进副本' : '', i.note ?? ''].filter(Boolean).join('；'))}</div>
      <div class="hy-buy"><input type="number" min="1" max="99" value="1" aria-label="数量"><button class="hy-a" data-buy="${esc(i.id)}" ${i.price > money || !canAct(s) ? 'disabled' : ''}>买</button></div></div>`).join('') || empty('没有这样的商品。')}</div>
    ${sec('物业服务')}${cat.services.map(x => row(`${x.id}`, `¥${x.price}`)).join('')}<div class="hy-hint">物业服务要找物业办，在故事里说。</div>`;
}

// ———————————————————————————— the telephone

/** The telephone the player can use where they stand: an item they see here and have looked at. */
export function phoneHere(e: Engine, s: GameState): string | undefined {
  const here = e.where();
  return here ? e.itemsIn(here).find(id => itemDef(e.data, s.module, id)?.phone && (s.looked ?? []).includes(`物:${id}`)) : undefined;
}

const KEYS: [string, string][] = [['1', ''], ['2', 'ABC'], ['3', 'DEF'], ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'], ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'], ['*', ''], ['0', '+'], ['#', '']];

/** A keypad: the player dials the number themselves; 拨出 puts it on the action list. */
export function phoneBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  if (!phoneHere(new Engine(ui.data, s), s)) return empty('身边没有电话。');
  const n = ui.sel.dial ?? '', play = canAct(s);
  return `<div class="hy-phone">
    <div class="hy-lcd">${n ? esc(n) : '<i>拨 号</i>'}</div>
    <div class="hy-keys">${KEYS.map(([k, sub]) => `<button class="hy-key" data-dial="${k}" ${play ? '' : 'disabled'}><b>${k}</b><small>${sub}</small></button>`).join('')}</div>
    <div class="hy-pcall"><button class="hy-a" data-dial="back" ${n ? '' : 'disabled'}>删除</button><button class="hy-a hy-p" data-dial="call" ${n && play ? '' : 'disabled'}>拨出</button></div>
    <div class="hy-phint">拨出的号码放进行动列表，发送后才真的拨出去。键盘也能输入。</div>
  </div>`;
}

// ———————————————————————————— papers

/** The marks of a paper's text, on text already escaped: circled in red, written in red, smudged. */
const marks = (t: string) => t
  .replace(/\[\[(.+?)\]\]/g, '<span class="hy-circ">$1</span>')
  .replace(/&lt;&lt;(.+?)&gt;&gt;/g, '<span class="hy-pen">$1</span>')
  .replace(/~~(.+?)~~/g, '<span class="hy-smudge" aria-label="看不清">$1</span>');

const TILT = [-1.4, 0.9, -0.6, 1.2, -1, 0.5];

/** An entity's picture: papers drawn by their kind with their marks; the open watch; a message on a phone. */
export function pictureHtml(e: Engine, doc: Doc, name: string): string {
  const text = e.fill(doc.text.trim()), label = esc(name);
  if (doc.kind === '怀表') return watchHtml(text, label);
  if (doc.kind === '短信') return smsHtml(text, label, e.now());
  const line = (l: string) => {
    if (!l.trim()) return '<div class="hy-dg"></div>';
    if (l.startsWith('# ')) return `<div class="hy-dh">${marks(esc(l.slice(2)))}</div>`;
    const cols = l.split('|');
    if (cols.length > 1) return `<div class="hy-dr">${cols.map(x => `<span>${marks(esc(x))}</span>`).join('')}</div>`;
    return `<div class="hy-dl">${marks(esc(l))}</div>`;
  };
  const sheets = text.split(/^---$/m).map(x => x.trim()).filter(Boolean);
  return `<div class="hy-paper k-${esc(doc.kind)}" aria-label="${label}">${sheets.map((sh, i) => `<div class="hy-sheet" style="--tilt:${TILT[i % TILT.length]}deg">${sh.split('\n').map(line).join('')}</div>`).join('')}</div>`;
}

// ———————————————————————————— the carved rules

/** The rules carved on a thing that the player has found there, as they stand in this loop. */
export function carvedAt(e: Engine, s: GameState, t: Thing): Rule[] {
  if (!t.rules_here) return [];
  return (e.mod.rules ?? []).filter(r => asList(r.at).includes(t.id) && s.rules.includes(r.id) && e.ruleVisible(r));
}

/** A steady wobble for the n-th carved character: the knife was not. */
const wobble = (n: number) => ((Math.sin(n * 12.9898) * 43758.5453) % 1 + 1) % 1;

/** The carving in the dark: the player runs the pointer over the boards and the letters come up (feel.ts). */
export function feelBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s);
  const [pid, tid] = (ui.sel.feel ?? '').split('/');
  const p = place(e.mod, pid ?? ''), t = p?.things?.find(x => x.id === tid);
  if (!p || !t || e.where() !== p.id) return empty('得在刻痕旁边才摸得到。');
  const rules = carvedAt(e, s, t);
  if (!rules.length) return empty('摸不到刻痕。');
  let n = 0;
  const carved = rules.map(r => `<div>${[...e.fill(r.text)].map(ch => { const a = wobble(++n), b = wobble(n + 97); return `<span style="--r:${((a - 0.5) * 14).toFixed(1)}deg;--y:${((b - 0.5) * 6).toFixed(1)}px">${esc(ch)}</span>`; }).join('')}</div>`).join('');
  return `<div class="hy-feel" data-feel-key="${esc(`${s.loop?.n ?? 0}:${p.id}/${t.id}`)}"><div class="hy-carve">${carved}</div><canvas class="hy-feelc"></canvas></div>
    <div class="hy-hint" style="text-align:center">太黑了，看不见。在木板上来回摸，刻痕会一点点摸出来。</div>`;
}

/** The pocket watch, open: the photo and the engraving in the lid, the face beside it. */
function watchHtml(text: string, name: string): string {
  const ticks = Array.from({ length: 12 }, (_, i) => { const a = (i * Math.PI) / 6, r1 = i % 3 ? 40 : 37; return `<line x1="${50 + Math.sin(a) * r1}" y1="${50 - Math.cos(a) * r1}" x2="${50 + Math.sin(a) * 43}" y2="${50 - Math.cos(a) * 43}"/>`; }).join('');
  return `<div class="hy-watch" aria-label="${name}">
    <div class="hy-wcase hy-wlid">
      <div class="hy-wphoto"><svg viewBox="0 0 60 70" aria-hidden="true">
        <defs><radialGradient id="hy-sepia" cx="50%" cy="40%" r="70%"><stop offset="0" stop-color="#d9c29a"/><stop offset="1" stop-color="#7d6140"/></radialGradient></defs>
        <rect width="60" height="70" fill="url(#hy-sepia)"/>
        <g fill="#4a3522" opacity=".85">
          <circle cx="21" cy="28" r="7"/><path d="M8 70 Q9 44 21 41 Q33 44 34 70Z"/>
          <g fill="none" stroke="#2a1d12" stroke-width="1"><circle cx="18.5" cy="28" r="2.4"/><circle cx="23.5" cy="28" r="2.4"/><path d="M20.9 28h0.2"/></g>
          <path d="M33 33 Q32 20 40 20 Q48 20 47 33 Q48 44 51 50 L29 50 Q33 44 33 33Z"/><circle cx="40" cy="29" r="6.2" fill="#5a4129"/><path d="M27 70 Q28 49 40 46 Q52 49 53 70Z"/>
        </g>
        <rect width="60" height="70" fill="none" stroke="#3b2a18" stroke-width="3" opacity=".4"/>
      </svg></div>
      <div class="hy-wengr">${text.split('\n').map(l => `<div>${esc(l)}</div>`).join('')}</div>
    </div>
    <div class="hy-whinge"></div>
    <div class="hy-wcase hy-wface"><i class="hy-wbow"></i><svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="46" class="hy-wdial"/><g class="hy-wticks">${ticks}</g>
      <line x1="50" y1="50" x2="35" y2="38" class="hy-whand"/><line x1="50" y1="50" x2="66" y2="27" class="hy-whand thin"/><circle cx="50" cy="50" r="2.4" class="hy-wpin"/>
    </svg></div>
  </div>`;
}

/** A text message on a phone's screen. */
function smsHtml(text: string, name: string, now: string): string {
  return `<div class="hy-sms" aria-label="${name}">
    <div class="hy-smsbar"><span>${esc(now.replace(/^.*\s/, ''))}</span><span>▮▮▮ 4G</span></div>
    <div class="hy-smshead"><span class="hy-smsav">?</span><div><b>无发件人</b><small>短信</small></div></div>
    <div class="hy-smsbody">${text.split('\n---\n').map(m => `<div class="hy-bubble">${esc(m).replace(/\n/g, '<br>')}</div>`).join('')}</div>
  </div>`;
}

