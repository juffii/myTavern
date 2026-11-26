/**
 * Macro engine compatible with SillyTavern's `{{macro}}` syntax.
 *
 * Supports nesting (`{{setvar::a::{{getvar::b}}}}`), legacy single-colon / space argument
 * forms (`{{random:a,b}}`, `{{roll 1d20}}`), scoped `{{if}}…{{else}}…{{/if}}`, variable
 * shorthands (`{{.x}}`, `{{$x += 1}}`), `{{trim}}` post-processing and `{{// comments}}`.
 * Evaluation is left-to-right, so `{{setvar}}` side effects are visible to later macros
 * in the same text — presets rely on this.
 *
 * Unknown macros are left untouched so later passes (Tavern Helper macro-likes, EJS) see them.
 */

export interface MacroVariables {
  getLocal(name: string): unknown;
  setLocal(name: string, value: unknown): void;
  deleteLocal(name: string): void;
  getGlobal(name: string): unknown;
  setGlobal(name: string, value: unknown): void;
  deleteGlobal(name: string): void;
}

export interface MacroChatInfo {
  lastMessage: string;
  lastMessageId: number;
  lastUserMessage: string;
  lastCharMessage: string;
  lastSwipeId: number;
  currentSwipeId: number;
  firstIncludedMessageId: number;
  lastUserMessageDate?: string;
}

export interface MacroEnv {
  user: string;
  char: string;
  group?: string;
  description?: string;
  personality?: string;
  scenario?: string;
  persona?: string;
  mesExamples?: string;
  mesExamplesRaw?: string;
  charPrompt?: string;
  charInstruction?: string;
  charDepthPrompt?: string;
  creatorNotes?: string;
  firstMessage?: string;
  charVersion?: string;
  systemPrompt?: string;
  model?: string;
  original?: string;
  input?: string;
  maxPrompt?: number;
  maxContext?: number;
  maxResponse?: number;
  lastGenerationType?: string;
  chatId?: string;
  pickRerollSeed?: number;
  chat?: () => MacroChatInfo;
  vars?: MacroVariables;
  outlets?: Record<string, string>;
  extensions?: string[];
  /** Extra macros registered at runtime (scripts, extensions). Keys are lower-case. */
  custom?: Map<string, CustomMacro>;
  /** Random source (0..1); defaults to Math.random */
  random?: () => number;
  /** Post-processing hook applied to every macro result (e.g. regex escaping for findRegex). */
  sanitize?: (value: string) => string;
}

/** A macro registered at runtime: resolved `args`, the raw body between the braces, and the call itself. */
export type CustomMacro = (args: string[], raw: string, call: CustomMacroCall) => string;
export interface CustomMacroCall {
  name: string;
  /** the arguments as written, before nested macros in them are resolved */
  rawArgs: string[];
  env: MacroEnv;
  resolve: (text: string) => string;
  /** where the macro starts in the text being evaluated */
  offset: number;
}

/**
 * ST MacroEngine `addPreProcessor` / `addPostProcessor`: text rewrites run before and after every
 * evaluation, by ascending priority. `env` is the ST-shaped environment (MacroEnvBuilder) of the call.
 */
export interface MacroProcessor { handler: (text: string, env: Record<string, any>) => string; priority: number; source: string }
export const macroProcessors: { pre: MacroProcessor[]; post: MacroProcessor[] } = { pre: [], post: [] };

/** ST's MacroEnv (macros/engine/MacroEnv.types.js) for this environment and input. */
export function stMacroEnv(env: MacroEnv, content: string): Record<string, any> {
  return {
    content,
    contentHash: 0,
    names: { user: env.user, char: env.char, group: env.group ?? env.char, groupNotMuted: env.group ?? env.char, notChar: env.user },
    character: {
      description: env.description, personality: env.personality, scenario: env.scenario, persona: env.persona,
      charPrompt: env.charPrompt, charInstruction: env.charInstruction, mesExamplesRaw: env.mesExamplesRaw,
      charDepthPrompt: env.charDepthPrompt, creatorNotes: env.creatorNotes, version: env.charVersion, firstMessage: env.firstMessage,
      alternateGreetings: [],
    },
    system: { model: env.model ?? '' },
    functions: { original: () => '', postProcess: (text: string) => text },
    dynamicMacros: {},
    extra: {},
  };
}

