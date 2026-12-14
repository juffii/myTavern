/**
 * STscript (SillyTavern slash commands) interpreter: `/cmd named=value unnamed | /next {{pipe}}`.
 * Supports quoting, `{: closures :}`, scoped variables (/let /var, {{var::x}}), control flow
 * (/if /while /times /run /return /abort) and the commands cards commonly use.
 */
import type { CustomMacro } from '@core/macros/engine';
import { get as lodashGet } from 'lodash-es';
import DOMPurify from 'dompurify';
import { entityTags } from './tags';
import { installExpressionCommands } from './expressions';
import { promptState as st, chat, name1, powerUser } from './state';
import { substituteMacros } from '@core/macros/engine';
import { eventSource, event_types } from './bus';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from './popup';
import { delay, uuidv4, escapeHtml } from './util';
import { StscriptSyntaxParser } from '@core/stscript-parser';
import { SyntaxClosure, type StscriptCommandDefinition } from '@core/stscript-model';
import { SlashCommand, SlashCommandArgument, SlashCommandNamedArgument } from '@core/stscript-command';
import { nativeCommandMetadata } from '@core/stscript-native-metadata';
import { parseNumericSeries, scriptRegex, arrayWrap, arrayUnwrap, trimToStartSentence, trimToEndSentence } from '@core/stscript-values';
import { encodeTextAsync, decodeTextAsync } from './tokenizers';
import { countTokensAsync } from './token-counts';
import { getPromptOrder } from '@core/prompt/assemble';
import { slashCommandReturnHelper } from './slash-return';
import { installAppSlashCommands } from './slash-app';
import { installBuiltinSlashCommands } from './slash-builtins';
import { runGenerationCommand } from './generation-command';
import { extensionEnabled } from './extensions';
import { ScriptExecutionController, ScriptStopped, type ScriptFrame, type ScriptLocation } from '@core/slash-debug';
import { t } from '../i18n';
import { checkAccess } from '../api';
import { STSCRIPT_APP } from './apps';

// ---- parsing -------------------------------------------------------------------------------

/** ST SlashCommandBreakController: a closure's /break, as its caller sees it. */
export class SlashCommandBreakController {
  isBreak = false;
  break(): void { this.isBreak = true; }
}

export class Closure {
  syntax?: SyntaxClosure;
  breakController?: SlashCommandBreakController;
  executeNow = false;
  argumentList: Array<{ name: string; value: Value }> = [];
  providedArgumentList: Array<{ name: string; value: Value }> = [];
  abortController?: ScriptAbortController;
  onProgress?: (done: number, total: number) => void;
  get commandCount(): number { return syntaxCommandCount(this.syntax ?? createSyntaxParser(this.scope).parse(this.source, false, this.scope.parserFlags)); }
  get rawText(): string { return this.source; }
  set rawText(value: string) { this.source = value; this.syntax = undefined; }
  toString(): string { return `[Closure]${this.executeNow ? '()' : ''}`; }
  source: string;
  scope: Scope;
  location?: ScriptLocation;
  constructor(sourceOrParent: string | Scope = '', parent?: Scope, location?: ScriptLocation) {
    this.source = typeof sourceOrParent === 'string' ? sourceOrParent : '';
    this.scope = new Scope(sourceOrParent instanceof Scope ? sourceOrParent : parent);
    this.location = location;
  }
  getCopy(): Closure {
    const copy = new Closure(this.source, undefined, this.location);
    copy.scope = this.scope.getCopy(); copy.syntax = this.syntax; copy.executeNow = this.executeNow;
    copy.argumentList = this.argumentList.map(arg => ({ ...arg })); copy.providedArgumentList = this.providedArgumentList.map(arg => ({ ...arg }));
    copy.abortController = this.abortController; copy.onProgress = this.onProgress; copy.breakController = this.breakController;
    return copy;
  }
  async execute(): Promise<ExecResult> {
    const result = await executeSlashCommands(this.source, { scope: this.scope.parent, pipe: this.scope.pipe, closure: this, abortController: this.abortController, onProgress: this.onProgress });
    if (result.isError) throw new Error(result.errorMessage);
    if (result.isBreak) this.breakController?.break();
    return result;
  }
}

export class Scope {
  vars = new Map<string, unknown>();
  variables: Record<string, unknown> = mapProperties(this.vars);
  macros: Record<string, unknown> = Object.create(null);
  get variableNames(): string[] { return [...this.vars.keys()]; }
  private ownPipe?: Value;
  get pipe(): Value { return this.ownPipe ?? this.parent?.pipe ?? ''; }
  set pipe(value: Value) { this.ownPipe = value; }
  onProgress?: (done: number, total: number) => void;
  getProgress(): Scope['onProgress'] { return this.onProgress ?? this.parent?.getProgress(); }
  parserFlags?: Record<number, boolean>;
  abortController?: ScriptAbortController;
  getAbortController(): ScriptAbortController | undefined { return this.abortController ?? this.parent?.getAbortController(); }
  get allVariableNames(): string[] { return [...new Set([...this.vars.keys(), ...(this.parent?.allVariableNames ?? [])])]; }
  get macroList(): Array<{ key: string; value: unknown }> { return Object.entries(this.macros).map(([key, value]) => ({ key, value })).concat(this.parent?.macroList ?? []); }
  setMacro(key: string, value: unknown, overwrite = true): void { if (overwrite || !this.macroList.some(m => m.key === key)) this.macros[key] = value; }
  quickReplyArgs?: Record<string, string>;
  execution?: { controller: ScriptExecutionController; depth: number; location: ScriptLocation };
  getExecution(): Scope['execution'] { return this.execution ?? this.parent?.getExecution(); }
  constructor(public parent?: Scope) {}
  getCopy(): Scope {
    const copy = new Scope(this.parent);
    for (const [name, value] of this.vars) copy.vars.set(name, value);
    Object.assign(copy.macros, this.macros); copy.ownPipe = this.ownPipe;
    copy.parserFlags = this.parserFlags; copy.abortController = this.abortController; copy.execution = this.execution;
    copy.quickReplyArgs = this.quickReplyArgs && { ...this.quickReplyArgs }; copy.onProgress = this.onProgress;
    return copy;
  }
  get(name: string): unknown {
    if (this.vars.has(name)) return this.vars.get(name);
    return this.parent?.get(name);
  }
  has(name: string): boolean {
    return this.vars.has(name) || !!this.parent?.has(name);
  }
  set(name: string, value: unknown): void {
    if (this.vars.has(name)) this.vars.set(name, value);
    else if (this.parent?.has(name)) this.parent.set(name, value);
    else throw new Error(`No such variable: "${name}"`);
  }
  let(name: string, value: unknown): void {
    if (this.vars.has(name)) throw new Error(`Variable named "${name}" already exists.`);
    this.vars.set(name, value);
  }
  existsVariable(name: string): boolean { return this.has(name); }
  existsVariableInScope(name: string): boolean { return this.vars.has(name); }
  letVariable(name: string, value: unknown = undefined): void { this.let(name, value); }
  getVariable(name: string, index?: string | null): unknown {
    if (!this.has(name)) throw new Error(`No such variable: "${name}"`);
    const value = this.get(name);
    if (index != null) { const item = indexedValue(typeof value === 'string' ? parseMaybeJson(value) : value, index); return typeof item === 'object' ? JSON.stringify(item) : item ?? ''; }
    return typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value)) ? Number(value) : value ?? '';
  }
  setVariable(name: string, value: unknown, index?: string | null, type?: string | null): unknown {
    if (index != null) {
      const previous = this.getVariable(name);
      const parsed: any = typeof previous === 'string' ? parseMaybeJson(previous) : previous;
      const next = convertValueType(value, type);
      parsed[indexKey(index)] = next;
      this.set(name, typeof previous === 'string' ? JSON.stringify(parsed) : parsed);
    } else this.set(name, value);
    return value;
  }
  getQuickReplyArgs(): Record<string, string> | undefined {
    const inherited = this.parent?.getQuickReplyArgs();
    return this.quickReplyArgs ? { ...inherited, ...this.quickReplyArgs } : inherited;
  }
}

function mapProperties(values: Map<string, unknown>): Record<string, unknown> {
  return new Proxy(Object.create(null), {
    get: (_target, key) => typeof key === 'string' ? values.get(key) : undefined,
    set: (_target, key, value) => { if (typeof key !== 'string') return false; values.set(key, value); return true; },
    deleteProperty: (_target, key) => typeof key === 'string' && values.delete(key),
    has: (_target, key) => typeof key === 'string' && values.has(key),
    ownKeys: () => [...values.keys()],
    getOwnPropertyDescriptor: (_target, key) => typeof key === 'string' && values.has(key) ? { configurable: true, enumerable: true, writable: true, value: values.get(key) } : undefined,
  });
}

type Value = string | Closure;
export interface ScriptAbortController { signal: { aborted: boolean; paused?: boolean; isQuiet?: boolean; reason?: unknown }; abort?: (reason?: string, isQuiet?: boolean) => void }
export class SlashCommandAbortController extends EventTarget implements ScriptAbortController {
  signal = { aborted: false, paused: false, isQuiet: false, reason: '' };
  abort(reason = 'No reason.', isQuiet = false): void { Object.assign(this.signal, { aborted: true, isQuiet, reason }); this.dispatchEvent(new Event('abort')); }
  pause(reason = 'No reason.'): void { Object.assign(this.signal, { paused: true, reason }); this.dispatchEvent(new Event('pause')); }
  continue(reason = 'No reason.'): void { Object.assign(this.signal, { paused: false, reason }); this.dispatchEvent(new Event('continue')); }
}

export interface Command {
  start: number;
  end: number;
  name: string;
  named: Record<string, Value>;
  unnamed: Value[];
  /** unnamed text exactly as written (before splitting) */
  unnamedRaw: string;
  injectPipe: boolean;
  pipeInjected?: boolean;
  parserFlags: Record<number, boolean>;
  namedAssignments?: Array<{ name: string; value: Value }>;
  resolvedNamed?: Record<string, Value | Value[]>;
}

/** Parse with the native ST grammar; execution scopes remain local to myTavern. */
export function parseScript(text: string, scope: Scope, location?: ScriptLocation): Command[] {
  const parser = createSyntaxParser(scope);
  return commandsFromSyntax(parser.parse(text, true, scope.parserFlags), scope, location ?? { source: 'STscript', text, offset: 0 });
}

function createSyntaxParser(scope: Scope): StscriptSyntaxParser {
  return new StscriptSyntaxParser(commandDefinitions, (powerUser() as any)?.stscript?.parser?.flags ?? {}, false);
}

