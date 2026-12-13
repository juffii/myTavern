/**
 * The game's state: one chat variable, "骇夜". Only the tools and the UI's own actions change it, both
 * through the engine (engine.ts), so the rules are applied the same way whoever acts.
 */

export const VAR = '骇夜';

/** What a person is doing in the current module. */
export interface PersonState {
  /** place id; missing means off stage */
  place?: string;
  /** when the place was set; a routine takes over again at its next step after this */
  placedAt?: number;
  doing?: string;
  alive: boolean;
  /** 0 无伤, 1 轻伤, 2 重伤, 3 濒死; one more and the person dies */
  wound: number;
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
  /** where and when each clue ("id", "·text") and rule ("规则:id") was found: "次卧·书桌抽屉" */
  found?: Record<string, { at: string; t: string }>;
  /** the things the player has looked at, as "place/thing" */
  looked?: string[];
}

/** One line of the record: what happened to the player's side, by kind. */
export interface LogEntry {
  t: string;
  /** 进入 到达 见到 事件 判定 受伤 死亡 醒来 获得 失去 线索 规则 购买 结局 */
  kind: string;
  text: string;
  /** the module's title */
  m?: string;
  /** a check's two dice, total and result */
  dice?: number[]; total?: number; result?: string;
}

/** An action the player put on the list from the interface; `done` ones the engine already carried out (a purchase). */
export interface QueuedAction { text: string; done?: boolean }

export interface GameState extends Scene {
  v: 1;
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
  /** the state as the module began, for a retry after death */
  checkpoint?: string;
  /** places of an improvised module, made up as the player goes */
  extraPlaces?: string[];
}

export function emptyState(): GameState {
  return {
    v: 1, phase: 'creation', module: '', clock: 0, hubTime: 0, time: 0,
    people: {}, flags: {}, flagTimes: {}, fired: {}, seen: [], clues: [], rules: [], known: [],
    carry: {}, history: { done: [], dead: [], streak: 0 }, log: [], queue: [],
  };
}
