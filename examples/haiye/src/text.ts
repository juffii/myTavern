/**
 * What the model reads every turn, as three macros (registered in engine-script.ts, placed by the
 * worldbook's 提示词 entries):
 *
 * - {{骇夜角色}}: the system's rules and the people the player brings along. Fixed once the character
 *   is made, so it sits in the cached front of the prompt.
 * - {{骇夜导演}}: the module the player is in, only as much as the GM knows at its start: what kind of
 *   place it is, who the player is there, the map's names, how to run it, and what it was handed as the
 *   module started (where the player wakes, the people in play). Fixed for the length of the module,
 *   placed last before the chat history. The rest of the GM's data reaches the model in the tool results,
 *   each piece when it comes into play (engine.ts, reveal).
 * - {{骇夜状态}}: this moment: time, place, who is here and nearby, what the companions know, the player's
 *   condition. At depth 0, worked out once for each message of the player: the steps of a reply share it
 *   (myTavern keeps in-chat entries for the turn), so what changes during a reply is told in tool results.
 */
import { HUB, multiDay, parseTime, place, type GameData, type Profile } from './data';
import { Engine, WOUNDS, YOU } from './engine';
import { endingCard, eventCard, join, line, trackCard } from './gm';
import type { GameState, PlayerProfile } from './state';

// ———————————————————————————— {{骇夜角色}}

function rulesText(data: GameData): string {
  const r = data.roles, c = r.condition;
  return join([
    '<骇夜规则>',
    `属性（${r.scale}）：`,
    ...r.attributes.map(a => `- ${a.id}：${a.desc}`),
    `判定：${r.check.formula}。难度：${Object.entries(r.check.difficulty).map(([k, v]) => `${k}${v || '±0'}`).join('，')}。`,
    ...r.check.results.map((x, i, all) => {
      const from = i ? (all[i - 1].over ?? 0) + 1 : 0;
      const range = x.over === undefined ? `超出目标值 ${from} 以上` : x.over <= 0 ? '点数不超过目标值' : `超出目标值 ${from}–${x.over}`;
      return `- ${range}：${x.name}。${x.effect}`;
    }),
    `掷出 01–${String(r.check.always.success).padStart(2, '0')} 一定成功，${r.check.always.failure}–100 一定失败。`,
    `什么时候判定：${r.check.when}`,
    `伤势：${c.wounds.map(w => `${w.id}${w.effect ? `（${w.effect}）` : ''}`).join(' → ')} → 死亡。${c.heal}`,
    `${c.pollution.desc}${c.pollution.steps.map(s => `${s.at}%：${s.effect.replace(/。$/, '')}`).join('；')}。`,
    `${c.hunger.desc}${c.hunger.steps.map(s => `${s.at}：${s.effect.replace(/。$/, '')}`).join('；')}。`,
    '</骇夜规则>',
  ]);
}

function profileText(p: Profile | PlayerProfile, name: string): string {
  const a = Object.entries(p.attributes).map(([k, v]) => `${k}${v}`).join(' ');
  return join([
    `${name}${'name' in p && p.name && p.name !== name ? `（${p.name}）` : ''}：${[p.gender, p.age].filter(Boolean).join('，')}`,
    line('外貌', p.look),
    line('职业', p.job),
    line('进来之前', p.before),
    `属性：${a}`,
    line('专长', p.specialties?.join('、')),
    'other' in p && line('另外', p.other),
    'start_condition' in p && line('开局状况', p.start_condition),
    line('性格', p.temper),
    line('说话', p.voice),
    line('过去', p.past),
  ]);
}

export function rolesMacro(data: GameData, s: GameState | undefined): string {
  if (!s?.player) return rulesText(data);
  const alive = data.roles.companions.filter(c => s.carry[c.id] && !s.history.dead.includes(c.id));
  return join([
    rulesText(data),
    '<玩家角色>',
    `玩家扮演${s.player.name}。叙述里称“你”，工具里写“你”。`,
    profileText(s.player, s.player.name),
    '</玩家角色>',
    alive.length > 0 && `<同伴>\n和玩家一起进入游戏的人，由你扮演。\n${alive.map(c => profileText(c, c.id)).join('\n\n')}\n</同伴>`,
  ]);
}