function closureFromSyntax(ast: SyntaxClosure, scope: Scope, location: ScriptLocation): Closure {
  const closure = new Closure(ast.rawText, scope, { ...location, offset: location.offset + ast.start });
  closure.syntax = ast;
  closure.executeNow = ast.executeNow;
  closure.abortController = scope.getAbortController();
  closure.argumentList = ast.argumentList.map(arg => ({ name: arg.name, value: valueFromSyntax(arg.value, scope, location) }));
  return closure;
}
function valueFromSyntax(value: string | SyntaxClosure, scope: Scope, location: ScriptLocation): Value {
  return value instanceof SyntaxClosure ? closureFromSyntax(value, scope, location) : value;
}
function commandsFromSyntax(ast: SyntaxClosure, scope: Scope, location: ScriptLocation): Command[] {
  return ast.executorList.map(node => ({
    start: Math.max(0, node.start - 1), end: node.end, name: node.name,
    named: Object.fromEntries(node.namedArgumentList.map(arg => [arg.name, valueFromSyntax(arg.value, scope, location)])),
    unnamed: node.unnamedArgumentList.map(arg => valueFromSyntax(arg.value, scope, location)),
    unnamedRaw: node.unnamedArgumentList.length ? ast.fullText.slice(node.startUnnamedArgs || node.unnamedArgumentList[0].start, node.endUnnamedArgs || node.end) : '',
    injectPipe: node.injectPipe, parserFlags: node.parserFlags,
    namedAssignments: node.namedArgumentList.map(arg => ({ name: arg.name, value: valueFromSyntax(arg.value, scope, location) })),
  }));
}

// ---- execution --------------------------------------------------------------------------------

export class AbortError extends Error {
  constructor(
    public quiet = false,
    message = 'aborted',
  ) {
    super(message);
  }
}

class BreakSignal {
  constructor(public value: Value) {}
}

export interface ExecResult {
  pipe: Value;
  interrupt: boolean;
  isBreak: boolean;
  isAborted: boolean;
  isQuietlyAborted: boolean;
  abortReason: string;
  isError: boolean;
  errorMessage: string;
}
export class SlashCommandClosureResult implements ExecResult {
  pipe: Value = '';
  interrupt = false;
  isBreak = false;
  isAborted = false;
  isQuietlyAborted = false;
  abortReason = '';
  isError = false;
  errorMessage = '';
}

type Handler = (ctx: Ctx, cmd: Command) => Promise<unknown> | unknown;

export interface Ctx {
  scope: Scope;
  pipe: Value;
  resolved: boolean;
  resolve: (value: Value) => Promise<Value | Value[]>;
  /** substitute macros (incl. {{pipe}}, {{var::}}) in a string arg */
  sub: (v: string) => string;
  /** named arg as string (substituted), or default */
  arg: (cmd: Command, name: string, def?: string) => string;
  /** all unnamed args joined; pipe injection is handled by the executor */
  text: (cmd: Command) => string;
  run: (v: Value | undefined, extraScope?: Record<string, unknown>) => Promise<Value>;
}

const commands = new Map<string, Handler>();
const aliases = new Map<string, string>();
const commandDefinitions: Record<string, StscriptCommandDefinition> = Object.create(null);
const splitCommands = new Set(['let', 'var', 'times', 'if', 'while', 'import', 'qr-arg', 'add', 'sub', 'mul', 'div', 'mod', 'pow', 'min', 'max', 'tools-register', 'tool-register']);
export const getSlashCommandNames = (): string[] => [...new Set([...commands.keys(), ...aliases.keys()])];
export function configureSlashExtensions(): void {
  for (const [extension, names] of Object.entries({ regex: ['regex', 'regex-state', 'regex-toggle', 'regex-preset'], 'connection-manager': ['profile', 'profile-list', 'profile-get', 'profile-create', 'profile-update', 'profile-genstream'], 'quick-reply': ['qr', 'qr-arg', 'import'] })) {
    if (extensionEnabled(extension)) continue;
    for (const name of names) {
      const definition = commandDefinitions[name]; commands.delete(name);
      for (const [alias, target] of aliases) if (target === name) aliases.delete(alias);
      for (const key of Object.keys(commandDefinitions)) if (commandDefinitions[key] === definition) delete commandDefinitions[key];
    }
  }
}
const register = (names: string | string[], fn: Handler, props: Partial<SlashCommand> = {}) => {
  const requested = Array.isArray(names) ? names : [names];
  const list = [...new Set([...requested, ...(nativeCommandMetadata[requested[0]]?.aliases ?? [])])];
  commands.set(list[0], fn);
  const metadata = nativeCommandMetadata[list[0]];
  const definition = SlashCommand.fromProps({ name: list[0], aliases: list.slice(1), splitUnnamedArgument: splitCommands.has(list[0]), unnamedArgumentList: [{} as any], ...metadata,
    ...(metadata ? { namedArgumentList: (metadata.namedArgumentList ?? []).map((arg: any) => SlashCommandNamedArgument.fromProps(arg)), unnamedArgumentList: (metadata.unnamedArgumentList ?? []).map((arg: any) => SlashCommandArgument.fromProps(arg)) } : {}), ...props });
  definition.callback = (named, unnamed) => {
    const scope: Scope = named._scope ?? new Scope(globalScope), ctx = makeCtx(scope, scope.pipe); ctx.resolved = true;
    const cmd: Command = { start: 0, end: 0, name: list[0], named, resolvedNamed: named, unnamed: Array.isArray(unnamed) ? unnamed : [unnamed ?? ''], unnamedRaw: '', injectPipe: true, parserFlags: named._parserFlags ?? {} };
    return fn(ctx, cmd);
  };
  if (['let', 'var', 'times', 'qr-arg'].includes(list[0])) definition.splitUnnamedArgumentCount = 1;
  for (const name of list) commandDefinitions[name] = definition;
  for (const a of list.slice(1)) aliases.set(a, list[0]);
};

export function registerSlashCommand(name: string, fn: (named: Record<string, string>, unnamed: string) => unknown, aliasList: string[] = []): void {
  register([name.toLowerCase(), ...aliasList.map(a => a.toLowerCase())], async (ctx, cmd) => {
    const named: Record<string, string> = {};
    for (const [k, v] of Object.entries(cmd.named)) named[k] = typeof v === 'string' ? ctx.sub(v) : v.source;
    return fn(named, ctx.text(cmd));
  });
}

const toStr = (v: unknown): string => (v === undefined || v === null ? '' : v instanceof Closure ? v.toString() : typeof v === 'object' ? JSON.stringify(v) : String(v));
const toPipe = (v: unknown): Value => v instanceof Closure ? v : toStr(v);
function convertValueType(value: unknown, type?: string | null): unknown {
  if (value instanceof Closure) return value;
  switch (type?.trim().toLowerCase()) {
    case 'string': case 'str': return String(value);
    case 'number': return Number(value);
    case 'int': return parseInt(String(value), 10);
    case 'float': return parseFloat(String(value));
    case 'boolean': case 'bool': return /^(true|on|yes|1)$/i.test(String(value));
    case 'null': return null;
    case 'undefined': case 'none': return undefined;
    case 'array': case 'list': { const parsed = typeof value === 'string' ? parseMaybeJson(value) : value; return Array.isArray(parsed) ? parsed : []; }
    case 'object': case 'dict': case 'dictionary': { const parsed = typeof value === 'string' ? parseMaybeJson(value) : value; return typeof parsed === 'object' ? parsed : {}; }
    default: return value;
  }
}
const toNum = (v: unknown) => {
  const n = Number(v);
  return Number.isNaN(n) ? 0 : n;
};
const parseMaybeJson = (v: string): unknown => {
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};
const indexKey = (index: string): string | number => Number.isNaN(Number(index)) ? index : Number(index);
const indexedValue = (value: unknown, index: string): unknown => value == null ? undefined : (value as any)[indexKey(index)];

