/**
 * The game's state: one chat variable, "骇夜". Only the tools and the UI's own actions change it, both
 * through the engine (engine.ts), so the rules are applied the same way whoever acts.
 */
import type { Loudness } from './data';

export const VAR = '骇夜';

/** What a person is doing in the current module. */
export interface PersonState {
  /** place id; missing means off stage */
  place?: string;
  /** when the place was set; a routine takes over again at its next step after this */
  placedAt?: number;
  doing?: string;
  /** what can be heard of them now (from their routine, or the GM): goes when they move or change what they do */
  sound?: { text: string; loud?: Loudness };
  alive: boolean;
  /** the life they have left; full when not set (Engine.maxLife). How badly they are hurt comes of it (Engine.wound) */
  life?: number;
  /** per-person meters of the module (溟神祭's 鱼苗, 祭歌) */
  tracks?: Record<string, number>;
  /** a short note the GM keeps on the person ("被绑在望月阁", "信任你") */
  note?: string;
  /** the player has met them: the panel lists them */
  met?: boolean;
  /** the player knows their name (until then the panel calls them by the data's `called`) */
  named?: boolean;
  /** where and when the player last saw them, kept by the engine */
  last?: { place: string; t: string };
  /** what the player saw or heard of them, one line each, written down by the GM (update's people[].saw) */
  notes?: Array<{ t: string; text: string }>;
  /** what this person knows of the clues and rules: clue ids, "·free text", "规则:id" */
  knows?: string[];
  /** what they carry, when they are not a resident (a resident's things are in `carry`) */
  items?: Holding[];
  /**
   * what they saw, heard and did away from the player, as the world wrote it, with the loop it was in: the GM
   * reads it when they are together (此刻), and a tool call tells it once of the entries not told yet (`livedTold`)
   */
  lived?: Array<{ t: string; text: string; loop?: number }>;
  livedTold?: number;
  /** the steps of their routine cancelled before their time (as the data writes them, "04:00"), until the loop starts over */
  cancelled?: string[];
}

/** The player character's profile, fixed at creation. */
export interface PlayerProfile {
  preset?: string;
  name: string;
  gender: string;
  age: string;
  look: string;
  job: string;
  before: string;
  attributes: Record<string, number>;
  specialties: string[];
  temper?: string;
  voice?: string;
  past?: string;
  number?: string;
  /** where on the body the number is branded */
  brand?: string;
  room?: string;
}

/** a thing carried; `from` is the module it came from: what a dungeon gave stays in the dungeon; `got` where and when */
export interface Holding { id: string; qty: number; note?: string; weapon?: boolean; meal?: boolean; from?: string; got?: string }

/** What a resident carries from module to module: money, things, hunger, the mind's damage, memories. */
export interface Carry {
  money: number;
  income: number;
  items: Holding[];
  /** life-clock minute of the last full meal */
  fedAt: number;
  pollution: number;
  memories: string[];
  number?: string;
  /** where on the body the number is branded */
  brand?: string;
  room?: string;
  /** the building's weapons, left in the room while the resident is in a dungeon */
  stash?: Holding[];
}

export interface Settlement {
  module: string;
  title: string;
  ending: string;
  base: number;
  memory?: { id: string; name: string; pay: number };
  mult: number;
  total: number;
  /** the hidden rule, shown on the first back-to-back run */
  hidden?: string;
  companions: Record<string, number>;
  shown: boolean;
}

