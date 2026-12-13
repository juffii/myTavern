/**
 * What the windows show. Each body is drawn from the saved state; the buttons carry data-* attributes
 * that index.ts answers: data-q puts an action on the action list (the model carries it out with the
 * next message), data-buy buys at once through the engine; the others pick what the window shows.
 *
 * Only what the player knows is shown: the people they have met, by what they call them; the places they
 * have been to; the clues, rules and things they have; the record of what happened to them.
 */
import { HUB, itemDef, place, type GameData, type Place, type Thing } from '../data';
import { Engine, WOUNDS, YOU } from '../engine';
import type { GameState, Holding } from '../state';
import { esc } from '../theme';
import { drawPlan, knownPlaces } from './plan';

/** What the windows remember between draws, and what they are told. */
export interface Ui {
  data: GameData;
  state(): GameState | undefined;
  /** the person, room, thing and filters picked, and the open picker ("use", "give", "talk:蒋明燃"…) */
  sel: { char?: string; room?: string; area?: string; item?: number; picker?: string; clueAt?: string; logKind?: string; shopKind?: string; shopQuery?: string };
  /** keys shown as new in this opening of a window: clues, rules, items */
  fresh: Set<string>;
}

const A = (q: string, label: string, cls = '') => `<button class="hy-a${cls ? ` ${cls}` : ''}" data-q="${esc(q)}">${esc(label)}</button>`;
const empty = (text: string) => `<div class="hy-empty">${esc(text)}</div>`;
const sec = (title: string) => `<div class="hy-sec">${esc(title)}</div>`;
const row = (k: string, v: string) => `<div class="hy-row"><span>${esc(k)}</span><span>${v}</span></div>`;
const avatar = (name: string, cls = '') => `<span class="hy-av${cls ? ` ${cls}` : ''}">${esc(name.slice(0, 1))}</span>`;
const wound = (n: number) => `<span class="hy-w${Math.min(n, 3)}">${WOUNDS[Math.min(n, 3)]}</span>`;

// ———————————————————————————— people

/** The teammates the player knows: the residents after the first module, the others once met. */
function mates(e: Engine, s: GameState): string[] {
  const ids = new Set([...e.teammates(), ...Object.keys(s.carry).filter(id => id !== YOU && !s.history.dead.includes(id))]);
  return [...ids].filter(id => s.people[id]?.met || (s.carry[id] && s.history.done.length > 0));
}

/** The people standing where the player stands. */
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
  const here = new Set(near(e, s));
  const pick = ui.sel.char && (ui.sel.char === YOU || team.includes(ui.sel.char) || others.includes(ui.sel.char)) ? ui.sel.char : YOU;
  const item = (id: string) => {
    const st = s.people[id], name = e.shown(id);
    const sub = id === YOU ? '你' : here.has(id) ? '就在身边' : !st ? '不在这里' : st.last ? `${st.last.place}　${st.last.t}` : '';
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
    ${sec('属性')}<div class="hy-attrs">${roles.attributes.map(a => `<div class="hy-attr" title="${esc(a.desc)}"><b>${p.attributes[a.id] ?? 0}</b><span>${esc(a.id)}</span></div>`).join('')}</div>
    ${p.specialties.length ? `<div class="hy-chips" style="margin-top:8px">${p.specialties.map(x => `<span class="hy-chip">${esc(x)}</span>`).join('')}</div>` : ''}
    ${sec('状况')}
    ${row('伤势', st ? (st.alive ? wound(st.wound) : '<span class="hy-red">死亡</span>') : '—')}
    ${row('饥饿', `<span class="hy-w${hunger >= 4 ? 2 : hunger >= 2 ? 1 : 0}">${hstep ? esc(hstep.effect.replace(/。$/, '')) : '不饿'}</span>`)}
    ${row('精神污染', `${c.pollution}%${pstep ? `<span class="hy-dim">　${esc(pstep.effect.replace(/。$/, ''))}</span>` : ''}`)}
    <div class="hy-meter"><i style="width:${c.pollution}%"></i></div>
    ${c.number ? row('总收入', `¥${c.income}`) : ''}
    ${memories.length ? `${sec('记忆碎片')}${memories.map(x => `<div class="hy-card"><div class="hy-h">${esc(x!.name)}</div><div class="hy-dim">${esc(x!.ability)}</div></div>`).join('')}` : ''}`;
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
    ${st ? `${sec('状况')}${row('伤势', st.alive ? wound(st.wound) : '<span class="hy-red">死亡</span>')}` : ''}
    ${mate ? `${sec('知道的线索')}${knows.length ? `<div class="hy-chips">${knows.map(k => `<span class="hy-chip">${esc(k)}</span>`).join('')}</div>` : empty('还什么都不知道。')}` : ''}
    ${st?.notes?.length ? `${sec('记下的事')}<ul class="hy-notes">${st.notes.map(n => `<li><span class="hy-t">${esc(n.t)}</span>${esc(n.text)}</li>`).join('')}</ul>` : ''}`;
}

