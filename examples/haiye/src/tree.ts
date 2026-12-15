/**
 * A behavior's tree: what doing something brings about, as the data writes it. Every behavior has one, an
 * act of a thing (红色座机's 拨号) and an action of a person on another (素霞's 攻击) alike; the engine walks it
 * (Engine.act) and tells the model only what came of it, never the tree. A check is a tree too, one the GM
 * writes on the spot for something the data has no tree for (Engine.check).
 *
 * A tree is a list of cases, tried in order: the first whose conditions all hold is taken, the rest are not
 * looked at. A case's `then` is what happens (an Outcome, a leaf) or a tree again. A case with no condition
 * always holds: it is what happens otherwise. When no case holds, nothing happens.
 *
 * The numbers of a condition or of a damage are expressions over the two sides: 自己 the one who does it,
 * 目标 the one it is done to, or anyone by name (素霞.体魄); of each, the attributes (体魄, 身手, …, as wounds,
 * hunger and pollution leave them) and 生命.
 * "(目标.身手 - 自己.身手) * 2": + - * /, brackets, max(…) and min(…), and the comparisons > >= < <= == !=.
 */
export type Expr = string | number;

/** What happens, the leaf of a tree. It falls on the target; on the one who did it when there is none; or on whom `to` says (自己, 目标, a name). */
export interface Outcome {
  /** what happened, told as it is */
  text?: string;
  /** a note for the GM instead: what comes of it is the model's, as the people of the data would do it */
  gm?: string;
  /** life lost; nothing when it comes to zero or less */
  damage?: Expr;
  die?: boolean;
  flags?: Record<string, string | boolean>;
  /** points of pollution */
  pollution?: number;
  track?: Record<string, number>;
  /** an item lost */
  lose?: string;
  to?: string;
  /**
   * What follows: `who`, when alive and there, does this action of theirs (攻击) on the one the outcome fell
   * on, and their own tree says what comes of it. 红色座机's 拨号: 素霞 comes, and attacks whoever dialled.
   */
  next?: { who: string; act: string };
}

/**
 * A case: its conditions, and what follows when they all hold.
 * - `if`, `unless`: flags set, flags not set (as everywhere in the data)
 * - `who`: one of these did it
 * - `by`: this person is alive and can get to where it is done the way anyone could (no locked door between,
 *   a climb of their own does not count); when the case is taken, they are there
 * - `test`: an expression that holds (a comparison, or a number above zero)
 * - `dialed`: the number dialled (a phone's 拨号) is one of these
 * - `also`: not a condition. What this case brings about happens, and the cases after it are tried as though
 *   it had not held: 拨号 gets the task force on the line and brings 素霞 too. No `chance` with it
 * - `chance`: an expression, its share of a hundred. One d100 is rolled for the cases by chance of a tree, and
 *   each takes the next share as it is come to: 45 then 20 are 1–45 and 46–65, the rest going on to what
 *   comes after. So three cases, the last with no chance, are a success, a success in part and a failure.
 */
export interface Case {
  if?: string[]; unless?: string[];
  who?: string[];
  by?: string;
  test?: Expr;
  chance?: Expr;
  dialed?: Array<string | number>;
  also?: boolean;
  then?: Outcome | Tree;
}
export type Tree = Case[];

/** A behavior's tree as a list of cases: an outcome written alone always happens. */
export function treeOf(does: Tree | Outcome | undefined): Tree {
  return !does ? [] : Array.isArray(does) ? does : [{ then: does }];
}

/** A number of one side by its name: undefined when that side has no such number. */
export type Lookup = (side: string, name: string) => number | undefined;

const WIDE: Record<string, string> = { '（': '(', '）': ')', '，': ',', '×': '*', '÷': '/', '－': '-', '＋': '+', '．': '.', '≥': '>=', '≤': '<=', '≠': '!=' };
const TOKEN = /\s*(\d+(?:\.\d+)?|>=|<=|==|!=|[-+*/(),.<>]|[\p{L}_][\p{L}\p{N}_]*)/uy;

/**
 * The value of an expression. A comparison is 1 when it holds, 0 when not. Throws on what it cannot read:
 * a name no side has, a bracket left open.
 */
export function calc(expr: Expr, get: Lookup): number {
  if (typeof expr === 'number') return expr;
  const text = String(expr).replace(/[（），×÷－＋．≥≤≠]/g, c => WIDE[c]);
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  for (let at = 0; at < text.length;) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (!m) { if (!text.slice(at).trim()) break; throw new Error(`读不懂「${expr}」里的「${text.slice(at).trim()}」`); }
    tokens.push(m[1]);
    at = TOKEN.lastIndex;
  }
  let i = 0;
  const peek = () => tokens[i], next = () => tokens[i++];
  const want = (t: string) => { if (next() !== t) throw new Error(`「${expr}」里少了「${t}」`); };
  const atom = (): number => {
    const t = next();
    if (t === undefined) throw new Error(`「${expr}」没有写完`);
    if (t === '(') { const v = compare(); want(')'); return v; }
    if (t === '-') return -atom();
    if (/^\d/.test(t)) return Number(t);
    if (t === 'max' || t === 'min') {
      want('(');
      const list = [compare()];
      while (peek() === ',') { next(); list.push(compare()); }
      want(')');
      return t === 'max' ? Math.max(...list) : Math.min(...list);
    }
    if (!/^[\p{L}_]/u.test(t)) throw new Error(`读不懂「${expr}」里的「${t}」`);
    want('.');
    const name = next() ?? '', v = get(t, name);
    if (v === undefined) throw new Error(`「${expr}」里的「${t}.${name}」没有这个数`);
    return v;
  };
  const term = (): number => {
    let v = atom();
    for (;;) {
      if (peek() === '*') { next(); v *= atom(); } else if (peek() === '/') { next(); v /= atom(); } else return v;
    }
  };
  const sum = (): number => {
    let v = term();
    for (;;) {
      if (peek() === '+') { next(); v += term(); } else if (peek() === '-') { next(); v -= term(); } else return v;
    }
  };
  const compare = (): number => {
    const a = sum(), op = peek();
    if (op === undefined || !/^(>=|<=|==|!=|>|<)$/.test(op)) return a;
    next();
    const b = sum();
    return Number(op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : op === '<=' ? a <= b : op === '==' ? a === b : a !== b);
  };
  const v = compare();
  if (i < tokens.length) throw new Error(`读不懂「${expr}」里的「${tokens[i]}」`);
  if (!Number.isFinite(v)) throw new Error(`「${expr}」算不出数`);
  return v;
}

/** Every expression of a tree, for checking the data as it is built. */
export function exprsOf(tree: Tree): Expr[] {
  return tree.flatMap(c => [
    ...(c.test !== undefined ? [c.test] : []),
    ...(c.chance !== undefined ? [c.chance] : []),
    ...(Array.isArray(c.then) ? exprsOf(c.then) : c.then?.damage !== undefined ? [c.then.damage] : []),
  ]);
}