/** The parts of a module that the building keeps while the player is in a dungeon. */
export interface Scene {
  time: number;
  people: Record<string, PersonState>;
  flags: Record<string, unknown>;
  flagTimes: Record<string, number>;
  fired: Record<string, number>;
  seen: string[];
  clues: string[];
  rules: string[];
  /** the GM's data already handed to the model, by key ("人:素霞", "真:…", "局:…", "量:…", "事:…", "规:…") */
  known: string[];
  /**
   * What the GM was handed as the module started, for {{骇夜导演}}: where the player wakes and the people
   * already in play, as they were then. So the first reply needs no call to have them.
   */
  opening?: { module: string; text: string };
  /** where and when each clue ("id", "·text") and rule ("规则:id") was found: "次卧·书桌抽屉" */
  found?: Record<string, { at: string; t: string }>;
  /** the entities the player has looked at: things as "place/thing", items as "物:id" */
  looked?: string[];
  /** items moved from where the data puts them: "" taken, or the place they were put down in */
  moved?: Record<string, string>;
  /** the closed things opened, as "place/thing" */
  opened?: string[];
  /** sounds that were heard once (a door shutting, footsteps), by where they came from and when; they fade after a while */
  sounds?: Array<{ place: string; text: string; loud?: Loudness; t: number }>;
  /** what the world means each person away from the player to do next: its own notes, never shown to the GM */
  plans?: Record<string, string>;
}

/** One line of the record: what happened to the player's side, by kind. */
export interface LogEntry {
  t: string;
  /** 进入 到达 见到 事件 判定 攻击 (an action on a person, by its name) 受伤 死亡 醒来 获得 失去 线索 规则 购买 结局 */
  kind: string;
  text: string;
  /** the module's title */
  m?: string;
  /** a check: the d100 rolled, the chances of its branches, and what came of it when the line is what was tried */
  dice?: number[]; mods?: string; result?: string;
}

/** An action the player put on the list from the interface; `done` ones the engine already carried out (a purchase). */
export interface QueuedAction { text: string; done?: boolean }

export interface GameState extends Scene {
  /** 2 since the percentile dice: attributes 0–100 */
  v: 1 | 2;
  phase: 'creation' | 'play' | 'dead';
  player?: PlayerProfile;
  module: string;
  /** minutes lived, across modules: hunger runs on it */
  clock: number;
  /** the building's clock when the player last stood in it */
  hubTime: number;
  loop?: { n: number; lives: number };
  carry: Record<string, Carry>;
  /** the building while the player is away */
  hub?: Scene;
  history: {
    done: string[]; dead: string[]; lastGame?: number; streak: number; hiddenShown?: boolean;
    /** the modules finished: the ending, the pay, what was brought out */
    runs?: Array<{ title: string; ending: string; total: number; memory?: string }>;
  };
  /** the record, newest first */
  log: LogEntry[];
  /** the action list above the input box, sent with the player's next message */
  queue?: QueuedAction[];
  settlement?: Settlement;
  /** the state as the module began: in a loop, the players wake again with what they brought in */
  checkpoint?: string;
  /**
   * the GM's tool calls since the world last ran (a roll, a look: they move no clock), handed to it with the
   * call that next moves the clock; kept in the state, so a regenerated reply takes them back with the rest
   */
  worldSteps?: string[];
  /** places of an improvised module, made up as the player goes */
  extraPlaces?: string[];
  /** in a module with seats (see Module.seats): whose place the player took; none when in 你's own */
  seat?: string;
}

export function emptyState(): GameState {
  return {
    v: 2, phase: 'creation', module: '', clock: 0, hubTime: 0, time: 0,
    people: {}, flags: {}, flagTimes: {}, fired: {}, seen: [], clues: [], rules: [], known: [],
    carry: {}, history: { done: [], dead: [], streak: 0 }, log: [], queue: [],
  };
}

/**
 * A state saved before the percentile dice (v1) had the player's attributes 0–3: each step was 15 points
 * over an ordinary 30. Brought up to date as it is read, so games in progress go on.
 */
export function upgrade(s: GameState): GameState {
  if (s.v !== 2) {
    if (s.player) s.player.attributes = Object.fromEntries(Object.entries(s.player.attributes).map(([k, v]) => [k, 30 + 15 * v]));
    s.v = 2;
  }
  return s;
}