type Handler = (ctx: CallContext) => string;

interface CallContext {
  name: string;
  args: string[];
  /** raw (unresolved) argument text, used by delayed macros */
  rawArgs: string[];
  env: MacroEnv;
  resolve: (text: string) => string;
  offset: number;
}

const TRIM_MARK = '\u0000\u0001TRIM\u0001\u0000';

// ---------------------------------------------------------------------------
// Parsing

interface MacroNode {
  start: number;
  end: number; // index after the closing braces
  body: string;
}

/** Find the end of a `{{…}}` starting at `start` (which points at `{{`). Returns index after `}}` or -1. */
function findMacroEnd(text: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < text.length - 1) {
    if (text[i] === '{' && text[i + 1] === '{') {
      depth++;
      i += 2;
      continue;
    }
    if (text[i] === '}' && text[i + 1] === '}') {
      depth--;
      i += 2;
      if (depth === 0) return i;
      continue;
    }
    i++;
  }
  return -1;
}

function nextMacro(text: string, from: number): MacroNode | null {
  const i = text.indexOf('{{', from);
  if (i === -1) return null;
  const end = findMacroEnd(text, i);
  if (end === -1) return null;
  return { start: i, end, body: text.slice(i + 2, end - 2) };
}

/** Split on `sep` at nesting depth 0 (ignoring separators inside nested `{{…}}`). */
function splitTopLevel(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith('{{', i)) {
      depth++;
      i++;
      continue;
    }
    if (text.startsWith('}}', i)) {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (depth === 0 && text.startsWith(sep, i)) {
      out.push(text.slice(last, i));
      i += sep.length - 1;
      last = i + 1;
    }
  }
  out.push(text.slice(last));
  return out;
}

interface ParsedBody {
  kind: 'macro' | 'comment' | 'shorthand' | 'close';
  name: string;
  rawArgs: string[];
  /** shorthand */
  scope?: 'local' | 'global';
  varName?: string;
  op?: string;
  operand?: string;
}

const NAME_RE = /^([a-zA-Z_][\w-]*)/;
const SHORTHAND_RE = /^\s*([.$])([a-zA-Z_][\w]*(?:-[\w]+)*)\s*(\+\+|--|\?\?=|\|\|=|\?\?|\|\||-=|\+=|==|!=|>=|<=|>|<|=)?\s*([\s\S]*)$/;

function parseBody(body: string): ParsedBody {
  const trimmed = body.trim();
  if (trimmed.startsWith('//')) return { kind: 'comment', name: '//', rawArgs: [] };
  if (trimmed.startsWith('/')) {
    const m = trimmed.slice(1).match(NAME_RE);
    return { kind: 'close', name: (m?.[1] ?? '').toLowerCase(), rawArgs: [] };
  }
  const sm = trimmed.match(SHORTHAND_RE);
  if (sm && (trimmed[0] === '.' || trimmed[0] === '$')) {
    return {
      kind: 'shorthand',
      name: sm[1] === '.' ? 'getvar' : 'getglobalvar',
      rawArgs: [],
      scope: sm[1] === '.' ? 'local' : 'global',
      varName: sm[2],
      op: sm[3],
      operand: sm[4],
    };
  }
  const m = body.match(/^\s*([a-zA-Z_][\w-]*)/);
  if (!m) return { kind: 'macro', name: '', rawArgs: [] };
  const name = m[1];
  const rest = body.slice(m[0].length);
  let rawArgs: string[] = [];
  if (rest.startsWith('::')) rawArgs = splitTopLevel(rest.slice(2), '::');
  else if (rest.startsWith(':')) rawArgs = [rest.slice(1)];
  else if (/^\s/.test(rest) && rest.trim()) rawArgs = [rest.replace(/^\s+/, '')];
  else if (rest.trim()) rawArgs = [rest];
  // legacy names with suffixes like time_UTC+8
  const tm = body.trim().match(/^time_UTC([+-]\d+(?:\.\d+)?)$/i);
  if (tm) return { kind: 'macro', name: 'time_utc', rawArgs: [tm[1]] };
  return { kind: 'macro', name, rawArgs };
}

// ---------------------------------------------------------------------------
// Helpers