function makeCtx(scope: Scope, pipe: Value): Ctx {
  const values = new Map<string, Closure>();
  const encode = (value: unknown): string => {
    if (!(value instanceof Closure)) return toStr(value);
    const marker = `\uFFF0${uuidv4()}\uFFF0`; values.set(marker, value); return marker;
  };
  const ctx: Ctx = {
    scope,
    pipe,
    resolved: false,
    resolve: async value => {
      if (value instanceof Closure) return value.executeNow ? await ctx.run(value) : value;
      values.clear();
      const escaped: string[] = [];
      const protectedValue = value.replace(/\\([{}])/g, (_match, brace) => { escaped.push(brace); return `\uFFF1${escaped.length - 1}\uFFF1`; });
      const result = ctx.sub(protectedValue).replace(/\uFFF1(\d+)\uFFF1/g, (_match, index) => escaped[Number(index)]);
      if (!values.size) return result;
      const parts: Value[] = [];
      const regex = /\uFFF0[^\uFFF0]+\uFFF0/g;
      let last = 0;
      for (const match of result.matchAll(regex)) {
        if (match.index! > last) parts.push(result.slice(last, match.index));
        parts.push(values.get(match[0]) ?? match[0]); last = match.index! + match[0].length;
      }
      if (last < result.length) parts.push(result.slice(last));
      return parts.length === 1 ? parts[0] : parts;
    },
    sub: (v: string) => {
      if (ctx.resolved) return v;
      const s = st.session;
      const custom = new Map<string, CustomMacro>([...(s?.macroEnv().custom ?? new Map())]);
      custom.set('pipe', () => encode(ctx.pipe));
      custom.set('var', args => encode(scope.has(args[0] ?? '') ? scope.getVariable(args[0], args[1]) : ''));
      const macroList = scope.macroList;
      for (const name of new Set(macroList.map(m => m.key.split('::')[0].toLowerCase()))) custom.set(name, args => {
        const matched = macroList.find(m => { const fields = m.key.split('::'); return fields.shift()!.toLowerCase() === name && fields.length === args.length && fields.every((field, i) => field === args[i]); })
          ?? macroList.find(m => { const fields = m.key.split('::'); return fields.shift()!.toLowerCase() === name && fields.length === args.length && fields.every((field, i) => field === '*' || field === args[i]); });
        return encode(matched?.value);
      });
      const qrArgs = scope.getQuickReplyArgs();
      if (qrArgs) custom.set('arg', args => {
        const name = args[0] ?? '';
        const exact = Object.keys(qrArgs).find(key => key.toLowerCase() === name.toLowerCase());
        if (exact !== undefined) return qrArgs[exact];
        const wildcard = Object.keys(qrArgs).find(key => key.includes('*') && new RegExp(`^${key.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(name));
        return wildcard === undefined ? '' : qrArgs[wildcard];
      });
      return s ? s.substitute(v, { custom, input: getInput() }) : substituteMacros(v, { user: name1(), char: st.character?.data.name ?? '', custom, input: getInput() });
    },
    arg: (cmd, name, def = '') => {
      const v = cmd.named[name];
      if (v === undefined) return def;
      return typeof v === 'string' ? ctx.sub(v) : toStr(v);
    },
    text: cmd => {
      if (!cmd.unnamed.length) return '';
      return cmd.unnamed.map(v => (typeof v === 'string' ? ctx.sub(v) : toStr(v))).join(commandDefinitions[cmd.name]?.splitUnnamedArgument ? ' ' : '');
    },
    run: async (v, extra) => {
      if (v === undefined) return '';
      if (typeof v === 'string') {
        const t = ctx.sub(v);
        if (!t.trim().startsWith('/')) return t;
        const child = new Scope(scope); child.parserFlags = scope.parserFlags;
        child.abortController = scope.getAbortController();
        return (await execute(t, child, ctx.pipe)).pipe;
      }
      const child = v.scope.getCopy(); child.parent = scope;
      child.parserFlags = scope.parserFlags;
      child.abortController = scope.getAbortController();
      const execution = scope.getExecution();
      if (execution) child.execution = { ...execution, depth: execution.depth + 1, location: v.location ?? { source: execution.location.source, text: v.source, offset: 0 } };
      const defaults = makeCtx(child, ctx.pipe);
      for (const [key, value] of Object.entries(extra ?? {})) child.setMacro(key, value);
      for (const arg of v.argumentList) child.let(arg.name, await defaults.resolve(arg.value));
      for (const arg of v.providedArgumentList) child.set(arg.name, await ctx.resolve(arg.value));
      for (const [k, x] of Object.entries(extra ?? {})) {
        if (child.vars.has(k)) child.set(k, x); else child.let(k, x);
        child.setMacro(k, x);
      }
      return (await execute(v.source, child, ctx.pipe, v)).pipe;
    },
  };
  return ctx;
}

function lookupVar(scope: Scope, name: string, index?: string): unknown {
  let v: unknown = scope.has(name) ? scope.getVariable(name) : st.session?.vars.macroVariables().getLocal(name) ?? st.session?.vars.macroVariables().getGlobal(name);
  if (index !== undefined && v !== undefined) {
    const obj = typeof v === 'string' ? parseMaybeJson(v) : v;
    v = lodashGet(obj, index);
  }
  return v;
}

async function resolveCommand(ctx: Ctx, cmd: Command): Promise<void> {
  const named: Record<string, Value | Value[]> = {};
  for (const arg of cmd.namedAssignments ?? Object.entries(cmd.named).map(([name, value]) => ({ name, value }))) {
    const result = await ctx.resolve(arg.value);
    const definition = commandDefinitions[cmd.name]?.namedArgumentList?.find(d => d.name === arg.name || (Array.isArray(d.aliasList) && d.aliasList.includes(arg.name)) || (Array.isArray(d.aliases) && d.aliases.includes(arg.name)));
    const name = definition?.name ?? arg.name;
    const items = Array.isArray(result) ? result : [result];
    for (const value of items) {
      if (definition?.acceptsMultiple) named[name] = [...(Array.isArray(named[name]) ? named[name] as Value[] : named[name] === undefined ? [] : [named[name] as Value]), value];
      else named[name] = value;
    }
  }
  cmd.resolvedNamed = named;
  cmd.named = Object.fromEntries(Object.entries(named).map(([key, value]) => [key, Array.isArray(value) ? JSON.stringify(value) : value]));
  const unnamed: Value[] = [];
  for (const value of cmd.unnamed) { const result = cmd.pipeInjected ? value : await ctx.resolve(value); unnamed.push(...(Array.isArray(result) ? result : [result])); }
  cmd.unnamed = unnamed;
}

async function execute(script: string, scope: Scope, pipe: Value, closure?: Closure): Promise<{ pipe: Value }> {
  const ctx = makeCtx(scope, pipe);
  const execution = scope.getExecution();
  const location = execution?.location ?? closure?.location ?? { source: 'STscript', text: script, offset: 0 };
  const syntax = closure?.syntax ?? createSyntaxParser(scope).parse(script, true, scope.parserFlags, scope.getAbortController(), execution?.controller);
  // Nested syntax positions are relative to the original complete script.
  const syntaxLocation = closure?.syntax ? { ...location, offset: location.offset - closure.syntax.start } : location;
  const progress = closure?.onProgress ?? scope.getProgress();
  const total = syntaxCommandCount(syntax);
  let done = 0;
  if (!closure) for (const arg of syntax.argumentList) scope.let(arg.name, await ctx.resolve(valueFromSyntax(arg.value, scope, syntaxLocation)));
  for (const [index, cmd] of commandsFromSyntax(syntax, scope, syntaxLocation).entries()) {
    await checkScriptControl(scope);
    progress?.(done, total);
    if (cmd.name === 'breakpoint') { done++; execution?.controller.pause(); continue; }
    const nested = [...(cmd.namedAssignments ?? []), ...cmd.unnamed.map(value => ({ value }))].map(arg => arg.value).filter((value): value is Closure => value instanceof Closure);
    const count = 1 + nested.reduce((sum, closure) => sum + closure.commandCount, 0);
    for (const closure of nested) closure.onProgress = progress && ((subDone) => progress(done + subDone, total));
    ctx.resolved = false;
    scope.parserFlags = cmd.parserFlags;
    scope.pipe = ctx.pipe;
    let frame: ScriptFrame | undefined;
    if (execution) {
      const chain: Scope[] = []; for (let current: Scope | undefined = scope; current; current = current.parent) chain.unshift(current);
      const variables: Record<string, unknown> = {};
      for (const current of chain) for (const [key, value] of current.vars) {
        variables[key] = value instanceof Closure ? { type: 'closure', source: value.source } : typeof value === 'object' ? safeDebugValue(value) : value;
      }
      frame = { ...syntaxLocation, command: cmd.name, start: syntaxLocation.offset + cmd.start, end: syntaxLocation.offset + cmd.end,
        depth: execution.depth, pipe: toStr(ctx.pipe), variables, line: syntaxLocation.text.slice(0, syntaxLocation.offset + cmd.start).split('\n').length };
      await execution.controller.before(frame);
    }
    const key = commands.has(cmd.name) ? cmd.name : aliases.get(cmd.name) ?? '';
    const fn = commands.get(key);
    try {
      if (!fn) throw new Error(t`Unknown slash command: /${cmd.name}`);
      if (cmd.unnamed.length === 0 && index > 0 && cmd.injectPipe) { cmd.unnamed = [ctx.pipe]; cmd.unnamedRaw = '{{pipe}}'; cmd.pipeInjected = true; }
      await resolveCommand(ctx, cmd);
      ctx.resolved = true;
      const result = await fn(ctx, cmd);
      await checkScriptControl(scope);
      ctx.pipe = toPipe(result);
      scope.pipe = ctx.pipe;
      done += count;
      progress?.(done, total);
      if (frame) execution!.controller.after(frame, toStr(ctx.pipe));
    } catch (error) {
      if (frame) execution!.controller.after(frame, toStr(error instanceof BreakSignal ? error.value : ctx.pipe),
        error instanceof Error && !(error instanceof ScriptStopped) && !(error instanceof BreakSignal) ? error.message : undefined);
      throw error;
    }
  }
  return { pipe: ctx.pipe };
}

function syntaxCommandCount(closure: SyntaxClosure): number {
  return closure.executorList.reduce((sum, command) => sum + 1 + [...command.namedArgumentList, ...command.unnamedArgumentList]
    .reduce((count, arg) => count + (arg.value instanceof SyntaxClosure ? syntaxCommandCount(arg.value) : 0), 0), 0);
}

function safeDebugValue(value: unknown): unknown {
  try { return JSON.parse(JSON.stringify(value)); } catch { return String(value); }
}
async function checkScriptControl(scope: Scope): Promise<void> {
  scope.getExecution()?.controller.check();
  const abort = scope.getAbortController();
  while (abort?.signal.paused && !abort.signal.aborted) { await delay(20); scope.getExecution()?.controller.check(); }
  if (abort?.signal.aborted) throw new AbortError(!!abort.signal.isQuiet, String(abort.signal.reason ?? 'aborted'));
}

export interface ScriptExecutionOptions {
  scope?: Scope;
  pipe?: Value;
  closure?: Closure;
  parserFlags?: Record<number, boolean>;
  abortController?: ScriptAbortController;
  onProgress?: (done: number, total: number) => void;
  args?: Record<string, string>;
  controller?: ScriptExecutionController;
  source?: string;
  startPaused?: boolean;
}

export async function executeSlashCommands(text: string, opts: ScriptExecutionOptions = {}): Promise<ExecResult> {
  const base: ExecResult = { pipe: '', interrupt: false, isBreak: false, isAborted: false, isQuietlyAborted: false, abortReason: '', isError: false, errorMessage: '' };
  const inherited = opts.scope?.getExecution();
  const controller = opts.controller ?? inherited?.controller;
  const ownsController = !!controller && !inherited;
  const finish = (result: ExecResult): ExecResult => {
    if (ownsController) {
      if ((globalThis as any).__mtScriptAbort === abortForScope) delete (globalThis as any).__mtScriptAbort;
      if (result.isAborted) controller!.stop();
      controller!.finish(toStr(result.pipe), result.errorMessage);
    }
    return Object.assign(new SlashCommandClosureResult(), result);
  };
  let abortForScope: ScriptAbortController | undefined;
  try {
    let scope = new Scope(opts.scope ?? globalScope);
    scope.parserFlags = opts.parserFlags ?? opts.scope?.parserFlags;
    if (opts.abortController) scope.abortController = opts.abortController;
    else scope.abortController ??= scope.parent?.getAbortController() ?? new SlashCommandAbortController();
    abortForScope = scope.getAbortController();
    if (ownsController && abortForScope) (globalThis as any).__mtScriptAbort = abortForScope;
    if (opts.onProgress) scope.onProgress = opts.onProgress;
    if (opts.args) { scope = new Scope(scope); scope.quickReplyArgs = opts.args; }
    if (controller) {
      if (scope === opts.scope) scope = new Scope(scope);
      scope.execution = { controller, depth: inherited ? inherited.depth + 1 : 0,
        location: { source: opts.source ?? inherited?.location.source ?? 'STscript', text: String(text ?? ''), offset: 0 } };
      if (ownsController) { controller.breakpointSource ??= scope.execution.location.source; controller.start(opts.startPaused); }
    }
    const r = opts.closure ? { pipe: await makeCtx(scope, opts.pipe ?? scope.pipe).run(opts.closure) } : await execute(String(text ?? ''), scope, opts.pipe ?? scope.pipe);
    return finish({ ...base, pipe: r.pipe, interrupt: true });
  } catch (e) {
    if (e instanceof BreakSignal) return finish({ ...base, pipe: e.value, isBreak: true, interrupt: true });
    if (e instanceof AbortError || e instanceof ScriptStopped) return finish({ ...base, isAborted: true, isQuietlyAborted: e instanceof ScriptStopped || e.quiet, abortReason: e.message, interrupt: true });
    return finish({ ...base, isError: true, errorMessage: (e as Error).message, interrupt: true });
  }
}

/** ST executeSlashCommandsWithOptions */
export const executeSlashCommandsWithOptions = (text: string, opts: ScriptExecutionOptions = {}) => executeSlashCommands(text, opts);

/** The commands a script runs, by their own names (not aliases), closures included; none if it does not parse. */
export function scriptCommandNames(text: string): string[] {
  let syntax: SyntaxClosure;
  try { syntax = createSyntaxParser(globalScope).parse(String(text ?? ''), false); } catch { return []; }
  const names = new Set<string>();
  const walk = (closure: SyntaxClosure) => {
    for (const cmd of closure.executorList) {
      if (cmd.name) names.add(aliases.get(cmd.name) ?? cmd.name);
      for (const arg of [...cmd.namedArgumentList, ...cmd.unnamedArgumentList]) if (arg.value instanceof SyntaxClosure) walk(arg.value);
    }
  };
  walk(syntax);
  return [...names];
}

/**
 * A script sent by a script or extension (Tavern Helper triggerSlash, ST executeSlashCommands): while
 * an AI tool call runs, each command in it needs the user's permission first (st/permissions.ts);
 * one denied is an error, and nothing runs.
 */
export async function executeGuardedSlashCommands(text: string, opts: ScriptExecutionOptions = {}): Promise<ExecResult> {
  try {
    for (const name of scriptCommandNames(text)) await checkAccess({ kind: 'command', name }, 'run', String(text));
  } catch (e) {
    return Object.assign(new SlashCommandClosureResult(), { isError: true, interrupt: true, errorMessage: (e as Error).message });
  }
  return executeSlashCommands(text, opts);
}

const globalScope = new Scope();

// ---- commands ----------------------------------------------------------------------------------

const session = () => {
  const s = st.session;
  if (!s) throw new Error(t('No chat is open'));
  return s;
};
const toast = (kind: string, text: string, title?: string) => (window as any).toastr?.[kind]?.(text, title);
const isTrue = (value: string) => /^(true|on|yes|1)$/i.test(value);
const isFalse = (value: string) => /^(false|off|no|0)$/i.test(value);
function plainText(ctx: Ctx, cmd: Command): string {
  if (cmd.unnamed.some(value => value instanceof Closure)) throw new Error(`/${cmd.name} does not support closure arguments`);
  return ctx.text(cmd);
}

export function parseRange(input: string, len: number): [number, number] | null {
  const norm = (n: number) => (n < 0 ? len + n : n);
  const s = String(input).trim();
  const m = s.match(/^(-?\d+)(?:\s*-\s*(-?\d+))?$/);
  if (!m) return null;
  let a = norm(Number(m[1]));
  let b = m[2] !== undefined ? norm(Number(m[2])) : a;
  if (a > b) [a, b] = [b, a];
  a = Math.max(0, a);
  b = Math.min(len - 1, b);
  return a <= b ? [a, b] : null;
}

register(['pass', 'return', 'return-pipe'], (ctx, cmd) => {
  if (cmd.unnamed.length === 1 && cmd.unnamed[0] instanceof Closure) return cmd.unnamed[0];
  if (cmd.unnamed.some(value => value instanceof Closure)) throw new Error('/pass does not support multiple closures');
  return ctx.text(cmd);
});
register('echo', (ctx, cmd) => {
  const text = ctx.text(cmd);
  const severity = ctx.arg(cmd, 'severity', 'info');
  toast(['info', 'success', 'warning', 'error'].includes(severity) ? severity : 'info', text, ctx.arg(cmd, 'title') || undefined);
  return text;
});
register('break', (ctx, cmd) => {
  throw new BreakSignal(cmd.unnamedRaw ? ctx.text(cmd) : ctx.pipe);
});
register('breakpoint', ctx => ctx.pipe);
register('abort', (ctx, cmd) => {
  const quiet = !isFalse(ctx.arg(cmd, 'quiet', 'true')), reason = ctx.text(cmd) || '/abort command executed';
  ctx.scope.getAbortController()?.abort?.(reason, quiet);
  throw new AbortError(quiet, reason);
});
register(['setinput'], (ctx, cmd) => {
  const t = ctx.text(cmd);
  setInput(t);
  return t;
});

let inputSetter: (t: string) => void = () => {};
let inputGetter: () => string = () => '';
export function bindInput(get: () => string, set: (t: string) => void): void {
  inputGetter = get;
  inputSetter = set;
}
export const setInput = (t: string) => inputSetter(t);

register('send', async (ctx, cmd) => {
  const t = ctx.text(cmd);
  const at = cmd.named.at !== undefined ? Number(ctx.arg(cmd, 'at')) : undefined;
  await session().sendUserMessage(t, { insertAt: at, name: ctx.arg(cmd, 'name') || undefined });
  return '';
});
register('sendas', async (ctx, cmd) => {
  const s = session();
  const name = ctx.arg(cmd, 'name', s.charName);
  const t = ctx.text(cmd);
  await s.addMessage({ name, is_user: false, is_system: false, send_date: new Date().toISOString(), mes: t, extra: {}, force_avatar: name === s.charName ? undefined : undefined }, { type: 'command', insertBefore: cmd.named.at !== undefined ? Number(ctx.arg(cmd, 'at')) : undefined });
  return '';
});
register(['sys', 'nar', 'narrate'], async (ctx, cmd) => {
  await session().addMessage({ name: 'SillyTavern System', is_user: false, is_system: false, send_date: new Date().toISOString(), mes: ctx.text(cmd), extra: { type: 'narrator' } }, { type: 'command' });
  return '';
});
register('comment', async (ctx, cmd) => {
  await session().addMessage({ name: 'Note', is_user: false, is_system: true, send_date: new Date().toISOString(), mes: ctx.text(cmd), extra: { type: 'comment' } }, { type: 'command' });
  return '';
});
register('trigger', async () => {
  const s = session();
  if (s.generating) return '';
  await s.generate('normal');
  return '';
});
register(['continue', 'cont'], async (ctx, cmd) => {
  const s = session();
  return runGenerationCommand(s, isTrue(ctx.arg(cmd, 'await')), async () => { setInput(''); await s.generate('continue', { quietPrompt: ctx.text(cmd) || undefined, quietToLoud: !!ctx.text(cmd) }); });
});
register('swipe', async () => {
  const s = session();
  if (!s.generating) await s.swipe(s.messages.length - 1, 'right');
  return '';
});
register(['regenerate', 'regen'], async (ctx, cmd) => {
  const s = session();
  return runGenerationCommand(s, isTrue(ctx.arg(cmd, 'await')), () => s.generate('regenerate'));
});
register(['impersonate', 'imp'], async (ctx, cmd) => {
  const s = session();
  return runGenerationCommand(s, isTrue(ctx.arg(cmd, 'await')), async () => { setInput(''); const text = await s.generate('impersonate', { quietPrompt: cmd.unnamedRaw ? ctx.text(cmd) : undefined, quietToLoud: !!ctx.text(cmd) }); setInput(text); });
});
register('gen', async (ctx, cmd) => {
  const { generateQuietPrompt } = await import('./quiet-prompt');
  setInput(''); const locks = /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'lock')) ? Array.from(document.querySelectorAll<HTMLInputElement | HTMLButtonElement>('#send_textarea, #send_but')).map(el => ({ el, disabled: el.disabled })) : [];
  for (const { el } of locks) el.disabled = true;
  try {
    const name = ctx.arg(cmd, 'name'), target = st.characters.findIndex(c => c.avatar === name || c.name === name), rawStops = ctx.arg(cmd, 'stop');
    const stopValue = ctx.scope.has(rawStops) ? ctx.scope.getVariable(rawStops) : st.session?.vars.macroVariables().getLocal(rawStops) ?? st.session?.vars.macroVariables().getGlobal(rawStops) ?? rawStops;
    const parsed = stopValue ? parseMaybeJson(String(stopValue)) : [];
    return generateQuietPrompt({ quietPrompt: ctx.text(cmd), quietToLoud: ctx.arg(cmd, 'as') === 'char', quietName: target >= 0 ? st.characters[target].name : name || undefined,
      forceChId: target >= 0 ? target : undefined, responseLength: Number(ctx.arg(cmd, 'length')), trimToSentence: /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'trim')), stop: Array.isArray(parsed) ? parsed.map(String) : [] });
  } finally { for (const { el, disabled } of locks) el.disabled = disabled; }
});
register('genraw', async (ctx, cmd) => {
  const { generateRaw } = await import('./context');
  const text = ctx.text(cmd); if (!text) return ''; setInput('');
  const resolve = (key: string) => { const raw = ctx.arg(cmd, key); return String(ctx.scope.has(raw) ? ctx.scope.getVariable(raw) : st.session?.vars.macroVariables().getLocal(raw) ?? st.session?.vars.macroVariables().getGlobal(raw) ?? raw); };
  const system = resolve('system'), raw = resolve('stop'), parsed = raw ? parseMaybeJson(raw) : [], prefill = resolve('prefill');
  const locks = /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'lock')) ? Array.from(document.querySelectorAll<HTMLInputElement | HTMLButtonElement>('#send_textarea, #send_but')).map(el => ({ el, disabled: el.disabled })) : [];
  for (const { el } of locks) el.disabled = true;
  try {
    let result: string = await generateRaw({ prompt: text, systemPrompt: system, prefill, responseLength: Number(resolve('length')) || null, stop: Array.isArray(parsed) ? parsed.map(String) : [] });
    // ST trimNames
    if (!/^(false|off|no|0)$/i.test(ctx.arg(cmd, 'trim'))) { const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); result = result.replace(new RegExp(`^\\s*(?:${esc(session().charName)}|${esc(session().config.userName)}):\\s*`, 'i'), ''); }
    return result;
  } catch (error) {
    toast('error', String((error as Error)?.message ?? error), t('API Error'));
    return '';
  } finally { for (const { el, disabled } of locks) el.disabled = disabled; }
});
register(['stop', 'generate-stop'], () => {
  st.session?.stop();
  return '';
});
register(['hide', 'unhide'], async (ctx, cmd) => {
  const s = session();
  const r = parseRange(ctx.text(cmd) || String(s.messages.length - 1), s.messages.length);
  if (r) for (let i = r[0]; i <= r[1]; i++) await s.setHidden(i, cmd.name === 'hide');
  return '';
});
register(['del'], async (ctx, cmd) => {
  const s = session();
  const n = Number(ctx.text(cmd) || 1);
  await s.deleteMessages(Math.max(0, s.messages.length - n), n);
  return '';
});
register(['cut'], async (ctx, cmd) => {
  const s = session();
  const r = parseRange(ctx.text(cmd), s.messages.length);
  if (r) await s.deleteMessages(r[0], r[1] - r[0] + 1);
  return '';
});
register(['messages', 'message'], (ctx, cmd) => {
  const msgs = chat();
  const r = parseRange(ctx.text(cmd) || String(msgs.length - 1), msgs.length);
  if (!r) return '';
  const names = !isFalse(ctx.arg(cmd, 'names', 'on'));
  const role = ctx.arg(cmd, 'role');
  if (role && !['user', 'assistant', 'system'].includes(role)) throw new Error(`Invalid message role: ${role}`);
  const out: string[] = [];
  for (let i = r[0]; i <= r[1]; i++) {
    const m = msgs[i];
    if (m.is_system && !isTrue(ctx.arg(cmd, 'hidden', 'off'))) continue;
    const messageRole = m.extra?.type === 'narrator' && !m.is_user ? 'system' : m.is_user ? 'user' : 'assistant';
    if (role && messageRole !== role) continue;
    out.push(names ? `${m.name}: ${m.mes}` : m.mes);
  }
  return out.join('\n\n');
});
register('lastmessageid', () => String(chat().length - 1));

// variables
const local = () => session().vars.macroVariables();
const varOps: Array<[string, (old: unknown, v: string) => unknown]> = [
  ['set', (_o, v) => v],
  ['add', (o, v) => {
    const parsed = typeof o === 'string' ? parseMaybeJson(o) : o;
    if (Array.isArray(parsed)) return JSON.stringify([...parsed, v]);
    const n = Number(v);
    const on = Number(o ?? 0);
    return !Number.isNaN(n) && !Number.isNaN(on) ? on + n : String(o || '') + v;
  }],
  ['inc', o => toNum(o) + 1],
  ['dec', o => toNum(o) - 1],
];
for (const [scopeName, get, set, del] of [
  ['', (k: string) => local().getLocal(k), (k: string, v: unknown) => local().setLocal(k, v), (k: string) => local().deleteLocal(k)],
  ['global', (k: string) => local().getGlobal(k), (k: string, v: unknown) => local().setGlobal(k, v), (k: string) => local().deleteGlobal(k)],
] as const) {
  for (const [op, fn] of varOps) {
    register([`${op}${scopeName}var`, ...(scopeName ? [] : [`${op}chatvar`])], (ctx, cmd) => {
      const key = ctx.arg(cmd, 'key') || ctx.arg(cmd, 'name') || (op === 'inc' || op === 'dec' ? ctx.text(cmd) : '');
      if (!key) throw new Error('Variable name cannot be empty or undefined.');
      const index = ctx.arg(cmd, 'index');
      const value = op === 'set' || op === 'add' ? ctx.text(cmd) : '';
      if (cmd.named.index !== undefined) {
        const cur = get(key);
        // ST indexes a single JSON key, including numeric array indices and keys containing dots.
        try {
          const obj: any = (typeof cur === 'string' ? JSON.parse(cur) : cur) ?? (typeof indexKey(index) === 'number' ? [] : {});
          const next = fn(indexedValue(obj, index), value);
          obj[indexKey(index)] = convertValueType(next, ctx.arg(cmd, 'as'));
          set(key, JSON.stringify(obj));
          return toStr(next);
        } catch {
          return value;
        }
      }
      const next = fn(get(key), value);
      set(key, next);
      return toStr(next);
    });
  }
  register([`get${scopeName}var`, ...(scopeName ? [] : ['getchatvar'])], (ctx, cmd) => {
    const key = ctx.arg(cmd, 'key') || ctx.arg(cmd, 'name') || ctx.text(cmd);
    const index = ctx.arg(cmd, 'index');
    let v = get(key);
    if (cmd.named.index !== undefined) {
      try { v = indexedValue(typeof v === 'string' ? JSON.parse(v) : v, index); } catch { /* ST keeps the original value if JSON parsing fails. */ }
    }
    return toStr(v ?? '');
  });
  register([`flush${scopeName}var`, ...(scopeName ? [] : ['flushchatvar'])], (ctx, cmd) => {
    del(ctx.arg(cmd, 'key') || ctx.text(cmd));
    return '';
  });
}
register(['listvar', 'listchatvar'], (ctx, cmd) => {
  const s = session(), locals = s.vars.ref({ type: 'chat' }), globals = s.vars.ref({ type: 'global' });
  const scope = ctx.arg(cmd, 'scope', 'all').trim().toLowerCase();
  const entries = [...Object.entries(locals).map(([key, value]) => ({ key, value, scope: 'local' })),
    ...Object.entries(globals).map(([key, value]) => ({ key, value, scope: 'global' }))];
  const text = [scope === 'all' || scope === 'local' ? `### Local variables (${s.file}):\n${Object.entries(locals).map(([key, value]) => `${key}: ${value}`).join('\n\n') || 'No local variables'}` : '',
    scope === 'all' || scope === 'global' ? `### Global variables:\n${Object.entries(globals).map(([key, value]) => `${key}: ${value}`).join('\n\n') || 'No global variables'}` : ''].filter(Boolean).join('\n\n');
  return slashCommandReturnHelper.doReturn(ctx.arg(cmd, 'return', 'popup-html'), entries, { objectToStringFunc: () => text });
});

// closure-scoped variables
register('let', (ctx, cmd) => {
  const key = ctx.arg(cmd, 'key') || (typeof cmd.unnamed[0] === 'string' ? ctx.sub(cmd.unnamed[0]) : '');
  const rest = cmd.named.key !== undefined ? cmd.unnamed : cmd.unnamed.slice(1);
  const value = rest.length === 1 && rest[0] instanceof Closure ? rest[0] : rest.length ? rest.map(v => (typeof v === 'string' ? ctx.sub(v) : v.source)).join(' ') : undefined;
  ctx.scope.let(key, value);
  return value;
});
register('var', (ctx, cmd) => {
  const key = ctx.arg(cmd, 'key') || (typeof cmd.unnamed[0] === 'string' ? ctx.sub(cmd.unnamed[0]) : '');
  const rest = cmd.named.key !== undefined ? cmd.unnamed : cmd.unnamed.slice(1);
  if (!rest.length) return ctx.scope.getVariable(key, cmd.named.index === undefined ? undefined : ctx.arg(cmd, 'index'));
  const value = rest.length === 1 && rest[0] instanceof Closure ? rest[0] : rest.map(v => (typeof v === 'string' ? ctx.sub(v) : v.source)).join(' ');
  return ctx.scope.setVariable(key, value, cmd.named.index === undefined ? undefined : ctx.arg(cmd, 'index'), ctx.arg(cmd, 'as'));
});

// control flow
function compare(a: unknown, b: unknown, rule?: string): boolean {
  if (a === undefined) throw new Error('Left operand is not provided');
  if (b === undefined) {
    if (rule !== undefined && rule !== 'not') throw new Error('Unary comparison requires no rule or rule=not');
    const value = /^(false|off|no|0)$/i.test(String(a)) ? false : /^(true|on|yes|1)$/i.test(String(a)) ? true : !!a;
    return rule === 'not' ? !value : value;
  }
  rule ??= 'eq';
  if (typeof a === 'number' && typeof b === 'number') {
    switch (rule) {
      case 'eq': return a === b;
      case 'neq': return a !== b;
      case 'lt': return a < b;
      case 'lte': return a <= b;
      case 'gt': return a > b;
      case 'gte': return a >= b;
    }
  }
  const left = toStr(a).toLowerCase(), right = toStr(b).toLowerCase();
  switch (rule) {
    case 'eq': return left === right;
    case 'neq': return left !== right;
    case 'in': return left.includes(right);
    case 'nin': return !left.includes(right);
    default: throw new Error(`Unknown boolean comparison rule: ${rule}`);
  }
}
function operand(ctx: Ctx, cmd: Command, side: 'left' | 'right'): unknown {
  const names = side === 'left' ? ['a', 'left', 'first', 'x'] : ['b', 'right', 'second', 'y'];
  const key = names.find(name => cmd.named[name] !== undefined);
  if (!key) return undefined;
  const raw = cmd.named[key];
  if (raw instanceof Closure) throw new Error('Boolean operand cannot be a closure');
  const value = ctx.sub(raw);
  if (value.trim() && !Number.isNaN(Number(value))) return Number(value);
  if (ctx.scope.has(value)) return ctx.scope.getVariable(value);
  const vars = st.session?.vars.macroVariables();
  const stored = vars?.getLocal(value) ?? vars?.getGlobal(value);
  return stored ?? value;
}
function condition(ctx: Ctx, cmd: Command): boolean {
  return compare(operand(ctx, cmd, 'left'), operand(ctx, cmd, 'right'), cmd.named.rule === undefined ? undefined : ctx.arg(cmd, 'rule'));
}
function controlBody(cmd: Command, from = 0): Value | undefined {
  const first = cmd.unnamed[from];
  return first instanceof Closure ? first : cmd.unnamed.slice(from).map(toStr).join(' ');
}

register('if', async (ctx, cmd) => {
  const ok = condition(ctx, cmd);
  const body = controlBody(cmd);
  const elseBody = cmd.named.else;
  if (ok) return ctx.run(body);
  if (elseBody !== undefined) return ctx.run(elseBody);
  return '';
});
register('while', async (ctx, cmd) => {
  const limit = /^(off|false|no|0)$/i.test(ctx.arg(cmd, 'guard', 'on')) ? Number.MAX_SAFE_INTEGER : 100;
  let n = 0;
  let out: Value = '';
  while (n++ < limit && condition(ctx, cmd)) {
    try {
      out = await ctx.run(controlBody(cmd));
    } catch (e) {
      if (e instanceof BreakSignal) return e.value;
      throw e;
    }
  }
  return out;
});
register('times', async (ctx, cmd) => {
  const count = Number(typeof cmd.unnamed[0] === 'string' ? ctx.sub(cmd.unnamed[0]) : 0) || 0;
  let out: Value = '';
  for (let i = 0; i < Math.min(count, /^(off|false|no|0)$/i.test(ctx.arg(cmd, 'guard', 'on')) ? Number.MAX_SAFE_INTEGER : 100); i++) {
    try {
      out = await ctx.run(controlBody(cmd, 1), { timesIndex: String(i) });
    } catch (e) {
      if (e instanceof BreakSignal) return e.value;
      throw e;
    }
  }
  return out;
});
register(['run', ':', 'call', 'exec'], async (ctx, cmd) => {
  const target = cmd.unnamed[0];
  const invoke = async (closure: Closure) => {
    const args: Record<string, unknown> = {};
    for (const arg of closure.argumentList) if (cmd.named[arg.name] !== undefined) args[arg.name] = cmd.named[arg.name];
    try { return await ctx.run(closure, args); } catch (error) { if (error instanceof BreakSignal) return error.value; throw error; }
  };
  if (target instanceof Closure) return invoke(target);
  const name = typeof target === 'string' ? ctx.sub(target) : '';
  const v = lookupVar(ctx.scope, name);
  if (v instanceof Closure) {
    return invoke(v);
  }
  if (ctx.scope.has(name)) throw new Error(`"${name}" is not callable.`);
  const { runQuickReply } = await import('./quick-reply');
  const args: Record<string, string> = {};
  for (const key of Object.keys(cmd.named)) args[key] = ctx.arg(cmd, key);
  return runQuickReply('', name, args, { scope: ctx.scope, pipe: ctx.pipe });
});
register('closure-serialize', (ctx, cmd) => {
  if (!(cmd.unnamed[0] instanceof Closure)) throw new Error('unnamed argument must be a closure');
  return cmd.unnamed[0].rawText;
});
register('closure-deserialize', (ctx, cmd) => {
  const text = ctx.text(cmd), syntax = createSyntaxParser(ctx.scope).parse(text, true, ctx.scope.parserFlags);
  return closureFromSyntax(syntax, ctx.scope, { source: 'STscript', text, offset: 0 });
});

register('qr-arg', (ctx, cmd) => {
  const key = typeof cmd.unnamed[0] === 'string' ? ctx.sub(cmd.unnamed[0]) : '';
  if (!key || cmd.unnamed.length < 2) throw new Error('/qr-arg requires an argument name and value.');
  const inherited = ctx.scope.getQuickReplyArgs() ?? {};
  if (key.includes('*') || !Object.keys(inherited).some(name => name.toLowerCase() === key.toLowerCase())) {
    (ctx.scope.quickReplyArgs ??= {})[key] = cmd.unnamed.slice(1).map(value => typeof value === 'string' ? ctx.sub(value) : value.source).join(' ');
  }
  return '';
});

register('import', async (ctx, cmd) => {
  const from = ctx.arg(cmd, 'from');
  if (!from || !cmd.unnamed.length) throw new Error('/import requires from= and closure names.');
  const { quickReplyApi } = await import('./quick-reply');
  let qr = [...quickReplyApi.listGlobalSets(), ...quickReplyApi.listChatSets()].flatMap(name => quickReplyApi.requireSet(name).qrList).find(reply => reply.label === from);
  if (!qr && from.includes('.')) qr = quickReplyApi.getQrByLabel(from.slice(0, from.indexOf('.')), from.slice(from.indexOf('.') + 1));
  if (!qr) throw new Error(`No Quick Reply found for "${from}".`);
  const scope = new Scope();
  const candidates = parseScript(qr.message, scope, { source: from, text: qr.message, offset: 0 }).filter(command => ['let', 'var'].includes(command.name))
    .map(command => {
      const namedKey = command.named.key;
      const key = typeof namedKey === 'string' ? namedKey : command.unnamed[0];
      const value = command.unnamed[command.named.key !== undefined ? 0 : 1];
      return { key, value };
    }).filter((item): item is { key: string; value: Closure } => typeof item.key === 'string' && item.value instanceof Closure);
  const names = cmd.unnamed.map(value => typeof value === 'string' ? ctx.sub(value) : value.source);
  // Validate the entire import before making any variables available.
  const imports: Array<{ key: string; closure: Closure }> = [];
  for (let i = 0; i < names.length; i++) {
    const name = names[i], found = candidates.find(candidate => candidate.key === name);
    if (!found) throw new Error(`No scoped closure named "${name}" found in "${from}".`);
    let alias = name;
    if (names[i + 1] === 'as') { if (!names[i + 2]) throw new Error('/import alias is missing.'); alias = names[i + 2]; i += 2; }
    imports.push({ key: alias, closure: found.value });
  }
  for (const item of imports) ctx.scope.let(item.key, item.closure);
  return '';
});

// math & strings
const nums = (ctx: Ctx, cmd: Command) => parseNumericSeries(cmd.unnamed.map(value => typeof value === 'string' ? ctx.sub(value) : ''), name => lookupVar(ctx.scope, name) ?? name);
const math = (name: string, operation: (values: number[]) => number) => register(name, (ctx, cmd) => {
  const values = nums(ctx, cmd);
  if (!values.length) return '0';
  const result = operation(values);
  return Number.isNaN(result) ? '0' : String(result);
});
math('add', values => values.reduce((a, b) => a + b, 0));
math('sub', values => values.reduce((a, b) => a - b));
math('mul', values => values.reduce((a, b) => a * b, 1));
math('div', ([a, b]) => b === 0 ? 0 : a / b);
math('mod', ([a, b]) => b === 0 ? 0 : a % b);
math('pow', ([a, b]) => a ** b);
math('max', values => Math.max(...values));
math('min', values => Math.min(...values));
for (const [name, operation] of Object.entries({ abs: Math.abs, round: Math.round, sin: Math.sin, cos: Math.cos, log: Math.log, sqrt: Math.sqrt })) math(name, values => operation(values[0]));
register('sort', (ctx, cmd) => {
  const text = plainText(ctx, cmd);
  let value: unknown; try { value = JSON.parse(text); } catch { return text; }
  const comparator = (a: unknown, b: unknown): number => { if (typeof a !== typeof b) { a = typeof a; b = typeof b; } return (a as any) > (b as any) ? 1 : (a as any) < (b as any) ? -1 : 0; };
  if (Array.isArray(value)) return JSON.stringify(value.sort(comparator));
  if (value && typeof value === 'object') { const object = value as Record<string, unknown>; return JSON.stringify(Object.keys(object).sort(/^(off|false|no|0)$/i.test(ctx.arg(cmd, 'keysort')) ? (a, b) => comparator(object[a], object[b]) : comparator)); }
  return JSON.stringify(value);
});
register('rand', (ctx, cmd) => {
  const from = Number(ctx.arg(cmd, 'from', '0'));
  const to = Number(ctx.arg(cmd, 'to', '1'));
  const r = from + Math.random() * (to - from);
  const round = ctx.arg(cmd, 'round');
  return round === 'round' ? Math.round(r) : round === 'ceil' ? Math.ceil(r) : round === 'floor' ? Math.floor(r) : r;
});
register(['len', 'length'], (ctx, cmd) => {
  const t = ctx.text(cmd);
  const v = parseMaybeJson(t);
  return Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : typeof v === 'string' || typeof v === 'number' ? String(v).length : 0;
});
register('trim', (ctx, cmd) => ctx.text(cmd).trim());
register('trimstart', (ctx, cmd) => trimToStartSentence(plainText(ctx, cmd)));
register('trimend', (ctx, cmd) => trimToEndSentence(plainText(ctx, cmd)));
register(['upper', 'uppercase', 'to-upper'], (ctx, cmd) => cmd.unnamed.some(value => value instanceof Closure) ? '' : ctx.text(cmd).toUpperCase());
register(['lower', 'lowercase', 'to-lower'], (ctx, cmd) => cmd.unnamed.some(value => value instanceof Closure) ? '' : ctx.text(cmd).toLowerCase());
register(['substr', 'substring'], (ctx, cmd) => cmd.unnamed.some(value => value instanceof Closure) ? '' : ctx.text(cmd).slice(Number(ctx.arg(cmd, 'start', '0')), ctx.arg(cmd, 'end') ? Number(ctx.arg(cmd, 'end')) : undefined));
register(['replace', 're'], (ctx, cmd) => {
  const mode = ctx.arg(cmd, 'mode', 'literal');
  const pattern = ctx.arg(cmd, 'pattern');
  const replacer = ctx.arg(cmd, 'replacer');
  const text = ctx.text(cmd);
  if (!pattern) throw new Error("Argument of 'pattern=' cannot be empty");
  if (mode === 'regex') return text.replace(scriptRegex(pattern), replacer);
  if (mode === 'literal') return text.replaceAll(pattern, replacer);
  throw new Error(`Invalid /replace mode: ${mode}`);
});
register('test', (ctx, cmd) => {
  return String(scriptRegex(ctx.arg(cmd, 'pattern')).test(ctx.arg(cmd, 'input') || ctx.text(cmd)));
});
register('match', (ctx, cmd) => {
  const regex = scriptRegex(ctx.arg(cmd, 'pattern')), text = ctx.arg(cmd, 'input') || ctx.text(cmd);
  if (regex.global) return JSON.stringify([...text.matchAll(regex)]);
  const r = text.match(regex);
  return r ? JSON.stringify([...r]) : '';
});
register(['array-wrap', 'list-wrap'], (ctx, cmd) => arrayWrap(plainText(ctx, cmd), !isFalse(ctx.arg(cmd, 'stringify', 'true'))));
register(['array-unwrap', 'list-unwrap'], (ctx, cmd) => arrayUnwrap(plainText(ctx, cmd)));
register('tokens', async (ctx, cmd) => String(await countTokensAsync(plainText(ctx, cmd))));
register('trimtokens', async (ctx, cmd) => {
  const text = plainText(ctx, cmd), rawLimit = ctx.arg(cmd, 'limit'), limit = Number(lookupVar(ctx.scope, rawLimit) ?? rawLimit);
  if (Number.isNaN(limit)) return text;
  if (limit <= 0) return '';
  try {
    const ids = await encodeTextAsync(text);
    if (ids.length <= limit) return text;
    return decodeTextAsync(ctx.arg(cmd, 'direction', 'end') === 'start' ? ids.slice(0, limit) : ids.slice(-limit));
  } catch { return text; }
});
register(['delay', 'wait', 'sleep'], async (ctx, cmd) => {
  const ms = Number(ctx.text(cmd)) || 0;
  const control = ctx.scope.getExecution()?.controller;
  if (ctx.scope.getAbortController()) {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) { await checkScriptControl(ctx.scope); if (control) await control.wait(Math.min(50, end - Date.now())); else await delay(Math.min(50, end - Date.now())); }
  } else if (control) await control.wait(ms); else await delay(ms);
  return '';
});

// UI
register('popup', async (ctx, cmd) => {
  const text = ctx.text(cmd);
  const truth = (key: string) => /^(true|on|yes|1)$/i.test(ctx.arg(cmd, key));
  const header = ctx.arg(cmd, 'header');
  const result = await callGenericPopup(`${header ? `<h3>${DOMPurify.sanitize(header)}</h3>` : ''}${DOMPurify.sanitize(text)}`, POPUP_TYPE.TEXT, '', {
    okButton: cmd.named.okButton === undefined ? undefined : ctx.arg(cmd, 'okButton'), cancelButton: cmd.named.cancelButton === undefined ? null : ctx.arg(cmd, 'cancelButton'),
    large: truth('large'), wide: truth('wide'), wider: truth('wider'), transparent: truth('transparent'), allowVerticalScrolling: !/^(false|off|no|0)$/i.test(ctx.arg(cmd, 'scroll')), tooltip: ctx.arg(cmd, 'tooltip') || undefined,
  });
  return truth('result') ? String(result ?? '') : text;
});
register('input', async (ctx, cmd) => {
  const rows = Number(ctx.arg(cmd, 'rows', '4'));
  const r = await callGenericPopup(DOMPurify.sanitize(ctx.text(cmd)), POPUP_TYPE.INPUT, ctx.arg(cmd, 'default'), {
    rows: Number.isNaN(rows) ? 4 : rows, okButton: ctx.arg(cmd, 'okButton') || undefined, placeholder: ctx.arg(cmd, 'placeholder') || null, tooltip: ctx.arg(cmd, 'tooltip') || null,
    large: /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'large')), wide: /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'wide')),
  });
  const handlerName = r === null || r === false ? 'onCancel' : 'onSuccess', handler = cmd.named[handlerName];
  if (handler !== undefined) { if (!(handler instanceof Closure)) throw new Error(`${handlerName} must be a closure`); await ctx.run(handler); }
  return typeof r === 'string' ? r : '';
});
register('confirm', async ctx => {
  const r = await callGenericPopup(ctx.pipe, POPUP_TYPE.CONFIRM);
  return String(r === POPUP_RESULT.AFFIRMATIVE);
});
register('buttons', async (ctx, cmd) => {
  const raw = ctx.arg(cmd, 'labels', '[]'), variable = ctx.scope.has(raw) ? ctx.scope.getVariable(raw) : st.session?.vars.macroVariables().getLocal(raw) ?? st.session?.vars.macroVariables().getGlobal(raw);
  const labels = parseMaybeJson(String(variable ?? raw));
  const list = Array.isArray(labels) ? labels.map(label => typeof label === 'string' ? { text: label } : label) : [];
  if (!list.length || !list.every(label => label && typeof label.text === 'string' && label.text)) return '';
  const multiple = /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'multiple')), toggled = new Set<number>();
  const box = document.createElement('div');
  box.innerHTML = DOMPurify.sanitize(ctx.text(cmd));
  const wrap = document.createElement('div');
  wrap.className = 'flex-container flexFlowColumn wide100p';
  for (const [index, label] of list.entries()) {
    const b = document.createElement('div');
    b.className = 'menu_button wide100p';
    if (label.icon) { const icon = document.createElement('i'); icon.className = `fa-solid ${label.icon}`; b.append(icon); }
    const text = document.createElement('span'); text.textContent = label.text; b.append(text); if (label.tooltip) b.title = label.tooltip;
    if (multiple) { b.classList.add('toggleable'); b.dataset.toggleValue = String(index + 2); b.onclick = () => { b.classList.toggle('toggled'); if (b.classList.contains('toggled')) toggled.add(index); else toggled.delete(index); }; }
    else { b.classList.add('result-control'); b.dataset.result = String(index + 2); }
    wrap.appendChild(b);
  }
  const scroll = document.createElement('div'); scroll.className = 'scrollable-buttons-container'; scroll.append(wrap); box.append(scroll);
  const { Popup } = await import('./popup');
  const popup = new Popup(box, POPUP_TYPE.TEXT, '', { okButton: multiple ? t('OK') : t('Cancel'), allowVerticalScrolling: true });
  const result = await popup.show();
  return multiple ? JSON.stringify(result === POPUP_RESULT.AFFIRMATIVE ? [...toggled].map(index => list[index].text) : []) : typeof result === 'number' ? list[result - 2]?.text ?? '' : '';
});

