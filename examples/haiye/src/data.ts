/**
 * The game data: the YAML entries in the worldbook's 资料 folder, as types, and the helpers that read them.
 * The entries are disabled, so they never reach the prompt; the scripts read them and the tools hand the
 * model each piece when it comes into play: a place on arrival, a thing when looked at, a person when they
 * appear, the rest when its `reveal` condition holds (see Reveal). What the engine carries out (the loop's
 * lives, the meters) the model never reads at all: it sees what anyone could see.
 */
import type { Outcome, Tree } from './tree';

/**
 * A condition: when a piece of the GM's data is handed to the model, when a detail or an action of an entity
 * shows. Every condition in one object must hold; a list of objects means any one of them. An empty object
 * holds from the start.
 */
export interface When {
  /** flags set: "name" is truthy, "name=value" equals the value, "!name" is not set */
  flags?: string[];
  /** clues the player has found (ids) */
  clues?: string[];
  /** rules the player has read (ids) */
  rules?: string[];
  /** people whose data the GM already has */
  met?: string[];
  /** events that have happened */
  events?: string[];
  /** people who are dead */
  dead?: string[];
  /** places the player has been to */
  seen?: string[];
  /** the clock has reached this time */
  at?: string;
  /** someone's meter has reached this level, as {"鱼苗": 4} */
  tracks?: Record<string, number>;
  /** the player's attributes are at least these, as {"感知": 60} */
  attr?: Record<string, number>;
  /** the player has one of these specialties (a name or part of one: "中药") */
  specialty?: string[];
  /** the player carries all of these items */
  carry?: string[];
}
export type Reveal = When | When[];

/**
 * An entity's picture, for one whose look is what it says (a paper, a photo, an open watch), shown on its
 * card: `kind` is how it is drawn (剪报, 日记, 账本, 单据, 标签, 怀表, 短信), `text` what is on it. In `text`: a
 * line starting "# " is a heading, "a|b" two columns, a line "---" the next sheet; [[…]] is circled in red
 * pen, <<…>> written in red pen, ~~…~~ smudged past reading. The GM gets `text` too, the marks in words.
 */
export interface Doc { kind: string; text: string; if?: Reveal }
/** A line of an entity's card, shown (and told the GM on looking) only when `if` holds. */
/** A detail of an entity, shown when `if` holds; its `clues` are found with it (a thing as it is only at times). */
export interface Detail { text: string; if?: Reveal; clues?: string[] }
/**
 * An action of an entity, as the card's button says it ("躲到沙发底下"); shown only when `if` holds. `does`:
 * what doing it brings about, a behavior's tree (tree.ts) or one outcome that always happens. The GM reports
 * who did the act (the update tool's acts) and is told what came of it, never beforehand what it will do.
 */
export type Act = string | { text: string; if?: Reveal; does?: Tree | Outcome };
/** An entity's acts as objects; a phone has 拨号 (its keypad) whether its data lists it or not. */
export function actList(acts: Act[] | undefined, phone?: boolean): Array<{ text: string; if?: Reveal; does?: Tree | Outcome }> {
  const list = (acts ?? []).map(a => (typeof a === 'string' ? { text: a } : a));
  return phone && !list.some(a => a.text === DIAL) ? [{ text: DIAL }, ...list] : list;
}
/** the act of a phone: its keypad */
export const DIAL = '拨号';

export interface Exit {
  to: string; door?: string; minutes?: number; by?: string; note?: string;
  /** a trail rather than a road: dashed on a region map */
  trail?: boolean;
}
/**
 * An entity of a place that is not an item or a person: furniture, a fixture. Items lie `on` it (seen with
 * the room) or `in` it (seen once it has been looked at; when `closed`, once it has been opened as well).
 */