function stringify(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function isFalseBoolean(v: string): boolean {
  return ['false', 'off', '0', 'no', 'null', 'undefined'].includes(v.trim().toLowerCase());
}

function asNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** ST `addvar` semantics: numeric add, array push, or string concat. */
function addValue(current: unknown, delta: string): unknown {
  if (current === undefined || current === null || current === '') {
    const n = Number(delta);
    return delta.trim() !== '' && Number.isFinite(n) ? n : delta;
  }
  if (Array.isArray(current)) return [...current, delta];
  if (typeof current === 'string') {
    try {
      const parsed = JSON.parse(current);
      if (Array.isArray(parsed)) return JSON.stringify([...parsed, delta]);
    } catch { /* not json */ }
  }
  const a = Number(current);
  const b = Number(delta);
  if (Number.isFinite(a) && Number.isFinite(b) && String(current).trim() !== '' && delta.trim() !== '') return a + b;
  return String(current) + delta;
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h >>> 0;
}

function seededRandom(seed: number): () => number {
  let a = seed || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function splitChoices(args: string[]): string[] {
  if (args.length > 1) return args;
  const one = args[0] ?? '';
  // `{{random:a::b::c}}`: `::` takes precedence over commas
  if (one.includes('::')) return one.split('::').map(s => s.trim());
  // comma separated with `\,` escape
  return one
    .replace(/\\,/g, '\u0002')
    .split(',')
    .map(s => s.replace(/\u0002/g, ',').trim());
}

/** Dice roller for `{{roll}}`: supports NdM(+/-K), dM, plain N (=1dN). */
export function rollDice(expr: string, random: () => number = Math.random): number | null {
  let e = expr.replace(/\s+/g, '');
  if (/^\d+$/.test(e)) e = `1d${e}`;
  const m = e.match(/^(\d*)d(\d+)(?:([+-])(\d+))?$/i);
  if (!m) return null;
  const count = Math.min(Number(m[1] || 1), 1000);
  const sides = Number(m[2]);
  if (sides <= 0) return null;
  let total = 0;
  for (let i = 0; i < count; i++) total += 1 + Math.floor(random() * sides);
  if (m[3]) total += (m[3] === '-' ? -1 : 1) * Number(m[4]);
  return total;
}

// minimal moment-style formatting (used by {{date}}, {{datetimeformat}})
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function formatDate(date: Date, fmt: string): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const h12 = date.getHours() % 12 || 12;
  const tokens: Record<string, () => string> = {
    YYYY: () => String(date.getFullYear()),
    YY: () => String(date.getFullYear()).slice(-2),
    MMMM: () => MONTHS[date.getMonth()],
    MMM: () => MONTHS[date.getMonth()].slice(0, 3),
    MM: () => p(date.getMonth() + 1),
    M: () => String(date.getMonth() + 1),
    DD: () => p(date.getDate()),
    D: () => String(date.getDate()),
    dddd: () => WEEKDAYS[date.getDay()],
    ddd: () => WEEKDAYS[date.getDay()].slice(0, 3),
    HH: () => p(date.getHours()),
    H: () => String(date.getHours()),
    hh: () => p(h12),
    h: () => String(h12),
    mm: () => p(date.getMinutes()),
    m: () => String(date.getMinutes()),
    ss: () => p(date.getSeconds()),
    s: () => String(date.getSeconds()),
    A: () => (date.getHours() < 12 ? 'AM' : 'PM'),
    a: () => (date.getHours() < 12 ? 'am' : 'pm'),
  };
  // LT / LL / LLLL presets
  fmt = fmt.replace(/\bLLLL\b/g, 'dddd, MMMM D, YYYY h:mm A').replace(/\bLL\b/g, 'MMMM D, YYYY').replace(/\bLT\b/g, 'h:mm A');
  return fmt.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|m|ss|s|A|a/g, (tok, lit) =>
    lit !== undefined ? lit : tokens[tok]?.() ?? tok,
  );
}

function humanizeDuration(ms: number): string {
  const s = Math.abs(ms) / 1000;
  if (s < 45) return 'a few seconds';
  if (s < 90) return 'a minute';
  const m = s / 60;
  if (m < 45) return `${Math.round(m)} minutes`;
  if (m < 90) return 'an hour';
  const h = m / 60;
  if (h < 22) return `${Math.round(h)} hours`;
  if (h < 36) return 'a day';
  const d = h / 24;
  if (d < 26) return `${Math.round(d)} days`;
  if (d < 45) return 'a month';
  if (d < 320) return `${Math.round(d / 30)} months`;
  return d < 548 ? 'a year' : `${Math.round(d / 365)} years`;
}

