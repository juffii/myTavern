/**
 * The rules. Every change to the game goes through an Engine: the tools (tools.ts) build one for each
 * call, the UI (ui/) for each click. It works on the state in memory and collects what happened as
 * lines of text, which the tools hand back to the model; nothing here touches the page.
 *
 * An engine built for a tool call (gm = true) also hands the model the GM's data that has come into
 * play since the last call (reveal): a person when they appear, a truth or an ending when its condition
 * holds. What was handed over is kept in the state (known), so each piece comes once.
 */
import {
  asList, FIRST, formatTime, HUB, itemDef, multiDay, parseTime, person, place, places, roman, thing, words,
  type GameData, type GameEvent, type Module, type Person, type Place, type Profile, type Reveal, type Rule, type Track, type When,
} from './data';
import { endingCard, eventCard, laterCard, memoryCard, personCard, trackCard, truthCard } from './gm';
import { emptyState, type Carry, type GameState, type Holding, type LogEntry, type PersonState, type PlayerProfile, type Scene } from './state';

export const YOU = '你';
export const WOUNDS = ['无伤', '轻伤', '重伤', '濒死'];
/** door states that stop anyone from going through */
const BLOCKING = new Set(['锁', '反锁', '堵死']);
const HUNGER_STEP = 12 * 60;
const IMPROVISED = '即兴';