export interface Thing {
  id: string; name?: string; desc: string; clues?: string[]; hide?: string; rules_here?: boolean; shop?: boolean; gm?: string; if?: string[];
  /** a place seen through it (a peephole, a window): looking shows that place as it is now, and who is there */
  view?: string;
  on?: string[]; in?: string[]; closed?: boolean;
  /** items lying on it: the same as `on` (older data) */
  items?: string[];
  doc?: Doc; details?: Detail[];
  /** what the player can do with it besides looking, as the card's buttons say it: "躲到沙发底下" */
  acts?: Act[];
  /** where it stands on a floor plan, in its area's grid (the same units as the room's box); else set along a wall by the map */
  at?: [number, number];
  /**
   * How a floor plan draws it, seen from above: `shape` from the map's shapes (沙发, 床, 桌, 柜, 窗, 门, 刻痕…;
   * guessed from its name when not given), `size` [width, depth] in grid units (the shape's own when not given),
   * `turn` 0/90/180/270 degrees (its back against the nearest wall when not given). A 窗 sits in the nearest wall.
   */
  shape?: string; size?: [number, number]; turn?: number;
}
export interface Place {
  id: string; name?: string; desc: string; night?: string;
  /** dark: always, or while a condition holds (a light the story switches on: { flags: ["!厨房灯=开"] }) */
  dark?: boolean | Reveal;
  /**
   * Where the map draws it, on its area's grid: `box` [x, y, width, height] for rooms that share walls
   * (a door sits where two boxes touch), or `pos` [x, y] for a place on its own, joined to the others by paths.
   */
  box?: [number, number, number, number]; pos?: [number, number];
  /** what a floor plan draws its floor as: 木地板, 瓷砖, 马赛克, 水磨石, 水泥, 地毯, 石板, 泥地, 草地, 沙地, 甲板, 楼梯, 水 (guessed from its name when not given) */
  ground?: string;
  /** a balcony or a terrace: its sides that are not shared with a room are a railing, not walls */
  rail?: boolean;
  /** its marker on a region map: 屋 (a building), 林, 水, 石, 船, 路; a dot when not given */
  icon?: string;
  exits?: Exit[]; things?: Thing[]; hide?: string; gm?: string;
  /** items lying in it, not on or in anything (a mop in a corner) */
  items?: string[];
  /** what happens to those who enter it; `who: players`: only to the player and the teammates (the others of the module pass) */
  enter?: { text: string; kill?: boolean; unless?: string[]; who?: 'players' };
  floor?: number; stairs?: boolean; gate?: { total_income: number; guessed?: boolean }; room?: boolean; home?: string;
}
/** A shape on a region map, in its area's pos units: the sea, hills, woods, water. */
export interface Terrain { type: '海' | '山' | '林' | '水' | '深海'; points: Array<[number, number]> }
/**
 * An area of the map. How it is drawn depends on the shape of the space, not on whether it is a building:
 * a floor plan (`plan`: rooms as boxes that share walls) when its places have `box`, else a region map
 * (`region`: places as markers, routes between them with their minutes). `in`/`at` set it inside another
 * area, which shows it as one block at `at` (in that area's units); clicking the block opens it. A floor
 * plan whose places are on different floors is drawn one floor at a time.
 */
export interface Area {
  id: string; name?: string; places: Place[];
  style?: 'plan' | 'region';
  in?: string; at?: [number, number];
  terrain?: Terrain[];
  /** a region map's land between its terrain: 草地, 泥地, 沙地… (草地 when not given) */
  ground?: string;
}
export interface Climb { from: string; to: string; by: string; note?: string }
/** A step of a routine: where the person is from `at`, doing what; `flags` are set as the step begins (a door they open). */
/** How far a sound carries: 轻 only in its own room, 中 to the rooms next to it, 响 two rooms off. */
export type Loudness = '轻' | '中' | '响';
/**
 * A step of a routine. `sound` is what anyone near can hear of it ("剁肉声"), as far as `loud` carries
 * (中 when not given): the map shows it to the player as a ripple where it comes from, without who.
 */