// prompt injections
register('inject', (ctx, cmd) => {
  const s = session();
  const id = ctx.arg(cmd, 'id') || uuidv4();
  const position = ({ before: 2, after: 0, chat: 1, none: -1 } as Record<string, number>)[ctx.arg(cmd, 'position', 'after')] ?? 0;
  const role = ({ system: 0, user: 1, assistant: 2 } as Record<string, number>)[ctx.arg(cmd, 'role', 'system').trim().toLowerCase()] ?? 0;
  const text = ctx.text(cmd);
  const rawDepth = Number(ctx.arg(cmd, 'depth', '4')), depth = Number.isNaN(rawDepth) ? 4 : rawDepth;
  const scan = isTrue(ctx.arg(cmd, 'scan')), filter = cmd.named.filter;
  if (filter !== undefined && (!(filter instanceof Closure) || !filter.rawText.trim())) throw new Error('/inject filter must be a non-empty closure');
  const metadata = s.header.chat_metadata;
  metadata.script_injects ??= {};
  if (text) (metadata.script_injects as Record<string, unknown>)[id] = { value: text, position, depth, scan, role, filter: filter instanceof Closure ? filter.rawText : null };
  else delete (metadata.script_injects as Record<string, unknown>)[id];
  s.setExtensionPrompt(`script_inject_${id}`, text, position, depth, scan, role, filter instanceof Closure ? injectionFilter(filter) : null);
  s.touch();
  if (isTrue(ctx.arg(cmd, 'ephemeral'))) {
    let offEnd: () => void, offStop: () => void;
    const remove = () => {
      offEnd(); offStop();
      delete (metadata.script_injects as Record<string, unknown>)[id]; delete s.extensionPrompts[`script_inject_${id}`]; s.touch();
    };
    offEnd = eventSource.once(event_types.GENERATION_ENDED, remove); offStop = eventSource.once(event_types.GENERATION_STOPPED, remove);
  }
  return id;
});
register(['flushinject', 'flushinjects'], (ctx, cmd) => {
  const s = session();
  const name = ctx.text(cmd), id = toStr(lookupVar(ctx.scope, name) ?? name);
  for (const k of Object.keys(s.extensionPrompts)) if (k.startsWith('script_inject_') && (!id || k === `script_inject_${id}`)) delete s.extensionPrompts[k];
  const injects = s.header.chat_metadata.script_injects as Record<string, unknown> | undefined;
  if (injects) for (const key of Object.keys(injects)) if (!id || key === id) delete injects[key];
  s.touch();
  return '';
});
register('listinjects', (ctx, cmd) => {
  const injects = session().header.chat_metadata.script_injects ?? {};
  return slashCommandReturnHelper.doReturn(ctx.arg(cmd, 'return', 'popup-html'), injects, {
    objectToStringFunc: value => `### Script injections:\n${Object.entries(value).map(([id, inject]: [string, any]) => `* **${id}**: <code>${escapeHtml(inject.value)}</code> (position: ${inject.position}, depth: ${inject.depth}, scan: ${inject.scan}, role: ${inject.role})`).join('\n') || 'No script injections for the current chat'}`,
  });
});
function injectionFilter(closure: Closure): () => Promise<boolean> {
  return async () => { const copy = closure.getCopy(); copy.abortController = new SlashCommandAbortController(); copy.onProgress = () => {}; const result = await copy.execute(); return !result.isError && !result.isAborted && isTrue(String(result.pipe)); };
}
export function processChatSlashCommands(): void {
  const s = st.session;
  if (!s) return;
  for (const key of Object.keys(s.extensionPrompts)) if (key.startsWith('script_inject_')) delete s.extensionPrompts[key];
  for (const [id, injection] of Object.entries(s.header.chat_metadata.script_injects ?? {}) as Array<[string, any]>) {
    let filter: (() => Promise<boolean>) | null = null;
    if (injection.filter) {
      try { filter = injectionFilter(new SlashCommandParser().parse(injection.filter)); } catch { filter = async () => false; }
    }
    s.setExtensionPrompt(`script_inject_${id}`, injection.value, injection.position, injection.depth, injection.scan, injection.role, filter);
  }
}
eventSource.on(event_types.CHAT_CHANGED, processChatSlashCommands);