// ———————————————————————————— the map

/** The things of a place the player can look at (in the dark too: they can feel their way). */
export function visibleThings(e: Engine, _s: GameState, p: Place): Thing[] {
  return (p.things ?? []).filter(t => e.conditions(t.if));
}

export function mapBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s), m = e.mod, here = e.where();
  if (m.id === '即兴') {
    return `${sec('去过的地方')}<div class="hy-chips">${s.seen.map(id => id === here ? `<span class="hy-chip on">${esc(id)}</span>` : `<button class="hy-chip" data-q="${esc(`去${id}`)}">${esc(id)}</button>`).join('') || empty('无')}</div>`;
  }
  const { seen, known } = knownPlaces(e, s);
  const picked = ui.sel.room && (seen.has(ui.sel.room) || known.has(ui.sel.room)) ? ui.sel.room : here;
  const v = drawPlan(e, s, { unit: 46, area: ui.sel.area, picked });
  const p = picked ? place(m, picked) : undefined;
  return `${v.areas.length > 1 ? `<div class="hy-chips" style="margin-bottom:8px">${v.areas.map(a => `<button class="hy-chip${a.id === v.area ? ' on' : ''}" data-area="${esc(a.id)}">${esc(a.label)}</button>`).join('')}</div>` : ''}
    <div class="hy-plan" data-plan>${v.svg || empty('还没有去过任何地方。')}</div>
    <div class="hy-legend"><span><i class="here"></i>你在这里</span><span><i class="seen"></i>去过</span><span><i class="known"></i>知道有路，没去过</span><span>点房间看详情</span></div>
    ${p ? (p.id === here ? hereRoom(ui, e, s, p) : otherRoom(e, s, p, seen.has(p.id))) : ''}`;
}

function doorsOf(e: Engine, s: GameState, p: Place) {
  return e.edges(p).filter(x => x.door).map(x => ({ door: x.door!, state: String(s.flags[x.door!] ?? '关'), to: x.to.id }));
}