// ---------------------------------------------------------------------------
// Built-in macros

const builtins = new Map<string, Handler>();
/** The names (lower-case) of the built-in macros, for ST's `macros.registry.hasMacro`. */
export function builtinMacroNames(): string[] {
  return [...builtins.keys()];
}
const reg = (names: string[], h: Handler) => names.forEach(n => builtins.set(n.toLowerCase(), h));

reg(['user'], c => c.env.user);
reg(['char'], c => c.env.char);
reg(['group', 'charIfNotGroup', 'groupNotMuted', 'notChar'], c => c.env.group ?? c.env.char);
reg(['description', 'charDescription'], c => c.resolve(c.env.description ?? ''));
reg(['personality', 'charPersonality'], c => c.resolve(c.env.personality ?? ''));
reg(['scenario', 'charScenario'], c => c.resolve(c.env.scenario ?? ''));
reg(['persona'], c => c.resolve(c.env.persona ?? ''));
reg(['mesExamples'], c => c.resolve(c.env.mesExamples ?? ''));
reg(['mesExamplesRaw'], c => c.env.mesExamplesRaw ?? c.env.mesExamples ?? '');
reg(['charPrompt'], c => c.resolve(c.env.charPrompt ?? ''));
reg(['charInstruction', 'charJailbreak'], c => c.resolve(c.env.charInstruction ?? ''));
reg(['charDepthPrompt'], c => c.resolve(c.env.charDepthPrompt ?? ''));
reg(['creatorNotes', 'charCreatorNotes'], c => c.env.creatorNotes ?? '');
reg(['charFirstMessage'], c => c.env.firstMessage ?? '');
reg(['charVersion', 'version', 'char_version'], c => c.env.charVersion ?? '');
reg(['systemPrompt'], c => c.resolve(c.env.systemPrompt ?? ''));
reg(['model'], c => c.env.model ?? '');
reg(['original'], c => c.env.original ?? '');
reg(['input'], c => c.env.input ?? '');
reg(['maxPrompt', 'maxPromptTokens'], c => String(c.env.maxPrompt ?? 0));
reg(['maxContext', 'maxContextTokens'], c => String(c.env.maxContext ?? 0));
reg(['maxResponse', 'maxResponseTokens'], c => String(c.env.maxResponse ?? 0));
reg(['lastGenerationType'], c => c.env.lastGenerationType ?? 'normal');
reg(['isMobile'], () => 'false');
reg(['newline'], () => '\n');
reg(['space'], () => ' ');
reg(['noop'], () => '');
reg(['hasExtension'], c => String((c.env.extensions ?? []).includes(c.args[0] ?? '')));
reg(['outlet'], c => c.env.outlets?.[(c.args[0] ?? '').trim()] ?? '');
reg(['reverse'], c => Array.from(c.args.join('::')).reverse().join(''));
reg(['banned'], () => '');

// chat state
const chatInfo = (c: CallContext): MacroChatInfo =>
  c.env.chat?.() ?? { lastMessage: '', lastMessageId: -1, lastUserMessage: '', lastCharMessage: '', lastSwipeId: 0, currentSwipeId: 0, firstIncludedMessageId: 0 };
reg(['lastMessage'], c => chatInfo(c).lastMessage);
reg(['lastMessageId'], c => String(chatInfo(c).lastMessageId));
reg(['lastUserMessage'], c => chatInfo(c).lastUserMessage);
reg(['lastCharMessage'], c => chatInfo(c).lastCharMessage);
reg(['lastSwipeId'], c => String(chatInfo(c).lastSwipeId));
reg(['currentSwipeId'], c => String(chatInfo(c).currentSwipeId));
reg(['firstIncludedMessageId', 'firstDisplayedMessageId'], c => String(chatInfo(c).firstIncludedMessageId));