// chat & character info
register('getchatname', () => session().file);
register(['go', 'char'], async (ctx, cmd) => {
  const name = plainText(ctx, cmd).trim();
  if (!name) return st.character?.name ?? '';
  const character = findCharacter(name);
  if (!character) throw new Error(t`The character card '${name}' doesn't exist`);
  await st.openChat(character.avatar, character.chat || undefined);
  return character.name;
});
register('user', () => session().config.userName);
register(['char-find', 'findchar'], (ctx, cmd) => {
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const name = normalize(plainText(ctx, cmd)), rawTags = cmd.resolvedNamed?.tag;
  const tags = rawTags === undefined ? [] : (Array.isArray(rawTags) ? rawTags : [rawTags]).map(toStr);
  const candidates = st.characters.filter(character => [character.name, character.avatar].some(value => normalize(value) === name) && tags.every(tag => entityTags(character.avatar).includes(tag)));
  const selected = !isFalse(ctx.arg(cmd, 'preferCurrent', 'true')) ? candidates.find(character => character.avatar === st.character?.avatar) : undefined;
  if (candidates.length > 1 && !isTrue(ctx.arg(cmd, 'quiet'))) toast('warning', t('Several characters match; using the first'));
  return (selected ?? candidates[0])?.avatar ?? '';
}, { namedArgumentList: [{ name: 'tag', acceptsMultiple: true }] as any });
register(['char-get', 'char-data'], async (ctx, cmd) => {
  const character = findCharacter(ctx.arg(cmd, 'char', 'current'));
  if (!character) return '';
  const { getCharacterFull } = await import('./data'), full = await getCharacterFull(character.avatar), data = full.data;
  const info = { ...data, avatar: full.avatar, talkativeness: data.extensions?.talkativeness ?? 0.5,
    fav: character.fav ?? data.extensions?.fav ?? false, chat: character.chat, create_date: character.create_date };
  const field = ctx.arg(cmd, 'field');
  const value = field === 'tags' ? (data.tags ?? []).join(', ') : field ? (info as any)[field] ?? character[field] : info;
  if (value === undefined) return '';
  return slashCommandReturnHelper.doReturn(ctx.arg(cmd, 'return', 'pipe'), value, { objectToStringFunc: field ? value => String(value) : value => JSON.stringify(value, null, 2) });
});

