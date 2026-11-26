/**
 * ST scripts/macros/macro-system.js `macros` (ST 1.19's macro engine, on by default there): the registry
 * extensions register macros with (`macros.register`, `macros.registry.registerMacro(name, options)`),
 * its option checks and execution context, and the engine's pre-/post-processors. Definitions are kept
 * in ST's shape; each one is also put in the custom macros myTavern's own macro engine evaluates
 * (`customMacros`), so a registered macro works wherever macros are substituted. myTavern's built-in
 * macros show in `hasMacro` / `getMacro` like ST's core macros.
 */
import { builtinMacroNames, macroProcessors, stMacroEnv, substituteMacros, type CustomMacroCall } from '@core/macros/engine';
import { customMacros } from './custom-macros';
import { st } from './state';

/** ST MacroRegistry.js MacroCategory. */
export const MacroCategory = Object.freeze({
  UTILITY: 'utility',
  RANDOM: 'random',
  NAMES: 'names',
  CHARACTER: 'character',
  CHAT: 'chat',
  TIME: 'time',
  VARIABLE: 'variable',
  PROMPTS: 'prompts',
  STATE: 'state',
  MISC: 'misc',
  UNCATEGORIZED: 'uncategorized',
});

/** ST MacroRegistry.js MacroValueType. */
export const MacroValueType = Object.freeze({
  STRING: 'string',
  INTEGER: 'integer',
  NUMBER: 'number',
  BOOLEAN: 'boolean',
});

/** ST MacroLexer.js */
export const MACRO_IDENTIFIER_PATTERN = /^[a-zA-Z][\w-_]*$/;
export const MACRO_VARIABLE_SHORTHAND_PATTERN = /[a-zA-Z](?:[\w\-_]*[\w])?/;

type Definition = Record<string, any> & { name: string; handler: (ctx: any) => unknown; aliasOf: string | null };

const isTrueBoolean = (arg: string) => ['on', 'true', '1'].includes(arg.trim().toLowerCase());
const isFalseBoolean = (arg: string) => ['off', 'false', '0'].includes(arg.trim().toLowerCase());
const isIdentifierValid = (name: unknown, { allowComment = true } = {}) =>
  typeof name === 'string' && !!name.trim() && ((allowComment && name === '//') || MACRO_IDENTIFIER_PATTERN.test(name));

function isArgsValid(def: Definition, args: string[]): boolean {
  if (def.list === null) return args.length >= def.minArgs && args.length <= def.maxArgs;
  if (args.length < def.minArgs + def.list.min) return false;
  const listCount = Math.max(0, args.length - def.maxArgs);
  return !(def.list.max !== null && listCount > def.list.max);
}

function isValueOfType(value: string, type: string): boolean {
  const trimmed = value.trim();
  if (type === 'string') return true;
  if (type === 'integer') return /^-?\d+$/.test(trimmed);
  if (type === 'number') return Number.isFinite(Number(trimmed));
  if (type === 'boolean') return isTrueBoolean(trimmed) || isFalseBoolean(trimmed);
  return false;
}

/** ST detectMacroSource: which extension registered the macro, from the call stack. */
function detectMacroSource(): { isExtension: boolean; isThirdParty: boolean; source: string } {
  const stack = new Error().stack?.split('\n').map(line => line.trim()) ?? [];
  const isExtension = stack.some(line => line.includes('/scripts/extensions/'));
  const isThirdParty = stack.some(line => line.includes('/scripts/extensions/third-party/'));
  let source = 'unknown';
  if (isThirdParty) {
    const match = stack.find(line => line.includes('/scripts/extensions/third-party/'));
    if (match) source = match.replace(/^.*?\/scripts\/extensions\/third-party\/([^/]+)\/.*$/, '$1');
  } else if (isExtension) {
    const match = stack.find(line => line.includes('/scripts/extensions/'));
    if (match) source = match.replace(/^.*?\/scripts\/extensions\/([^/]+)\/.*$/, '$1');
  }
  return { isExtension, isThirdParty, source };
}