export interface RoutineStep { at: string; place: string; doing: string; flags?: Record<string, string | boolean>; sound?: string; loud?: Loudness }
export interface Reaction { when: string; then: string }
/**
 * A character, in one format wherever it is written: a module's cast, the companions and the ready-made
 * player characters (角色.yaml). What anyone can see is shown to the player once they have met; the rest
 * is the GM's.
 */
export interface Character {
  id: string;
  /** the full name, shown to the player once they know it (`named`) */
  name?: string;
  /** what the player calls them until they learn the name, by how they look, since the player may meet them anywhere: "穿红鞋的女人" */
  called?: string;
  role?: 'player' | 'npc' | 'monster' | 'group' | 'companion';
  gender?: string; age?: string; look?: string; voice?: string; job?: string;
  /** what checks and the behaviors' trees count with; an attribute not written is an ordinary person's (Roles.ordinary) */
  attributes?: Record<string, number>; specialties?: string[];
  /** the most life they have, 100 when not written; at none they die */
  life?: number;
  /**
   * What they can do to someone where they are, by name (攻击), each a behavior's tree (tree.ts): theirs come
   * before the ones anyone has (Roles.actions). The engine's, never handed to the GM.
   */
  actions?: Record<string, Tree>;
  /**
   * What they carry when they come into play, the player's and everyone else's alike: an item's id (its
   * description in the `items` of the same file), or one with a number and a note. A companion's or a
   * ready-made player's are their own and go along from module to module; a module's cast carry theirs in it.
   */
  items?: Array<string | { item: string; qty?: number; note?: string }>;
  before?: string; temper?: string; past?: string; other?: string; start_condition?: string;
  number?: string; brand?: string; room?: string;
  start?: string; faction?: string; who?: string; goal?: string; secret?: string;
  means?: string | string[]; reacts?: Reaction[]; routine?: RoutineStep[]; routine_unless?: string[];
  state?: string; arrives_after?: string; note?: string; gm?: string;
  /** more ways to come into play than being where the player is or being brought by an event */
  reveal?: Reveal;
  /** parts of the person handed over later, each when its condition holds */
  later?: Later[];
  /** the flags the GM sets about this person: flag → when to set it */
  sets?: Record<string, string>;
  [key: string]: unknown;
}
/** someone in a module's cast */
export type Person = Character & { role: NonNullable<Character['role']> };
/** a companion or a ready-made player character: they make checks */
export type Profile = Character & { attributes: Record<string, number>; specialties: string[] };
export type Later = { reveal: Reveal } & Partial<Omit<Person, 'id' | 'role' | 'later' | 'reveal'>>;
export interface Rule {
  id: string; name?: string; text: string; at?: string | string[]; from_loop?: number; until_loop?: number;
  /** shown only while these flags are set */
  if?: string[];
  /** shown whatever the loop, once any of these flags is set */
  or_if?: string[];
  by?: string;
  /** how to rule on it, handed over with its text the first time the player reads it */
  gm?: string;
  /** the building's hidden rule, told at the first back-to-back settlement */
  hidden?: boolean;
}
/** A clue: the text the player gets; `gm` says how to rule on it; `known_by` people know it from the start. */
/** What the player learns: from an entity looked at or taken, from a person, from the start (known_by). */
export interface Clue { id: string; name?: string; text: string; known_by?: string[]; gm?: string }
/**
 * An event. A timed one (at, after) is told by the tools when it falls due. One with only `when` is the
 * GM's to run: handed over when `reveal` holds, or from the start.
 */