function hereRoom(ui: Ui, e: Engine, s: GameState, p: Place): string {
  const play = s.phase === 'play';
  const people = near(e, s);
  const carried = new Set((s.carry[YOU]?.items ?? []).map(h => h.id));
  const looked = new Set(s.looked ?? []);
  const things = visibleThings(e, s, p);
  const found = (t: Thing) => Object.entries(s.found ?? {}).filter(([, f]) => f.at === `${p.id}·${t.id}`).map(([k]) => clueName(e, k));
  const who = people.map(id => {
    const st = s.people[id], name = e.shown(id), talk = ui.sel.picker === `talk:${id}`, give = ui.sel.picker === `give:${id}`;
    return `<div class="hy-thing"><span class="hy-tn">${esc(name)}${st.alive ? '' : '<small>尸体</small>'}${st.alive && st.wound ? `<small>${WOUNDS[Math.min(st.wound, 3)]}</small>` : ''}</span><span class="hy-acts">
        ${st.alive ? `<button class="hy-a hy-p${talk ? ' on' : ''}" data-pick="talk:${esc(id)}" ${play ? '' : 'disabled'}>说话</button><button class="hy-a${give ? ' on' : ''}" data-pick="give:${esc(id)}" ${play && carried.size ? '' : 'disabled'}>给东西</button>` : ''}
        ${A(`打量${name}`, '打量')}</span></div>
      ${talk ? `<div class="hy-picker"><div class="hy-pl">对${esc(name)}说：</div><div class="hy-say"><input data-keep="talk" data-talk-input placeholder="想说的话" maxlength="200"><button class="hy-a hy-p" data-talk="${esc(id)}">加入</button></div></div>` : ''}
      ${give ? `<div class="hy-picker"><div class="hy-pl">把什么给${esc(name)}？</div><div class="hy-chips">${[...carried].map(i => `<button class="hy-chip" data-q="${esc(`把${i}给${name}`)}">${esc(i)}</button>`).join('')}</div></div>` : ''}`;
  }).join('');
  const rows = things.map(t => {
    const got = found(t);
    const takeable = looked.has(`${p.id}/${t.id}`) ? (t.items ?? []).filter(i => !carried.has(i)) : [];
    const own = t.shop && p.home === YOU;
    return `<div class="hy-thing"><span class="hy-tn">${esc(t.name ?? t.id)}${got.length ? `<small>找到过：${esc(got.join('、'))}</small>` : ''}</span><span class="hy-acts">
      ${own ? `<button class="hy-a hy-p" data-shop ${play ? '' : 'disabled'}>打开</button>` : ''}
      ${A(`查看${t.id}`, '查看')}${(t.acts ?? []).map(a => A(a, a)).join('')}${takeable.map(i => A(`拿起${i}`, `拿起${i}`)).join('')}</span></div>`;
  }).join('');
  const doors = doorsOf(e, s, p).map(d => {
    const shut = d.state === '锁' || d.state === '反锁' || d.state === '堵死', open = ['开', '半开', '虚掩', '坏'].includes(d.state);
    return `<div class="hy-thing"><span class="hy-tn">${esc(d.door)}<small class="${shut ? 'hy-red' : ''}">${esc(d.state)}${d.to ? `　通往${esc(d.to)}` : ''}</small></span><span class="hy-acts">
      ${open ? A(`关上${d.door}`, '关上') : A(`打开${d.door}`, '打开')}${!shut && d.state !== '坏' ? A(`锁上${d.door}`, '锁上') : ''}</span></div>`;
  }).join('');
  return `${sec(`${p.name ?? p.id}　·　你在这里`)}
    <div class="hy-look">${esc(e.text(p.desc))}${p.night && e.isNight() ? `<br>${esc(e.text(p.night))}` : ''}</div>
    ${who ? `${sec('在这里的人')}${who}` : ''}
    ${sec('这里的东西')}${p.dark ? '<div class="hy-hint">这里很黑。</div>' : ''}${rows || empty('没有什么特别的东西。')}
    ${p.hide ? `<div class="hy-thing"><span class="hy-tn">这里能藏人</span><span class="hy-acts">${A(`在${p.id}找地方躲起来`, '躲起来')}</span></div>` : ''}
    ${doors ? `${sec('门')}${doors}` : ''}`;
}

function otherRoom(e: Engine, s: GameState, p: Place, been: boolean): string {
  const last = Object.entries(s.people).filter(([id, st]) => id !== YOU && st.met && st.last?.place === p.id).map(([id, st]) => `${esc(e.shown(id))}<span class="hy-dim">（${esc(st.last!.t)}）</span>`);
  const looked = (s.looked ?? []).filter(k => k.startsWith(`${p.id}/`)).map(k => k.slice(p.id.length + 1));
  const doors = doorsOf(e, s, p).map(d => `${esc(d.door)}<span class="${['锁', '反锁', '堵死'].includes(d.state) ? 'hy-red' : 'hy-dim'}">（${esc(d.state)}）</span>`);
  // a room been in: its things can be queued after 去这里 (the text names the room, so it reads right either way)
  const carried = new Set((s.carry[YOU]?.items ?? []).map(h => h.id));
  const things = been && s.phase === 'play' ? visibleThings(e, s, p).map(t => {
    const takeable = looked.includes(t.id) ? (t.items ?? []).filter(i => !carried.has(i)) : [];
    return `<div class="hy-thing"><span class="hy-tn">${esc(t.name ?? t.id)}</span><span class="hy-acts">${A(`查看${p.id}的${t.id}`, '查看')}${takeable.map(i => A(`拿起${p.id}的${i}`, `拿起${i}`)).join('')}</span></div>`;
  }).join('') : '';
  return `${sec(p.name ?? p.id)}
    <div class="hy-acts" style="margin-bottom:8px">${s.phase === 'play' ? A(`去${p.id}`, '去这里', 'hy-p') : ''}</div>
    ${been ? `<div class="hy-look">${esc(e.text(p.desc))}</div>` : empty('还没去过。')}
    ${last.length ? row('最后见到', last.join('、')) : ''}
    ${looked.length ? row('查看过', esc(looked.join('、'))) : ''}
    ${doors.length ? row('门', doors.join('、')) : ''}
    ${things ? `${sec('那里的东西')}<div class="hy-hint">排在「去这里」后面，到了再做。</div>${things}` : ''}`;
}