const warn = (message: string, extra?: unknown) => console.warn(`[Macros] ${message}`, ...(extra === undefined ? [] : [extra]));

/** ST MacroEngine.normalizeMacroResult */
export function normalizeMacroResult(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

/** ST MacroEngine.trimScopedContent */
export function trimScopedContent(content: string, { trimIndent = true } = {}): string {
  if (!content) return '';
  if (!trimIndent) return content.trim();
  const lines = content.split('\n');
  let baseIndent = 0;
  for (const line of lines) {
    if (line.trim() !== '') { baseIndent = line.match(/^[ \t]*/)?.[0].length ?? 0; break; }
  }
  if (baseIndent === 0) return content.trim();
  return lines.map(line => ((line.match(/^[ \t]*/)?.[0].length ?? 0) >= baseIndent ? line.slice(baseIndent) : line.trimStart())).join('\n').trim();
}

/** ST MacroEngine: evaluate text with the open chat's macros, and the pre-/post-processors. */
class MacroEngineFacade {
  addPreProcessor(handler: (text: string, env: any) => string, { priority = 100, source = 'unknown' } = {}): void {
    macroProcessors.pre.push({ handler, priority, source });
    macroProcessors.pre.sort((a, b) => a.priority - b.priority);
  }

  removePreProcessor(handler: unknown): boolean {
    const index = macroProcessors.pre.findIndex(p => p.handler === handler);
    if (index !== -1) macroProcessors.pre.splice(index, 1);
    return index !== -1;
  }

  addPostProcessor(handler: (text: string, env: any) => string, { priority = 100, source = 'unknown' } = {}): void {
    macroProcessors.post.push({ handler, priority, source });
    macroProcessors.post.sort((a, b) => a.priority - b.priority);
  }

  removePostProcessor(handler: unknown): boolean {
    const index = macroProcessors.post.findIndex(p => p.handler === handler);
    if (index !== -1) macroProcessors.post.splice(index, 1);
    return index !== -1;
  }

  evaluate(input: string, _env?: unknown): string {
    if (!input) return '';
    const session = st.session;
    return session ? session.substitute(String(input)) : String(input);
  }

  normalizeMacroResult(value: unknown): string { return normalizeMacroResult(value); }

  trimScopedContent(content: string, options?: { trimIndent?: boolean }): string { return trimScopedContent(content, options); }
}
export const MacroEngine = new MacroEngineFacade();

class MacroRegistryImpl {
  readonly #macros = new Map<string, Definition>();

  registerMacro(name: unknown, options: any): Definition | null {
    const key = typeof name === 'string' ? name.trim() : String(name);
    try {
      const { isExtension, isThirdParty, source } = detectMacroSource();
      const definition = this.buildMacroDefFromOptions(key, options, { source: { name: source, isExtension, isThirdParty } });
      this.#registerMacroEntry(key, definition);
      for (const { alias, visible } of definition.aliases) this.#registerMacroEntry(alias, definition, { primaryMacroName: key, aliasVisible: visible });
      return definition;
    } catch (error) {
      console.error(`[Macros] Failed to register macro "${key}". The macro will not be available.`, error);
      return null;
    }
  }

  registerMacroAlias(targetMacroName: unknown, aliasName: unknown, { visible = true } = {}): boolean {
    const target = typeof targetMacroName === 'string' ? targetMacroName.trim() : String(targetMacroName);
    const alias = typeof aliasName === 'string' ? aliasName.trim() : String(aliasName);
    try {
      if (!isIdentifierValid(alias)) throw new Error(`Alias name "${alias}" is invalid. Must start with a letter, followed by alphanumeric characters or hyphens.`);
      if (alias.toLowerCase() === target.toLowerCase()) throw new Error(`Alias name "${alias}" cannot be the same as the target macro name (case insensitive).`);
      const targetDefinition = this.getMacro(target);
      if (!targetDefinition) throw new Error(`Target macro "${target}" is not registered.`);
      const primary = targetDefinition.aliasOf ? this.getMacro(targetDefinition.aliasOf) : targetDefinition;
      if (!primary) throw new Error(`Could not resolve primary definition for target macro "${target}".`);
      const { isExtension, isThirdParty, source } = detectMacroSource();
      this.#registerMacroEntry(alias, { ...primary, source: { name: source, isExtension, isThirdParty } }, { primaryMacroName: primary.name, aliasVisible: visible });
      return true;
    } catch (error) {
      console.error(`[Macros] Failed to register alias "${alias}" for macro "${target}". The alias will not be available.`, error);
      return false;
    }
  }

  #registerMacroEntry(name: string, definition: Definition, { primaryMacroName = null as string | null, aliasVisible = null as boolean | null } = {}): void {
    const nameKey = name.toLowerCase();
    if (this.#macros.has(nameKey)) {
      warn(primaryMacroName ? `Alias "${name}" for macro "${primaryMacroName}" overwrites an existing macro.` : `Macro "${name}" is already registered and will be overwritten.`);
    }
    const entry: Definition = primaryMacroName ? { ...definition, name, aliasOf: primaryMacroName, aliasVisible } : definition;
    this.#macros.set(nameKey, entry);
    customMacros.set(nameKey, (args, raw, call) => this.#run(entry, args, raw, call));
  }

  /** ST executeMacro for a call myTavern's engine makes: the definition's handler with ST's execution context. */
  #run(def: Definition, resolvedArgs: string[], raw: string, call: CustomMacroCall): string {
    const args = def.delayArgResolution ? call.rawArgs : resolvedArgs;
    if (!isArgsValid(def, args)) {
      const expectedMin = def.list ? def.minArgs + def.list.min : def.minArgs;
      const expectedMax = def.list && def.list.max !== null ? def.maxArgs + def.list.max : (def.list ? null : def.maxArgs);
      const expectation = expectedMax !== null && expectedMax !== expectedMin ? `between ${expectedMin} and ${expectedMax}` : expectedMax !== null ? `${expectedMin}` : `at least ${expectedMin}`;
      const message = `Macro "${def.name}" called with ${args.length} unnamed arguments but expects ${expectation}.`;
      if (def.strictArgs) { warn(message); return `{{${raw}}}`; }
      warn(message);
    }
    const unnamedArgs = args.slice(0, Math.min(args.length, def.maxArgs));
    const list = !def.list ? null : args.length > def.maxArgs ? args.slice(def.maxArgs) : [];
    const defs = def.unnamedArgDefs as Array<{ name?: string; type: string | string[]; optional?: boolean }>;
    for (let i = 0; i < Math.min(defs.length, unnamedArgs.length); i++) {
      const types = Array.isArray(defs[i].type) ? defs[i].type as string[] : [defs[i].type as string];
      if (!types.some(type => isValueOfType(String(unnamedArgs[i]), type))) {
        const message = `Macro "${def.name}" (position ${i + 1}${defs[i].optional ? ' (optional)' : ''}) argument "${defs[i].name || `Argument ${i + 1}`}" expected type ${defs[i].type} but got value "${unnamedArgs[i]}".`;
        if (def.strictArgs) { warn(message); return `{{${raw}}}`; }
        warn(message);
      }
    }
    const stEnv = stMacroEnv(call.env, raw);
    const context = {
      name: def.name,
      args,
      unnamedArgs,
      list,
      namedArgs: null,
      flags: {},
      isScoped: false,
      raw,
      rawOriginal: `{{${raw}}}`,
      rawArgs: call.rawArgs,
      env: stEnv,
      cstNode: null,
      range: { startOffset: call.offset, endOffset: call.offset + raw.length + 4 },
      globalOffset: call.offset,
      normalize: normalizeMacroResult,
      trimContent: trimScopedContent,
      resolve: (text: string) => call.resolve(String(text ?? '')),
      warn: (message: string, error?: unknown) => warn(message, error),
    };
    return normalizeMacroResult(def.handler(context));
  }

  unregisterMacro(name: unknown): boolean {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Macro name must be a non-empty string');
    const key = name.trim().toLowerCase();
    customMacros.delete(key);
    return this.#macros.delete(key);
  }

  hasMacro(name: unknown): boolean {
    if (typeof name !== 'string' || !name.trim()) return false;
    const key = name.trim().toLowerCase();
    return this.#macros.has(key) || customMacros.has(key) || builtinMacroNames().includes(key);
  }

  getMacro(name: unknown): Definition | undefined {
    if (typeof name !== 'string' || !name.trim()) return undefined;
    const key = name.trim().toLowerCase();
    const own = this.#macros.get(key);
    if (own) return own;
    if (customMacros.has(key) || builtinMacroNames().includes(key)) return this.#coreDefinition(key);
    return undefined;
  }

  getPrimaryMacro(name: unknown): Definition | undefined {
    const def = this.getMacro(name);
    if (!def) return undefined;
    return def.aliasOf ? this.getMacro(def.aliasOf) : def;
  }

  getAllMacros({ excludeAliases = false, excludeHiddenAliases = false } = {}): Definition[] {
    let list = [...this.#macros.values()];
    const own = new Set(this.#macros.keys());
    for (const key of [...builtinMacroNames(), ...customMacros.keys()]) if (!own.has(key)) { own.add(key); list.push(this.#coreDefinition(key)); }
    if (excludeAliases) list = list.filter(m => !m.aliasOf);
    else if (excludeHiddenAliases) list = list.filter(m => !m.aliasOf || m.aliasVisible !== false);
    return list;
  }

  /** ST executeMacro(call): runs a macro by name with the given arguments. */
  executeMacro(call: { name: string; args?: string[] }, { defOverride }: { defOverride?: Definition } = {}): string {
    const def = defOverride || this.getMacro(call.name);
    if (!def) throw new Error(`Macro "${call.name}" is not registered`);
    const args = Array.isArray(call.args) ? call.args.map(String) : [];
    const raw = [call.name, ...args].join('::');
    const session = st.session;
    const env = session ? session.macroEnv() : { user: 'User', char: '' };
    return this.#run(def, args, raw, { name: call.name, rawArgs: args, env: env as any, resolve: text => (session ? session.substitute(text) : text), offset: 0 });
  }

  /** A myTavern built-in (or legacy registered) macro, in ST's definition shape. */
  #coreDefinition(key: string): Definition {
    return {
      name: key, aliases: [], category: MacroCategory.UNCATEGORIZED, minArgs: 0, maxArgs: Number.MAX_SAFE_INTEGER, unnamedArgDefs: [], list: null,
      strictArgs: false, description: '<no description>', returns: null, returnType: 'string', displayOverride: null, exampleUsage: [], delayArgResolution: false,
      handler: (ctx: any) => {
        const text = `{{${[key, ...(ctx.args ?? [])].join('::')}}}`;
        const session = st.session;
        return session ? session.substitute(text) : substituteMacros(text, { user: 'User', char: '' } as any);
      },
      source: { name: 'core', isExtension: false, isThirdParty: false }, aliasOf: null, aliasVisible: null,
    };
  }

  /** ST buildMacroDefFromOptions: the checked definition of `options`. */
  buildMacroDefFromOptions(name: string, options: any, { source }: { source?: Record<string, unknown> } = {}): Definition {
    name = typeof name === 'string' ? name.trim() : String(name);
    if (!isIdentifierValid(name)) throw new Error(`Macro name "${name}" is invalid. Must start with a letter, followed by alphanumeric characters or hyphens.`);
    if (!options || typeof options !== 'object') throw new Error(`Macro "${name}" options must be a non-null object.`);
    const { aliases: rawAliases, category: rawCategory, unnamedArgs: rawUnnamedArgs, list: rawList, strictArgs: rawStrictArgs, description: rawDescription,
      returns: rawReturns, returnType: rawReturnType, displayOverride: rawDisplayOverride, exampleUsage: rawExampleUsage, delayArgResolution: rawDelayArgResolution, handler } = options;
    if (typeof handler !== 'function') throw new Error(`Macro "${name}" options.handler must be a function.`);

    const aliases: Array<{ alias: string; visible: boolean }> = [];
    if (rawAliases !== undefined && rawAliases !== null) {
      if (!Array.isArray(rawAliases)) throw new Error(`Macro "${name}" options.aliases must be an array.`);
      for (const [i, aliasDef] of rawAliases.entries()) {
        if (!aliasDef || typeof aliasDef !== 'object') throw new Error(`Macro "${name}" options.aliases[${i}] must be an object.`);
        if (typeof aliasDef.alias !== 'string' || !aliasDef.alias.trim()) throw new Error(`Macro "${name}" options.aliases[${i}].alias must be a non-empty string.`);
        const aliasName = aliasDef.alias.trim();
        if (!isIdentifierValid(aliasName)) throw new Error(`Macro "${name}" options.aliases[${i}].alias "${aliasName}" is invalid. Must start with a letter, followed by word chars or hyphens.`);
        if (aliasName.toLowerCase() === name.toLowerCase()) throw new Error(`Macro "${name}" options.aliases[${i}].alias cannot be the same as the macro name (insensitive).`);
        aliases.push({ alias: aliasName, visible: aliasDef.visible !== false });
      }
    }

    const category = typeof rawCategory === 'string' && rawCategory.trim() ? rawCategory.trim() : MacroCategory.UNCATEGORIZED;

    let minArgs = 0, maxArgs = 0;
    let unnamedArgDefs: any[] = [];
    if (rawUnnamedArgs !== undefined) {
      if (Array.isArray(rawUnnamedArgs)) {
        let foundOptional = false;
        unnamedArgDefs = rawUnnamedArgs.map((def: any, index: number) => {
          if (!def || typeof def !== 'object') throw new Error(`Macro "${name}" options.unnamedArgs[${index}] must be an object when using argument definitions.`);
          if (typeof def.name !== 'string' || !def.name.trim()) throw new Error(`Macro "${name}" options.unnamedArgs[${index}].name must be a non-empty string when using argument definitions.`);
          if (foundOptional && !def.optional) throw new Error(`Macro "${name}" options.unnamedArgs[${index}] is required but follows an optional argument. Optional args must be a suffix.`);
          if (def.optional) foundOptional = true;
          const normalized = {
            name: def.name.trim(), optional: def.optional || false, defaultValue: def.defaultValue?.trim(),
            type: Array.isArray(def.type) && def.type.length === 0 ? 'string' : def.type ?? 'string',
            sampleValue: def.sampleValue?.trim(), description: typeof def.description === 'string' ? def.description : undefined,
          };
          const types = Array.isArray(normalized.type) ? normalized.type : [normalized.type];
          if (types.some((t: string) => !['string', 'integer', 'number', 'boolean'].includes(t))) {
            throw new Error(`Macro "${name}" options.unnamedArgs[${index}].type must be one of "string", "integer", "number", or "boolean" when provided.`);
          }
          return normalized;
        });
        maxArgs = unnamedArgDefs.length;
        minArgs = unnamedArgDefs.findIndex(d => d.optional);
        if (minArgs === -1) minArgs = maxArgs;
      } else if (typeof rawUnnamedArgs === 'number') {
        if (!Number.isInteger(rawUnnamedArgs) || rawUnnamedArgs < 0) throw new Error(`Macro "${name}" options.unnamedArgs must be a non-negative integer when provided.`);
        minArgs = maxArgs = rawUnnamedArgs;
        unnamedArgDefs = Array.from({ length: rawUnnamedArgs }, (_, i) => ({ name: `arg${i + 1}`, optional: false, type: 'string', sampleValue: `arg${i + 1}` }));
      } else {
        throw new Error(`Macro "${name}" options.unnamedArgs must be a non-negative integer or an array of argument definitions when provided.`);
      }
    }

    let list: { min: number; max: number | null } | null = null;
    if (rawList !== undefined) {
      if (typeof rawList === 'boolean') list = rawList ? { min: 0, max: null } : null;
      else if (typeof rawList === 'object' && rawList !== null) {
        if (typeof rawList.min !== 'number' || rawList.min < 0) throw new Error(`Macro "${name}" options.list.min must be a non-negative integer when provided.`);
        if (rawList.max !== undefined && typeof rawList.max !== 'number') throw new Error(`Macro "${name}" options.list.max must be a number when provided.`);
        if (rawList.max !== undefined && rawList.max < rawList.min) throw new Error(`Macro "${name}" options.list.max must be greater than or equal to options.list.min.`);
        list = { min: rawList.min, max: rawList.max ?? null };
      } else throw new Error(`Macro "${name}" options.list must be a boolean or an object with numeric min/max when provided.`);
    }

    let strictArgs = true;
    if (rawStrictArgs !== undefined) {
      if (typeof rawStrictArgs !== 'boolean') throw new Error(`Macro "${name}" options.strictArgs must be a boolean when provided.`);
      strictArgs = rawStrictArgs;
    }
    let description = '<no description>';
    if (rawDescription !== undefined) {
      if (typeof rawDescription !== 'string') throw new Error(`Macro "${name}" options.description must be a string when provided.`);
      description = rawDescription;
    }
    let returns: string | null = null;
    if (rawReturns !== undefined && rawReturns !== null) {
      if (typeof rawReturns !== 'string') throw new Error(`Macro "${name}" options.returns must be a string when provided.`);
      returns = rawReturns || '<empty string>';
    }
    let returnType: string | string[] = 'string';
    if (rawReturnType !== undefined && rawReturnType !== null) {
      returnType = Array.isArray(rawReturnType) && rawReturnType.length === 0 ? 'string' : rawReturnType;
      const types = Array.isArray(returnType) ? returnType : [returnType];
      if (types.some(t => !['string', 'integer', 'number', 'boolean'].includes(t))) {
        throw new Error(`Macro "${name}" options.returnType must be one of "string", "integer", "number", or "boolean" (or an array of these) when provided.`);
      }
    }
    let displayOverride: string | null = null;
    if (rawDisplayOverride !== undefined && rawDisplayOverride !== null) {
      if (typeof rawDisplayOverride !== 'string') throw new Error(`Macro "${name}" options.displayOverride must be a string when provided.`);
      displayOverride = rawDisplayOverride.trim();
      if (displayOverride && !displayOverride.startsWith('{{')) displayOverride = `{{${displayOverride}}}`;
    }
    const exampleUsage: string[] = [];
    if (rawExampleUsage !== undefined && rawExampleUsage !== null) {
      for (const [i, ex] of (Array.isArray(rawExampleUsage) ? rawExampleUsage : [rawExampleUsage]).entries()) {
        if (typeof ex !== 'string') throw new Error(`Macro "${name}" options.exampleUsage[${i}] must be a string.`);
        let trimmed = ex.trim();
        if (trimmed && !trimmed.startsWith('{{')) trimmed = `{{${trimmed}}}`;
        if (trimmed) exampleUsage.push(trimmed);
      }
    }
    let delayArgResolution = false;
    if (rawDelayArgResolution !== undefined) {
      if (typeof rawDelayArgResolution !== 'boolean') throw new Error(`Macro "${name}" options.delayArgResolution must be a boolean when provided.`);
      delayArgResolution = rawDelayArgResolution;
    }
    return {
      name, aliases, category, minArgs, maxArgs, unnamedArgDefs, list, strictArgs, description, returns, returnType, displayOverride, exampleUsage,
      delayArgResolution, handler, source: source ?? { name: 'dynamic', isExtension: false, isThirdParty: false }, aliasOf: null, aliasVisible: null,
    };
  }
}
export const MacroRegistry = new MacroRegistryImpl();

/** ST macro-system.js `macros`. Engine parts myTavern does not have (lexer, parser, CST walker, env builder) are left out. */
export const macros = {
  engine: MacroEngine,
  registry: MacroRegistry,
  envBuilder: { build: () => { const s = st.session; return s ? stMacroEnv(s.macroEnv(), '') : null; } },
  lexer: null,
  parser: null,
  cstWalker: null,
  category: MacroCategory,
  valueType: MacroValueType,
  register: MacroRegistry.registerMacro.bind(MacroRegistry),
  registerAlias: MacroRegistry.registerMacroAlias.bind(MacroRegistry),
};