function promptTargets(ctx: Ctx, cmd: Command): string[] {
  const preset = st.preset;
  if (!preset) throw new Error(t('No preset is loaded'));
  const list = (name: string): string[] => {
    const value = cmd.resolvedNamed?.[name] ?? cmd.named[name];
    if (value === undefined) return [];
    return (Array.isArray(value) ? value : [value]).flatMap(value => {
      if (value instanceof Closure) throw new Error(`Prompt ${name} cannot be a closure`);
      const parsed = parseMaybeJson(value); return Array.isArray(parsed) ? parsed.map(String) : [String(value)];
    });
  };
  const names = list('name');
  return [...new Set([...list('identifier').filter(id => preset.prompts.some(prompt => prompt.identifier === id)),
    ...preset.prompts.filter(prompt => names.includes(prompt.name ?? '')).map(prompt => prompt.identifier)])];
}
const promptArguments = [{ name: 'identifier', acceptsMultiple: true }, { name: 'name', acceptsMultiple: true }] as any;
register(['getpromptentry', 'getpromptentries'], (ctx, cmd) => {
  const targets = promptTargets(ctx, cmd);
  const order = getPromptOrder(st.preset!), states = new Map<string, boolean>();
  for (const id of targets) { const entry = order.find(entry => entry.identifier === id); if (entry) states.set(id, entry.enabled); }
  const mode = ctx.arg(cmd, 'return', 'simple');
  if (mode === 'dict' || mode === 'simple' && states.size > 1 && cmd.named.identifier !== undefined) return Object.fromEntries(states);
  if (mode === 'list' || mode === 'simple' && states.size > 1) return [...states.values()];
  return [...states.values()][0];
}, { namedArgumentList: promptArguments });
register(['setpromptentry', 'setpromptentries'], async (ctx, cmd) => {
  const targets = promptTargets(ctx, cmd);
  if (!targets.length) return '';
  const preset = structuredClone(st.preset!), order = getPromptOrder(preset);
  const state = plainText(ctx, cmd).trim().toLowerCase();
  let changed = false;
  for (const id of targets) {
    const entry = order.find(entry => entry.identifier === id);
    if (!entry) continue;
    const enabled = ['toggle', 't', ''].includes(state) ? !entry.enabled : isTrue(state) ? true : isFalse(state) ? false : entry.enabled;
    if (enabled !== entry.enabled) { entry.enabled = enabled; changed = true; }
  }
  if (changed) {
    const { savePresetData } = await import('./data');
    await savePresetData(st.presetName, preset); st.preset = preset;
    await st.refreshSession();
  }
  return '';
}, { namedArgumentList: promptArguments });