export interface GameEvent {
  id: string; at?: string; repeat?: 'daily'; when?: string; place?: string;
  after?: { flag?: string; event?: string; minutes: number };
  /** fires when the player first reaches this place, whenever that is */
  arrive?: string;
  if?: string[]; unless?: string[]; text?: string; gm?: string;
  /** people the event puts somewhere: person → place */
  moves?: Record<string, string>;
  /** people the event brings into play */
  brings?: string[];
  /** players: every player still alive dies when it fires (a module's time running out) */
  kill?: 'players';
  reveal?: Reveal;
}
/**
 * An ending. With `on`, the model is never told of it: when `on` holds and a player is alive, the engine
 * ends the module there and hands the model `result` as it happens (`when` and `gm` are notes for the
 * author). What `on` waits for comes about in the story: an event, or flags the model sets as the people
 * and things that carry them say. Without `on` (a module with no data), the model is told of it from the
 * start and ends the module itself. `memory` goes to whoever carries the item `memory_with` (the player if
 * nobody does), or to the player.
 */
export interface Ending { id: string; name: string; when: string; result: string; memory?: string; memory_with?: string; gm?: string; on?: Reveal }
/** A piece of the backstory, handed over when `reveal` holds. */
export interface Truth { id: string; text: string; reveal: Reveal }
/** A thing that can be carried, as the player sees it: the panel shows `desc`; `clue` comes with it when taken. */
/**
 * An item: an entity that lies on or in a thing (or on the floor, once put down) or is carried. `take`
 * false: it cannot be picked up (a phone on its wire). `clue` comes with looking at it or taking it;
 * `phone`: the card offers 拨号, a keypad whose number goes to the action list; what dialling does is the act
 * 拨号's, when `acts` lists it, and the number goes with the act (a case's `dialed`).
 */
export interface ItemDef {
  id: string; desc: string; kind?: string; weapon?: boolean; meal?: boolean; clue?: string;
  take?: boolean; phone?: boolean; doc?: Doc; details?: Detail[]; acts?: Act[]; gm?: string;
}
export interface Memory { id: string; name: string; grade: string; pay: number; kind: string; look?: string; ability: string; limits?: string; gm?: string }
/**
 * A meter kept on each person. The engine adds to it when someone takes in one of its sources (the update
 * tool's expose) and tells only the effect of each step reached; the number is never shown.
 */