// ———————————————————————————— {{骇夜导演}}

export function directorMacro(data: GameData, s: GameState | undefined): string {
  if (!s || s.phase === 'creation' || !s.module) return '';
  const e = new Engine(data, s), m = e.mod, hub = m.id === HUB;
  const mapLines = m.map.areas.map(a => `${a.name ?? a.id}：${a.places.map(p => {
    const marks = [
      p.floor !== undefined && !String(p.id).includes(String(p.floor)) ? `${p.floor}楼` : '',
      p.gate ? `门禁：总收入达到${p.gate.total_income}元${p.gate.guessed ? '（估计）' : ''}` : '',
      p.home ? `${e.label(p.home)}的家` : '',
    ].filter(Boolean);
    return `${p.name ?? p.id}${marks.length ? `（${marks.join('；')}）` : ''}`;
  }).join('、')}`);
  const nextImprovised = hub && m.games && !m.games.next.some(id => !s.history.done.includes(id));
  // what has no reveal condition is known from the start
  // only the endings the GM carries out itself (a module with no data); the others the engine carries out
  const endings = (m.endings ?? []).filter(x => !x.on);
  const tracks = (m.tracks ?? []).filter(x => !x.reveal);
  const events = (m.events ?? []).filter(x => !x.at && !x.after && !x.arrive && !x.reveal);
  // who the player is: one text, or the one for their seat after what holds for every seat
  const identity = typeof m.identity === 'object' ? [m.identity['通用'], m.identity[e.seatKind(m)?.id ?? '']].filter(Boolean).join('\n') : m.identity;
  const from = s.seat && m.seats?.wake ? m.seats.wake.at : m.clock.start;
  return e.fill(join([
    `<${hub ? '大楼' : '副本'}·${m.title}>`,
    '这里是开局时你就该知道的；其余的资料随故事展开，附在工具结果里交给你。',
    `类型：${m.kind}`,
    line('概要', m.summary),
    line('玩家身份', identity),
    // where the player wakes, when the data says it and they are themselves (a seat has its own waking)
    !s.seat && line('玩家开局', m.cast.find(c => c.id === YOU)?.note),
    `时间：从${from}开始。${m.clock.limit ?? ''}${m.clock.note ?? ''}${m.clock.format ?? ''}`,
    hub && m.games && `电梯：按电梯就进下一个副本。${nextImprovised ? m.games.after : ''}`,
    m.map.areas.length > 0 && '## 地图',
    ...mapLines,
    m.map.stairs && `楼梯：${m.map.stairs}`,
    m.map.areas.length > 0 && '（地方的样子、出口和能查看的东西，在移动和查看的结果里给出。）',
    ...events.map(eventCard),
    ...tracks.map(trackCard),
    ...endings.map(endingCard),
    // what was handed over as the module started: the place the player wakes in and the people already in play
    s.opening?.module === m.id && s.opening.text && (hub ? '## 到达时' : '## 开局'),
    s.opening?.module === m.id && s.opening.text && `${hub ? '玩家到达' : '玩家醒来'}时这里的样子和已经登场的人（后来变了的，看工具结果和 <此刻>）：\n${s.opening.text}`,
    '## 主持要点',
    m.brief.trim(),
    `</${hub ? '大楼' : '副本'}·${m.title}>`,
  ]));
}

// ———————————————————————————— {{骇夜状态}}

/**
 * `world`: whether the world is on (the game's settings). It runs the people away from the player in a module
 * with data; elsewhere, or with it off, the GM does, and sees who is next door and around as it needs to.
 */
