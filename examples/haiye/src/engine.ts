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
  actList, asList, FIRST, formatTime, HUB, itemDef, multiDay, parseTime, person, place, places, roman, thing, words,
  type Act, type Character, type Detail, type Doc, type Ending, type GameData, type GameEvent, type Loudness, type Module, type Person, type Place, type Profile, type Reveal, type Rule, type SeatKind, type Thing, type Track, type When,
} from './data';
import { eventCard, laterCard, memoryCard, personCard, trackCard, truthCard } from './gm';
import { calc, treeOf, type Lookup, type Outcome, type Tree } from './tree';
import { emptyState, type Carry, type GameState, type Holding, type LogEntry, type PersonState, type PlayerProfile, type Scene } from './state';

export const YOU = '你';
/** the most life someone has when their data gives none */
export const LIFE = 100;
/** the attributes a wound lowers (Roles.condition.wounds) */
const BODY = ['体魄', '身手'];
/** door states that stop anyone from going through, in every module (a module may add its own: Module.doors) */
const BLOCKING = new Set(['锁', '反锁', '堵死']);
const HUNGER_STEP = 12 * 60;
const IMPROVISED = '即兴';

export interface PeopleChange {
  id: string; place?: string; doing?: string; alive?: boolean;
  /** life lost, life got back */
  damage?: number; heal?: number;
  track?: Record<string, number>; pollution?: number; money?: number; note?: string; met?: boolean;
  /** clues (names or ids) and rules (ids) this person learns: the player told them */
  learn?: string[];
  /** the player has learned their name */
  named?: boolean;
  /** one thing the player saw or heard of them, for the player's 角色 panel */
  saw?: string;
  /** what can be heard of them now ("拖东西的声音"); "" for quiet. Moving or a new doing ends the old sound */
  sound?: string; loud?: Loudness;
  /** steps of their routine not to happen: their times ("04:00"), or 全部 for the rest of it */
  cancel?: string[] | string;
}
export interface Change {
  move?: string; with?: string[];
  minutes?: number;
  look?: string;
  /** opens a closed thing here (a drawer, a fridge): what is inside comes into sight */
  open?: string;
  /** who gets an item (the player when not given), and from whom when it is handed over */
  take?: Array<{ item: string; qty?: number; note?: string; who?: string; from?: string }>;
  drop?: Array<{ item: string; qty?: number; who?: string }>;
  /**
   * what someone did, the player when no `who`: an act of a thing or an item where they are (or of one they
   * carry), or an action on a person where they are (攻击), `on` naming them; `number`: what was dialled (拨号)
   */
  acts?: Array<{ act: string; on?: string; who?: string; number?: string }>;
  people?: PeopleChange[];
  /** sounds heard once in this step, where they came from: a door shutting, footsteps, something falling */
  sounds?: Array<{ at: string; text: string; loud?: Loudness }>;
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
/**
 * What the world decided for the people away from the player over the minutes just passed (see world.ts):
 * the update tool's fields for them, with `lived` (what that person saw, heard and did, for the GM to read
 * when they are with the player again) and `plan` (what they mean to do next, the world's own note).
 */
export interface WorldChange {
  people?: Array<Omit<PeopleChange, 'met' | 'named' | 'saw' | 'learn' | 'money' | 'note'> & { lived?: string; plan?: string }>;
  sounds?: Array<{ at: string; text: string; loud?: Loudness }>;
  flags?: Record<string, unknown>;
  take?: Array<{ item: string; qty?: number; who: string; from?: string }>;
  drop?: Array<{ item: string; qty?: number; who: string }>;
  acts?: Array<{ act: string; on?: string; who: string; number?: string }>;
  /** after the player's death: how many minutes this round covers */
  minutes?: number;
}
/**
 * A check: something whose outcome is not sure, as a tree the GM wrote for it (tree.ts), walked like the
 * data's. `action`: what is tried, in a line, for the player's screen and record only.
 */
export interface CheckArgs { action?: string; tree: Tree }
/** A d100 rolled for the cases by chance of one tree: the roll, and the share of the hundred each took. */
interface Roll { roll: number; shares: number[] }

/** how many minutes a sound heard once stays on the map */
const SOUND_FADES = 2;
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const truthy = (v: unknown) => !(v === undefined || v === null || v === false || v === 0 || v === '' || v === 'false' || (Array.isArray(v) && !v.length));
/** Whether a door's flag lets one see through: open, broken; not shut, locked, blocked or pushed to (unset: shut). */
export const doorOpen = (v: unknown) => typeof v === 'string' && /开|敞|坏|破/.test(v) && !/关|锁|堵|顶|挡|掩/.test(v);
const norm = (s: unknown) => String(s ?? '').replace(/[\s·・「」“”"'（）()【】]/g, '').toLowerCase();
/** A paper clue's text for the GM: its marks said in words (what is smudged, the GM cannot read either). */
export const docWords = (t: string) => t.trim()
  .replace(/^# (.*)$/gm, '标题：$1')
  .replace(/^---$/gm, '（另一张）')
  .replace(/\|/g, '　')
  .replace(/\[\[(.+?)\]\]/g, '$1（红笔圈着）')
  .replace(/<<(.+?)>>/g, '（红笔写着：$1）')
  .replace(/~~(.+?)~~/g, '（糊得看不清）');

const fuzzy = <T>(list: T[], name: string, key: (t: T) => string[]): T | undefined => {
  const n = norm(name);
  if (!n) return undefined;
  // an empty name (a place without one) is in every text: it matches nothing
  const keys = (t: T) => key(t).map(norm).filter(Boolean);
  return list.find(t => keys(t).some(k => k === n)) ?? list.find(t => keys(t).some(k => k.includes(n) || n.includes(k)));
};

/** Said with a notice of the player's death (told then, not before): the notice is not part of the story. */
const ASIDE = '这段提示只给你看：不写进故事，也不写给玩家的说明（怎么继续、要回复什么）。';

export class Engine {
  readonly out: string[] = [];
  private failed = false;
  private refusals = 0;
  /**
   * the player died in this call: the death is still to be written. When they died in an earlier one, the
   * GM may have written it since, or gone on to the tools first: the notices say "if not written yet".
   */
  private youDied = false;
  /** the GM has been told, in this call, that the player is dead and what to do while others live */
  private waitSaid = false;
  /** what is done now is the world's, away from the player: nothing of it is told or recorded as it happens */
  private hush = false;
  /** what was refused of the world's answer meanwhile: told back to the world, not to the GM */
  private hushed: string[] = [];
  /** the world has someone do something (an act, an action on a person): what comes of it is kept for the world (`came`) */
  private acting = false;
  /** and it is done where the player sees it: what comes of it is told the GM too and recorded, as it is (`witnessed`) */
  private aloud = false;
  private witnessed: string[] = [];
  /** the people whose wound or death was told that way: not told again from how they changed */
  private toldOf = new Set<string>();
  /** what came of the acts of the world's last answer (applyWorld), for its reply */
  came: string[] = [];
  /** a world runs the people away from the player (world.ts): after the player's death too, so the GM is not asked to */
  worldRuns = false;

  /** gm: the engine of a tool call, which hands the model the GM's data as it comes into play */
  constructor(readonly data: GameData, readonly s: GameState, readonly gm = false) {
    s.known ??= [];
    s.log ??= [];
    s.found ??= {};
    s.looked ??= [];
  }

  /** The text for the model, and whether anything was refused. */
  result(): string { return this.out.join('\n'); }
  /** What happened, without the GM's data and notes handed over with it: for the world, which has the data. */
  happened(): string { return this.out.filter(l => !l.startsWith('【资料') && !l.startsWith('（提示：')).join('\n'); }
  get refused(): boolean { return this.failed; }

  get mod(): Module { return this.data.modules[this.s.module] ?? improvised(this.data); }
  get inHub(): boolean { return this.s.module === HUB; }
  get days(): boolean { return this.inHub || multiDay(this.mod); }
  now(t = this.s.time): string { return formatTime(t, this.days); }
  private say(line: string) {
    if (!line) return;
    if (!this.hush) { this.out.push(this.fill(line)); return; }
    if (this.acting) this.came.push(this.fill(line));
    if (this.aloud) this.witnessed.push(this.fill(line));
  }
  private refuse(line: string) {
    if (this.hush) { this.hushed.push(this.fill(line)); return; }
    this.failed = true; this.refusals++; this.out.push(`【未执行】${this.fill(line)}`);
  }

  // ———————————————————————————— seats

  /** The player's kind in a module with seats: the first of its kinds whose condition holds. */
  seatKind(m = this.mod): SeatKind | undefined {
    const p = this.s.player, female = /女/.test(p?.gender ?? '');
    return m.seats?.kinds.find(k => (!k.if?.gender || (k.if.gender === '女') === female) && (!k.if?.surname || (p?.name ?? '').startsWith(k.if.surname)));
  }

  /**
   * Text for the GM, with the seats filled in: {你} is whoever sits in 你's place, {搭档} the player's partner,
   * and the person whose place the player took is the player wherever the data names them.
   */
  fill(text: string): string {
    const m = this.mod, seats = m.seats;
    if ((!seats && !m.substitutes) || !text) return text;
    const you = this.label(YOU), seat = this.s.seat;
    // someone dead before this module is played by their substitute: car, room, partner and carved name
    const subs = Object.entries(m.substitutes ?? {}).filter(([orig]) => orig !== seat && this.s.history.dead.includes(orig));
    const sitter = (id: string) => (id === YOU ? (seat ? seats?.stand_in ?? YOU : you) : id === seat ? you : subs.find(([o]) => o === id)?.[1].id ?? id);
    const partner = String(person(m, seat ?? YOU)?.partner ?? '');
    let out = seats ? text.replace(/\{你\}/g, sitter(YOU)).replace(/\{搭档\}/g, partner ? sitter(partner) : '') : text;
    if (seat) out = out.split(seat).join(you);
    for (const [orig, sub] of subs) out = out.split(orig).join(sub.id);
    return out;
  }
  /**
   * A line of the player's record (the 记录 panel), newest first. Dead, the player perceives nothing more: only
   * the death itself, the waking and the story's end are recorded then.
   */
  private log(kind: string, text: string, extra: Partial<LogEntry> = {}) {
    if (this.hush && !this.aloud) return;
    if (this.s.people[YOU]?.alive === false && !['死亡', '醒来', '结局'].includes(kind)) return;
    this.s.log.unshift({ t: this.now(), kind, text, m: this.mod.title, ...extra });
    this.s.log.length = Math.min(this.s.log.length, 150);
  }
  /** "place" or "place·thing" where the player stands, for what was found there */
  private at(thingId?: string): string { return [this.where(), thingId].filter(Boolean).join('·'); }

  // ———————————————————————————— people

  /** A person's data: the module's cast, else a companion's or the player's profile. */
  def(id: string): Person | undefined {
    if (id === YOU && this.s.seat) {
      const mine = person(this.mod, YOU), seat = person(this.mod, this.s.seat);
      if (mine && seat) return { ...mine, faction: seat.faction, car: seat.car, room: seat.room, partner: seat.partner, start: seat.start, note: undefined };
    }
    return person(this.mod, id) ?? (id === YOU ? { id: YOU, role: 'player' } : undefined)
      ?? (this.data.roles.companions.some(c => c.id === id) ? { id, role: 'companion' } : undefined);
  }
  resolve(id: string): string {
    if (id === '玩家' || id === this.s.player?.name) return YOU;
    const known = Object.keys(this.s.people);
    return known.find(k => k === id) ?? this.mod.cast.find(c => c.id === id || c.name === id)?.id ?? fuzzy(known, id, k => [k]) ?? id;
  }
  state(id: string): PersonState {
    return (this.s.people[id] ??= { alive: true });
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

  /**
   * The places the player sees from where they stand: that place, and the ones joined to it with no door
   * between or an open one. What happens there is in front of the player: the GM is told of it.
   */
  inView(): string[] {
    const here = this.s.people[YOU]?.alive ? this.where() : undefined;
    const p = here ? place(this.mod, here) : undefined;
    if (!p) return here ? [here] : [];
    // a dark place next door shows nothing: only its sounds carry
    const seen = (p.exits ?? []).filter(e => !e.door || doorOpen(this.s.flags[e.door])).map(e => place(this.mod, String(e.to))).filter(q => q && !this.isDark(q)).map(q => q!.id);
    return [p.id, ...new Set(seen.filter(id => id !== p.id))];
  }
  /** Whether a place is dark now: always, or while its condition holds. */
  isDark(p: Place): boolean { return p.dark === true || (!!p.dark && typeof p.dark === 'object' && this.ok(p.dark)); }

  /** The doors the player sees: those of the places in view. */
  doorsInView(): string[] {
    return [...new Set(this.inView().flatMap(id => (place(this.mod, id)?.exits ?? []).map(e => e.door).filter((d): d is string => !!d)))];
  }

  /** Who stands where the player stands: met, and last seen here and now. */
  sight() {
    const here = this.s.people[YOU]?.alive ? this.where() : undefined;
    if (!here) return;
    const view = new Set(this.inView());
    for (const [id, st] of Object.entries(this.s.people)) {
      if (id === YOU || !st.place || !view.has(st.place)) continue;
      if (st.place === here) {
        st.last = { place: here, t: this.now() };
        if (!st.met) {
          st.met = true;
          this.log('见到', `${this.shown(id)}${st.alive ? '' : '（尸体）'}`);
        }
      }
      // what they went through away from the player, told once by the tool call that brings them together or
      // in sight of each other: the 此刻 of a reply is the one of its start
      const told = st.livedTold ?? 0;
      if (this.gm && st.alive && st.lived && told < st.lived.length) {
        this.say(`【${this.label(id)}不在玩家身边时】${this.livedText(st.lived.slice(told))}`);
        st.livedTold = st.lived.length;
      }
    }
  }

  /** What someone went through away from the player, the entries of an earlier waking marked as such. */
  livedText(entries: Array<{ t: string; text: string; loop?: number }>): string {
    const n = this.s.loop?.n;
    const when = (x: { loop?: number }) => (n && x.loop && x.loop < n ? (n - x.loop === 1 ? '（上一回）' : `（${n - x.loop}回之前）`) : '');
    return entries.map(x => `${when(x)}${x.t} ${x.text}`).join('；');
  }

  /** Teaches what was just found to the teammates standing where the player stands. */
  private teach(key: string, ids = this.teammates().filter(id => this.s.people[id].alive && this.where(id) === this.where())) {
    for (const id of ids) {
      const st = this.state(id);
      if (!(st.knows ??= []).includes(key)) st.knows.push(key);
    }
  }

  // ———————————————————————————— what the GM is handed

  /**
   * A description with the state filled in: {命} is the loop's lives left, in words (a count: 2 is 两);
   * {男|女} is the first word for a male player, the second for a female one.
   */
  text(desc: string | undefined): string {
    const n = this.s.loop?.lives ?? 0, female = /女/.test(this.s.player?.gender ?? '');
    return this.fill(String(desc ?? '')).replace(/\{命\}/g, n === 2 ? '两' : words(n)).replace(/\{([^{}|]*)\|([^{}|]*)\}/g, (_, m, f) => (female ? f : m));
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
      && asList(w.dead).every(p => s.people[p]?.alive === false)
      && asList(w.seen).every(p => s.seen.includes(p))
      && (!w.at || s.time >= parseTime(w.at))
      && Object.entries(w.tracks ?? {}).every(([t, v]) => Object.values(s.people).some(st => (st.tracks?.[t] ?? 0) >= v))
      && Object.entries(w.attr ?? {}).every(([a, v]) => (this.profile(YOU)?.attributes[a] ?? 0) >= v)
      && (!w.specialty?.length || w.specialty.some(x => (this.profile(YOU)?.specialties ?? []).some(sp => sp.includes(x))))
      && asList(w.carry).every(x => this.carrying(x));
  }

  /** "name" is set, or "name=value" holds. */
  flag(f: string): boolean {
    const i = f.indexOf('=');
    if (f.startsWith('!')) return !this.flag(f.slice(1));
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
  }

  /** Whether the next tool call would hand the model something: told in {{骇夜状态}}. */
  pending(): boolean {
    const e = new Engine(this.data, JSON.parse(JSON.stringify(this.s)) as GameState, true);
    e.reveal();
    return e.out.length > 0;
  }

  /** Whether the GM has a piece: handed over, or known from the start (no reveal condition). */
  has(kind: '人' | '真' | '局' | '量' | '事', id: string): boolean {
    const m = this.mod;
    // an ending the engine carries out is never the GM's: only one with no conditions, from the start
    if (kind === '局') return !!(m.endings ?? []).find(e => e.id === id && !e.on);
    if (this.s.known.includes(`${kind}:${id}`)) return true;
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
    // what they brought along is their own: it goes with them from module to module
    this.equip(YOU, this.data.roles.presets.find(x => x.id === p.preset)?.items, null);
    for (const c of this.data.roles.companions) this.equip(c.id, c.items, null);
    this.s.phase = 'play';
    this.enterModule(FIRST);
  }

  /** Puts the player into a module, as at its start; the building comes back as it was left. */
  enterModule(id: string) {
    const s = this.s, m = this.data.modules[id] ?? improvised(this.data);
    s.module = m.id;
    s.loop = m.loop ? { n: 1, lives: m.loop.lives } : undefined;
    s.extraPlaces = m.id === IMPROVISED ? [] : undefined;
    s.sounds = undefined;
    if (m.id === HUB && s.hub) {
      Object.assign(s, s.hub);
      s.hub = undefined;
      s.time = s.hubTime;
      for (const r of Object.keys(s.carry)) if (s.people[r]) Object.assign(s.people[r], { alive: !s.history.dead.includes(r), life: undefined });
      this.placeResidentsHome();
    } else {
      s.seat = this.seatKind(m)?.takes;
      s.time = m.id === HUB && s.hubTime ? s.hubTime : parseTime(s.seat && m.seats?.wake ? m.seats.wake.at : m.clock.start);
      this.resetScene(m);
      s.clues = [];
      s.rules = [];
      s.known = [];
      s.found = {};
      s.looked = [];
      s.moved = undefined;
      s.opened = undefined;
      // what the module puts in the residents' hands stays in it
      for (const c of m.cast) if (this.s.carry[c.id] && s.people[c.id]) this.equip(c.id, c.items, m.id);
      // what the person whose place the player took knew from the start, the player knows
      for (const c of m.clues ?? []) {
        if (!s.seat || !c.known_by?.includes(s.seat)) continue;
        s.clues.push(c.id);
        s.found[c.id] = { at: '开局', t: this.now() };
      }
    }
    if (m.id === HUB) s.seat = undefined;
    this.log('进入', m.title);
    if (m.entry && m.id !== HUB) this.say(`【入场】${m.entry}`);
    this.updateRoutines();
    this.fireEvents(s.time - 1, s.time);
    const start = this.where();
    if (start) this.arrived(start);
    // what the GM is handed at the start goes into {{骇夜导演}}, not into a tool result: the start of a module
    // needs no call. Marked as handed over, by an engine of the GM's on the same state.
    const gm = new Engine(this.data, s, true);
    gm.say(gm.describe(start));
    gm.reveal();
    s.opening = { module: m.id, text: gm.result() };
    if (this.gm && s.opening.text) this.say(`（${m.title}${m.id === HUB ? '到达' : '开局'}时的样子和资料已经放在 <${m.id === HUB ? '大楼' : '副本'}·${m.title}> 里。）`);
    s.checkpoint = undefined;
    s.checkpoint = JSON.stringify(s);
  }

  /**
   * Everyone back at their start, the module's flags as written. The people know what their clues'
   * known_by says; on a loop's restart they also keep what they had learned and whom they had met.
   */
  private resetScene(m: Module, keep?: Record<string, PersonState>) {
    const s = this.s;
    s.people = {};
    // the items lie where the data puts them again, and what was opened is shut
    s.moved = undefined;
    s.opened = undefined;
    s.sounds = undefined;
    const seat = s.module === m.id ? s.seat : undefined, wake = seat ? m.seats?.wake : undefined;
    const yourStart = m.cast.find(c => c.id === YOU)?.start;
    for (const c of m.cast) {
      if (c.arrives_after && !s.history.done.includes(c.arrives_after)) continue;
      // the person whose place the player took is not in this run; the stand-in only when the player took one
      if (seat && c.id === seat) continue;
      if (c.id === m.seats?.stand_in && !seat) continue;
      let id = c.id, startAt = wake && c.start === yourStart ? wake.place : c.start;
      if (s.history.dead.includes(c.id)) {
        if (!m.substitutes?.[c.id]) continue;
        id = m.substitutes[c.id].id;
      }
      if ((c.role === 'companion' || s.carry[id]) && s.history.dead.includes(id)) continue;
      s.people[id] = { alive: c.state !== '死亡', place: startAt, placedAt: -1 };
      if (!s.carry[id]) this.equip(id, (id === c.id ? c : m.substitutes?.[c.id] ?? c).items, m.id);
    }
    s.people[YOU] ??= { alive: true, place: m.cast.find(c => c.id === YOU)?.start };
    s.people[YOU].met = true;
    for (const c of m.clues ?? []) for (const id of c.known_by ?? []) if (s.people[id]) (s.people[id].knows ??= []).push(c.id);
    for (const [id, was] of Object.entries(keep ?? {})) {
      const st = s.people[id];
      if (!st || id === YOU) continue;
      if (was.met) st.met = true;
      // the player remembers the names they learned
      if (was.named) st.named = true;
      // only the players' side wakes up remembering: the module's own people start over knowing nothing of it
      const role = m.cast.find(c => c.id === id)?.role;
      if (role !== 'player' && role !== 'companion' && !s.carry[id]) continue;
      if (was.knows?.length) st.knows = [...new Set([...(st.knows ?? []), ...was.knows])];
      if (was.lived?.length) Object.assign(st, { lived: was.lived, livedTold: was.livedTold });
    }
    s.plans = undefined;
    s.flags = clone(m.flags ?? {});
    const kind = this.seatKind(m);
    if (kind) s.flags[`玩家是${kind.id}`] = true;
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
    this.updateRoutines(true);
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
      for (const { e, key, t } of due) this.fire(e, key, t);
    }
  }

  private fire(e: GameEvent, key: string, t: number) {
    const s = this.s;
    s.fired[key] = t;
    if (key !== e.id) s.fired[e.id] = t;
    for (const [who, where] of Object.entries(e.moves ?? {})) {
      const st = s.people[who];
      if (st?.alive) Object.assign(st, { place: where, placedAt: t, doing: undefined });
    }
    const text = [this.text(e.text), e.gm ? `（提示：${e.gm.trim()}）` : ''].filter(Boolean).join(' ');
    this.say(`【${this.now(t)}】${text}`);
    // with the event's own time; as in log(), nothing while it is the world's, or once the player is dead
    if (e.text && !this.hush && s.people[YOU]?.alive !== false) s.log.unshift({ t: this.now(t), kind: '事件', text: this.text(e.text).trim(), m: this.mod.title });
    if (e.kill === 'players') for (const p of this.players()) this.kill(p, '死了');
  }

  /** The events that wait for the player to reach a place, fired on the first arrival there. */
  private arrived(placeId: string) {
    for (const e of this.mod.events ?? []) {
      if (e.arrive === placeId && this.s.fired[e.id] === undefined && this.conditions(e.if, e.unless)) this.fire(e, e.id, this.s.time);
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

  /** Every flag of `ifs` set (a flag written "!name" must not be) and none of `unless`. */
  conditions(ifs?: string[], unless?: string[]): boolean {
    return asList(ifs).every(f => (f.startsWith('!') ? !this.flag(f.slice(1)) : this.flag(f))) && !asList(unless).some(f => this.flag(f));
  }

  /** Whether the player sees a step from `from` to `to`: it starts or ends in sight of them, or its way passes through it. */
  private stepSeen(from: string | undefined, to: string, view = new Set(this.inView())): boolean {
    if (!view.size) return false;
    if ((from && view.has(from)) || view.has(to)) return true;
    const a = from ? place(this.mod, from) : undefined, b = place(this.mod, to), r = a && b ? this.route(a, b) : null;
    return !!r && 'path' in r && r.path.some(p => view.has(p.id));
  }

  /**
   * Someone's routine, in time order and without the steps cancelled, each step with the place it takes them
   * from: the place the step before it left them, or their start.
   */
  private routineSteps(c: Person, st: PersonState) {
    let before = c.start;
    return (c.routine ?? []).map(r => ({ ...r, t: parseTime(r.at) })).sort((a, b) => a.t - b.t)
      .filter(r => !st.cancelled?.includes(r.at))
      .map(r => { const step = { ...r, from: before }; before = r.place; return step; });
  }
  /** The same place, as a routine counts it: the places off the map (楼外, not on stage) are one. */
  private samePlace(a: string | undefined, b: string | undefined): boolean {
    const off = (x: string | undefined) => !x || !place(this.mod, x);
    return a === b || (off(a) && off(b));
  }
  /**
   * Whether someone's routine is broken off: their next step expects them where the step before left them, and
   * they are elsewhere (the GM or the world took them there), so it will not move them.
   */
  offRoutine(id: string): boolean {
    const c = person(this.mod, id), st = this.s.people[id];
    if (!c?.routine || !st?.alive) return false;
    const next = this.routineSteps(c, st).find(r => r.t > this.s.time && r.t > (st.placedAt ?? -1));
    return !!next && !this.samePlace(st.place, next.from);
  }

  /**
   * The routine steps due in the next `window` minutes that the player will see, of people handed to the GM,
   * as they will be taken if nothing changes: a step whose person is not where it expects them is not.
   */
  upcomingSteps(window = 60): Array<{ id: string; at: string; from?: string; to: string; doing: string }> {
    const view = new Set(this.inView()), out: Array<{ id: string; at: string; from?: string; to: string; doing: string; t: number }> = [];
    for (const c of this.mod.cast) {
      const st = this.s.people[c.id];
      if (!c.routine || !st?.alive || !this.s.known.includes(`人:${c.id}`) || !this.conditions(undefined, c.routine_unless)) continue;
      let from = st.place;
      for (const r of this.routineSteps(c, st).filter(x => x.t > this.s.time && x.t > (st.placedAt ?? -1))) {
        if (r.t > this.s.time + window) break;
        if (!this.samePlace(from, r.from)) continue;
        if (this.stepSeen(from, r.place, view)) out.push({ id: c.id, at: r.at, from, to: r.place, doing: r.doing, t: r.t });
        from = r.place;
      }
    }
    return out.sort((a, b) => a.t - b.t).map(({ t: _t, ...x }) => x);
  }

  /**
   * People with a routine go where it says, step by step, but for the steps cancelled, the steps before a place
   * someone set, and the steps that find them elsewhere than the step before left them: whoever the GM or the
   * world took off their routine (chasing a sound, led away) is not pulled back by it. With `tell` (time
   * passing), the steps taken by someone already handed to the GM and seen by the player are said, with the
   * time of the last: the GM writes what the player sees and hears of it.
   */
  private updateRoutines(tell = false) {
    const view = new Set(this.inView());
    const seen = (from: string | undefined, to: string) => this.stepSeen(from, to, view);
    for (const c of this.mod.cast) {
      const st = this.s.people[c.id];
      if (!c.routine || !st?.alive) continue;
      // a routine held off (routine_unless): the steps that pass meanwhile are not taken once it is let go
      if (!this.conditions(undefined, c.routine_unless)) { st.placedAt = Math.max(st.placedAt ?? -1, this.s.time); continue; }
      const due = this.routineSteps(c, st).filter(r => r.t <= this.s.time && r.t > (st.placedAt ?? -1));
      const was = st.place;
      let taken: (typeof due)[number] | undefined;
      for (const step of due) {
        // a step that finds them elsewhere passes without them
        if (!this.samePlace(st.place, step.from)) { st.placedAt = step.t; continue; }
        Object.assign(st, { place: step.place, doing: step.doing, placedAt: step.t, sound: step.sound ? { text: step.sound, loud: step.loud } : undefined });
        for (const [k, v] of Object.entries(step.flags ?? {})) {
          if (this.s.flags[k] !== v && truthy(v)) this.s.flagTimes[k] = step.t;
          this.s.flags[k] = v;
        }
        taken = step;
      }
      if (taken && tell && this.s.known.includes(`人:${c.id}`) && seen(was, taken.place)) this.say(`【${this.now(taken.t)}】${this.label(c.id)}：${was && was !== taken.place ? `${was}→${taken.place}` : taken.place}。${taken.doing}`);
    }
  }

  // ———————————————————————————— places

  where(id = YOU): string | undefined { return this.s.people[id]?.place; }

  /**
   * What the player can hear now: the sounds of the others, and the sounds heard once in the last minutes
   * (SOUND_FADES), near enough for how loud they are (轻 the same room, 中 a room off, 响 two), by where
   * they come from. Not who makes them.
   */
  heard(): Array<{ place: string; text: string }> {
    const me = this.s.people[YOU];
    if (!me?.alive || this.s.phase !== 'play') return [];
    return this.heardAt(this.where(), YOU);
  }

  /** What someone standing in a place hears: everyone's sounds but their own, and the sounds heard once lately. */
  heardAt(here: string | undefined, self?: string): Array<{ place: string; text: string }> {
    if (!here) return [];
    const reach: Record<Loudness, number> = { 轻: 0, 中: 1, 响: 2 };
    const hops = new Map<string, number>([[here, 0]]);
    let edge = [here];
    for (let d = 1; d <= 2 && edge.length; d++) {
      const next: string[] = [];
      for (const id of edge) {
        const p = place(this.mod, id);
        if (p) for (const x of this.edges(p)) if (x.how !== '楼梯' && !hops.has(x.to.id)) { hops.set(x.to.id, d); next.push(x.to.id); }
      }
      edge = next;
    }
    const out: Array<{ place: string; text: string }> = [];
    const add = (at: string, text: string, loud: Loudness | undefined) => {
      const d = hops.get(at);
      if (d !== undefined && d <= reach[loud ?? '中'] && !out.some(o => o.place === at && o.text === text)) out.push({ place: at, text });
    };
    for (const [id, st] of Object.entries(this.s.people)) {
      if (id === self || !st.alive || !st.sound || !st.place) continue;
      add(st.place, st.sound.text, st.sound.loud);
    }
    for (const x of this.s.sounds ?? []) if (x.t <= this.s.time && this.s.time - x.t <= SOUND_FADES) add(x.place, x.text, x.loud);
    return out;
  }

  /** Sounds heard once, where they came from; the old ones are let go. */
  private hear(list: Array<{ at: string; text: string; loud?: Loudness }>) {
    const now = this.s.time;
    const kept = (this.s.sounds ?? []).filter(x => x.t <= now && now - x.t <= SOUND_FADES);
    for (const x of list) {
      const text = String(x.text ?? '').trim();
      if (!text) continue;
      const p = this.findPlace(String(x.at ?? ''));
      if (!p) { this.refuse(`没有叫「${x.at}」的地方，「${text}」没有标上。`); continue; }
      kept.push({ place: p.id, text, ...(x.loud ? { loud: x.loud } : {}), t: now });
    }
    this.s.sounds = kept.length ? kept.slice(-12) : undefined;
  }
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

  /** Whether a door in this state stops anyone from going through: the common states, and the module's own. */
  blocks(state: unknown): boolean {
    const v = String(state ?? '');
    return BLOCKING.has(v) || !!this.mod.doors?.blocking?.includes(v);
  }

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
        if (e.door && this.blocks(this.s.flags[e.door])) { blocked ||= `${e.door}${this.s.flags[e.door]}着`; continue; }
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
    const asked = withIds.map(w => this.resolve(w)).filter(w => w !== YOU);
    const party = [YOU, ...asked.filter(w => this.s.people[w]?.alive && this.where(w) === cur.id)];
    // said, not refused: the player goes all the same
    const left = asked.filter(w => !party.includes(w));
    if (left.length) {
      this.say(`【未执行】${left.map(w => `${this.label(w)}${!this.s.people[w] ? '不在这个副本里' : !this.s.people[w].alive ? '已经死了' : `在${this.where(w) ?? '别处'}，不和你在一处`}`).join('；')}：没有一起走。`);
    }
    for (const p of r.path.slice(1)) {
      if (p.enter && this.conditions(undefined, p.enter.unless)) {
        this.say(`【${p.id}】${p.enter.text}`);
        // a deadly place ends the move there, whether on the way or where it was going
        if (p.enter.kill) {
          for (const who of party) Object.assign(this.state(who), { place: p.id, placedAt: this.s.time });
          for (const who of party) if (this.befalls(who, p.enter)) this.kill(who, `死在${p.id}`);
          return this.afterDeaths();
        }
      }
    }
    for (const who of party) Object.assign(this.state(who), { place: to.id, placedAt: this.s.time, doing: undefined });
    if (!this.s.seen.includes(to.id)) this.s.seen.push(to.id);
    const via = r.path.length > 2 ? `（经过${r.path.slice(1, -1).map(p => p.id).join('、')}）` : '';
    this.say(`${party.map(p => this.label(p)).join('、')}到了${to.id}${via}${r.minutes ? `，用了${r.minutes}分钟` : ''}。`);
    this.advance(r.minutes);
    this.log('到达', to.id);
    this.say(this.describe(to.id));
    for (const p of r.path.slice(1)) this.arrived(p.id);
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
    const lines = [`【${p.name ?? p.id}】${this.text(p.desc)}${this.isDark(p) ? '（很黑）' : ''}`];
    if (p.night && this.isNight()) lines.push(`夜里：${this.text(p.night)}`);
    const ways = this.edges(p).map(e => `${e.to.id}${e.door ? `（${e.door}：${String(this.s.flags[e.door] ?? '关')}）` : ''}${e.gate ? '（门禁）' : ''}${e.minutes ? `·${e.minutes}分钟` : ''}`);
    if (ways.length) lines.push(`能去：${ways.join('、')}`);
    const things = (p.things ?? []).filter(t => this.conditions(t.if)).map(t => t.id);
    if (things.length) lines.push(`能查看：${things.join('、')}（里面有什么，用 look 查看了才知道）`);
    const items = this.itemsIn(p.id).filter(id => !this.carrying(id));
    if (items.length) lines.push(`看得到的东西：${items.map(id => `${id}${this.itemSpot(id)}`).join('、')}`);
    if (p.hide) lines.push(`能藏：${p.hide}`);
    const here = Object.entries(this.s.people).filter(([pid, st]) => pid !== YOU && st.place === p.id);
    if (here.length) lines.push(`在这里：${here.map(([pid, st]) => `${this.label(pid)}${this.shown(pid) !== pid ? `（玩家还不知道名字，称呼「${this.shown(pid)}」）` : ''}${st.alive ? (st.doing ? `（${st.doing}）` : '') : '（尸体）'}`).join('、')}`);
    if (p.id === this.where()) this.sight();
    if (p.gm) lines.push(`（提示：${p.gm}）`);
    return lines.join('\n');
  }

  /**
   * Looks at one entity: a thing of the current place, an item the player can see here, or one they carry.
   * Its text, what shows of it for this player (its details, its picture), what lies on and in it, the clues.
   */
  look(name: string) {
    const p = place(this.mod, this.where() ?? '');
    const things = (p?.things ?? []).filter(x => this.conditions(x.if));
    const items = [...new Set([...(p ? this.itemsIn(p.id) : []), ...this.items().map(h => h.id)])];
    const t = things.find(x => x.id === name || x.name === name);
    const it = t ? undefined : items.find(x => x === name);
    const ft = t || it ? undefined : fuzzy(things, name, x => [x.id, x.name ?? '']);
    const fi = t || it || ft ? undefined : fuzzy(items, name, x => [x]);
    if (p && (t ?? ft)) return this.lookThing(p, (t ?? ft)!);
    if (it ?? fi) return this.lookItem((it ?? fi)!);
    return this.refuse(`${p?.id ?? '这里'}没有「${name}」可以查看。${things.length || items.length ? `能查看：${[...things.map(x => x.id), ...items].join('、')}` : ''}`);
  }

  private lookThing(p: Place, t: Thing) {
    this.say(`【${t.id}】${this.text(t.desc)}`);
    const key = `${p.id}/${t.id}`;
    if (!this.s.looked!.includes(key)) this.s.looked!.push(key);
    this.tellOf(t.details, t.doc, this.at(t.id));
    if (t.rules_here) {
      const carved = (this.mod.rules ?? []).filter(r => asList(r.at).includes(t.id) && this.ruleVisible(r));
      for (const r of carved) {
        this.say(`刻字：「${r.text}」${this.ruleNote(r)}`);
        this.foundRule(r, this.at(t.id));
      }
      if (!carved.length) this.say('刻痕很乱，认不出写了什么。');
    }
    if (t.view) this.say(this.viewOf(t.view));
    for (const c of asList(t.clues)) this.addClue(c, this.at(t.id));
    const on = [...(t.on ?? []), ...(t.items ?? [])].filter(id => this.seesItem(id, p.id));
    if (on.length) this.say(`上面有：${on.join('、')}`);
    if (t.in?.length) {
      const inside = t.in.filter(id => this.seesItem(id, p.id));
      this.say(t.closed && !(this.s.opened ?? []).includes(key) ? '关着，看不到里面：要打开（变动的 open）。' : inside.length ? `里面有：${inside.join('、')}` : '里面是空的。');
    }
    if (t.hide) this.say(`能藏人：${t.hide}`);
    this.actsLine(t.acts);
    if (t.gm) this.say(`（提示：${t.gm}）`);
  }

  /** A place seen from afar (through a thing's `view`): how it looks now, who is there and what they do. */
  private viewOf(id: string): string {
    const v = place(this.mod, id);
    if (!v) return '';
    const there = Object.entries(this.s.people).filter(([pid, st]) => pid !== YOU && st.place === v.id);
    for (const [, st] of there) st.last = { place: v.id, t: this.now() };
    const who = there.map(([pid, st]) => `${this.label(pid)}${this.shown(pid) !== pid ? `（玩家还不知道名字，称呼「${this.shown(pid)}」）` : ''}${st.alive ? (st.doing ? `（${st.doing}）` : '') : '（尸体）'}`);
    return `看出去是${v.name ?? v.id}：${this.text(v.desc)}${this.isDark(v) ? '（很黑）' : ''}${who.length ? `\n在那里：${who.join('、')}` : '\n那里没有人。'}`;
  }

  private lookItem(id: string) {
    const def = itemDef(this.data, this.s.module, id);
    this.say(`【${id}】${def ? this.text(def.desc) : '（资料里没有它，照故事写）'}`);
    if (!this.s.looked!.includes(`物:${id}`)) this.s.looked!.push(`物:${id}`);
    this.tellOf(def?.details, def?.doc, this.at(id));
    if (def?.take === false) this.say('拿不走。');
    if (def?.clue) this.addClue(def.clue, this.at(id));
    this.actsLine(def?.acts, def?.phone);
    if (def?.gm) this.say(`（提示：${def.gm}）`);
  }

  /** The details of an entity that show for this player (with the clues found in them), and its picture's text, the marks in words. */
  private tellOf(details: Detail[] | undefined, doc: Doc | undefined, at: string) {
    for (const d of details ?? []) {
      if (d.if && !this.ok(d.if)) continue;
      this.say(this.text(d.text));
      for (const c of d.clues ?? []) this.addClue(c, at);
    }
    if (doc && (!doc.if || this.ok(doc.if))) this.say(`上面写着：${docWords(this.text(doc.text))}`);
  }

  /** Opens a closed thing of the current place: what is inside comes into sight. */
  open(name: string) {
    const p = place(this.mod, this.where() ?? '');
    const list = (p?.things ?? []).filter(x => x.closed && this.conditions(x.if));
    const t = list.find(x => x.id === name || x.name === name) ?? fuzzy(list, name, x => [x.id, x.name ?? '']);
    if (!p || !t) return this.refuse(`这里没有关着的「${name}」可以打开。${list.length ? `能打开：${list.map(x => x.id).join('、')}` : ''}`);
    const key = `${p.id}/${t.id}`;
    if (!(this.s.opened ??= []).includes(key)) this.s.opened.push(key);
    if (!this.s.looked!.includes(key)) this.s.looked!.push(key);
    const inside = (t.in ?? []).filter(id => this.seesItem(id, p.id));
    this.say(`打开了${t.id}。${inside.length ? `里面有：${inside.join('、')}` : '里面是空的。'}`);
  }

  // ———————————————————————————— acts

  /** The acts there are in a place for someone, and of what: its things', the items seen there and the ones they carry. */
  private actsAt(placeId: string, who: string): Array<{ on: string; act: Exclude<Act, string> }> {
    const out: Array<{ on: string; act: Exclude<Act, string> }> = [];
    for (const t of (place(this.mod, placeId)?.things ?? []).filter(x => this.conditions(x.if))) for (const a of actList(t.acts)) out.push({ on: t.id, act: a });
    const carried = (this.s.carry[who]?.items ?? this.s.people[who]?.items ?? []).map(h => h.id);
    for (const id of new Set([...this.itemsIn(placeId), ...carried])) {
      const def = itemDef(this.data, this.s.module, id);
      for (const a of actList(def?.acts, def?.phone)) out.push({ on: id, act: a });
    }
    return out;
  }

  /** The acts of an entity as the GM is told of them on looking: the ones whose condition holds, by what they are called. */
  private actsLine(list: Act[] | undefined, phone?: boolean) {
    const can = actList(list, phone).filter(a => !a.if || this.ok(a.if)).map(a => a.text);
    if (can.length) this.say(`能做：${can.join('、')}（做了用变动的 acts 记下）`);
  }

  /** What someone can do to a person where they are, by name: their own actions before the ones anyone has. */
  private actions(id: string): Record<string, Tree> {
    return { ...this.data.roles.actions, ...(this.profile(id) as Character | undefined)?.actions, ...this.def(id)?.actions };
  }

  /**
   * Someone did something: an act of a thing or an item where they are (or of one they carry), or one of
   * their actions on a person (攻击), who must be where they are. Its tree is walked (tree.ts) and what came
   * of it carried out and told; of a thing's act nothing is told when it brings nothing about.
   */
  act(name: string, on?: string, whoName?: string, number?: string) {
    const who = whoName ? this.resolve(whoName) : YOU, st = this.s.people[who];
    if (!st) return this.refuse(`没有「${whoName}」这个人。`);
    if (!st.alive) return this.refuse(`${this.label(who)}已经死了。`);
    const here = st.place;
    const mine = this.actions(who), action = Object.keys(mine).find(k => norm(k) === norm(name));
    if (action) {
      const target = on ? this.resolve(on) : undefined, ts = target ? this.s.people[target] : undefined;
      if (!target || !ts) return this.refuse(on ? `没有「${on}」这个人。` : `${this.label(who)}的「${action}」要写对谁做（on）。`);
      if (target === who) return this.refuse(`「${action}」是对别人做的。`);
      if (!ts.alive) return this.refuse(`${this.label(target)}已经死了。`);
      if (!here || ts.place !== here) return this.refuse(`${this.label(who)}在${here ?? '别处'}，${this.label(target)}在${ts.place ?? '别处'}：不在同一个地方，${action}不到。`);
      return this.bringAbout(mine[action], who, target, here, `${this.label(who)}${action}${this.label(target)}`, action);
    }
    const list = here ? this.actsAt(here, who) : [];
    const of = on ? list.filter(x => norm(x.on) === norm(on)) : list;
    const found = of.find(x => norm(x.act.text) === norm(name)) ?? fuzzy(of, name, x => [x.act.text]);
    if (!here || !found) {
      const can = list.map(x => `${x.on}：${x.act.text}`);
      const onPeople = Object.keys(mine);
      return this.refuse(`${this.label(who)}在${here ?? '别处'}，${on ? `${on}上` : '那里'}没有「${name}」可做。${can.length ? `能做的：${can.join('、')}` : ''}${onPeople.length ? `${can.length ? '；' : ''}对人能做的：${onPeople.join('、')}（on 写对谁）` : ''}`);
    }
    this.bringAbout(treeOf(found.act.does), who, undefined, here, undefined, undefined, number);
  }

  /**
   * Walks a behavior's tree for the one who did it, and the one it was done to if any, and carries out what
   * came of it. `said`: what was done, for an action on a person, told with what came of it. `dialed`: the
   * number, for 拨号. The world's (hush) is kept for its reply; where the player sees it, the GM is told too.
   */
  private bringAbout(tree: Tree, who: string, target: string | undefined, here: string, said?: string, action?: string, dialed?: string) {
    this.acting = this.hush;
    this.aloud = this.hush && !!this.s.people[YOU]?.alive && this.inView().includes(here);
    try {
      this.comeOf(tree, who, target, here, said && `【${here}】${said}`, action, dialed);
    } catch (err) {
      // an expression of the data that cannot be read, an action it names that no one has
      this.refuse(`资料有误：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.acting = this.aloud = false;
    }
  }

  /**
   * What comes of a tree, carried out and told; and of the action that follows it (Outcome.next), the same
   * way. `head`: what was done, told with what came of it (an action on a person, a check); without one (a
   * thing's act) only the outcome's own text is told. `dialed`: the number, for a case's `dialed`. What the
   * cases marked `also` bring about is carried out first. Returns the outcome, if any.
   */
  private comeOf(tree: Tree, who: string, target: string | undefined, here: string, head?: string | ((rolls: Roll[], o?: Outcome) => string), action?: string, dialed?: string): Outcome | undefined {
    // a number of one side, or of anyone by name
    const num: Lookup = (side, name) => {
      const id = side === '自己' ? who : side === '目标' ? target : this.someone(side);
      if (id === undefined) return undefined;
      return name === '生命' ? this.life(id) : this.data.roles.attributes.some(a => a.id === name) ? this.attr(id, name) : undefined;
    };
    const rolls: Roll[] = [], also: Outcome[] = [];
    const o = this.walk(tree, { who, here, num, rolls, also, dialed });
    for (const x of also) this.carryOut(x, who, target, here, num);
    const said = typeof head === 'function' ? head(rolls, o) : head;
    if (said && !o) this.say(`${said}：没有引出什么。`);
    if (o) this.carryOut(o, who, target, here, num, said, action);
    return o;
  }

  /** Someone by name, when there is such a person. */
  private someone(name: string): string | undefined {
    const id = this.resolve(name);
    return this.s.people[id] ? id : undefined;
  }

  /** An outcome carried out and told (comeOf): `said` and `action` as there. */
  private carryOut(o: Outcome, who: string, target: string | undefined, here: string, num: Lookup, said?: string, action?: string) {
    const to = !o.to ? target ?? who : o.to === '自己' ? who : o.to === '目标' ? target ?? who : this.someone(o.to);
    if (to === undefined) throw new Error(`没有「${o.to}」这个人`);
    const at = this.s.people[to]?.place ?? here;
    const lost = o.damage === undefined ? undefined : calc(o.damage, num);
    // an action on a person of the player's side, or by one of them, goes into the record, by the names the player knows
    if (action && target && (this.ours(who) || this.ours(target))) {
      this.log(action, `${this.shown(who)} → ${this.shown(target)}${o.text ? `：${o.text.trim().replace(/。$/, '')}` : ''}${lost !== undefined && lost < 1 ? '，没有受伤' : ''}`);
    }
    if (o.flags) this.setFlags(o.flags);
    if (o.text) this.say(said ? `${said}：${this.text(o.text)}` : `【${here}】${this.text(o.text)}`);
    else if (said) this.say(`${said}。`);
    if (o.gm) this.say(`（提示：${this.text(o.gm.trim())}）`);
    if (lost !== undefined) {
      if (lost >= 1) this.hurt(to, lost);
      else this.say(`${this.label(to)}没有受伤。`);
    }
    if (o.pollution) this.pollute(to, o.pollution);
    if (o.track) for (const [k, v] of Object.entries(o.track)) this.addTrack(to, k, v);
    if (o.lose) this.drop(o.lose, 1, to);
    if (o.die) this.kill(to, at ? `死在${at}` : '死了');
    if (o.next) {
      const doer = this.resolve(o.next.who), ds = this.s.people[doer];
      const theirs = this.actions(doer), next = Object.keys(theirs).find(k => norm(k) === norm(o.next!.act));
      if (!ds) throw new Error(`没有「${o.next.who}」这个人`);
      if (!next) throw new Error(`${doer}没有「${o.next.act}」这个行为`);
      if (doer === to || !this.s.people[to]?.alive) return;
      if (!ds.alive || !at || ds.place !== at) this.say(`${this.label(doer)}不在${this.label(to)}身边，没有${next}（${next}的人要和对方在同一个地点）。`);
      else this.comeOf(theirs[next], doer, to, at, `【${at}】${this.label(doer)}${next}${this.label(to)}`, next);
    }
  }

  /**
   * The outcome of a tree: of its first case whose conditions all hold, which may be a tree again. For the
   * cases by chance of one tree a single d100 is rolled, and each takes the next share of the hundred as it is
   * come to: 45 then 20 are 1–45 and 46–65, the rest falling to what comes after. A case marked `also` that
   * holds puts what it brings about in `also`, and the cases after it are tried as though it had not held.
   */
  private walk(tree: Tree, w: { who: string; here: string; num: Lookup; rolls: Roll[]; also: Outcome[]; dialed?: string }): Outcome | undefined {
    const { who, here, num, rolls } = w;
    let rolled: Roll | undefined, taken = 0;
    const digits = (n: unknown) => String(n).replace(/[^\d*#]/g, '');
    const holds = (c: Tree[number]) => !(c.who?.length && !c.who.map(x => this.resolve(x)).includes(who))
      && !(c.dialed?.length && !(w.dialed && c.dialed.some(n => digits(n) === digits(w.dialed))))
      && this.conditions(c.if, c.unless) && !(c.test !== undefined && !(calc(c.test, num) > 0));
    const share = (c: Tree[number]) => Math.max(0, Math.round(calc(c.chance!, num)));
    for (const [i, c] of tree.entries()) {
      if (!holds(c)) continue;
      if (c.by && !this.comes(c.by, here, false)) continue;
      if (c.also) {
        if (c.chance !== undefined) throw new Error('写了 also 的一条不能有 chance');
        if (c.by) this.comes(c.by, here, true);
        const o = Array.isArray(c.then) ? this.walk(c.then, w) : c.then;
        if (o) w.also.push(o);
        continue;
      }
      if (c.chance !== undefined) {
        if (!rolled) rolls.push(rolled = { roll: 1 + Math.floor(Math.random() * 100), shares: [] });
        rolled.shares.push(share(c));
        taken += rolled.shares.at(-1)!;
        if (rolled.roll > taken) continue;
      }
      if (c.by) this.comes(c.by, here, true);
      // the shares of the cases by chance after the one taken too: what is shown of the roll is all it was rolled against
      if (rolled) for (const d of tree.slice(i + 1)) if (d.chance !== undefined && !d.by && !d.also && holds(d)) rolled.shares.push(share(d));
      return Array.isArray(c.then) ? this.walk(c.then, w) : c.then;
    }
    return undefined;
  }

  /**
   * Whether someone alive can get to a place the way anyone could: no locked door between, a climb of their
   * own does not count. With `go`, they are there.
   */
  private comes(name: string, here: string, go: boolean): boolean {
    const by = this.resolve(name), bs = this.s.people[by];
    const from = bs?.alive && bs.place ? place(this.mod, bs.place) : undefined, to = place(this.mod, here);
    const r = from && to ? this.route(from, to) : null;
    if (!r || !('path' in r)) return false;
    if (go) Object.assign(bs, { place: here, placedAt: this.s.time, doing: undefined, sound: undefined });
    return true;
  }

  // ———————————————————————————— where the items are

  /** Where the data puts an item: on or in a thing of a place. */
  private home(id: string): { place: string; thing?: string; how?: 'on' | 'in' } | undefined {
    for (const p of places(this.mod)) {
      if (p.items?.includes(id)) return { place: p.id };
      for (const t of p.things ?? []) {
        if ([...(t.on ?? []), ...(t.items ?? [])].includes(id)) return { place: p.id, thing: t.id, how: 'on' };
        if ((t.in ?? []).includes(id)) return { place: p.id, thing: t.id, how: 'in' };
      }
    }
    return undefined;
  }

  /** Where an item lies now, unless it has been taken: on or in a thing, or on the floor of a place. */
  itemAt(id: string): { place: string; thing?: string; how?: 'on' | 'in' } | undefined {
    const moved = this.s.moved?.[id];
    if (moved !== undefined) return moved ? { place: moved } : undefined;
    return this.home(id);
  }

  /** " (在案板上)": where an item the player can see lies. */
  itemSpot(id: string): string {
    const at = this.itemAt(id);
    return at?.thing ? `（在${at.thing}${at.how === 'in' ? '里' : '上'}）` : at ? '（在地上）' : '';
  }

  carrying(id: string, who = YOU): boolean { return !!(this.s.carry[who]?.items ?? this.s.people[who]?.items)?.some(h => h.id === id); }

  /** Whether the player can see an item in a place: on the floor or on a thing; in one looked into (and opened, when it is closed). */
  seesItem(id: string, placeId: string): boolean {
    const at = this.itemAt(id);
    if (!at || at.place !== placeId) return false;
    const p = place(this.mod, at.place), t = at.thing ? thing(p, at.thing) : undefined;
    if (t && !this.conditions(t.if)) return false;
    if (!at.thing || at.how === 'on') return true;
    const key = `${at.place}/${at.thing}`;
    return (this.s.looked ?? []).includes(key) && (!t?.closed || (this.s.opened ?? []).includes(key));
  }

  /** The items the player can see in a place. */
  itemsIn(placeId: string): string[] {
    const p = place(this.mod, placeId);
    if (!p) return [];
    const ids = new Set<string>(p.items ?? []);
    for (const t of p.things ?? []) for (const id of [...(t.on ?? []), ...(t.items ?? []), ...(t.in ?? [])]) ids.add(id);
    for (const [id, at] of Object.entries(this.s.moved ?? {})) if (at === placeId) ids.add(id);
    return [...ids].filter(id => this.seesItem(id, placeId));
  }

  /**
   * Someone gets an item: handed over by another (`from`), else picked up where they are: for the player, one
   * they can see there; for anyone else, one lying there. One the data does not place anywhere, as the story gives it.
   */
  private pick(t: { item: string; qty?: number; note?: string; who?: string; from?: string }) {
    const who = t.who ? this.resolve(t.who) : YOU, qty = t.qty ?? 1;
    if (who !== YOU && !this.s.people[who]) return this.refuse(`没有叫「${t.who}」的人，「${t.item}」没有记上。`);
    const mark = (id: string) => { if (who === YOU && !this.s.looked!.includes(`物:${id}`)) this.s.looked!.push(`物:${id}`); };
    if (t.from) {
      const giver = this.resolve(t.from);
      if (giver !== YOU && !this.s.people[giver]) return this.refuse(`没有叫「${t.from}」的人，「${t.item}」没有记上。`);
      if (giver === who) return;
      const list = this.holdings(giver), h = list.find(x => x.id === t.item) ?? fuzzy(list, t.item, x => [x.id]);
      if (!h || h.qty < qty) return this.refuse(`${this.label(giver)}身上没有${qty > 1 ? `${qty}个` : ''}「${t.item}」。`);
      const { id, from, note } = h;
      this.drop(id, qty, giver, false);
      mark(id);
      return this.take(id, qty, t.note ?? note, from ?? null, true, who);
    }
    const here = (who === YOU ? this.where() : this.s.people[who].place) ?? '';
    const seen = who === YOU ? this.itemsIn(here) : this.itemsLying(here);
    const id = seen.find(x => x === t.item) ?? fuzzy(seen, t.item, x => [x]) ?? t.item;
    if (itemDef(this.data, this.s.module, id)?.take === false) return this.refuse(`${id}拿不走。`);
    const at = this.itemAt(id);
    if (at && !seen.includes(id)) return this.refuse(who === YOU ? `这里看不到「${id}」。` : `${this.label(who)}那里没有「${id}」。`);
    if (at) (this.s.moved ??= {})[id] = '';
    mark(id);
    this.take(id, qty, t.note, this.s.module, true, who);
  }

  /** The items lying in a place, seen or not: what someone there can pick up. */
  private itemsLying(placeId: string): string[] {
    const p = place(this.mod, placeId);
    if (!p) return [];
    const ids = new Set<string>(p.items ?? []);
    for (const t of p.things ?? []) for (const id of [...(t.on ?? []), ...(t.items ?? []), ...(t.in ?? [])]) ids.add(id);
    for (const [id, at] of Object.entries(this.s.moved ?? {})) if (at === placeId) ids.add(id);
    return [...ids].filter(id => this.itemAt(id)?.place === placeId);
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
    return `（提示：${r.gm.trim()}）`;
  }

  /** The key a clue is kept under: its id, or "·text" for one the GM wrote down. */
  clueKey(id: string): string {
    const c = (this.mod.clues ?? []).find(x => x.id === id || x.name === id);
    return c?.id ?? `·${id}`;
  }

  addClue(id: string, at = this.at()) {
    const c = (this.mod.clues ?? []).find(x => x.id === id || x.name === id);
    // a module with data has its clues listed: what is not among them is not a clue the player found
    if (!c && this.mod.id !== IMPROVISED && this.mod.clues?.length) {
      return this.refuse(`没有叫「${id}」的线索。线索在查看、交谈的结果里由工具给出，照那里的名字记。`);
    }
    const key = this.clueKey(id);
    this.teach(key);
    if (this.s.clues.includes(key)) return;
    this.s.clues.push(key);
    this.s.found![key] = { at, t: this.now() };
    if (c) this.say(`【线索·${c.name ?? c.id}】${c.text.trim()}${c.gm ? `（提示：${c.gm.trim()}）` : ''}`);
    else this.say(`【记下】${id}`);
    this.log('线索', c?.name ?? id);
  }

  // ———————————————————————————— things carried

  items(id = YOU): Holding[] { return (this.s.carry[id] ??= { money: 0, income: 0, items: [], fedAt: this.s.clock, pollution: 0, memories: [] }).items; }

  /** What someone carries: a resident's things (the player's included), else what they have in this module. */
  holdings(id = YOU): Holding[] {
    return id === YOU || this.s.carry[id] ? this.items(id) : (this.state(id).items ??= []);
  }

  /** Puts what the data says someone carries in their hands, quietly: their own things (`from` null) or a module's. */
  private equip(id: string, list: Character['items'], from: string | null) {
    for (const x of list ?? []) {
      const { item, qty = 1, note } = typeof x === 'string' ? { item: x } as { item: string; qty?: number; note?: string } : x;
      const def = itemDef(this.data, from ?? undefined, item);
      this.holdings(id).push({ id: item, qty, ...(note ? { note } : {}), ...(from ? { from } : {}), ...(def?.weapon ? { weapon: true } : {}), ...(def?.meal ? { meal: true } : {}) });
    }
  }

  /** Someone gets an item; `from` is the module it belongs to (null: their own, it goes everywhere with them). */
  take(item: string, qty = 1, note?: string, from: string | null = this.s.module, record = true, who = YOU) {
    const list = this.holdings(who), def = itemDef(this.data, this.s.module, item);
    const have = list.find(h => h.id === item && (h.from ?? null) === from);
    if (have) have.qty += qty;
    else list.push({ id: item, qty, note, ...(from ? { from } : {}), got: `${who === YOU ? this.at() : this.s.people[who]?.place ?? ''}　${this.now()}`, ...(def?.weapon ? { weapon: true } : {}), ...(def?.meal ? { meal: true } : {}) });
    this.say(`${who === YOU ? '' : this.label(who)}拿到：${item}×${qty}`);
    if (who !== YOU) return;
    if (record) this.log('获得', `${item}${qty > 1 ? `×${qty}` : ''}`);
    if (def?.clue) this.addClue(def.clue);
  }

  /** Someone uses up, throws away or puts down an item; put down (`put`), it lies on the floor where they stand. */
  drop(item: string, qty = 1, who = YOU, put = true): boolean {
    if (who !== YOU && !this.s.people[who]) { this.refuse(`没有叫「${who}」的人。`); return false; }
    const list = this.holdings(who), h = list.find(x => x.id === item) ?? fuzzy(list, item, x => [x.id]);
    if (!h || h.qty < qty) { this.refuse(`${who === YOU ? '你' : this.label(who)}身上没有${qty > 1 ? `${qty}个` : ''}「${item}」。`); return false; }
    h.qty -= qty;
    if (!h.qty) list.splice(list.indexOf(h), 1);
    const here = who === YOU ? this.where() : this.s.people[who].place;
    if (put && !h.qty && here && this.s.phase === 'play' && place(this.mod, here)) (this.s.moved ??= {})[h.id] = here;
    this.say(`${who === YOU ? '' : this.label(who)}少了：${h.id}×${qty}`);
    if (who === YOU) this.log('失去', `${h.id}${qty > 1 ? `×${qty}` : ''}`);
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
    let id = this.resolve(who), c = this.s.carry[id];
    // the model may name the food instead of the one who ate it: the player ate it
    const food = c ? undefined : this.s.carry[YOU]?.items.find(h => h.id === who);
    if (food) { id = YOU; c = this.s.carry[YOU]; }
    if (!c) return this.refuse(`${who}的饥饿不由工具记录。eat 写吃饭的人，比如「${this.label(YOU)}」。`);
    const meal = food ?? c.items.find(h => h.meal);
    if (meal) { meal.qty -= 1; if (!meal.qty) c.items.splice(c.items.indexOf(meal), 1); }
    if (food && !food.meal) return this.say(`${this.label(id)}吃了${food.id}，不顶饱。`);
    c.fedAt = this.s.clock;
    this.say(`${this.label(id)}吃了一顿饱饭${meal ? `（${meal.id}）` : ''}，不饿了。`);
  }

  // ———————————————————————————— people's changes

  label(id: string): string { return id === YOU ? (this.s.player?.name ?? '你') : id; }

  changePerson(ch: PeopleChange) {
    const id = this.resolve(ch.id), st = this.state(id);
    // With the player dead, what the GM decides off the page keeps to the map: a player cannot leave it (only
    // an ending, which the engine carries out, gets anyone out), a deadly place kills whoever is sent there,
    // and the dead stay dead.
    const offPage = this.waiting || this.hush;
    if (ch.place !== undefined) {
      const to = ch.place && this.mod.id !== IMPROVISED ? place(this.mod, ch.place) : undefined;
      if (ch.place && this.mod.id !== IMPROVISED && !to && ch.place !== '楼外' && ch.place !== '不在场') {
        this.refuse(`没有叫「${ch.place}」的地方（要让人离开就写“不在场”）。`);
      } else if (!to && !this.inHub && this.mod.id !== IMPROVISED && (id === YOU || this.players().includes(id))) {
        // a player leaves a module only by an ending, which the engine carries out
        this.refuse(`${this.label(id)}是玩家，离不开这里：只有结局能让人出去，结局到了工具会报出。`);
      } else {
        // kept by its id, whatever name it was given by
        Object.assign(st, { place: ch.place === '不在场' ? undefined : to?.id ?? ch.place, placedAt: this.s.time, doing: ch.doing });
        if (offPage && st.alive && to?.enter?.kill && this.befalls(id, to.enter) && this.conditions(undefined, to.enter.unless)) {
          this.say(`【${to.id}】${to.enter.text}`);
          this.kill(id, `死在${to.id}`);
        }
      }
    } else if (ch.doing !== undefined) st.doing = ch.doing;
    if (ch.sound !== undefined) st.sound = ch.sound ? { text: ch.sound, loud: ch.loud } : undefined;
    else if (ch.place !== undefined || ch.doing !== undefined) st.sound = undefined;
    if (ch.cancel !== undefined) this.cancelSteps(id, ch.cancel);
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
    // a damage written below zero is a healing
    const heal = (ch.heal ?? 0) + (ch.damage && ch.damage < 0 ? -ch.damage : 0);
    if (heal > 0) this.heal(id, heal);
    if (ch.damage && ch.damage > 0) this.hurt(id, ch.damage);
    if (ch.track) for (const [k, v] of Object.entries(ch.track)) this.addTrack(id, k, v);
    if (ch.pollution) this.pollute(id, ch.pollution);
    if (ch.money) {
      const c = this.s.carry[id];
      // income is the endings' (end), which the engine settles: a balance only goes down otherwise
      if (c && ch.money > 0) this.refuse(`${this.label(id)}的余额只在副本结局结算时增加，没有别的进账。`);
      else if (c) { c.money = Math.max(0, c.money + ch.money); this.say(`${this.label(id)}余额${ch.money}，现在${c.money}元。`); }
    }
    if (ch.alive === false && st.alive) this.kill(id, '死了');
    if (ch.alive === true && !st.alive && offPage) this.refuse(`${this.label(id)}已经死了，死人不会再活过来。`);
    else if (ch.alive === true && !st.alive) { st.alive = true; if (st.life !== undefined && st.life < 1) st.life = 1; this.say(`${this.label(id)}还活着。`); }
  }

  /**
   * Cancels steps of someone's routine before their time: the person's reactions take them off it. Their times
   * as the data writes them, or 全部 for every step still to come; a step past, or not in the routine, is refused.
   */
  cancelSteps(id: string, cancel: string[] | string) {
    const st = this.state(id), steps = person(this.mod, id)?.routine ?? [];
    if (!steps.length) return this.refuse(`${this.label(id)}没有作息，没有可取消的。`);
    const at = (x: string) => { try { return parseTime(x); } catch { return NaN; } };
    const ahead = steps.filter(r => at(r.at) > this.s.time);
    const asked = asList(cancel).map(String);
    const picked: string[] = [];
    for (const x of asked) {
      if (x === '全部') { picked.push(...ahead.map(r => r.at)); continue; }
      const r = steps.find(r => at(r.at) === at(x));
      if (!r) { this.refuse(`${this.label(id)}的作息里没有${x}这一步。作息：${steps.map(y => y.at).join('、')}`); continue; }
      if (st.cancelled?.includes(r.at)) { picked.push(r.at); continue; }
      if (!ahead.includes(r)) { this.refuse(`${this.label(id)}${r.at}的作息已经到点，取消不了。`); continue; }
      picked.push(r.at);
    }
    const fresh = [...new Set(picked)].filter(t => !st.cancelled?.includes(t));
    const already = [...new Set(picked)].filter(t => st.cancelled?.includes(t));
    if (already.length) this.say(`${this.label(id)}：${already.join('、')}的作息已经取消了。`);
    if (!fresh.length) return;
    st.cancelled = [...(st.cancelled ?? []), ...fresh];
    this.say(`${this.label(id)}：${fresh.join('、')}的作息取消了。`);
  }

  /** The most life someone has: what their data says, LIFE when it says nothing. */
  maxLife(id: string): number {
    const v = Number(this.def(id)?.life ?? (this.profile(id) as Character | undefined)?.life);
    return v > 0 ? v : LIFE;
  }
  /** The life someone has left. */
  life(id: string): number {
    const max = this.maxLife(id);
    return Math.max(0, Math.min(max, this.s.people[id]?.life ?? max));
  }
  /** How badly someone is hurt, by the share of their life left: the entry of the data's list, and its place in it (0: unhurt). */
  wound(id: string): { n: number; id: string; factor: number; effect: string } {
    const list = this.data.roles.condition.wounds, left = (this.life(id) / this.maxLife(id)) * 100;
    const i = list.findIndex(w => left >= w.from), n = i < 0 ? list.length - 1 : i;
    return { n, ...list[n] };
  }
  /** An attribute as the data has it: the player's or a companion's profile, the cast's, else an ordinary person's. */
  rawAttr(id: string, attr: string): number {
    return this.profile(id)?.attributes[attr] ?? this.def(id)?.attributes?.[attr] ?? this.data.roles.ordinary;
  }
  /**
   * An attribute as their state leaves it, which is what checks and the behaviors' trees count with: 体魄 and
   * 身手 times the wound's factor, less the penalty when weak from hunger; 心志 less the penalty when polluted.
   */
  attr(id: string, attr: string): number {
    const c = this.s.carry[id], penalty = this.data.roles.check.penalty;
    let v = this.rawAttr(id, attr);
    if (BODY.includes(attr)) v = Math.round(v * this.wound(id).factor) - (c && this.hunger(id) >= 4 ? penalty : 0);
    else if (attr === '心志' && (c?.pollution ?? 0) >= 50) v -= penalty;
    return Math.max(0, v);
  }

  /** Someone loses life: at none they die. */
  hurt(id: string, damage: number) {
    const st = this.state(id), lost = Math.round(damage);
    if (!st.alive || !(lost > 0)) return;
    const before = this.life(id), after = Math.max(0, before - lost);
    st.life = after;
    if (this.aloud) this.toldOf.add(id);
    if (!after) { this.say(`${this.label(id)}：生命 ${before}→0。`); return this.kill(id, '伤重死去'); }
    const w = this.wound(id);
    this.say(`${this.label(id)}：生命 ${before}→${after}（${w.id}）。`);
    if (this.ours(id)) this.log('受伤', `${this.shown(id)}：生命 ${before}→${after}（${w.id}）`);
  }

  /** Someone gets life back, up to what they can have. */
  heal(id: string, amount: number) {
    const st = this.state(id), before = this.life(id), after = Math.min(this.maxLife(id), before + Math.round(amount));
    if (!st.alive || after <= before) return;
    st.life = after;
    this.say(`${this.label(id)}：生命 ${before}→${after}（${this.wound(id).id}）。`);
  }

  /** The player and the teammates: whose wounds and deaths go into the player's record. */
  private ours(id: string): boolean { return id === YOU || !!this.s.carry[id] || this.teammates().includes(id); }

  /** Whether what a place does to those who enter it befalls this person: with `who: players`, only the player and the teammates. */
  private befalls(id: string, enter: { who?: string }): boolean { return enter.who !== 'players' || id === YOU || this.teammates().includes(id); }

  kill(id: string, how: string) {
    const st = this.state(id);
    if (!st.alive) return;
    st.alive = false;
    st.doing = undefined;
    st.sound = undefined;
    if (id === YOU) this.youDied = true;
    if (this.aloud) this.toldOf.add(id);
    this.say(`【死亡】${this.label(id)}${how}。`);
    if (this.ours(id) && (id === YOU || this.s.people[YOU]?.alive !== false)) this.log('死亡', `${this.shown(id)}${how}`);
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

  /** The player is dead in a loop module and other players live: what is left is decided off the page. */
  get waiting(): boolean {
    return this.s.phase === 'play' && !!this.mod.loop && !!this.s.people[YOU] && !this.s.people[YOU].alive;
  }

  /**
   * After deaths: a loop resets when every player is dead; the player's own death ends the game, except in a
   * loop while other players live: in the same reply the GM decides off the page what becomes of them, until
   * the loop resets or someone reaches an ending (and the player checks out), then writes the death and that.
   */
  afterDeaths() {
    const s = this.s, m = this.mod;
    if (s.phase !== 'play') return;
    if (m.loop && s.loop) {
      const players = this.players();
      if (players.length && players.every(p => !s.people[p].alive)) return this.resetLoop();
      // the last waking: whatever becomes of the others, the player does not wake again, so nobody waits for it
      if (!s.people[YOU]?.alive && s.loop.lives <= 1) return this.gameOver(this.text(m.loop.last));
      if (!s.people[YOU]?.alive && !this.waitSaid && !this.worldRuns) this.waitNotice();
      return;
    }
    if (s.people[YOU] && !s.people[YOU].alive) this.gameOver();
  }

  /** Tells the GM to decide off the page what becomes of the players left (when no world does it). */
  waitNotice() {
    const s = this.s, m = this.mod;
    if (!m.loop || !s.loop) return;
    this.waitSaid = true;
    const alive = this.players().filter(p => s.people[p].alive).map(p => this.label(p)).join('、');
    if (this.youDied) this.say(`【等待】${this.label(YOU)}死了，还活着的玩家：${alive}。${this.text(m.loop.wait)}${ASIDE}`);
    else this.say(`（提示：${this.label(YOU)}已经死了，还活着的玩家：${alive}。接着用变动推进他们的事，这些都不写进故事。）`);
  }

  /**
   * Every player is dead: the module starts over, told only as the situation the player is in now (the time,
   * what they wake up to, the room): nothing about starting over.
   */
  private resetLoop() {
    const s = this.s, m = this.mod, loop = s.loop!;
    if (loop.lives <= 1) {
      loop.lives = 0;
      return this.gameOver(this.text(m.loop!.last));
    }
    loop.n += 1;
    loop.lives -= 1;
    const saved = s.checkpoint ? (JSON.parse(s.checkpoint) as GameState) : undefined;
    const before = s.people;
    s.time = parseTime(m.clock.start);
    const seen = s.seen;
    this.resetScene(m, before);
    // the players remember the place: the map keeps what they saw before
    s.seen = [...new Set([...s.seen, ...seen])];
    if (saved) for (const r of Object.keys(s.carry)) if (saved.carry[r]) s.carry[r].items = saved.carry[r].items;
    this.updateRoutines();
    const fresh = (m.rules ?? []).some(r => (r.from_loop ?? 1) === loop.n);
    // the death comes first in the story: the wake follows it, never stands for it
    this.say(`${this.text(`${this.label(YOU)}死去的那一刻还没写的话，先写它，别的玩家后来怎样不写进故事；然后另起一段，接着写下面这一刻。`)}${ASIDE}`);
    this.say(`【${this.now()}】${this.text(m.loop!.wake)}${fresh && m.loop!.fresh ? this.text(m.loop!.fresh) : ''}`);
    this.fireEvents(s.time - 1, s.time);
    this.log('醒来', '又醒了过来');
    this.say(this.describe(this.where()));
  }

  /**
   * The story is over: `close` is the line it ends on (in a loop module). The death is written now, or was
   * written before, when the player died while others lived.
   */
  gameOver(close?: string) {
    this.s.phase = 'dead';
    const then = close ? `，最后一句写「${close}」` : '';
    this.say(this.youDied
      ? `${this.text(`【退房】${this.label(YOU)}死了，故事到此结束：写下{他|她}死去的那一刻`)}${then}。${ASIDE}`
      : `【退房】故事到此结束，别的玩家怎样不写进故事。${this.label(YOU)}死去的那一刻还没写的话，先写它${close ? `；最后另起一段，只写「${close}」` : ''}。${ASIDE}`);
    this.log('死亡', '退房');
  }

  /**
   * An ending whose conditions hold, with a player alive, ends the module: what it waited for has come about
   * in the story. The model is never told of it before.
   */
  private checkEndings() {
    const s = this.s, m = this.mod;
    if (s.phase !== 'play' || this.inHub || !this.players().some(p => s.people[p]?.alive)) return;
    const e = (m.endings ?? []).find(x => x.on && this.ok(x.on));
    if (e) this.end(e.id, undefined, true);
  }

  /** Who carries an item: the player first, then the others who carry things. */
  private carrier(item: string): string | undefined {
    return [YOU, ...Object.keys(this.s.carry).filter(r => r !== YOU)]
      .find(r => this.s.carry[r]?.items.some(h => h.id === item) && this.s.people[r]?.alive !== false);
  }

  /**
   * Ends the module with one of its endings: the settlement, then back to the building. The GM ends it only
   * with an ending it was given (one with no conditions); the engine, `auto`, with one whose conditions hold.
   */
  end(endingId: string, memoryTo?: string, auto = false) {
    const s = this.s, m = this.mod;
    if (this.inHub) return this.refuse('大楼里没有结局可结算。');
    const open = (m.endings ?? []).filter(x => auto || !x.on);
    const e = open.find(x => x.id === endingId || x.name === endingId)
      ?? (m.id === IMPROVISED ? { id: endingId, name: endingId, when: '', result: '' } as Ending : undefined);
    if (!e) return this.refuse(open.length ? `没有这个结局：${endingId}。能写的结局：${open.map(x => x.id).join('、')}` : '这个副本的结局不用你写：故事里真的发生了，工具会报出。');
    // dead while the others live: one of them got out, and the player does not wake again
    if (!s.people[YOU]?.alive) return this.gameOver(m.loop ? this.text(m.loop.last) : undefined);
    const mult = m.kind === '游戏副本' ? 2 ** Math.max(0, s.history.streak - 1) : 1;
    const base = m.base_pay ?? 0;
    const mem = e.memory ? (m.memories ?? []).find(x => x.id === e.memory) : undefined;
    const holder = memoryTo ? this.resolve(memoryTo) : e.memory_with ? this.carrier(e.memory_with) ?? YOU : YOU;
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
    this.say(`（提示：新业主们站在8楼电梯口。物业女会迎接他们、宣布房号（${this.label(YOU)} ${mine.room}${this.data.roles.companions.filter(c => s.people[c.id]?.alive).map(c => `，${c.id} ${c.room}`).join('')}）、发奖金、带他们入住。身上的编号烙印要过一阵才会被发现：${this.label(YOU)}的是${mine.number}，${mine.brand ? `在${mine.brand}` : '位置由你定'}。）`);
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
    const stay = Object.keys(s.carry).filter(r => r !== YOU && s.people[r]?.alive).map(r => this.label(r));
    if (stay.length) this.say(`电梯只载按下按钮的人：${stay.join('、')}留在楼里。`);
    s.hub = { time: s.time, people: s.people, flags: s.flags, flagTimes: s.flagTimes, fired: s.fired, seen: s.seen, clues: s.clues, rules: s.rules, known: s.known, found: s.found, looked: s.looked, moved: s.moved, opened: s.opened };
    s.hubTime = s.time;
    this.enterModule(next);
  }

  // ———————————————————————————— checks

  /**
   * A check: the GM's tree for something whose outcome is not sure, walked as the data's trees are. In it 自己
   * is the player, anyone is written by name, and an outcome falls on the player unless it says on whom. Who
   * comes or who did it (by, who) are the data's conditions: a tree of the GM's moves no one.
   */
  check(a: CheckArgs): void {
    if (!Array.isArray(a.tree) || !a.tree.length) return this.refuse('判定要给一棵树：tree 是几条分支，每条写 then（结果），前面的分支写 chance（占百分之几）。');
    const own = (t: Tree): Tree => t.map(({ by: _by, who: _who, then, ...c }) => ({ ...c, then: Array.isArray(then) ? own(then) : then }));
    const here = this.where() ?? '', name = `【判定${a.action ? `·${a.action}` : ''}】`;
    try {
      // the roll goes into the record before what came of it (a wound, a death)
      this.comeOf(own(a.tree), YOU, undefined, here, (rolls, o) => {
        this.log('判定', a.action ?? o?.text ?? '', { dice: rolls.map(r => r.roll), mods: rolls.length ? `机会 ${rolls.map(r => r.shares.join('／')).join('，')}` : undefined, result: a.action ? o?.text : undefined });
        return `${name}${rolls.map(r => `d100 掷出 ${r.roll}（各条的机会：${r.shares.join('、')}）`).join('，')}`;
      });
    } catch (err) {
      return this.refuse(`判定里有读不懂的地方：${err instanceof Error ? err.message : String(err)}`);
    }
    this.afterDeaths();
    this.sight();
    this.reveal();
    this.checkEndings();
  }

  // ———————————————————————————— the world

  /** The people away from the player who can still act: whom the world runs. */
  away(): string[] {
    const here = this.s.people[YOU]?.alive ? this.where() : undefined;
    return Object.entries(this.s.people).filter(([id, st]) => id !== YOU && st.alive && (!here || st.place !== here)).map(([id]) => id);
  }

  /**
   * What of a world's answer is the player's: their entry among the people, what is taken from them or done
   * by them. An answer with any of it is not carried out at all (runWorld asks again): the rest of it was
   * written around what it did to the player. An attack on the player is not of these: it is the world's to
   * make, and the engine counts what comes of it.
   */
  playerParts(w: WorldChange): string[] {
    const mine = (who: unknown) => typeof who === 'string' && !!who && this.resolve(who) === YOU;
    return [
      ...(w.people ?? []).filter(p => mine(p.id)).map(p => `people 里的${p.id}`),
      ...(w.take ?? []).filter(t => !t.who || mine(t.who) || mine(t.from)).map(t => `take 里的${t.item}`),
      ...(w.drop ?? []).filter(d => !d.who || mine(d.who)).map(d => `drop 里的${d.item}`),
      ...(w.acts ?? []).filter(a => !a.who || mine(a.who)).map(a => `acts 里的${a.act}`),
    ];
  }

  /**
   * Carries out what the world decided for the minutes just passed, and tells the GM only what the player
   * perceives of it: someone coming in or going out where the player is, what happens to the people there,
   * who is seen and what they do in the places in view (inView), the doors there opened or shut, the new
   * sounds within earshot, and what came of an act done in view (an attack on someone there, on the player
   * too). The rest is not said and not recorded; the GM's data still comes into play as it does (someone met,
   * a flag set). Returns what of it was not done, and why, for the world; what came of its acts is in `came`.
   */
  applyWorld(w: WorldChange): string[] {
    const s = this.s, here = s.people[YOU]?.alive ? this.where() : undefined;
    const before = new Map(Object.entries(s.people).map(([id, st]) => [id, { place: st.place, alive: st.alive, life: this.life(id), doing: st.doing }]));
    const heard = new Set(this.heard().map(h => `${h.place}|${h.text}`));
    const viewBefore = this.inView(), doorsBefore = this.doorsInView(), flagsBefore = { ...s.flags };
    this.hush = true;
    const refused: string[] = (this.hushed = []);
    this.came = [];
    this.witnessed = [];
    this.toldOf = new Set();
    try {
      for (const p of w.people ?? []) {
        const id = this.resolve(String(p.id ?? ''));
        // the player is the player's and the GM's
        if (id === YOU) { refused.push('玩家不归你动。'); continue; }
        if (!id || !s.people[id]) { refused.push(`没有「${p.id ?? ''}」这个人。`); continue; }
        const { lived, plan, ...change } = p;
        this.changePerson({ ...change, id });
        const st = s.people[id];
        if (lived) {
          (st.lived ??= []).push({ t: this.now(), text: lived, loop: s.loop?.n });
          if (st.lived.length > 12) { st.lived.shift(); if (st.livedTold) st.livedTold--; }
        }
        if (plan !== undefined) (s.plans ??= {})[id] = plan;
      }
      if (w.sounds?.length) this.hear(w.sounds);
      if (w.flags) this.setFlags(w.flags);
      const who = (x: { who?: string }) => (x.who ? this.resolve(x.who) : YOU);
      for (const t of w.take ?? []) {
        if (who(t) === YOU || (t.from && this.resolve(t.from) === YOU)) refused.push(`${t.item}：玩家的东西不归你动。`);
        else this.pick(t);
      }
      for (const d of w.drop ?? []) {
        if (who(d) === YOU) refused.push(`${d.item}：玩家的东西不归你动。`);
        else this.drop(d.item, d.qty ?? 1, who(d));
      }
      for (const a of w.acts ?? []) {
        if (who(a) === YOU) refused.push(`${a.act}：玩家不归你动。`);
        else this.act(a.act, a.on, who(a), a.number);
      }
    } finally {
      this.hush = false;
      this.hushed = [];
    }
    if (here) {
      const seen: string[] = [], told = this.toldOf;
      const view = new Set([...viewBefore, ...this.inView()]);
      const inSight = (at: string | undefined) => !!at && at !== here && view.has(at);
      for (const [id, st] of Object.entries(s.people)) {
        const was = before.get(id);
        if (id === YOU || !was) continue;
        const name = `${this.label(id)}${this.shown(id) !== id ? `（玩家还不知道名字，称呼「${this.shown(id)}」）` : ''}`;
        const isHere = st.place === here, wasHere = was.place === here;
        if (isHere && !wasHere) seen.push(st.alive ? `${name}进了${here}${st.doing ? `：${st.doing}` : ''}` : `${name}的尸体在${here}`);
        else if (wasHere && !isHere) seen.push(`${name}离开了${here}${st.place ? `，往${st.place}去了` : ''}`);
        // a wound or a death already told as what came of an act is not told again
        else if (told.has(id) && (!st.alive || this.life(id) < was.life)) continue;
        else if (isHere && was.alive && !st.alive) seen.push(`${name}死了`);
        else if (isHere && st.alive && this.life(id) < was.life) seen.push(`${name}：${this.wound(id).id}`);
        // in sight, in a place the player looks into
        else if (inSight(st.place) && was.alive && !st.alive) seen.push(`${name}在${st.place}死了`);
        else if (inSight(st.place) && st.alive && (st.place !== was.place || st.doing !== was.doing)) seen.push(`${name}在${st.place}${st.doing ? `：${st.doing}` : ''}`);
        else if (inSight(was.place) && !inSight(st.place) && !isHere && st.alive) seen.push(`${name}从${was.place}走开了`);
      }
      for (const d of new Set([...doorsBefore, ...this.doorsInView()])) {
        const a = String(flagsBefore[d] ?? '关'), b = String(s.flags[d] ?? '关');
        if (a !== b) seen.push(`${d}：${a}→${b}`);
      }
      for (const h of this.heard()) if (!heard.has(`${h.place}|${h.text}`)) seen.push(`${h.place}传来${h.text}`);
      if (seen.length) this.say(`【${this.now()}】${seen.join('；')}。`);
      for (const line of this.witnessed) this.out.push(line);
    }
    this.sight();
    this.reveal();
    this.afterDeaths();
    this.checkEndings();
    return refused;
  }

  /**
   * One round of what is left after the player's death: the world says how long it covers and what the
   * others did in it. None of it is told: only how it ends, the loop starting over or the story's end.
   */
  offPageRound(w: WorldChange): string[] {
    const minutes = Math.max(1, Math.min(120, Math.round(Number(w.minutes) || 10)));
    this.hush = true;
    try { this.advance(minutes); } finally { this.hush = false; this.hushed = []; }
    return this.applyWorld({ ...w, minutes: undefined });
  }

  // ———————————————————————————— the update tool

  /**
   * One change, whole: what the action did, the walk, the time it took, then looking and handling things.
   * With a world (tools.ts) it is done in two parts, `before` and `after`, and the world is asked between
   * them: it decides what the people away from the player do in the time about to pass, before the clock moves.
   */
  apply(ch: Change) {
    if (this.before(ch)) this.after(ch);
  }

  /** what `before` found, for `after`: the player was dead already, the loop it was in, the sounds are heard */
  private begun?: { offPage: boolean; n?: number; heard: boolean };

  /**
   * The player's death, the loop starting over or the end of the story ends a change there: the rest of it
   * was never done.
   */
  private ended(): boolean {
    const { offPage, n } = this.begun ?? { offPage: false, n: this.s.loop?.n };
    if (this.s.phase === 'play' && this.s.loop?.n === n && (offPage || this.s.people[YOU]?.alive)) return false;
    this.afterDeaths();
    if (this.s.phase === 'play') { this.sight(); this.reveal(); this.checkEndings(); }
    return true;
  }
  private peopleOf(ch: Change): boolean {
    for (const p of ch.people ?? []) this.changePerson(p);
    for (const x of ch.expose ?? []) this.expose(x.who, x.what, x.qty);
    this.reveal();
    return this.ended();
  }

  /**
   * The first part of a change, before any time passes: what the action did (flags, people, what was taken
   * in). `ahead`: a world is about to decide the time to come, so the sounds of the step are heard now, for it
   * to know of them. False when the change ends there (refused, an elevator taken, a death).
   * With the player dead, what becomes of the others is decided off the page: the time passes first (`after`),
   * so a death is recorded when it happened.
   */
  before(ch: Change, ahead = false): boolean {
    if (this.s.phase === 'creation') { this.refuse('玩家还没有建好角色。'); return false; }
    if (this.s.phase === 'dead') { this.refuse('玩家已经死了，故事结束。'); return false; }
    if (ch.enter) { this.enter(ch.enter); this.reveal(); return false; }
    this.begun = { offPage: this.waiting, n: this.s.loop?.n, heard: false };
    if (ch.flags) this.setFlags(ch.flags);
    if (!this.begun.offPage && this.peopleOf(ch)) return false;
    if (ahead && ch.sounds?.length) { this.hear(ch.sounds); this.begun.heard = true; }
    return true;
  }

  /**
   * The time the rest of a change is to take: the walk, when it can be made, and the minutes. `walk` alone is
   * what cannot be cut short. Nothing when the walk cannot be made: then no time passes at all.
   */
  timeAhead(ch: Change): { walk: number; total: number } {
    let walk = 0;
    if (ch.move) {
      const m = this.mod, cur = this.where(), from = cur ? place(m, cur) : undefined;
      if (!this.s.people[YOU]?.alive) return { walk: 0, total: 0 };
      if (m.id !== IMPROVISED) {
        const to = this.findPlace(ch.move), r = from && to && from.id !== to.id ? this.route(from, to) : null;
        if (!r || !('path' in r)) return { walk: 0, total: 0 };
        walk = r.minutes;
      }
    }
    return { walk, total: walk + Math.max(0, Number(ch.minutes) || 0) };
  }

  /**
   * The rest of a change: the walk, then the time, then looking and handling things where the walk ends. What
   * has come into play is handed over at each step, so a person met on the way is not missed.
   * `minutes`: how long the time after the walk is, when the world gave its own in place of the GM's;
   * `world`: carries out what the world decided for this time, as it has passed.
   */
  after(ch: Change, o: { minutes?: number; world?: () => void } = {}) {
    const offPage = this.begun?.offPage ?? false;
    const stopped = ch.move ? (() => { const before = this.refusals; this.move(ch.move!, ch.with); this.reveal(); return this.refusals > before; })() : false;
    if (this.ended()) return;
    const minutes = o.minutes ?? ch.minutes;
    if (ch.minutes && stopped) this.say(`（没有走成，${ch.minutes}分钟没有算进去。）`);
    else if (minutes) {
      this.advance(minutes);
      this.say(`过了${minutes}分钟${ch.minutes && minutes !== ch.minutes ? `（原本要过${ch.minutes}分钟）` : ''}，现在${this.now()}。`);
      this.reveal();
    }
    if (this.ended()) return;
    if (!stopped && o.world) { o.world(); if (this.ended()) return; }
    if (offPage && this.peopleOf(ch)) return;
    if (ch.sounds?.length && !this.begun?.heard) this.hear(ch.sounds);
    if (ch.open) this.open(ch.open);
    if (ch.look) this.look(ch.look);
    for (const t of ch.take ?? []) this.pick(t);
    for (const d of ch.drop ?? []) this.drop(d.item, d.qty ?? 1, d.who ? this.resolve(d.who) : YOU);
    for (const a of ch.acts ?? []) this.act(a.act, a.on, a.who, a.number);
    if (ch.acts?.length && this.ended()) return;
    for (const b of ch.buy ?? []) this.buy(b.item, b.qty ?? 1);
    for (const w of ch.eat ?? []) this.eat(w);
    for (const c of ch.clues ?? []) this.addClue(c);
    for (const r of ch.rules ?? []) this.revealRule(r);
    this.afterDeaths();
    this.sight();
    this.reveal();
    if (ch.end && this.s.phase === 'play') { this.end(ch.end, ch.memory_to); this.reveal(); }
    this.checkEndings();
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