export interface Track {
  id: string; scope: 'person'; max: number; immune?: string;
  sources?: Array<{ from: string; add: number; note?: string }>;
  /** grows by itself: one more every `every` minutes once it has reached `from` */
  grow?: { from: number; every: number };
  steps: Array<{ at: number; effect: string }>;
  /** handed over with the meter: how to rule on it */
  gm?: string;
  reveal?: Reveal;
}
/** A kind of player, for a module's seats: `if` by gender (男, 女) and by what the name begins with (a surname). */
export interface SeatKind { id: string; if?: { gender?: string; surname?: string }; takes?: string }
export interface Module {
  id: string; title: string; kind: string; base_pay?: number; summary: string; entry?: string;
  /** who the player is here: one text, or one per kind of seat (see seats), with 通用 for all of them */
  identity?: string | Record<string, string>;
  clock: { start: string; limit?: string; note?: string; format?: string };
  /**
   * The module starts over when every player is dead, `lives` times. The model is told only what anyone
   * would see: `wake` when it starts over, `fresh` when a new carved rule has appeared, `last` at the end
   * (also when the player is dead and another player reaches an ending). `wait` is what the model is told
   * when the player dies while other players live: decide off the page what becomes of them, then write
   * the death and what the tools report, all in the same reply.
   * In descriptions, {命} is the lives left, in words.
   * (In any text handed to the model, {男|女} picks the word for the player's gender.)
   */
  loop?: { lives: number; wake: string; fresh?: string; last: string; wait: string };
  cast: Person[];
  /**
   * `look` is the colours the map is drawn in: `light` the lamp light in the room where the player is, `wall`
   * the walls, `tint` a colour laid over all floors for the module's mood (CSS colours; the map's own when not given).
   */
  map: { areas: Area[]; climbs?: Climb[]; stairs?: string; look?: { light?: string; wall?: string; tint?: string } };
  flags?: Record<string, unknown>;
  /**
   * The module's own door states: `blocking`, the ones that stop anyone from going through besides the common
   * 锁, 反锁 and 堵死 (a chained door: 挂链). Only the engine reads it; the model sees a door's state as it is.
   */
  doors?: { blocking?: string[] };
  rules?: Rule[]; clues?: Clue[]; events?: GameEvent[]; endings?: Ending[]; memories?: Memory[]; tracks?: Track[]; truths?: Truth[];
  /** the things of the module that can be carried */
  items?: ItemDef[];
  substitutes?: Record<string, Person>;
  /**
   * Who sits where: the player is of the first of `kinds` whose condition holds. A kind with `takes` puts the
   * player in that person's place, who is not in this run: whatever the data says of them is said of the
   * player. Then `stand_in` sits in 你's place, and the player wakes at `wake`, where the people who started
   * with 你 are too. A kind without `takes` is 你 themselves. The engine sets the flag 玩家是<kind> for the
   * data's conditions; the model is told only the player's own identity (identity[kind]).
   */
  seats?: { kinds: SeatKind[]; stand_in?: string; wake?: { at: string; place: string } };
  games?: { next: string[]; after: string };
  brief: string;
}
export interface Attribute { id: string; desc: string }
export interface Roles {
  attributes: Attribute[]; scale: string;
  /** each attribute of someone the data gives none: an ordinary person's */
  ordinary: number;
  /**
   * A check is a tree the GM writes for something whose outcome is not sure (tree.ts), walked by the engine.
   * `how`, `when`: how to write one and when, as the GM reads them. `penalty`: how much weakness from hunger
   * takes off 体魄 and 身手, and pollution off 心志.
   */
  check: { how: string; when: string; penalty: number };
  /** what anyone can do to someone where they are (see Character.actions) */
  actions?: Record<string, Tree>;
  condition: {
    /**
     * How badly someone is hurt, by the life they have left: the first of these with at least `from` percent
     * of their life left. 体魄 and 身手 are multiplied by its `factor`, in checks and in the behaviors' trees.
     */
    wounds: Array<{ id: string; from: number; factor: number; effect: string }>; heal: string;
    pollution: { desc: string; steps: Array<{ at: number; effect: string }> };
    hunger: { desc: string; steps: Array<{ at: number; effect: string }> };
  };
  /** each attribute starts at `base`; `points` more are spread `step` at a time, `max` at most on one if given */
  creation: { base: number; points: number; step: number; max?: number; specialties: string; number: string; occupations: string[]; before: string; start: string };
  presets: Profile[];
  companions: Profile[];
  /** the things the presets and the companions bring along (see Character.items) */
  items?: ItemDef[];
}
export interface Item { id: string; price: number; unit: string; kind: string; src: string; meal?: boolean; weapon?: boolean; note?: string; desc?: string }
export interface Catalog { pricing: string; items: Item[]; services: Array<{ id: string; price: number; src: string; note?: string }> }

export interface GameData {
  modules: Record<string, Module>;
  roles: Roles;
  catalog: Catalog;
  /**
   * the world's instructions (world.ts): what it is told every time, what more after the player's death, and
   * how to summarize its conversation when it has grown long
   */
  world?: { system: string; after: string; summary: string };
}

export const BOOK = '骇夜';
export const HUB = '大楼';
export const FIRST = '食人魔之夜';