export interface PeopleChange {
  id: string; place?: string; doing?: string; alive?: boolean; wound?: number; heal?: number;
  track?: Record<string, number>; pollution?: number; money?: number; note?: string; met?: boolean;
  /** clues (names or ids) and rules (ids) this person learns: the player told them */
  learn?: string[];
  /** the player has learned their name */
  named?: boolean;
  /** one thing the player saw or heard of them, for the player's 角色 panel */
  saw?: string;
}
export interface Change {
  move?: string; with?: string[];
  minutes?: number;
  look?: string;
  take?: Array<{ item: string; qty?: number; note?: string }>;
  drop?: Array<{ item: string; qty?: number }>;
  people?: PeopleChange[];
  flags?: Record<string, unknown>;
  clues?: string[];
  rules?: string[];
  buy?: Array<{ item: string; qty?: number }>;
  eat?: string[];
  /** what people ate, drank, put on or heard in the module: the meters take what they count */
  expose?: Array<{ who?: string; what: string; qty?: number }>;
  enter?: string;
  end?: string; memory_to?: string;
}
export interface Cost {
  wound?: number; pollution?: number; track?: Record<string, number>; lose?: string;
  flags?: Record<string, unknown>; die?: boolean; to?: string; text?: string;
}
export interface CheckArgs {
  action: string; attribute: string; who?: string; value?: number;
  difficulty?: string; bonus?: number; specialty?: boolean; cost?: Cost; partial?: Cost;
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const truthy = (v: unknown) => !(v === undefined || v === null || v === false || v === 0 || v === '' || v === 'false' || (Array.isArray(v) && !v.length));
const norm = (s: unknown) => String(s ?? '').replace(/[\s·・「」“”"'（）()【】]/g, '').toLowerCase();
const fuzzy = <T>(list: T[], name: string, key: (t: T) => string[]): T | undefined => {
  const n = norm(name);
  if (!n) return undefined;
  return list.find(t => key(t).some(k => norm(k) === n)) ?? list.find(t => key(t).some(k => norm(k).includes(n) || n.includes(norm(k))));
};

export class Engine {
  readonly out: string[] = [];
  private failed = false;

  /** gm: the engine of a tool call, which hands the model the GM's data as it comes into play */
  constructor(readonly data: GameData, readonly s: GameState, readonly gm = false) {
    s.known ??= [];
    s.log ??= [];
    s.found ??= {};
    s.looked ??= [];
  }

  /** The text for the model, and whether anything was refused. */
  result(): string { return this.out.join('\n'); }
  get refused(): boolean { return this.failed; }

  get mod(): Module { return this.data.modules[this.s.module] ?? improvised(this.data); }
  get inHub(): boolean { return this.s.module === HUB; }
  get days(): boolean { return this.inHub || multiDay(this.mod); }
  now(t = this.s.time): string { return formatTime(t, this.days); }
  private say(line: string) { if (line) this.out.push(line); }
  private refuse(line: string) { this.failed = true; this.out.push(`【未执行】${line}`); }
  /** A line of the player's record (the 记录 panel), newest first. */
  private log(kind: string, text: string, extra: Partial<LogEntry> = {}) {
    this.s.log.unshift({ t: this.now(), kind, text, m: this.mod.title, ...extra });
    this.s.log.length = Math.min(this.s.log.length, 150);
  }
  /** "place" or "place·thing" where the player stands, for what was found there */
  private at(thingId?: string): string { return [this.where(), thingId].filter(Boolean).join('·'); }

  // ———————————————————————————— people

  /** A person's data: the module's cast, else a companion's or the player's profile. */
  def(id: string): Person | undefined {
    return person(this.mod, id) ?? (id === YOU ? { id: YOU, role: 'player' } : undefined)
      ?? (this.data.roles.companions.some(c => c.id === id) ? { id, role: 'companion' } : undefined);
  }
  resolve(id: string): string {
    if (id === '玩家' || id === this.s.player?.name) return YOU;
    const known = Object.keys(this.s.people);
    return known.find(k => k === id) ?? this.mod.cast.find(c => c.id === id || c.name === id)?.id ?? fuzzy(known, id, k => [k]) ?? id;
  }
  state(id: string): PersonState {
    return (this.s.people[id] ??= { alive: true, wound: 0 });
  }
  /** The profile with attributes: the player's, or a companion's. */
  profile(id: string): Profile | PlayerProfile | undefined {
    if (id === YOU) return this.s.player;
    return this.data.roles.companions.find(c => c.id === id);
  }
  /** Players of this module: everyone the loop and the endings count. */
  players(): string[] {
    return this.mod.cast.filter(c => c.role === 'player').map(c => c.id).filter(id => this.s.people[id]);
  }
  /** The residents who carry things from module to module and are here now. */
  residents(): string[] { return Object.keys(this.s.carry).filter(id => this.s.people[id]); }
  /** The people on the player's side of the module, played by the GM: the other players and the companions. */
  teammates(): string[] {
    return Object.keys(this.s.people).filter(id => {
      if (id === YOU) return false;
      const role = this.def(id)?.role;
      return role === 'player' || role === 'companion' || !!this.s.carry[id];
    });
  }
  /** What the player calls someone: the data's `called` until they learn the name, then the name. */
  shown(id: string): string {
    if (id === YOU) return this.label(YOU);
    const c = this.def(id);
    return c?.called && !this.s.people[id]?.named ? c.called : id;
  }

  /** Who stands where the player stands: met, and last seen here and now. */
  sight() {
    const here = this.where();
    if (!here) return;
    for (const [id, st] of Object.entries(this.s.people)) {
      if (id === YOU || st.place !== here) continue;
      st.last = { place: here, t: this.now() };
      if (!st.met) {
        st.met = true;
        this.log('见到', `${this.shown(id)}${st.alive ? '' : '（尸体）'}`);
      }
    }
  }

  /** Teaches what was just found to the teammates standing where the player stands. */
  private teach(key: string, ids = this.teammates().filter(id => this.s.people[id].alive && this.where(id) === this.where())) {
    for (const id of ids) {
      const st = this.state(id);
      if (!(st.knows ??= []).includes(key)) st.knows.push(key);
    }
  }

  // ———————————————————————————— what the GM is handed

  /** A description with the state filled in: {命} is the loop's lives left, in words. */
  text(desc: string | undefined): string {
    return String(desc ?? '').replace(/\{命\}/g, words(this.s.loop?.lives ?? 0));
  }

  /** Whether a reveal condition holds: every part of one object, any object of a list. */
  ok(r: Reveal | undefined): boolean {
    if (!r) return false;
    if (Array.isArray(r)) return r.some(w => this.ok(w));
    const w = r as When, s = this.s;
    return asList(w.flags).every(f => this.flag(f))
      && asList(w.clues).every(c => s.clues.includes(c))
      && asList(w.rules).every(x => s.rules.includes(x))
      && asList(w.met).every(p => s.known.includes(`人:${p}`))
      && asList(w.events).every(e => s.fired[e] !== undefined)
      && asList(w.seen).every(p => s.seen.includes(p))
      && (!w.at || s.time >= parseTime(w.at))
      && Object.entries(w.tracks ?? {}).every(([t, v]) => Object.values(s.people).some(st => (st.tracks?.[t] ?? 0) >= v));
  }

  /** "name" is set, or "name=value" holds. */
  flag(f: string): boolean {
    const i = f.indexOf('=');
    return i < 0 ? truthy(this.s.flags[f]) : String(this.s.flags[f.slice(0, i)] ?? '') === f.slice(i + 1);
  }

  /** Whether a person has come into play: where the player is, brought by an event, or by their own condition. */
  private appears(c: Person): boolean {
    const st = this.s.people[c.id];
    if (st?.place && st.place === this.where()) return true;
    if ((this.mod.events ?? []).some(e => this.s.fired[e.id] !== undefined && (e.brings?.includes(c.id) || e.moves?.[c.id]))) return true;
    return this.ok(c.reveal);
  }

  /** Hands the model what has come into play and was not handed over yet. Only an engine of a tool call does. */
  reveal() {
    if (!this.gm || this.s.phase === 'creation') return;
    const m = this.mod, known = this.s.known;
    const give = (key: string, text: string) => { known.push(key); if (text) this.say(text); };
    // where the player stands, if the model has not read it yet (the first call of a module)
    const here = this.where();
    if (here && m.id !== IMPROVISED && place(m, here) && !known.includes(`地:${here}`)) this.say(this.describe(here));
    for (const id of Object.keys(this.s.people)) {
      const c = person(m, id);
      if (!c || id === YOU) continue;
      if (!known.includes(`人:${id}`) && this.appears(c)) give(`人:${id}`, personCard(m, c));
    }
    for (const id of Object.keys(this.s.people)) {
      const c = person(m, id);
      if (!c?.later || !known.includes(`人:${id}`)) continue;
      c.later.forEach((part, i) => { if (!known.includes(`后:${id}:${i}`) && this.ok(part.reveal)) give(`后:${id}:${i}`, laterCard(c, part)); });
    }
    for (const t of m.tracks ?? []) if (t.reveal && !known.includes(`量:${t.id}`) && this.ok(t.reveal)) give(`量:${t.id}`, trackCard(t));
    for (const e of m.events ?? []) if (e.reveal && !known.includes(`事:${e.id}`) && this.ok(e.reveal)) give(`事:${e.id}`, eventCard(e));
    for (const t of m.truths ?? []) if (!known.includes(`真:${t.id}`) && this.ok(t.reveal)) give(`真:${t.id}`, truthCard(t));
    for (const e of m.endings ?? []) if (e.reveal && !known.includes(`局:${e.id}`) && this.ok(e.reveal)) give(`局:${e.id}`, endingCard(e));
  }

  /** Whether the next tool call would hand the model something: told in {{骇夜状态}}. */
  pending(): boolean {
    const e = new Engine(this.data, JSON.parse(JSON.stringify(this.s)) as GameState, true);
    e.reveal();
    return e.out.length > 0;
  }

  /** Whether the GM has a piece: handed over, or known from the start (no reveal condition). */
  has(kind: '人' | '真' | '局' | '量' | '事', id: string): boolean {
    if (this.s.known.includes(`${kind}:${id}`)) return true;
    const m = this.mod;
    if (kind === '局') return !!(m.endings ?? []).find(e => e.id === id && !e.reveal);
    if (kind === '量') return !!(m.tracks ?? []).find(t => t.id === id && !t.reveal);
    if (kind === '事') return !!(m.events ?? []).find(e => e.id === id && !e.reveal && !e.at && !e.after);
    return false;
  }

  // ———————————————————————————— creation and modules

  createCharacter(p: PlayerProfile) {
    if (this.s.phase !== 'creation') return this.refuse('角色已经建好了。');
    this.s.player = p;
    const fresh = (): Carry => ({ money: 0, income: 0, items: [], fedAt: 0, pollution: 0, memories: [] });
    this.s.carry = { [YOU]: fresh() };
    for (const c of this.data.roles.companions) this.s.carry[c.id] = fresh();
    this.s.phase = 'play';
    this.enterModule(FIRST);
  }

  /** Puts the player into a module, as at its start; the building comes back as it was left. */
  enterModule(id: string) {
    const s = this.s, m = this.data.modules[id] ?? improvised(this.data);
    s.module = m.id;
    s.loop = m.loop ? { n: 1, lives: m.loop.lives } : undefined;
    s.extraPlaces = m.id === IMPROVISED ? [] : undefined;
    if (m.id === HUB && s.hub) {
      Object.assign(s, s.hub);
      s.hub = undefined;
      s.time = s.hubTime;
      for (const r of Object.keys(s.carry)) if (s.people[r]) Object.assign(s.people[r], { alive: !s.history.dead.includes(r), wound: 0 });
      this.placeResidentsHome();
    } else {
      s.time = m.id === HUB && s.hubTime ? s.hubTime : parseTime(m.clock.start);
      this.resetScene(m);
      s.clues = [];
      s.rules = [];
      s.known = [];
      s.found = {};
      s.looked = [];
    }
    this.log('进入', m.title);
    this.updateRoutines();
    this.fireEvents(s.time - 1, s.time);
    s.checkpoint = undefined;
    s.checkpoint = JSON.stringify(s);
    if (m.entry && m.id !== HUB) this.say(`【入场】${m.entry}`);
    this.say(this.describe(this.where()));
  }

  /**
   * Everyone back at their start, the module's flags as written. The people know what their clues'
   * known_by says; on a loop's restart they also keep what they had learned and whom they had met.
   */
  private resetScene(m: Module, keep?: Record<string, PersonState>) {
    const s = this.s;
    s.people = {};
    for (const c of m.cast) {
      if (c.arrives_after && !s.history.done.includes(c.arrives_after)) continue;
      let id = c.id, startAt = c.start;
      if (s.history.dead.includes(c.id)) {
        if (!m.substitutes?.[c.id]) continue;
        id = m.substitutes[c.id].id;
      }
      if ((c.role === 'companion' || s.carry[id]) && s.history.dead.includes(id)) continue;
      s.people[id] = { alive: c.state !== '死亡', wound: 0, place: startAt, placedAt: -1 };
    }
    s.people[YOU] ??= { alive: true, wound: 0, place: m.cast.find(c => c.id === YOU)?.start };
    s.people[YOU].met = true;
    for (const c of m.clues ?? []) for (const id of c.known_by ?? []) if (s.people[id]) (s.people[id].knows ??= []).push(c.id);
    for (const [id, was] of Object.entries(keep ?? {})) {
      const st = s.people[id];
      if (!st || id === YOU) continue;
      if (was.met) st.met = true;
      if (was.knows?.length) st.knows = [...new Set([...(st.knows ?? []), ...was.knows])];
    }
    s.flags = clone(m.flags ?? {});
    s.flagTimes = {};
    s.fired = {};
    s.seen = [this.where()].filter(Boolean) as string[];
  }

  /** On the first arrival in the building, everyone stands at the elevator; later each is at home. */
  private placeResidentsHome() {
    for (const r of Object.keys(this.s.carry)) {
      if (r === YOU || !this.s.people[r]?.alive) continue;
      const home = places(this.mod).find(p => p.home === r);
      if (home) this.state(r).place = home.id;
    }
  }

  // ———————————————————————————— time

  /** Lets time pass: events fall due, routines move people, hunger grows. */
  advance(minutes: number) {
    if (!(minutes > 0)) return;
    const s = this.s, from = s.time;
    const before = Object.fromEntries(this.residents().map(r => [r, this.hunger(r)]));
    s.time += minutes;
    s.clock += minutes;
    this.fireEvents(from, s.time);
    this.updateRoutines();
    for (const t of this.mod.tracks ?? []) {
      if (!t.grow) continue;
      const times = Math.floor(s.time / t.grow.every) - Math.floor(from / t.grow.every);
      if (times <= 0) continue;
      for (const [id, st] of Object.entries(s.people)) if (st.alive && (st.tracks?.[t.id] ?? 0) >= t.grow.from) this.addTrack(id, t.id, times);
    }
    for (const r of this.residents()) {
      if (!this.s.people[r].alive) continue;
      const step = this.data.roles.condition.hunger.steps.filter(x => x.at > before[r] && x.at <= this.hunger(r)).pop();
      if (step) this.say(`【饥饿】${this.label(r)}：${step.effect}`);
      if (this.hunger(r) >= 12) this.kill(r, '饿死了');
    }
  }

  /** Hunger level: one step per twelve hours since the last full meal. */
  hunger(id: string): number {
    const c = this.s.carry[id];
    return c ? Math.floor((this.s.clock - c.fedAt) / HUNGER_STEP) : 0;
  }

  /** Fires the events due in (from, to], in time order, including those that follow other events. */
  private fireEvents(from: number, to: number) {
    const s = this.s, events = this.mod.events ?? [];
    for (let round = 0; round < 20; round++) {
      const due: Array<{ e: GameEvent; key: string; t: number }> = [];
      for (const e of events) {
        if (!this.conditions(e.if, e.unless)) continue;
        for (const [key, t] of this.dueTimes(e, from, to)) if (s.fired[key] === undefined) due.push({ e, key, t });
      }
      if (!due.length) return;
      due.sort((a, b) => a.t - b.t);
      for (const { e, key, t } of due) {
        s.fired[key] = t;
        if (key !== e.id) s.fired[e.id] = t;
        for (const [who, where] of Object.entries(e.moves ?? {})) {
          const st = s.people[who];
          if (st?.alive) Object.assign(st, { place: where, placedAt: t, doing: undefined });
        }
        const text = [this.text(e.text), e.gm ? `（主持：${e.gm.trim()}）` : ''].filter(Boolean).join(' ');
        this.say(`【${this.now(t)}】${text}`);
        if (e.text) this.s.log.unshift({ t: this.now(t), kind: '事件', text: this.text(e.text).trim(), m: this.mod.title });
      }
    }
  }

  private dueTimes(e: GameEvent, from: number, to: number): Array<[string, number]> {
    if (e.after) {
      const base = e.after.flag ? this.s.flagTimes[e.after.flag] : e.after.event ? this.s.fired[e.after.event] : undefined;
      if (base === undefined || (e.after.flag && !truthy(this.s.flags[e.after.flag]))) return [];
      const t = base + e.after.minutes;
      return t > from && t <= to ? [[e.id, t]] : [];
    }
    if (!e.at) return [];
    const at = parseTime(e.at);
    if (e.repeat !== 'daily') return at > from && at <= to ? [[e.id, at]] : [];
    const tod = at % 1440, out: Array<[string, number]> = [];
    for (let d = Math.floor(from / 1440); d * 1440 + tod <= to; d++) {
      const t = d * 1440 + tod;
      if (t > from && t >= at) out.push([`${e.id}@${d + 1}`, t]);
    }
    return out;
  }

  /** Timed events that will fall due in the next `window` minutes if nothing changes. */
  upcoming(window = 180): Array<{ t: number; e: GameEvent }> {
    const out: Array<{ t: number; e: GameEvent }> = [];
    for (const e of this.mod.events ?? []) {
      if (!this.conditions(e.if, e.unless)) continue;
      for (const [key, t] of this.dueTimes(e, this.s.time, this.s.time + window)) if (this.s.fired[key] === undefined) out.push({ t, e });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  conditions(ifs?: string[], unless?: string[]): boolean {
    return asList(ifs).every(f => this.flag(f)) && !asList(unless).some(f => this.flag(f));
  }

  /** People with a routine go where it says, unless something set their place after the step's time. */
  private updateRoutines() {
    for (const c of this.mod.cast) {
      const st = this.s.people[c.id];
      if (!c.routine || !st?.alive || !this.conditions(undefined, c.routine_unless)) continue;
      const step = c.routine.map(r => ({ ...r, t: parseTime(r.at) })).filter(r => r.t <= this.s.time && r.t > (st.placedAt ?? -1)).pop();
      if (step) Object.assign(st, { place: step.place, doing: step.doing, placedAt: step.t });
    }
  }

  // ———————————————————————————— places

  where(id = YOU): string | undefined { return this.s.people[id]?.place; }
  findPlace(name: string): Place | undefined {
    return place(this.mod, name) ?? fuzzy(places(this.mod), name, p => [p.id, p.name ?? '']);
  }

  /** The ways out of a place: its exits, the stairs, and climbs anyone can make. */
  edges(from: Place): Array<{ to: Place; minutes: number; door?: string; how?: string; gate?: string }> {
    const m = this.mod, list: Array<{ to: Place; minutes: number; door?: string; how?: string; gate?: string }> = [];
    for (const e of from.exits ?? []) {
      const to = place(m, String(e.to));
      if (to) list.push({ to, minutes: e.minutes ?? 0, door: e.door, how: e.by ?? e.note });
    }
    if (from.stairs && from.floor !== undefined) {
      for (const to of places(m)) {
        if (!to.stairs || to === from || to.floor === undefined) continue;
        const lo = Math.min(from.floor, to.floor), hi = Math.max(from.floor, to.floor);
        const gate = places(m).find(g => g.gate && g.floor! > lo && g.floor! <= hi && to.floor! >= g.floor! && this.income() < g.gate.total_income);
        list.push({ to, minutes: Math.ceil((hi - lo) * 0.5), how: '楼梯', gate: gate?.id });
      }
    }
    for (const c of m.map.climbs ?? []) {
      if (c.from === from.id && (c.by === '任何人' || c.by.includes('身手'))) {
        const to = place(m, c.to);
        if (to) list.push({ to, minutes: 1, how: `${c.note ?? '攀爬'}${c.by.includes('身手') ? '（要身手）' : ''}` });
      }
    }
    return list;
  }

  income(): number { return this.s.carry[YOU]?.income ?? 0; }

  /** The shortest open way between two places, by minutes. */
  route(from: Place, to: Place): { path: Place[]; minutes: number } | { blocked: string } | null {
    const dist = new Map<string, number>([[from.id, 0]]), prev = new Map<string, Place>();
    const queue: Place[] = [from];
    let blocked = '';
    while (queue.length) {
      queue.sort((a, b) => dist.get(a.id)! - dist.get(b.id)!);
      const cur = queue.shift()!;
      if (cur.id === to.id) break;
      for (const e of this.edges(cur)) {
        if (e.door && BLOCKING.has(String(this.s.flags[e.door]))) { blocked ||= `${e.door}${this.s.flags[e.door]}着`; continue; }
        if (e.gate) { blocked ||= `${e.gate}：总收入不够`; continue; }
        const d = dist.get(cur.id)! + e.minutes;
        if (d < (dist.get(e.to.id) ?? Infinity)) { dist.set(e.to.id, d); prev.set(e.to.id, cur); queue.push(e.to); }
      }
    }
    if (!dist.has(to.id)) return blocked ? { blocked } : null;
    const path: Place[] = [to];
    while (path[0].id !== from.id) path.unshift(prev.get(path[0].id)!);
    return { path, minutes: dist.get(to.id)! };
  }

  move(target: string, withIds: string[] = []) {
    const m = this.mod, curId = this.where();
    if (!this.s.people[YOU]?.alive) return this.refuse('你已经死了。');
    if (m.id === IMPROVISED) return this.moveFree(target, withIds);
    const cur = curId ? place(m, curId) : undefined, to = this.findPlace(target);
    if (!to) return this.refuse(`这里没有叫「${target}」的地方。${cur ? `从${cur.id}能去：${this.edges(cur).map(e => e.to.id).join('、')}` : ''}`);
    if (!cur) return this.refuse('你现在不在任何地方。');
    if (cur.id === to.id) return this.refuse(`你已经在${to.id}了。`);
    const r = this.route(cur, to);
    if (!r) return this.refuse(`从${cur.id}到不了${to.id}。`);
    if ('blocked' in r) return this.refuse(`去${to.id}的路被挡住了：${r.blocked}。`);
    const party = [YOU, ...withIds.map(w => this.resolve(w)).filter(w => w !== YOU && this.s.people[w]?.alive && this.where(w) === cur.id)];
    let stop = to;
    for (const p of r.path.slice(1)) {
      if (p.enter && this.conditions(undefined, p.enter.unless)) {
        this.say(`【${p.id}】${p.enter.text}`);
        if (p.enter.kill) {
          for (const who of party) Object.assign(this.state(who), { place: p.id, placedAt: this.s.time });
          for (const who of party) this.kill(who, `死在${p.id}`);
          stop = p;
          break;
        }
      }
    }
    if (stop !== to) return this.afterDeaths();
    for (const who of party) Object.assign(this.state(who), { place: to.id, placedAt: this.s.time, doing: undefined });
    if (!this.s.seen.includes(to.id)) this.s.seen.push(to.id);
    const via = r.path.length > 2 ? `（经过${r.path.slice(1, -1).map(p => p.id).join('、')}）` : '';
    this.say(`${party.map(p => this.label(p)).join('、')}到了${to.id}${via}${r.minutes ? `，用了${r.minutes}分钟` : ''}。`);
    this.log('到达', to.id);
    this.advance(r.minutes);
    this.say(this.describe(to.id));
  }

  /** An improvised module has no map: places are made up as the player goes. */
  private moveFree(target: string, withIds: string[]) {
    const s = this.s, cur = this.where();
    const party = [YOU, ...withIds.map(w => this.resolve(w)).filter(w => w !== YOU && this.where(w) === cur)];
    for (const who of party) Object.assign(this.state(who), { place: target, placedAt: s.time });
    if (!s.extraPlaces!.includes(target)) s.extraPlaces!.push(target);
    if (!s.seen.includes(target)) s.seen.push(target);
    this.say(`${party.map(p => this.label(p)).join('、')}到了${target}。`);
  }

  isNight(): boolean { const h = Math.floor((this.s.time % 1440) / 60); return h >= 19 || h < 6; }

  /** What the player perceives on arrival, with the GM's notes. */
  describe(id: string | undefined): string {
    if (!id) return '';
    const p = place(this.mod, id);
    if (!p) return `【${id}】`;
    if (this.gm && !this.s.known.includes(`地:${p.id}`)) this.s.known.push(`地:${p.id}`);
    const lines = [`【${p.name ?? p.id}】${this.text(p.desc)}${p.dark ? '（很黑）' : ''}`];
    if (p.night && this.isNight()) lines.push(`夜里：${this.text(p.night)}`);
    const ways = this.edges(p).map(e => `${e.to.id}${e.door ? `（${e.door}：${String(this.s.flags[e.door] ?? '关')}）` : ''}${e.gate ? '（门禁）' : ''}${e.minutes ? `·${e.minutes}分钟` : ''}`);
    if (ways.length) lines.push(`能去：${ways.join('、')}`);
    const things = (p.things ?? []).filter(t => this.conditions(t.if)).map(t => t.id);
    if (things.length) lines.push(`能查看：${things.join('、')}（上面、里面有什么，用 look 查看了才知道）`);
    if (p.hide) lines.push(`能藏：${p.hide}`);
    const here = Object.entries(this.s.people).filter(([pid, st]) => pid !== YOU && st.place === p.id);
    if (here.length) lines.push(`在这里：${here.map(([pid, st]) => `${this.label(pid)}${this.shown(pid) !== pid ? `（玩家还不知道名字，称呼「${this.shown(pid)}」）` : ''}${st.alive ? (st.doing ? `（${st.doing}）` : '') : '（尸体）'}`).join('、')}`);
    if (p.id === this.where()) this.sight();
    if (p.gm) lines.push(`（主持：${p.gm}）`);
    return lines.join('\n');
  }

  /** Looks at one thing in the current place: its text, the clues found there, the rules carved there. */
  look(name: string) {
    const p = place(this.mod, this.where() ?? '');
    const t = thing(p, name) ?? (p ? fuzzy(p.things ?? [], name, x => [x.id, x.name ?? '']) : undefined);
    if (!p || !t || !this.conditions(t.if)) {
      return this.refuse(`${p?.id ?? '这里'}没有「${name}」可以查看。${p?.things?.length ? `能查看：${p.things.map(x => x.id).join('、')}` : ''}`);
    }
    this.say(`【${t.id}】${this.text(t.desc)}`);
    const key = `${p.id}/${t.id}`;
    if (!this.s.looked!.includes(key)) this.s.looked!.push(key);
    if (t.rules_here) {
      const carved = (this.mod.rules ?? []).filter(r => asList(r.at).includes(t.id) && this.ruleVisible(r));
      for (const r of carved) {
        this.say(`刻字：「${r.text}」${this.ruleNote(r)}`);
        this.foundRule(r, this.at(t.id));
      }
    }
    for (const c of asList(t.clues)) this.addClue(c, this.at(t.id));
    if (t.items?.length) this.say(`可以拿走：${t.items.join('、')}`);
    if (t.hide) this.say(`能藏人：${t.hide}`);
    if (t.gm) this.say(`（主持：${t.gm}）`);
  }

  ruleVisible(r: Rule): boolean {
    if (r.or_if && r.or_if.some(f => truthy(this.s.flags[f]))) return true;
    if (!this.conditions(r.if)) return false;
    const n = this.s.loop?.n ?? 1;
    return (r.from_loop ?? 1) <= n && n <= (r.until_loop ?? Infinity);
  }

  /** A rule the player has read: kept, taught to the teammates here, recorded where it was found. */
  private foundRule(r: Rule, at: string) {
    this.teach(`规则:${r.id}`);
    if (this.s.rules.includes(r.id)) return;
    this.s.rules.push(r.id);
    this.s.found![`规则:${r.id}`] = { at, t: this.now() };
    this.log('规则', `「${r.text}」`);
  }

  /** How to rule on a rule, handed over with its text the first time. */
  private ruleNote(r: Rule): string {
    if (!r.gm || !this.gm || this.s.known.includes(`规:${r.id}`)) return '';
    this.s.known.push(`规:${r.id}`);
    return `（主持：${r.gm.trim()}）`;
  }

  /** The key a clue is kept under: its id, or "·text" for one the GM wrote down. */
  clueKey(id: string): string {
    const c = (this.mod.clues ?? []).find(x => x.id === id || x.name === id);
    return c?.id ?? `·${id}`;
  }

  addClue(id: string, at = this.at()) {
    const c = (this.mod.clues ?? []).find(x => x.id === id || x.name === id);
    const key = this.clueKey(id);
    this.teach(key);
    if (this.s.clues.includes(key)) return;
    this.s.clues.push(key);
    this.s.found![key] = { at, t: this.now() };
    if (c) this.say(`【线索·${c.name ?? c.id}】${c.text.trim()}${c.gm ? `（主持：${c.gm.trim()}）` : ''}`);
    else this.say(`【记下】${id}`);
    this.log('线索', c?.name ?? id);
  }

  // ———————————————————————————— things carried

  items(id = YOU): Holding[] { return (this.s.carry[id] ??= { money: 0, income: 0, items: [], fedAt: this.s.clock, pollution: 0, memories: [] }).items; }

  take(item: string, qty = 1, note?: string, from = this.s.module, record = true) {
    const list = this.items(), def = itemDef(this.data, this.s.module, item);
    const have = list.find(h => h.id === item && h.from === from);
    if (have) have.qty += qty;
    else list.push({ id: item, qty, note, from, got: `${this.at()}　${this.now()}`, ...(def?.weapon ? { weapon: true } : {}), ...(def?.meal ? { meal: true } : {}) });
    this.say(`拿到：${item}×${qty}`);
    if (record) this.log('获得', `${item}${qty > 1 ? `×${qty}` : ''}`);
    if (def?.clue) this.addClue(def.clue);
  }

  drop(item: string, qty = 1): boolean {
    const list = this.items(), h = list.find(x => x.id === item) ?? fuzzy(list, item, x => [x.id]);
    if (!h || h.qty < qty) { this.refuse(`你身上没有${qty > 1 ? `${qty}个` : ''}「${item}」。`); return false; }
    h.qty -= qty;
    if (!h.qty) list.splice(list.indexOf(h), 1);
    this.say(`少了：${h.id}×${qty}`);
    this.log('失去', `${h.id}${qty > 1 ? `×${qty}` : ''}`);
    return true;
  }

  buy(item: string, qty = 1) {
    if (!this.inHub) return this.refuse('副本里没有售卖机。');
    const here = place(this.mod, this.where() ?? '');
    if (!here?.things?.some(t => t.shop)) return this.refuse('这里没有售卖机：房间的墙上才有。');
    const c = this.data.catalog.items.find(i => i.id === item) ?? fuzzy(this.data.catalog.items, item, i => [i.id]);
    if (!c) return this.refuse(`售卖机里搜不到「${item}」。`);
    const price = Math.round(c.price * qty * 100) / 100, wallet = this.s.carry[YOU];
    if (wallet.money < price) return this.refuse(`余额不足：${c.id}×${qty}要${price}元，余额${wallet.money}元。`);
    wallet.money = Math.round((wallet.money - price) * 100) / 100;
    this.take(c.id, qty, undefined, HUB, false);
    this.say(`刷脸付款${price}元，余额${wallet.money}元。`);
    this.log('购买', `${c.id}${qty > 1 ? `×${qty}` : ''}，${price}元`);
  }

  eat(who: string) {
    const id = this.resolve(who), c = this.s.carry[id];
    if (!c) return this.refuse(`${who}的饥饿不由工具记录。`);
    const meal = c.items.find(h => h.meal);
    if (meal) { meal.qty -= 1; if (!meal.qty) c.items.splice(c.items.indexOf(meal), 1); }
    c.fedAt = this.s.clock;
    this.say(`${this.label(id)}吃了一顿饱饭${meal ? `（${meal.id}）` : ''}，不饿了。`);
  }

  // ———————————————————————————— people's changes

  label(id: string): string { return id === YOU ? (this.s.player?.name ?? '你') : id; }

  changePerson(ch: PeopleChange) {
    const id = this.resolve(ch.id), st = this.state(id);
    if (ch.place !== undefined) {
      if (ch.place && this.mod.id !== IMPROVISED && !place(this.mod, ch.place) && ch.place !== '楼外' && ch.place !== '不在场') {
        this.refuse(`没有叫「${ch.place}」的地方（要让人离开就写“不在场”）。`);
      } else Object.assign(st, { place: ch.place === '不在场' ? undefined : ch.place, placedAt: this.s.time, doing: ch.doing });
    } else if (ch.doing !== undefined) st.doing = ch.doing;
    if (ch.note !== undefined) st.note = ch.note;
    if (ch.met !== undefined) st.met = ch.met;
    if (ch.named) st.named = true;
    if (ch.saw) {
      (st.notes ??= []).push({ t: this.now(), text: ch.saw });
      if (st.notes.length > 12) st.notes.shift();
    }
    for (const x of ch.learn ?? []) {
      const rule = (this.mod.rules ?? []).find(r => r.id === x || r.name === x);
      this.teach(rule ? `规则:${rule.id}` : this.clueKey(x), [id]);
    }
    if (ch.learn?.length) this.say(`${this.label(id)}知道了：${ch.learn.join('、')}`);
    if (ch.heal) st.wound = Math.max(0, st.wound - ch.heal);
    if (ch.wound) this.hurt(id, ch.wound);
    if (ch.track) for (const [k, v] of Object.entries(ch.track)) this.addTrack(id, k, v);
    if (ch.pollution) this.pollute(id, ch.pollution);
    if (ch.money) {
      const c = this.s.carry[id];
      if (c) { c.money = Math.max(0, c.money + ch.money); this.say(`${this.label(id)}余额${ch.money > 0 ? '+' : ''}${ch.money}，现在${c.money}元。`); }
    }
    if (ch.alive === false && st.alive) this.kill(id, '死了');
    if (ch.alive === true && !st.alive) { st.alive = true; st.wound = Math.min(st.wound, 3); this.say(`${this.label(id)}还活着。`); }
  }

  hurt(id: string, levels: number) {
    const st = this.state(id);
    if (!st.alive) return;
    st.wound += levels;
    if (st.wound >= WOUNDS.length) return this.kill(id, '伤重死去');
    this.say(`${this.label(id)}：${WOUNDS[st.wound]}。`);
    if (this.ours(id)) this.log('受伤', `${this.shown(id)}：${WOUNDS[st.wound]}`);
  }

  /** The player and the teammates: whose wounds and deaths go into the player's record. */
  private ours(id: string): boolean { return id === YOU || !!this.s.carry[id] || this.teammates().includes(id); }

  kill(id: string, how: string) {
    const st = this.state(id);
    if (!st.alive) return;
    st.alive = false;
    st.doing = undefined;
    this.say(`【死亡】${this.label(id)}${how}。`);
    if (this.ours(id)) this.log('死亡', `${this.shown(id)}${how}`);
    if (this.inHub && id !== YOU && !this.s.history.dead.includes(id)) this.s.history.dead.push(id);
  }

  track(id: string): Track | undefined { return (this.mod.tracks ?? []).find(t => t.id === id); }

  /** Whether a meter passes this person by: its `immune` names their faction. */
  immune(id: string, t: Track): boolean {
    const faction = String(this.def(id)?.faction ?? '');
    return !!(t.immune && faction && t.immune.startsWith(faction));
  }

  /** Adds to a person's meter. Only the steps reached are told, as what anyone would see; never the number. */
  addTrack(id: string, name: string, add: number) {
    const t = this.track(name), st = this.state(id);
    if (!t) return this.refuse(`这个副本没有「${name}」这个计量。`);
    if (add > 0 && this.immune(id, t)) return;
    const before = st.tracks?.[t.id] ?? 0, after = Math.max(0, Math.min(t.max, before + add));
    (st.tracks ??= {})[t.id] = after;
    for (const step of t.steps) {
      if (step.at > before && step.at <= after) this.say(`【${this.label(id)}】${step.effect}`);
    }
    if (after < before && !t.steps.some(x => x.at <= after)) this.say(`${this.label(id)}恢复了原样。`);
  }

  /** The step a person's meter has reached, as its effect; undefined below the first step. */
  symptom(id: string, t: Track): string | undefined {
    const v = this.s.people[id]?.tracks?.[t.id] ?? 0;
    return t.steps.filter(x => x.at <= v).pop()?.effect;
  }

  /** Someone took in something of the module: each meter that counts it adds, silently but for the steps reached. */
  expose(who: string | undefined, what: string, qty = 1) {
    const id = this.resolve(who ?? YOU);
    for (const t of this.mod.tracks ?? []) {
      const src = fuzzy(t.sources ?? [], what, x => [x.from]);
      if (src) this.addTrack(id, t.id, src.add * Math.max(1, qty));
    }
  }

  pollute(id: string, add: number) {
    const c = this.s.carry[id];
    if (!c) return this.refuse(`${id}的精神污染不由工具记录。`);
    const before = c.pollution;
    c.pollution = Math.max(0, Math.min(100, before + add));
    this.say(`${this.label(id)}的精神污染：${before}%→${c.pollution}%`);
    for (const step of this.data.roles.condition.pollution.steps) {
      if (step.at > before && step.at <= c.pollution) this.say(`【精神污染·${step.at}%】${step.effect}`);
    }
    if (c.pollution >= 100) this.kill(id, '变成了怪物');
  }

  setFlags(flags: Record<string, unknown>) {
    for (const [k, v] of Object.entries(flags)) {
      const was = this.s.flags[k];
      this.s.flags[k] = v;
      if (truthy(v) && (!truthy(was) || was !== v)) this.s.flagTimes[k] = this.s.time;
      this.say(`${k}：${String(was ?? '—')}→${String(v)}`);
    }
  }

  revealRule(id: string) {
    const r = (this.mod.rules ?? []).find(x => x.id === id || x.name === id);
    if (!r) return this.refuse(`没有这条规则：${id}`);
    this.foundRule(r, this.at());
    this.say(`【规则】「${r.text}」${this.ruleNote(r)}`);
  }

  // ———————————————————————————— deaths, loops, endings

  /** After deaths: a loop resets when every player is dead; the player's own death ends the game. */
  afterDeaths() {
    const s = this.s, m = this.mod;
    if (s.phase !== 'play') return;
    if (m.loop && s.loop) {
      const players = this.players();
      if (players.length && players.every(p => !s.people[p].alive)) return this.resetLoop();
      return;
    }
    if (s.people[YOU] && !s.people[YOU].alive) this.gameOver();
  }

  /** Every player is dead: the module starts over, told only as what the player wakes up to. */
  private resetLoop() {
    const s = this.s, m = this.mod, loop = s.loop!;
    if (loop.lives <= 1) {
      loop.lives = 0;
      this.say(this.text(m.loop!.last));
      return this.gameOver();
    }
    loop.n += 1;
    loop.lives -= 1;
    const saved = s.checkpoint ? (JSON.parse(s.checkpoint) as GameState) : undefined;
    const before = s.people;
    s.time = parseTime(m.clock.start);
    this.resetScene(m, before);
    if (saved) for (const r of Object.keys(s.carry)) if (saved.carry[r]) s.carry[r].items = saved.carry[r].items;
    this.updateRoutines();
    const fresh = (m.rules ?? []).some(r => (r.from_loop ?? 1) === loop.n);
    this.say(`【${this.now()}】${this.text(m.loop!.wake)}${fresh && m.loop!.fresh ? this.text(m.loop!.fresh) : ''}`);
    this.fireEvents(s.time - 1, s.time);
    this.log('醒来', '又醒了过来');
    this.say(this.describe(this.where()));
  }

  gameOver() {
    this.s.phase = 'dead';
    this.say('【退房】你死了。故事在这里结束；界面上可以从这个副本的入口重来。');
    this.log('死亡', '退房');
  }

  /** Ends the module with one of its endings: the settlement, then back to the building. */
  end(endingId: string, memoryTo?: string) {
    const s = this.s, m = this.mod;
    if (this.inHub) return this.refuse('大楼里没有结局可结算。');
    // only an ending the GM has been handed: one it has not would be a guess
    const open = (m.endings ?? []).filter(x => !this.gm || this.has('局', x.id) || this.ok(x.reveal));
    const e = open.find(x => x.id === endingId || x.name === endingId)
      ?? (m.id === IMPROVISED ? { id: endingId, name: endingId, when: '', result: '' } : undefined);
    if (!e) return this.refuse(`没有这个结局：${endingId}。${open.length ? `已经交给你的结局：${open.map(x => x.id).join('、')}` : '还没有结局交给你：故事还没走到那一步。'}`);
    if (!s.people[YOU]?.alive) return this.gameOver();
    const mult = m.kind === '游戏副本' ? 2 ** Math.max(0, s.history.streak - 1) : 1;
    const base = m.base_pay ?? 0;
    const mem = e.memory ? (m.memories ?? []).find(x => x.id === e.memory) : undefined;
    const holder = memoryTo ? this.resolve(memoryTo) : YOU;
    const memPay = mem && holder === YOU ? mem.pay : 0;
    const total = (base + memPay) * mult;
    const wallet = s.carry[YOU];
    wallet.money += total;
    wallet.income += total;
    if (mem && holder === YOU) wallet.memories.push(mem.id);
    else if (mem && s.carry[holder] && s.people[holder]?.alive) {
      s.carry[holder].memories.push(mem.id);
      s.carry[holder].money += mem.pay * mult;
      s.carry[holder].income += mem.pay * mult;
    }
    const companions: Record<string, number> = {};
    for (const r of Object.keys(s.carry)) {
      if (r === YOU || !s.people[r]) continue;
      if (s.people[r].alive) { s.carry[r].money += base * mult; s.carry[r].income += base * mult; companions[r] = base * mult; }
      else if (!s.history.dead.includes(r)) s.history.dead.push(r);
    }
    let hidden: string | undefined;
    if (s.history.streak >= 2 && !s.history.hiddenShown) {
      hidden = this.data.modules[HUB].rules?.find(r => r.hidden)?.text;
      s.history.hiddenShown = true;
    }
    s.settlement = { module: m.id, title: m.title, ending: e.name, base, memory: mem && holder === YOU ? { id: mem.id, name: mem.name, pay: mem.pay } : undefined, mult, total, hidden, companions, shown: false };
    this.log('结局', `${e.name}，${total}元`);
    (s.history.runs ??= []).push({ title: m.title, ending: e.name, total, memory: mem && holder === YOU ? mem.name : undefined });
    if (!s.history.done.includes(m.id)) s.history.done.push(m.id);
    this.say(`【结局·${e.name}】${e.result.trim()}`);
    this.say(`【结算】通关【${m.title}】，保底金${base}${memPay ? `，${mem!.name}奖励金${memPay}` : ''}${mult > 1 ? `，连续参加×${mult}` : ''}，共${total}元。余额${wallet.money}元。`);
    if (mem && this.gm) this.say(`${memoryCard(mem)}\n归${this.label(holder)}。`);
    if (hidden) this.say(`【隐藏规则】${hidden}`);
    for (const r of Object.keys(s.carry)) {
      const c = s.carry[r];
      c.items = c.items.filter(h => h.from === HUB || h.from === undefined);
      if (c.stash) { c.items.push(...c.stash); c.stash = undefined; }
    }
    const first = !s.hub;
    s.hubTime = first ? parseTime(this.data.modules[HUB].clock.start) : s.hubTime + 1440;
    this.enterModule(HUB);
    if (first) {
      this.moveIn();
      // the building's starting point has the rooms and numbers given out
      s.checkpoint = undefined;
      s.checkpoint = JSON.stringify(s);
    }
  }

  /** The first arrival in the building: the brands appear, the rooms are given out. */
  private moveIn() {
    const s = this.s, p = s.player!;
    const mine = s.carry[YOU];
    mine.number = p.number ?? roman(20 + Math.floor(Math.random() * 80));
    mine.brand = p.brand;
    mine.room = p.room ?? '802';
    for (const c of this.data.roles.companions) if (s.carry[c.id]) Object.assign(s.carry[c.id], { number: c.number, brand: c.brand, room: c.room });
    this.say(`（主持：新业主们站在8楼电梯口。物业女会迎接他们、宣布房号（${this.label(YOU)} ${mine.room}${this.data.roles.companions.filter(c => s.people[c.id]?.alive).map(c => `，${c.id} ${c.room}`).join('')}）、发奖金、带他们入住。身上的编号烙印要过一阵才会被发现：${this.label(YOU)}的是${mine.number}，${mine.brand ? `在${mine.brand}` : '位置由你定'}。）`);
  }

  /** Into the elevator: the next game on the list, or one the GM makes up. */
  enter(target: string) {
    const s = this.s, hub = this.data.modules[HUB];
    if (!this.inHub) return this.refuse('只有在大楼里才能进电梯。');
    if (this.where() !== '电梯口') return this.refuse('电梯在8楼电梯口。');
    const next = target === 'next' || !target
      ? (hub.games?.next ?? []).find(id => !s.history.done.includes(id)) ?? IMPROVISED
      : target;
    if (!this.data.modules[next] && next !== IMPROVISED) return this.refuse(`没有这个副本：${next}`);
    const kind = this.data.modules[next]?.kind ?? '游戏副本';
    if (kind === '游戏副本') {
      s.history.streak = s.history.lastGame !== undefined && s.time - s.history.lastGame <= 72 * 60 ? s.history.streak + 1 : 1;
      s.history.lastGame = s.time;
    }
    for (const r of Object.keys(s.carry)) {
      const c = s.carry[r], weapons = c.items.filter(h => h.weapon);
      if (weapons.length) { c.stash = [...(c.stash ?? []), ...weapons]; c.items = c.items.filter(h => !h.weapon); }
    }
    s.hub = { time: s.time, people: s.people, flags: s.flags, flagTimes: s.flagTimes, fired: s.fired, seen: s.seen, clues: s.clues, rules: s.rules, known: s.known, found: s.found, looked: s.looked };
    s.hubTime = s.time;
    this.enterModule(next);
  }

  // ———————————————————————————— checks

  check(a: CheckArgs): void {
    const roles = this.data.roles, who = this.resolve(a.who ?? YOU), st = this.s.people[who];
    if (st && !st.alive) return this.refuse(`${this.label(who)}已经死了。`);
    const prof = this.profile(who);
    const attr = roles.attributes.find(x => x.id === a.attribute)?.id;
    if (!attr) return this.refuse(`没有这个属性：${a.attribute}。属性：${roles.attributes.map(x => x.id).join('、')}`);
    const base = prof ? (prof.attributes[attr] ?? 0) : a.value;
    if (base === undefined) return this.refuse(`${this.label(who)}没有属性资料，请给出 value（0到3）。`);
    const diff = roles.check.difficulty[a.difficulty ?? '普通'] ?? 0;
    const mods: string[] = [];
    let penalty = 0;
    if (st && st.wound >= 2 && (attr === '体魄' || attr === '身手')) { penalty -= 1; mods.push('重伤−1'); }
    if (this.s.carry[who] && this.hunger(who) >= 4 && (attr === '体魄' || attr === '身手')) { penalty -= 1; mods.push('虚弱−1'); }
    if ((this.s.carry[who]?.pollution ?? 0) >= 50 && attr === '心志') { penalty -= 1; mods.push('污染−1'); }
    const dice = [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
    const bonus = Math.max(-2, Math.min(2, a.bonus ?? 0));
    const total = dice[0] + dice[1] + base + (a.specialty ? 1 : 0) + diff + bonus + penalty;
    const band = [...roles.check.results].sort((x, y) => y.at - x.at).find(r => total >= r.at) ?? roles.check.results[roles.check.results.length - 1];
    const parts = [`${attr}${base}`, a.specialty ? '专长+1' : '', diff ? `${a.difficulty}${diff}` : '', bonus ? `情境${bonus > 0 ? '+' : ''}${bonus}` : '', ...mods].filter(Boolean);
    this.say(`【判定·${a.action}】${this.label(who)}：2d6[${dice.join(',')}] ${parts.join(' ')} → ${total}：${band.name}。${band.effect}`);
    this.log('判定', `${this.shown(who)}·${a.action}（${attr}）`, { dice, total, result: band.name });
    const cost = band.at >= 10 ? undefined : band.at >= 7 ? a.partial : a.cost;
    if (cost) this.pay(who, cost);
    else if (band.at >= 7 && band.at < 10 && !a.partial) this.say('（主持：有代价的成功，没有声明部分代价，请写出一个别的麻烦。）');
    this.afterDeaths();
    this.sight();
    this.reveal();
  }

  private pay(who: string, c: Cost) {
    const id = c.to ? this.resolve(c.to) : who;
    if (c.text) this.say(`代价：${c.text}`);
    if (c.wound) this.hurt(id, c.wound);
    if (c.pollution) this.pollute(id, c.pollution);
    if (c.track) for (const [k, v] of Object.entries(c.track)) this.addTrack(id, k, v);
    if (c.lose) this.drop(c.lose);
    if (c.flags) this.setFlags(c.flags);
    if (c.die) this.kill(id, '死了');
  }

  // ———————————————————————————— the update tool

  apply(ch: Change) {
    if (this.s.phase === 'creation') return this.refuse('玩家还没有建好角色。');
    if (this.s.phase === 'dead') return this.refuse('玩家已经死了，故事结束。');
    if (ch.enter) { this.enter(ch.enter); return this.reveal(); }
    // What the action did comes first, then the walk, then the time it took; looking and handling things happen where the walk ends.
    // What has come into play is handed over at each step, so a person met on the way is not missed.
    if (ch.flags) this.setFlags(ch.flags);
    for (const p of ch.people ?? []) this.changePerson(p);
    for (const x of ch.expose ?? []) this.expose(x.who, x.what, x.qty);
    this.reveal();
    if (ch.move) { this.move(ch.move, ch.with); this.reveal(); }
    if (ch.minutes) {
      this.advance(ch.minutes);
      this.say(`过了${ch.minutes}分钟，现在${this.now()}。`);
      this.reveal();
    }
    if (ch.look) this.look(ch.look);
    for (const t of ch.take ?? []) this.take(t.item, t.qty ?? 1, t.note);
    for (const d of ch.drop ?? []) this.drop(d.item, d.qty ?? 1);
    for (const b of ch.buy ?? []) this.buy(b.item, b.qty ?? 1);
    for (const w of ch.eat ?? []) this.eat(w);
    for (const c of ch.clues ?? []) this.addClue(c);
    for (const r of ch.rules ?? []) this.revealRule(r);
    this.afterDeaths();
    this.sight();
    this.reveal();
    if (ch.end && this.s.phase === 'play') { this.end(ch.end, ch.memory_to); this.reveal(); }
  }
}

/** A module with no data: the GM makes it up, the tools still keep time, places, people and the pay. */
export function improvised(data: GameData): Module {
  const hub = data.modules[HUB];
  return {
    id: IMPROVISED, title: '游戏副本（无资料）', kind: '游戏副本', base_pay: 5000,
    summary: '一个没有资料的副本。', clock: { start: '第1天 00:00' },
    cast: [{ id: YOU, role: 'player', start: '入口' }],
    map: { areas: [{ id: '副本', places: [{ id: '入口', desc: '副本的入口。' }] }] },
    endings: [{ id: '通关', name: '通关', when: '到达出口', result: '电梯把你送回大楼。' }],
    brief: hub.games?.after ?? '',
  };
}

export { emptyState };