// ———————————————————————————— things carried

export function itemBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const e = new Engine(ui.data, s), c = s.carry[YOU], list = c.items, play = s.phase === 'play';
  const n = Math.max(15, Math.ceil((list.length + 1) / 5) * 5);
  const pick = list.length ? Math.min(ui.sel.item ?? 0, list.length - 1) : -1;
  const slot = (h: Holding | undefined, i: number) => h
    ? `<button class="hy-slot full${i === pick ? ' on' : ''}${h.weapon || itemDef(ui.data, h.from, h.id)?.kind === '武器' ? ' weapon' : ''}" data-item="${i}">${ui.fresh.has(`物:${h.id}`) ? '<i class="hy-new-dot"></i>' : ''}<span class="hy-ic">${esc(h.id.slice(0, 1))}</span><span class="hy-sn">${esc(h.id)}</span>${h.qty > 1 ? `<span class="hy-q">×${h.qty}</span>` : ''}</button>`
    : '<div class="hy-slot"></div>';
  const h = pick >= 0 ? list[pick] : undefined;
  let detail = '';
  if (h) {
    const def = itemDef(ui.data, h.from && h.from !== HUB ? h.from : s.module, h.id);
    const people = near(e, s).filter(id => s.people[id].alive);
    const p = place(e.mod, e.where() ?? '');
    const targets: Array<[string, string]> = [
      ['自己', `使用${h.id}`],
      ...(p ? visibleThings(e, s, p) : []).filter(t => !t.shop).map(t => [t.id, `对${t.id}使用${h.id}`] as [string, string]),
      ...people.map(id => [e.shown(id), `对${e.shown(id)}使用${h.id}`] as [string, string]),
    ];
    detail = `<div class="hy-item">
      <div class="hy-ih"><span class="hy-in">${esc(h.id)}${h.qty > 1 ? ` ×${h.qty}` : ''}</span><span class="hy-tags">
        <span class="hy-tag">${esc(def?.kind ?? '杂物')}</span>
        ${h.from && h.from !== HUB ? '<span class="hy-tag r" title="副本里的东西，离开副本就没了">副本</span>' : ''}
        ${h.weapon ? '<span class="hy-tag r" title="进电梯时留在房间里">不能带进副本</span>' : ''}</span></div>
      ${def?.desc || h.note ? `<div class="hy-look">${esc(def?.desc || h.note)}</div>` : ''}
      ${def?.desc && h.note ? `<div class="hy-dim">${esc(h.note)}</div>` : ''}
      ${h.got ? row('来自', `<span class="hy-dim">${esc(h.got)}</span>`) : ''}
      <div class="hy-acts" style="margin-top:10px">
        <button class="hy-a hy-p${ui.sel.picker === 'use' ? ' on' : ''}" data-pick="use" ${play ? '' : 'disabled'}>使用</button>
        <button class="hy-a${ui.sel.picker === 'give' ? ' on' : ''}" data-pick="give" ${play && people.length ? '' : 'disabled title="身边没有人"'}>给……</button>
        ${play ? A(`放下${h.id}`, '放下') : ''}
      </div>
      ${ui.sel.picker === 'use' ? `<div class="hy-picker"><div class="hy-pl">用在哪儿？</div><div class="hy-chips">${targets.map(([n, q]) => `<button class="hy-chip" data-q="${esc(q)}">${esc(n)}</button>`).join('')}</div></div>` : ''}
      ${ui.sel.picker === 'give' ? `<div class="hy-picker"><div class="hy-pl">给谁？</div><div class="hy-chips">${people.map(id => `<button class="hy-chip" data-q="${esc(`把${h.id}给${e.shown(id)}`)}">${esc(e.shown(id))}</button>`).join('')}</div></div>` : ''}
    </div>`;
  }
  return `<div class="hy-purse"><span class="hy-dim">身上的东西</span><span><span class="hy-dim" style="font-size:12px">余额 </span><b>¥${c.money}</b></span></div>
    <div class="hy-slots">${Array.from({ length: n }, (_, i) => slot(list[i], i)).join('')}</div>
    ${list.length ? detail : empty('什么都没有。')}
    ${c.stash?.length ? `${sec('留在房间里的武器')}<div class="hy-chips">${c.stash.map(x => `<span class="hy-chip">${esc(x.id)}${x.qty > 1 ? ` ×${x.qty}` : ''}</span>`).join('')}</div>` : ''}`;
}