register('forcesave', async () => {
  const { persistSettings } = await import('../store');
  await persistSettings(); await st.session?.flush(); return '';
});
register('chat-reload', async () => { await st.reloadChat(); return ''; });
register('chat-render', async (ctx, cmd) => {
  const { chatRenderer } = await import('./chat-dom');
  const number = Number(ctx.text(cmd)); chatRenderer.showMoreMessages(number && Number.isFinite(number) ? Math.max(0, number) : Number.MAX_SAFE_INTEGER);
  if (isTrue(ctx.arg(cmd, 'scroll'))) document.querySelector('#chat')?.scrollTo({ top: 0 });
  return '';
});
register('is-mobile', () => String(/Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent)));
register('clipboard-get', async () => {
  try { return await navigator.clipboard.readText(); } catch { toast('warning', t('Could not read the clipboard')); return ''; }
});
register('clipboard-set', async (ctx, cmd) => { await navigator.clipboard.writeText(plainText(ctx, cmd)); return ''; });

// world info
register('getchatbook', async (ctx, cmd) => {
  const { getChatLorebook, getOrCreateChatLorebook } = await import('./lorebook-binding');
  if (!st.session) { toast('warning', t('Open a chat to get its chat lorebook')); return ''; }
  // ST: the bound book; otherwise create one (named by `name`, which must be free) unless create=false
  const bound = getChatLorebook();
  if (bound || /^(off|false|0)$/i.test(ctx.arg(cmd, 'create').trim())) return bound ?? '';
  return getOrCreateChatLorebook(ctx.arg(cmd, 'name') || undefined);
});
register('world', async (ctx, cmd) => {
  // ST onWorldInfoChange: comma-separated names matched to the existing books without case; state on (the
  // default), off or toggle; no name deactivates every global book
  const s = st.settings;
  if (!s) return '';
  const silent = isTrue(ctx.arg(cmd, 'silent'));
  const text = ctx.text(cmd).trim();
  if (!text) {
    if (!silent) toast('success', t('Deactivated all worlds'));
    await st.saveSettings({ globalLorebooks: [] }, { reload: true });
    return '';
  }
  const { worldNames } = await import('./data');
  const state = ctx.arg(cmd, 'state');
  let books = [...s.globalLorebooks];
  for (const asked of text.toLowerCase().split(',')) {
    const name = worldNames.find(n => n.toLowerCase() === asked.trim());
    if (!name) { if (!silent) toast('error', t`No world found named: ${asked}`); continue; }
    const on = books.includes(name);
    if (state === 'off' && !on) { if (!silent) toast('error', t`World was not active: ${name}`); continue; }
    const enable = state === 'off' ? false : state === 'toggle' ? !on : true;
    books = enable ? [...new Set([...books, name])] : books.filter(n => n !== name);
    if (!silent) toast('success', (enable ? t`Activated world: ${name}` : t`Deactivated world: ${name}`));
  }
  await st.saveSettings({ globalLorebooks: books }, { reload: true });
  return '';
});
register(['getentryfield'], async (ctx, cmd) => {
  const { loadWorldInfo } = await import('./data');
  const book = await loadWorldInfo(ctx.arg(cmd, 'file'));
  const e = book?.entries[ctx.text(cmd)];
  return toStr(e ? (e as any)[ctx.arg(cmd, 'field', 'content')] : '');
});
/** ST parseStringArray: a JSON array, or a comma-separated list. */
const parseStringArray = (value: string): string[] => {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch { /* comma-separated */ }
  return value.split(',').map(x => x.trim()).filter(Boolean);
};
/** Entry fields that default to null, with the type ST's entry definition gives them. */
const NULLABLE_ENTRY_FIELDS: Record<string, 'number' | 'boolean'> = { scanDepth: 'number', role: 'number', caseSensitive: 'boolean', matchWholeWords: 'boolean', useGroupScoring: 'boolean' };
register(['setentryfield'], async (ctx, cmd) => {
  const { loadWorldInfo, saveWorldInfo, newWorldEntry } = await import('./data');
  const file = ctx.arg(cmd, 'file');
  const field = ctx.arg(cmd, 'field', 'content');
  // ST: \{ \} \| in the value stand for the characters themselves
  const value = ctx.text(cmd).replace(/\\([{}|])/g, '$1');
  const book = await loadWorldInfo(file);
  const e: any = book?.entries[ctx.arg(cmd, 'uid')];
  if (!book) { toast('warning', t('A valid lorebook name is required')); return ''; }
  if (!e) { toast('warning', t('A valid entry UID is required')); return ''; }
  const template: Record<string, unknown> = newWorldEntry(0);
  const filterField = ['characterFilterNames', 'characterFilterTags', 'characterFilterExclude'].includes(field);
  if (!filterField && (!(field in template) || ['uid', 'displayIndex', 'characterFilter'].includes(field))) { toast('warning', t`Invalid entry field: ${field}`); return ''; }
  if (filterField) {
    const filter = e.characterFilter ??= { isExclude: false, names: [], tags: [] };
    if (field === 'characterFilterExclude') filter.isExclude = /^(on|true|1)$/i.test(value.trim());
    else if (field === 'characterFilterNames') filter.names = [...new Set(parseStringArray(value).map(name => st.characters.find(c => c.name === name || c.avatar === name)?.avatar.replace(/\.[^.]+$/, '')).filter(Boolean))];
    else filter.tags = (st.settings?.tags ?? []).filter(tag => parseStringArray(value).includes(tag.name)).map(tag => tag.id);
  } else {
    // ST converts by the field's current type; booleans accept on/true/1
    const current = e[field] ?? template[field];
    const type = Array.isArray(current) ? 'array' : current === null ? NULLABLE_ENTRY_FIELDS[field] : typeof current;
    e[field] = type === 'array' ? parseStringArray(value) : type === 'boolean' ? /^(on|true|1)$/i.test(value.trim()) : type === 'number' ? Number(value) : value;
  }
  await saveWorldInfo(file, book);
  return '';
});
register(['findentry'], async (ctx, cmd) => {
  const { loadWorldInfo } = await import('./data');
  const book = await loadWorldInfo(ctx.arg(cmd, 'file'));
  const field = ctx.arg(cmd, 'field', 'key');
  const q = ctx.text(cmd).toLowerCase();
  for (const e of Object.values(book?.entries ?? {}) as any[]) {
    const v = e[field];
    if ((Array.isArray(v) ? v.join(',') : String(v ?? '')).toLowerCase().includes(q)) return String(e.uid);
  }
  return '';
});

