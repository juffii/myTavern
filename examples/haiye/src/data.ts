/**
 * The game data: the YAML entries in the worldbook's 资料 folder, as types, and the helpers that read them.
 * The entries are disabled, so they never reach the prompt; the scripts read them and the tools hand the
 * model each piece when it comes into play: a place on arrival, a thing when looked at, a person when they
 * appear, the rest when its `reveal` condition holds (see Reveal). What the engine carries out (the loop's
 * lives, the meters) the model never reads at all: it sees what anyone could see.
 */

/**
 * When a piece of the GM's data is handed to the model. Every condition in one object must hold; a list
 * of objects means any one of them. An empty object holds from the start.
 */
export interface When {
  /** flags set: "name" is truthy, "name=value" equals the value */
  flags?: string[];
  /** clues the player has found (ids) */
  clues?: string[];
  /** rules the player has read (ids) */
  rules?: string[];
  /** people whose data the GM already has */
  met?: string[];
  /** events that have happened */
  events?: string[];
  /** places the player has been to */
  seen?: string[];
  /** the clock has reached this time */
  at?: string;
  /** someone's meter has reached this level, as {"鱼苗": 4} */
  tracks?: Record<string, number>;
}
export type Reveal = When | When[];

export interface Exit { to: string; door?: string; minutes?: number; by?: string; note?: string }
export interface Thing {
  id: string; name?: string; desc: string; clues?: string[]; items?: string[]; hide?: string; rules_here?: boolean; shop?: boolean; gm?: string; if?: string[];
  /** what the player can do with it besides looking, as the map's buttons say it: "躲到沙发底下" */
  acts?: string[];
}
export interface Place {
  id: string; name?: string; desc: string; night?: string; dark?: boolean;
  /**
   * Where the map draws it, on its area's grid: `box` [x, y, width, height] for rooms that share walls
   * (a door sits where two boxes touch), or `pos` [x, y] for a place on its own, joined to the others by paths.
   */
  box?: [number, number, number, number]; pos?: [number, number];
  exits?: Exit[]; things?: Thing[]; hide?: string; gm?: string;
  enter?: { text: string; kill?: boolean; unless?: string[] };
  floor?: number; stairs?: boolean; gate?: { total_income: number; guessed?: boolean }; room?: boolean; home?: string;
}
export interface Area { id: string; name?: string; places: Place[] }
export interface Climb { from: string; to: string; by: string; note?: string }
export interface RoutineStep { at: string; place: string; doing: string }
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
  /** what the player calls them until they learn the name: "厨房里的女人" */
  called?: string;
  role?: 'player' | 'npc' | 'monster' | 'group' | 'companion';
  gender?: string; age?: string; look?: string; voice?: string; job?: string;
  /** players and companions: what checks add */
  attributes?: Record<string, number>; specialties?: string[];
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
export interface Clue { id: string; name?: string; text: string; known_by?: string[]; gm?: string }
/**
 * An event. A timed one (at, after) is told by the tools when it falls due. One with only `when` is the
 * GM's to run: handed over when `reveal` holds, or from the start.
 */
export interface GameEvent {
  id: string; at?: string; repeat?: 'daily'; when?: string; place?: string;
  after?: { flag?: string; event?: string; minutes: number };
  if?: string[]; unless?: string[]; text?: string; gm?: string;
  /** people the event puts somewhere: person → place */
  moves?: Record<string, string>;
  /** people the event brings into play */
  brings?: string[];
  reveal?: Reveal;
}
/** An ending: handed over when `reveal` holds, or from the start. */
export interface Ending { id: string; name: string; when: string; result: string; memory?: string; gm?: string; reveal?: Reveal }
/** A piece of the backstory, handed over when `reveal` holds. */
export interface Truth { id: string; text: string; reveal: Reveal }
/** A thing that can be carried, as the player sees it: the panel shows `desc`; `clue` comes with it when taken. */
export interface ItemDef { id: string; desc: string; kind?: string; weapon?: boolean; meal?: boolean; clue?: string }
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
export interface Module {
  id: string; title: string; kind: string; base_pay?: number; summary: string; entry?: string; identity?: string;
  clock: { start: string; limit?: string; note?: string; format?: string };
  /**
   * The module starts over when every player is dead, `lives` times. The model is told only what anyone
   * would see: `wake` when it starts over, `fresh` when a new carved rule has appeared, `last` at the end.
   * In descriptions, {命} is the lives left, in words.
   */
  loop?: { lives: number; wake: string; fresh?: string; last: string };
  cast: Person[];
  map: { areas: Area[]; climbs?: Climb[]; stairs?: string };
  flags?: Record<string, unknown>;
  rules?: Rule[]; clues?: Clue[]; events?: GameEvent[]; endings?: Ending[]; memories?: Memory[]; tracks?: Track[]; truths?: Truth[];
  /** the things of the module that can be carried */
  items?: ItemDef[];
  substitutes?: Record<string, Person>;
  games?: { next: string[]; after: string };
  brief: string;
}
export interface Attribute { id: string; desc: string }
export interface Roles {
  attributes: Attribute[]; scale: string;
  check: { formula: string; difficulty: Record<string, number>; results: Array<{ at: number; name: string; effect: string }>; when: string };
  condition: {
    wounds: Array<{ id: string; effect: string }>; heal: string;
    pollution: { desc: string; steps: Array<{ at: number; effect: string }> };
    hunger: { desc: string; steps: Array<{ at: number; effect: string }> };
  };
  creation: { points: number; max: number; specialties: string; number: string; occupations: Array<{ id: string; specialties: string[] }>; before: string; start: string };
  presets: Profile[];
  companions: Profile[];
}
export interface Item { id: string; price: number; unit: string; kind: string; src: string; meal?: boolean; weapon?: boolean; note?: string; desc?: string }
export interface Catalog { pricing: string; items: Item[]; services: Array<{ id: string; price: number; src: string; note?: string }> }

export interface GameData {
  modules: Record<string, Module>;
  roles: Roles;
  catalog: Catalog;
}

export const BOOK = '骇夜';
export const HUB = '大楼';
export const FIRST = '食人魔之夜';

/** Parses the 资料 entries ("副本·X.yaml", "大楼.yaml", "角色.yaml", "售卖机.yaml") into the game data. */
export function parseData(entries: Array<{ name: string; content: string }>, parse: (text: string) => any): GameData {
  const modules: Record<string, Module> = {};
  let roles: Roles | undefined;
  let catalog: Catalog | undefined;
  for (const e of entries) {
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
  return { modules, roles, catalog };
}

export const places = (m: Module): Place[] => m.map.areas.flatMap(a => a.places);
export const place = (m: Module, id: string): Place | undefined => places(m).find(p => p.id === id || p.name === id);
export const person = (m: Module, id: string): Person | undefined =>
  m.cast.find(p => p.id === id || p.name === id) ?? Object.values(m.substitutes ?? {}).find(p => p.id === id);
export const thing = (p: Place | undefined, id: string): Thing | undefined => p?.things?.find(t => t.id === id || t.name === id);
/** What a carried thing is: the module's item, else the vending machine's, else any module's. */
export function itemDef(data: GameData, module: string | undefined, id: string): ItemDef | undefined {
  const own = module ? data.modules[module]?.items?.find(i => i.id === id) : undefined;
  if (own) return own;
  const sold = data.catalog.items.find(i => i.id === id);
  if (sold) return { id: sold.id, desc: sold.desc ?? sold.note ?? '', kind: sold.kind, weapon: sold.weapon, meal: sold.meal };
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