/** Parses the 资料 entries ("副本·X.yaml", "大楼.yaml", "角色.yaml", "售卖机.yaml", and the world's "世界") into the game data. */
export function parseData(entries: Array<{ name: string; content: string }>, parse: (text: string) => any): GameData {
  const modules: Record<string, Module> = {};
  let roles: Roles | undefined;
  let catalog: Catalog | undefined;
  let world: GameData['world'];
  for (const e of entries) {
    // the world's instructions; under a heading "## 玩家死后" what it is told once the player is dead, under
    // "## 摘要" how it summarizes its conversation
    if (e.name.replace(/\.txt$/i, '') === '世界') {
      const [system, ...rest] = e.content.split(/^## (玩家死后|摘要)[ \t]*$/m);
      const part = (heading: string) => (rest[rest.indexOf(heading) + 1] ?? '').trim();
      const get = (heading: string) => (rest.includes(heading) ? part(heading) : '');
      world = { system: system.trim(), after: get('玩家死后'), summary: get('摘要') };
      continue;
    }
    const name = e.name.replace(/\.ya?ml$/i, '');
    if (name === e.name) continue;
    const value = parse(e.content);
    if (name === '角色') roles = value;
    else if (name === '售卖机') catalog = value;
    else if (name === HUB || name.startsWith('副本·')) {
      const m = value as Module;
      for (const a of m.map?.areas ?? []) for (const p of a.places) p.id = String(p.id);
      modules[m.id] = m;
    }
  }
  if (!roles || !catalog || !modules[HUB] || !modules[FIRST]) throw new Error('骇夜：世界书「骇夜」里缺少资料条目（角色、售卖机、大楼、副本·食人魔之夜）');
  return { modules, roles, catalog, world };
}

export const places = (m: Module): Place[] => m.map.areas.flatMap(a => a.places);
export const place = (m: Module, id: string): Place | undefined => places(m).find(p => p.id === id || p.name === id);
export const person = (m: Module, id: string): Person | undefined =>
  m.cast.find(p => p.id === id || p.name === id) ?? Object.values(m.substitutes ?? {}).find(p => p.id === id);
export const thing = (p: Place | undefined, id: string): Thing | undefined => p?.things?.find(t => t.id === id || t.name === id);
/** What a carried thing is: the module's item, else the vending machine's, else one a character brought along, else any module's. */
export function itemDef(data: GameData, module: string | undefined, id: string): ItemDef | undefined {
  const own = module ? data.modules[module]?.items?.find(i => i.id === id) : undefined;
  if (own) return own;
  const sold = data.catalog.items.find(i => i.id === id);
  if (sold) return { id: sold.id, desc: sold.desc ?? sold.note ?? '', kind: sold.kind, weapon: sold.weapon, meal: sold.meal };
  const brought = data.roles.items?.find(i => i.id === id);
  if (brought) return brought;
  return Object.values(data.modules).flatMap(m => m.items ?? []).find(i => i.id === id);
}
export const asList = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

const DIGITS = '零一二三四五六七八九十';
/** 0 to 99 in Chinese words: 4 → 四, 12 → 十二. */
export function words(n: number): string {
  if (n <= 10) return DIGITS[Math.max(0, n)];
  const t = Math.floor(n / 10), u = n % 10;
  return `${t > 1 ? DIGITS[t] : ''}十${u ? DIGITS[u] : ''}`;
}

/** Minutes since day 1 00:00, from "HH:MM" or "第N天 HH:MM". */
export function parseTime(text: string): number {
  const m = String(text).match(/(?:第(\d+)天\s*)?(\d{1,2}):(\d{2})/);
  if (!m) throw new Error(`看不懂的时间：${text}`);
  return (Number(m[1] || 1) - 1) * 1440 + Number(m[2]) * 60 + Number(m[3]);
}
export function formatTime(minutes: number, days: boolean): string {
  const d = Math.floor(minutes / 1440), r = minutes - d * 1440;
  const hh = String(Math.floor(r / 60)).padStart(2, '0'), mm = String(Math.floor(r % 60)).padStart(2, '0');
  return days ? `第${d + 1}天 ${hh}:${mm}` : `${hh}:${mm}`;
}
/** Whether the module counts days: a start written "第N天" does. */
export const multiDay = (m: Module): boolean => /第\d+天/.test(m.clock.start);

const ROMAN: Array<[number, string]> = [[90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
export function roman(n: number): string {
  let out = '';
  for (const [v, s] of ROMAN) while (n >= v) { out += s; n -= v; }
  return out;
}