// ———————————————————————————— clues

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
  const rules = s.rules.filter(r => shown(`规则:${r}`)).map(id => (m.rules ?? []).find(r => r.id === id)).filter(Boolean).map(r => `<div class="hy-rule">${esc(r!.text)}${ui.fresh.has(`规则:${r!.id}`) ? ' <span class="hy-new">新</span>' : ''}<small>${when(`规则:${r!.id}`)}</small></div>`);
  const clues = s.clues.filter(shown).map(key => {
    const c = key.startsWith('·') ? undefined : (m.clues ?? []).find(x => x.id === key);
    const name = c ? c.name ?? c.id : '记下';
    const text = c ? c.text.trim() : key.slice(1);
    return `<div class="hy-clue"><div class="hy-h">${esc(name)}${ui.fresh.has(key) ? ' <span class="hy-new">新</span>' : ''}</div><div class="hy-ct">${esc(text)}</div>
      <div class="hy-cm"><span>${when(key)}</span>${knows(key)}</div></div>`;
  });
  return `${places.length > 1 ? `<div class="hy-chips" style="margin-bottom:10px"><button class="hy-chip${filter ? '' : ' on'}" data-clue-at="">全部</button>${places.map(p => `<button class="hy-chip${p === filter ? ' on' : ''}" data-clue-at="${esc(p)}">${esc(p)}</button>`).join('')}</div>` : ''}
    ${sec('规则')}${rules.join('') || empty('还没有看到规则。')}
    ${sec('线索')}${clues.join('') || empty('还没有线索。')}`;
}

// ———————————————————————————— the record

const KINDS: Record<string, string> = { 判定: 'd', 线索: 'c', 规则: 'c', 事件: 'e', 受伤: 'h', 死亡: 'h', 醒来: 'e', 结局: 'c', 获得: '', 购买: '' };

export function logBody(ui: Ui): string {
  const s = ui.state();
  if (!s?.player) return empty('还没有角色。');
  const filters = ['全部', '判定', '线索', '事件'];
  const f = filters.includes(ui.sel.logKind ?? '') ? ui.sel.logKind! : '全部';
  const match = (k: string) => f === '全部' || k === f || (f === '线索' && (k === '规则' || k === '获得'));
  const entries = [...s.log].reverse().filter(l => l.kind && match(l.kind));
  const groups: Array<{ m: string; list: typeof entries }> = [];
  for (const l of entries) {
    const m = l.m ?? '';
    if (groups[groups.length - 1]?.m !== m) groups.push({ m, list: [] });
    groups[groups.length - 1].list.push(l);
  }
  const line = (l: (typeof entries)[number]) => {
    const dice = l.dice ? `<span class="hy-dice">${l.dice.map(d => `<i>${d}</i>`).join('')}</span>＝${l.total}　<span class="${l.result === '成功' ? 'hy-ok' : l.result === '失败' ? 'hy-red' : 'hy-warn'}">${esc(l.result ?? '')}</span>` : '';
    return `<div class="hy-ev ${KINDS[l.kind] ?? ''}"><span class="hy-t">${esc(l.t.replace(/^第\d+天 /, ''))}</span><span class="hy-dot"></span><span><span class="hy-k">${esc(l.kind)}</span>${esc(l.text)}${dice ? ` ${dice}` : ''}</span></div>`;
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
      <div class="hy-buy"><input type="number" min="1" max="99" value="1" aria-label="数量"><button class="hy-a" data-buy="${esc(i.id)}" ${i.price > money || s.phase !== 'play' ? 'disabled' : ''}>买</button></div></div>`).join('') || empty('没有这样的商品。')}</div>
    ${sec('物业服务')}${cat.services.map(x => row(`${x.id}`, `¥${x.price}`)).join('')}<div class="hy-hint">物业服务要找物业办，在故事里说。</div>`;
}