// quick replies: run a named QR from the loaded sets
register(['qr', 'run-qr'], async (ctx, cmd) => {
  const { runQuickReply, executeQuickReplyByIndex } = await import('./quick-reply');
  const text = ctx.text(cmd);
  if (!ctx.arg(cmd, 'set') && /^\d+$/.test(text.trim())) return executeQuickReplyByIndex(Number(text));
  return runQuickReply(ctx.arg(cmd, 'set'), ctx.text(cmd));
});

eventSource.on(event_types.CHAT_CHANGED, () => {
  globalScope.vars.clear();
});

export function getInput(): string {
  return inputGetter();
}

// Function tools use the same closures and variable scopes as other STscript commands.
register(['tools-register', 'tool-register'], async (ctx, cmd) => {
  const { functionTools } = await import('./context');
  const action = cmd.unnamed.find(v => v instanceof Closure);
  if (!action) throw new Error('Tool action must be a closure');
  const scopeArgs = (args: any): Record<string, unknown> => {
    const out: Record<string, unknown> = { arg: JSON.stringify(args) };
    const visit = (value: any, prefix: string) => { out[prefix] = typeof value === 'object' ? JSON.stringify(value) : value; if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) visit(v, `${prefix}.${k}`); };
    visit(args, 'arg'); return out;
  };
  functionTools.registerFunctionTool({
    name: ctx.arg(cmd, 'name'), displayName: ctx.arg(cmd, 'displayName'), description: ctx.arg(cmd, 'description'),
    parameters: JSON.parse(ctx.arg(cmd, 'parameters', '{"type":"object","properties":{}}')),
    action: args => ctx.run(action, scopeArgs(args)),
    shouldRegister: cmd.named.shouldRegister ? async () => /^(true|1)$/i.test(toStr(await ctx.run(cmd.named.shouldRegister))) : undefined,
    formatMessage: cmd.named.formatMessage ? async args => toStr(await ctx.run(cmd.named.formatMessage, scopeArgs(args))) : undefined,
    stealth: /^(true|1)$/i.test(ctx.arg(cmd, 'stealth', 'false')),
  }, STSCRIPT_APP);
  return '';
});
// myTavern: a folder for the open chat's AI tools, as Claude Code's /add-dir (ui/folders.tsx)
register('add-dir', async (ctx, cmd) => {
  const { addFolder, pickFolder } = await import('../ui/folders');
  const { t } = await import('../i18n');
  const dir = ctx.text(cmd).trim() || await pickFolder({ title: t('Add a folder to this chat'), action: t('Add this folder') });
  if (dir) await addFolder(dir);
  return '';
}, { helpString: 'Adds a folder of this computer to the open chat, as Claude Code\'s /add-dir: AI tools read its files without asking and may work there as in the working directory. Without a path, a folder picker opens.' });
// myTavern: the preview window (st/preview.ts)
register('preview', async (ctx, cmd) => {
  const { openPreview, preview } = await import('./preview');
  const { chatFolders } = await import('./files');
  const target = ctx.text(cmd).trim() || chatFolders().cwd;
  if (!target) throw new Error('/preview needs a folder, a port or a URL of this computer: the chat has no working directory');
  if (target === 'close') preview.close();
  else await openPreview(target);
  return '';
}, { helpString: 'Shows a page in the preview window: a folder or file of this computer (absolute path), a port (5173) or a URL of this computer (http://localhost:5173/). Without one, the working directory of the chat. /preview close closes the window.' });
register(['tools-unregister', 'tool-unregister'], async (ctx, cmd) => {
  const { functionTools } = await import('./context'); functionTools.unregisterFunctionTool(ctx.arg(cmd, 'name') || ctx.text(cmd)); return '';
});
register(['tools-list', 'tool-list'], async () => {
  const { functionTools } = await import('./context'); return JSON.stringify(functionTools.tools.map(t => t.toFunctionOpenAI()));
});
register(['tools-invoke', 'tool-invoke'], async (ctx, cmd) => {
  const { functionTools } = await import('./context');
  const value = await functionTools.invokeFunctionTool(ctx.arg(cmd, 'name') || ctx.text(cmd), JSON.parse(ctx.arg(cmd, 'parameters', '{}')));
  if (value instanceof Error) throw value; return value;
});
register('branch-create', async (ctx, cmd) => {
  const { branchChat } = await import('../store'); return branchChat(Number(ctx.text(cmd) || chat().length - 1));
});

/** Public ST parser and metadata registration API; callbacks receive real closures and scopes. */
installAppSlashCommands(register);
installBuiltinSlashCommands(register);
installExpressionCommands(register);

export class SlashCommandParser {
  static commands = commandDefinitions;
  getHelpString(): string {
    const list = document.createElement('ul'); list.className = 'slash-command-help';
    for (const command of [...new Set(Object.values(commandDefinitions))].sort((a, b) => a.name.localeCompare(b.name))) {
      if (command instanceof SlashCommand) list.append(command.renderHelpItem().cloneNode(true));
    }
    return list.outerHTML;
  }
  static addCommandObject(obj: StscriptCommandDefinition & { callback: (named: Record<string, any>, unnamed: any) => unknown }): void {
    if (!obj?.name || typeof obj.callback !== 'function') throw new Error('A command name and callback are required');
    const names = [obj.name, ...(obj.aliases ?? [])];
    if (names.some(name => ['/', '#', ':', 'parser-flag', 'breakpoint'].some(prefix => name.toLowerCase().startsWith(prefix)))) throw new Error('Reserved slash command name');
    register(names, (ctx, cmd) => {
      const args = { ...(cmd.resolvedNamed ?? cmd.named), _scope: ctx.scope, _parserFlags: cmd.parserFlags,
        _hasUnnamedArgument: cmd.unnamed.length > 0, _abortController: ctx.scope.getAbortController(), _debugController: ctx.scope.getExecution()?.controller };
      const value = obj.splitUnnamedArgument ? cmd.unnamed : cmd.unnamed.length === 1 ? cmd.unnamed[0] : cmd.unnamed.some(v => v instanceof Closure) ? cmd.unnamed : cmd.unnamed.join('');
      return obj.callback(args, value);
    });
    const definition = obj instanceof SlashCommand ? obj : SlashCommand.fromProps(obj as Partial<SlashCommand>);
    for (const name of names) commandDefinitions[name] = definition;
  }
  static addCommand(name: string, callback: any, aliasList: string[] = [], helpString = ''): void {
    this.addCommandObject({ name, callback, aliases: aliasList, helpString });
  }
  parse(text: string, verifyCommandNames = true, flags?: Record<number, boolean>, abortController?: ScriptAbortController): Closure {
    const scope = new Scope(globalScope); scope.parserFlags = flags; scope.abortController = abortController;
    const syntax = createSyntaxParser(scope).parse(text, verifyCommandNames, flags);
    return closureFromSyntax(syntax, scope, { source: 'STscript', text, offset: 0 });
  }
}

/** A character by name or avatar file (`current`, or empty, is the open one). */
function findCharacter(name: string) {
  if (!name || name === 'current') return st.characters[st.thisChid ?? -1] ?? null;
  const lower = name.toLowerCase();
  return st.characters.find(c => c.name.toLowerCase() === lower || c.avatar.toLowerCase() === lower || c.avatar.toLowerCase() === `${lower}.png`) ?? null;
}