// time
reg(['time'], () => formatDate(new Date(), 'LT'));
reg(['date'], () => formatDate(new Date(), 'LL'));
reg(['weekday'], () => formatDate(new Date(), 'dddd'));
reg(['isotime'], () => formatDate(new Date(), 'HH:mm'));
reg(['isodate'], () => formatDate(new Date(), 'YYYY-MM-DD'));
reg(['datetimeformat'], c => formatDate(new Date(), c.args.join('::')));
reg(['time_utc'], c => {
  const offset = Number(c.args[0] ?? 0);
  const d = new Date(Date.now() + new Date().getTimezoneOffset() * 60000 + offset * 3600000);
  return formatDate(d, 'LT');
});
reg(['idle_duration', 'idleDuration'], c => {
  const last = chatInfo(c).lastUserMessageDate;
  if (!last) return 'just now';
  return humanizeDuration(Date.now() - new Date(last).getTime());
});
reg(['timeDiff'], c => {
  const a = new Date(c.args[0] ?? '').getTime();
  const b = new Date(c.args[1] ?? '').getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return '';
  return humanizeDuration(a - b);
});

// randomness
reg(['random'], c => {
  const choices = splitChoices(c.args);
  if (!choices.length) return '';
  return choices[Math.floor((c.env.random ?? Math.random)() * choices.length)];
});
reg(['pick'], c => {
  const choices = splitChoices(c.args);
  if (!choices.length) return '';
  const rng = seededRandom(hashString(`${c.env.chatId ?? ''}|${c.rawArgs.join('::')}|${c.offset}${c.env.pickRerollSeed ? `|${c.env.pickRerollSeed}` : ''}`));
  return choices[Math.floor(rng() * choices.length)];
});
reg(['roll'], c => {
  const r = rollDice((c.args[0] ?? '').trim(), c.env.random);
  return r === null ? '' : String(r);
});

// variables
const local = (c: CallContext) => c.env.vars;
reg(['getvar'], c => stringify(local(c)?.getLocal(c.args[0]?.trim() ?? '')));
reg(['setvar'], c => {
  local(c)?.setLocal(c.args[0]?.trim() ?? '', c.args.slice(1).join('::'));
  return '';
});
reg(['addvar'], c => {
  const name = c.args[0]?.trim() ?? '';
  local(c)?.setLocal(name, addValue(local(c)?.getLocal(name), c.args.slice(1).join('::')));
  return '';
});
reg(['incvar'], c => {
  const name = c.args[0]?.trim() ?? '';
  const v = asNumber(local(c)?.getLocal(name)) + 1;
  local(c)?.setLocal(name, v);
  return String(v);
});
reg(['decvar'], c => {
  const name = c.args[0]?.trim() ?? '';
  const v = asNumber(local(c)?.getLocal(name)) - 1;
  local(c)?.setLocal(name, v);
  return String(v);
});
reg(['hasvar', 'varexists'], c => String(local(c)?.getLocal(c.args[0]?.trim() ?? '') !== undefined));
reg(['deletevar', 'flushvar'], c => {
  local(c)?.deleteLocal(c.args[0]?.trim() ?? '');
  return '';
});
reg(['getglobalvar'], c => stringify(local(c)?.getGlobal(c.args[0]?.trim() ?? '')));
reg(['setglobalvar'], c => {
  local(c)?.setGlobal(c.args[0]?.trim() ?? '', c.args.slice(1).join('::'));
  return '';
});
reg(['addglobalvar'], c => {
  const name = c.args[0]?.trim() ?? '';
  local(c)?.setGlobal(name, addValue(local(c)?.getGlobal(name), c.args.slice(1).join('::')));
  return '';
});
reg(['incglobalvar'], c => {
  const name = c.args[0]?.trim() ?? '';
  const v = asNumber(local(c)?.getGlobal(name)) + 1;
  local(c)?.setGlobal(name, v);
  return String(v);
});
reg(['decglobalvar'], c => {
  const name = c.args[0]?.trim() ?? '';
  const v = asNumber(local(c)?.getGlobal(name)) - 1;
  local(c)?.setGlobal(name, v);
  return String(v);
});
reg(['hasglobalvar', 'globalvarexists'], c => String(local(c)?.getGlobal(c.args[0]?.trim() ?? '') !== undefined));
reg(['deleteglobalvar', 'flushglobalvar'], c => {
  local(c)?.deleteGlobal(c.args[0]?.trim() ?? '');
  return '';
});

export const KNOWN_MACROS: ReadonlySet<string> = new Set(builtins.keys());

// ---------------------------------------------------------------------------
// Evaluation