export function stateMacro(data: GameData, s: GameState | undefined, world = true): string {
  if (!s || s.phase === 'creation') return '<此刻>玩家还在界面上建角色，游戏没有开始。</此刻>';
  const e = new Engine(data, s), m = e.mod, hub = m.id === HUB;
  const worldRuns = world && !!data.world?.system && !!data.modules[s.module];
  if (s.phase === 'dead') {
    return `<此刻>${e.label(YOU)}已经死了（${m.title}，${e.now()}）。故事到此为止：玩家再说什么，也只写他已经死了，不再推进，不再调用工具，不写给玩家的说明（界面会告诉玩家能做什么）。</此刻>`;
  }
  const here = e.where(), p = here ? e.findPlace(here) : undefined;
  const head = `${m.title}｜${e.now()}${e.isNight() ? '，夜' : ''}`;
  const edges = p ? e.edges(p) : [];
  const ways = edges.map(x => `${x.to.id}${x.door ? `（${x.door}${String(s.flags[x.door] ?? '关')}）` : ''}${x.gate ? '（门禁）' : ''}`);
  const mates = new Set(e.teammates());
  const known = (id: string) => s.known.includes(`人:${id}`) || mates.has(id);
  const symptoms = (id: string) => (m.tracks ?? []).map(t => e.symptom(id, t)).filter(Boolean).join('；');
  const knows = (id: string) => {
    const list = (s.people[id]?.knows ?? []).map(k => k.startsWith('规则:') ? `规则${k.slice(3)}` : k.startsWith('·') ? k.slice(1) : (m.clues ?? []).find(c => c.id === k)?.name ?? k);
    return `知道：${list.join('、') || '无'}`;
  };
  const who = (id: string, st: GameState['people'][string]) => {
    const look = st.alive ? symptoms(id) : '';
    const called = e.shown(id) !== id ? `（玩家还不知道名字，称呼「${e.shown(id)}」）` : '';
    const held = s.carry[id] ? [] : (st.items ?? []).map(h => `${h.id}${h.qty > 1 ? `×${h.qty}` : ''}${h.note ? `（${h.note}）` : ''}`);
    return `${e.label(id)}${called}${st.alive ? '' : '（尸体）'}${st.alive && st.wound ? `（${WOUNDS[Math.min(st.wound, 3)]}）` : ''}${st.alive && st.doing ? `：${st.doing}` : ''}${st.note ? `［${st.note}］` : ''}${look ? `｜样子：${look}` : ''}${held.length ? `｜身上：${held.join('、')}` : ''}`;
  };
  const people = Object.entries(s.people).filter(([id]) => id !== YOU);
  const present = people.filter(([, st]) => here && st.place === here);
  // the places the player looks into from where they stand (no door between, or an open one): who is there,
  // and their own doors
  const sight = e.inView().filter(at => at !== here).map(at => {
    const doors = (place(m, at)?.exits ?? []).filter(x => x.door && String(x.to) !== here).map(x => `${x.door}：${String(s.flags[x.door!] ?? '关')}`);
    const there = people.filter(([, st]) => st.place === at);
    return { at, ids: there.map(([id]) => id), text: `${at}${doors.length ? `（${doors.join('，')}）` : ''}：${there.map(([id, st]) => who(id, st)).join('；') || '没有人'}` };
  });
  const inSight = new Set([...present.map(([id]) => id), ...sight.flatMap(x => x.ids)]);
  // with no world the GM runs everyone: it sees who is next door (the player may not know) and around
  const nextDoor = worldRuns ? [] : edges.filter(x => !sight.some(v => v.at === x.to.id))
    .flatMap(x => people.filter(([id, st]) => st.place === x.to.id && !inSight.has(id)).map(([id, st]) => ({ id, text: `【${x.to.id}】${who(id, st)}${mates.has(id) && st.alive ? `｜${knows(id)}` : ''}` })));
  const nearIds = new Set([...inSight, ...nextDoor.map(x => x.id)]);
  const area = here ? m.map.areas.find(a => a.places.some(x => x.id === here)) : undefined;
  const around = worldRuns ? [] : people
    .filter(([id, st]) => !nearIds.has(id) && !mates.has(id) && known(id) && !!st.place && !!area?.places.some(x => x.id === st.place))
    .map(([id, st]) => `【${st.place}】${who(id, st)}`);
  // the companions away: as the player last saw them when the world runs them, where they are when the GM does
  const team = [...mates].filter(id => known(id) && !nearIds.has(id) && s.people[id]).map(id => {
    const st = s.people[id], last = st.last;
    if (!worldRuns) return `【${st.place ?? '不在场'}】${who(id, st)}｜${knows(id)}`;
    return `${e.label(id)}：${last ? `最后见到在${last.place}（${last.t}）` : st.met ? '这一回还没见到' : '还没见过'}｜${knows(id)}`;
  });
  // what someone went through away from the player, for the GM to play them by
  const lived = (_id: string, st: GameState['people'][string]) => (st.lived?.length ? `｜不在一起时：${e.livedText(st.lived.slice(-6))}` : '');
  const presentText = present.map(([id, st]) => `${who(id, st)}${mates.has(id) && st.alive ? `｜${knows(id)}` : ''}${lived(id, st)}`);
  const soon = [...new Set(e.upcoming(hub || multiDay(m) ? 360 : 60).map(x => e.now(x.t)))].slice(0, 4);
  const steps = e.upcomingSteps(hub || multiDay(m) ? 360 : 60).slice(0, 6);
  // the module's first moment, in its first loop: the opening reply has nothing to record
  const opening = !hub && (s.loop?.n ?? 1) === 1 && s.time === parseTime(s.seat && m.seats?.wake ? m.seats.wake.at : m.clock.start);
  const resident = (id: string) => {
    const c = s.carry[id], st = s.people[id];
    if (!c || !st) return '';
    const hunger = e.hunger(id), step = data.roles.condition.hunger.steps.filter(x => x.at <= hunger).pop();
    const items = c.items.map(h => `${h.id}${h.qty > 1 ? `×${h.qty}` : ''}${h.note ? `（${h.note}）` : ''}`);
    return join([
      `${id === YOU ? `玩家（${e.label(YOU)}）` : id}：${st.alive ? WOUNDS[Math.min(st.wound, 3)] : '已死'}｜饥饿${hunger}${step ? `（${step.effect}）` : ''}｜精神污染${c.pollution}%｜余额${c.money}元${hub ? `｜总收入${c.income}元` : ''}${st.alive && symptoms(id) ? `｜样子：${symptoms(id)}` : ''}`,
      `  身上：${items.join('、') || '什么都没有'}${c.stash?.length ? `｜放在房间里的武器：${c.stash.map(h => h.id).join('、')}` : ''}`,
      c.memories.length > 0 && `  回忆：${c.memories.join('、')}`,
      c.number && hub && `  编号${c.number}${c.brand ? `（${c.brand}）` : ''}，住${c.room}`,
    ]);
  };
  const knownRules = s.rules.map(id => (m.rules ?? []).find(r => r.id === id)).filter(Boolean).map(r => `${r!.id}「${r!.text}」`);
  const clues = s.clues.map(id => (id.startsWith('·') ? id.slice(1) : (m.clues ?? []).find(c => c.id === id)?.name ?? id));
  // the flags the GM has been told of, or has set: not the doors (they are in 能去), not the ones still to come
  const doors = new Set(m.map.areas.flatMap(a => a.places.flatMap(x => (x.exits ?? []).map(y => y.door).filter(Boolean) as string[])));
  const told = new Set(Object.keys(s.flagTimes));
  for (const id of Object.keys(s.people)) {
    const c = m.cast.find(x => x.id === id);
    if (!c || !s.known.includes(`人:${id}`)) continue;
    for (const f of Object.keys(c.sets ?? {})) told.add(f);
    (c.later ?? []).forEach((part, i) => { if (s.known.includes(`后:${id}:${i}`)) for (const f of Object.keys(part.sets ?? {})) told.add(f); });
  }
  const changed = (k: string, v: unknown) => JSON.stringify(v) !== JSON.stringify((m.flags ?? {})[k]);
  const flags = Object.entries(s.flags).filter(([k, v]) => !doors.has(k) && (told.has(k) || changed(k, v))).map(([k, v]) => `${k}=${Array.isArray(v) ? (v.length ? v.join('；') : '无') : String(v)}`);
  return e.fill(join([
    '<此刻>',
    head,
    e.waiting && `${e.label(YOU)}已经死了，还活着的玩家：${e.players().filter(p => s.people[p].alive).map(p => e.label(p)).join('、')}。${e.text(m.loop!.wait)}`,
    p ? `${e.label(YOU)}在：${p.name ?? p.id}${p.floor !== undefined ? `（${p.floor}楼）` : ''}。能去：${ways.join('、') || '无路可走'}` : `${e.label(YOU)}在：${here ?? '（不明）'}`,
    !!p?.things?.length && `能查看：${p.things.filter(t => e.conditions(t.if)).map(t => t.id).join('、')}`,
    !!p && e.itemsIn(p.id).some(id => !e.carrying(id)) && `看得到的东西：${e.itemsIn(p.id).filter(id => !e.carrying(id)).map(id => `${id}${e.itemSpot(id)}`).join('、')}`,
    `在场：${presentText.join('；') || '没有别人'}`,
    sight.length > 0 && `看得到（没有门或门开着，连着${here}）：${sight.map(x => x.text).join('｜')}`,
    e.heard().length > 0 && `玩家听得到（地图上也标着）：${e.heard().map(h => `${h.place}传来${h.text}`).join('；')}`,
    nextDoor.length > 0 && `隔壁（玩家不一定知道）：${nextDoor.map(x => x.text).join('；')}`,
    around.length > 0 && `这一带（玩家不知道，你掌握）：${around.join('；')}`,
    team.length > 0 && `不在眼前的同伴（他们只知道自己看到、听到、被告知的）：${team.join('；')}`,
    worldRuns
      ? '不在玩家眼前的人由世界推进：时间推进时，工具报出玩家感知得到的部分（有人进出、看得到的地方有人在做什么、听得到的声音），照着写，不替他们编行动。'
      : '不在玩家眼前的人由你推进：有作息的到点由工具挪动；玩家弄出的动静、他们知道的事让他们照资料里的反应行动时，用变动的 people 记下去了哪里、在做什么。玩家感知不到的不写进故事。',
    flags.length > 0 && `标记：${flags.join('，')}`,
    soon.length > 0 && `定时事件将在 ${soon.join('、')} 发生：用变动推进时间，工具报出之后才算发生。`,
    steps.length > 0 && `接下来玩家看得到的作息（到点由工具挪人）：${steps.map(x => `${x.at} ${e.label(x.id)}：${x.from && x.from !== x.to ? `${x.from}→` : ''}${x.to}，${x.doing}`).join('；')}`,
    hub && s.history.streak > 0 && `连续参加游戏副本：${s.history.streak}次（上次进电梯在${e.now(s.history.lastGame)}，72小时内再进会累计）`,
    ...e.residents().map(resident),
    knownRules.length > 0 && `玩家知道的规则：${knownRules.join(' ')}`,
    clues.length > 0 && `玩家掌握的线索：${clues.join('、')}`,
    e.pending() && '有新的主持资料还没交给你：先调用一次变动，它会随结果给出。',
    opening && '开场：玩家醒来以后还没有行动过时，直接写他醒来的那一刻，不调用变动（这里的资料在开局里）。玩家行动了，就照下一行做。',
    '这一步：玩家的行动花了多少时间、改变了什么？先用变动记下（时间只能由它推进），再照返回的结果写。',
    '</此刻>',
  ]));
}