function evalShorthand(p: ParsedBody, env: MacroEnv, resolve: (s: string) => string): string {
  const vars = env.vars;
  if (!vars) return '';
  const get = p.scope === 'local' ? (n: string) => vars.getLocal(n) : (n: string) => vars.getGlobal(n);
  const set = p.scope === 'local' ? (n: string, v: unknown) => vars.setLocal(n, v) : (n: string, v: unknown) => vars.setGlobal(n, v);
  const name = p.varName!;
  const cur = get(name);
  const operand = p.operand !== undefined ? resolve(p.operand) : '';
  switch (p.op) {
    case undefined:
      return stringify(cur);
    case '=':
      set(name, operand);
      return '';
    case '++': {
      const v = asNumber(cur) + 1;
      set(name, v);
      return String(v);
    }
    case '--': {
      const v = asNumber(cur) - 1;
      set(name, v);
      return String(v);
    }
    case '+=':
      set(name, addValue(cur, operand));
      return '';
    case '-=':
      set(name, asNumber(cur) - asNumber(operand));
      return '';
    case '??':
      return cur === undefined || cur === null ? operand : stringify(cur);
    case '||':
      return cur === undefined || cur === null || cur === '' || isFalseBoolean(stringify(cur)) ? operand : stringify(cur);
    case '??=':
      if (cur === undefined || cur === null) {
        set(name, operand);
        return operand;
      }
      return stringify(cur);
    case '||=':
      if (!cur || isFalseBoolean(stringify(cur))) {
        set(name, operand);
        return operand;
      }
      return stringify(cur);
    case '==':
      return String(stringify(cur) === operand);
    case '!=':
      return String(stringify(cur) !== operand);
    case '>':
      return String(asNumber(cur) > asNumber(operand));
    case '>=':
      return String(asNumber(cur) >= asNumber(operand));
    case '<':
      return String(asNumber(cur) < asNumber(operand));
    case '<=':
      return String(asNumber(cur) <= asNumber(operand));
  }
  return '';
}

/** Find the matching `{{/name}}` for a scoped macro opened at `from`. Returns [contentEnd, closeEnd] or null. */
function findScopedClose(text: string, from: number, name: string): [number, number] | null {
  let depth = 1;
  let pos = from;
  for (;;) {
    const node = nextMacro(text, pos);
    if (!node) return null;
    const p = parseBody(node.body);
    if (p.kind === 'close' && p.name === name) {
      depth--;
      if (depth === 0) return [node.start, node.end];
    } else if (p.kind === 'macro' && p.name.toLowerCase() === name && (name !== 'if' || p.rawArgs.length === 1)) {
      depth++;
    }
    pos = node.end;
  }
}

function splitElse(content: string): [string, string | undefined] {
  let depth = 0;
  let pos = 0;
  for (;;) {
    const node = nextMacro(content, pos);
    if (!node) return [content, undefined];
    const p = parseBody(node.body);
    if (p.kind === 'macro' && p.name.toLowerCase() === 'if' && p.rawArgs.length === 1) depth++;
    else if (p.kind === 'close' && p.name === 'if') depth--;
    else if (p.kind === 'macro' && p.name.toLowerCase() === 'else' && depth === 0) {
      return [content.slice(0, node.start), content.slice(node.end)];
    }
    pos = node.end;
  }
}

const MAX_DEPTH = 24;

function evaluate(text: string, env: MacroEnv, depth: number): string {
  if (!text || depth > MAX_DEPTH || !text.includes('{{')) return text;
  const resolve = (s: string) => evaluate(s, env, depth + 1);
  let out = '';
  let pos = 0;
  for (;;) {
    const node = nextMacro(text, pos);
    if (!node) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, node.start);
    pos = node.end;
    const p = parseBody(node.body);

    if (p.kind === 'comment') continue;
    if (p.kind === 'close') {
      // stray closing tag: keep as-is
      out += text.slice(node.start, node.end);
      continue;
    }
    if (p.kind === 'shorthand') {
      out += sanitize(env, evalShorthand(p, env, resolve));
      continue;
    }

    const lname = p.name.toLowerCase();

    // scoped {{if cond}}…{{/if}} and inline {{if::cond::then::else}}
    if (lname === 'if') {
      if (p.rawArgs.length === 1) {
        const close = findScopedClose(text, node.end, 'if');
        const content = close ? text.slice(node.end, close[0]) : '';
        if (close) pos = close[1];
        const [thenBranch, elseBranch] = splitElse(content);
        const chosen = evalCondition(p.rawArgs[0], env, resolve) ? thenBranch : elseBranch ?? '';
        out += resolve(chosen.replace(/^\n/, '').replace(/\n$/, ''));
      } else if (p.rawArgs.length >= 2) {
        const ok = evalCondition(p.rawArgs[0], env, resolve);
        out += resolve(ok ? p.rawArgs[1] : p.rawArgs[2] ?? '');
      }
      continue;
    }
    if (lname === 'else') continue;

    // scoped {{trim}}…{{/trim}}; otherwise {{trim}} trims surrounding newlines
    if (lname === 'trim') {
      const close = p.rawArgs.length === 0 ? findScopedClose(text, node.end, 'trim') : null;
      if (close && !text.slice(node.end, close[0]).includes('{{trim}}')) {
        out += resolve(text.slice(node.end, close[0])).trim();
        pos = close[1];
      } else {
        out += TRIM_MARK;
      }
      continue;
    }

    const handler = builtins.get(lname);
    const custom = env.custom?.get(lname);
    if (!handler && !custom) {
      // unknown macro: resolve nested known macros in the arguments, keep the wrapper
      out += node.body.includes('{{') ? `{{${resolve(node.body)}}}` : text.slice(node.start, node.end);
      continue;
    }
    const args = p.rawArgs.map(resolve);
    try {
      const value = custom
        ? custom(args, node.body, { name: lname, rawArgs: p.rawArgs, env, resolve, offset: node.start })
        : handler!({ name: lname, args, rawArgs: p.rawArgs, env, resolve, offset: node.start });
      out += sanitize(env, value ?? '');
    } catch {
      out += '';
    }
  }
  return out;
}

function sanitize(env: MacroEnv, value: string): string {
  return env.sanitize ? env.sanitize(value) : value;
}

function evalCondition(rawCondition: string, env: MacroEnv, resolve: (s: string) => string): boolean {
  let cond = rawCondition.trim();
  let inverted = false;
  if (cond.startsWith('!')) {
    inverted = true;
    cond = cond.slice(1).trim();
  }
  let value = resolve(cond);
  const sh = value.match(/^([.$])([a-zA-Z_][\w-]*)$/);
  if (sh) {
    value = stringify(sh[1] === '.' ? env.vars?.getLocal(sh[2]) : env.vars?.getGlobal(sh[2]));
  } else if (/^[a-zA-Z_][\w-]*$/.test(value) && builtins.has(value.toLowerCase())) {
    value = resolve(`{{${value}}}`);
  }
  const falsy = value === '' || isFalseBoolean(value);
  return inverted ? falsy : !falsy;
}

const LEGACY_ANGLE = /<(USER|BOT|CHAR|CHARIFNOTGROUP|GROUP)>/gi;

/** Substitute macros in `text`. Equivalent of ST's `substituteParams`. */
export function substituteMacros(text: string, env: MacroEnv): string {
  if (!text) return text ?? '';
  const processed = macroProcessors.pre.length || macroProcessors.post.length;
  const stEnv = processed ? Object.freeze(stMacroEnv(env, text)) : null;
  for (const { handler } of macroProcessors.pre) {
    try { text = String(handler(text, stEnv!) ?? ''); } catch (err) { console.warn('[macros] pre-processor failed', err); }
  }
  let out = evaluate(text, env, 0);
  if (out.includes(TRIM_MARK)) out = out.replace(/(?:\r?\n)*\u0000\u0001TRIM\u0001\u0000(?:\r?\n)*/g, '');
  out = out.replace(LEGACY_ANGLE, (_m, tag: string) => (tag.toUpperCase() === 'USER' ? env.user : env.char));
  for (const { handler } of macroProcessors.post) {
    try { out = String(handler(out, stEnv!) ?? ''); } catch (err) { console.warn('[macros] post-processor failed', err); }
  }
  return out;
}

/** Escape a macro result for use inside a regex source (ST `sanitizeRegexMacro`). */
export function escapeRegexMacro(x: string): string {
  return x.replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, s => {
    switch (s) {
      case '\n':
        return '\\n';
      case '\r':
        return '\\r';
      case '\t':
        return '\\t';
      case '\v':
        return '\\v';
      case '\f':
        return '\\f';
      case '\0':
        return '\\0';
      default:
        return '\\' + s;
    }
  });
}
