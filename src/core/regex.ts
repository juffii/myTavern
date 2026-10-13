/**
 * Port of SillyTavern's regex extension engine (`extensions/regex/engine.js`).
 */
import type { RegexScript } from './st/types';

const regexCache = new Map<string, RegExp | null>();

/** Parse `/pattern/flags` into a RegExp; returns null for anything else. */
export function parseRegexFromString(input: string): RegExp | null {
  if (regexCache.has(input)) return regexCache.get(input) ?? null;
  let result: RegExp | null = null;
  const m = input.match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
  if (m) {
    let [, pattern, flags] = m;
    // a lone unescaped slash inside the pattern means it was not meant as a regex literal
    if (!pattern.match(/(^|[^\\])\//)) {
      try {
        pattern = pattern.replace('\\/', '/');
        result = new RegExp(pattern, flags);
      } catch {
        result = null;
      }
    }
  }
  if (regexCache.size > 2000) regexCache.clear();
  regexCache.set(input, result);
  return result;
}

const scriptRegexCache = new Map<string, RegExp | null>();

/** ST `regexFromString`: lenient parser used for regex *scripts* (unescaped slashes allowed). */
export function regexFromString(input: string): RegExp | null {
  if (scriptRegexCache.has(input)) return scriptRegexCache.get(input) ?? null;
  let result: RegExp | null = null;
  try {
    const m = input.match(/(\/?)(.+)\1([a-z]*)/i);
    if (m) {
      if (m[3] && !/^(?!.*?(.).*?\1)[gmixXsuUAJ]+$/.test(m[3])) result = new RegExp(input);
      else result = new RegExp(m[2], m[3]);
    }
  } catch {
    result = null;
  }
  if (scriptRegexCache.size > 2000) scriptRegexCache.clear();
  scriptRegexCache.set(input, result);
  return result;
}

export interface RegexRunOptions {
  isMarkdown?: boolean;
  isPrompt?: boolean;
  isEdit?: boolean;
  depth?: number;
}

export interface RegexMacroHooks {
  /** substitute macros (used for replaceString and trimStrings) */
  substitute: (text: string) => string;
  /** substitute macros with regex-escaping of macro values (for substituteRegex = 2) */
  substituteEscaped: (text: string) => string;
}

const identity: RegexMacroHooks = { substitute: s => s, substituteEscaped: s => s };

export function findRegexFor(script: RegexScript, hooks: RegexMacroHooks = identity): RegExp | null {
  switch (Number(script.substituteRegex)) {
    case 1:
      return regexFromString(hooks.substitute(script.findRegex));
    case 2:
      return regexFromString(hooks.substituteEscaped(script.findRegex));
    default:
      return regexFromString(script.findRegex);
  }
}

export function runRegexScript(script: RegexScript, raw: string, hooks: RegexMacroHooks = identity, compiled?: RegExp | null): string {
  if (!script || script.disabled || !script.findRegex || !raw) return raw;
  const regex = compiled === undefined ? findRegexFor(script, hooks) : compiled;
  if (!regex) return raw;
  regex.lastIndex = 0;
  const trimStrings = Array.isArray(script.trimStrings) ? script.trimStrings : [];
  return raw.replace(regex, (...args: any[]) => {
    const replaceString = String(script.replaceString ?? '').replace(/{{match}}/gi, '$0');
    const withGroups = replaceString.replaceAll(/\$(\d+)|\$<([^>]+)>/g, (_m, num, groupName) => {
      let match: unknown;
      // The callback also contains the offset, input and (optionally) named groups.
      // Those trailing arguments must never be treated as capture groups.
      const captureEnd = args.length - (typeof args[args.length - 1] === 'object' ? 3 : 2);
      if (num) match = Number(num) < captureEnd ? args[Number(num)] : undefined;
      else if (groupName) {
        const groups = args[args.length - 1];
        match = groups && typeof groups === 'object' ? groups[groupName] : undefined;
      }
      if (!match) return '';
      let filtered = String(match);
      for (const t of trimStrings) filtered = filtered.replaceAll(hooks.substitute(t), '');
      return filtered;
    });
    return hooks.substitute(withGroups);
  });
}

/**
 * Apply every eligible script in order. `scripts` should already be ordered
 * global → preset → scoped (character), which is ST's priority order.
 */
export function applyRegexScripts(
  raw: string,
  scripts: RegexScript[],
  placement: number,
  opts: RegexRunOptions = {},
  hooks: RegexMacroHooks = identity,
): string {
  if (typeof raw !== 'string' || !raw) return raw ?? '';
  let out = raw;
  for (const script of scripts) {
    if (regexSkipReason(script, placement, opts)) continue;
    out = runRegexScript(script, out, hooks);
  }
  return out;
}

/** Shared by the execution pipeline and debugger so filtering stays identical. */
export function regexSkipReason(script: RegexScript, placement: number, opts: RegexRunOptions = {}): string | null {
  if (!script || script.disabled) return 'Script is disabled';
  const { isMarkdown, isPrompt, isEdit, depth } = opts;
  if (!((script.markdownOnly && isMarkdown) || (script.promptOnly && isPrompt)
    || (!script.markdownOnly && !script.promptOnly && !isMarkdown && !isPrompt))) return 'Doesn\'t apply to this stage';
  if (isEdit && !script.runOnEdit) return 'Run On Edit is off';
  if (typeof depth === 'number') {
    if (typeof script.minDepth === 'number' && script.minDepth >= -1 && depth < script.minDepth) return 'Below the min depth';
    if (typeof script.maxDepth === 'number' && script.maxDepth >= 0 && depth > script.maxDepth) return 'Above the max depth';
  }
  if (!Array.isArray(script.placement) || !script.placement.includes(placement)) return 'Doesn\'t apply to this placement';
  return null;
}

/** Fill defaults for scripts imported from cards/presets that may omit fields. */
export function normalizeRegexScript(s: Partial<RegexScript>): RegexScript {
  return {
    ...s,
    id: String(s.id ?? crypto.randomUUID()),
    scriptName: String(s.scriptName ?? ''),
    findRegex: String(s.findRegex ?? ''),
    replaceString: String(s.replaceString ?? ''),
    trimStrings: Array.isArray(s.trimStrings) ? s.trimStrings.map(String) : [],
    placement: Array.isArray(s.placement) ? s.placement.map(Number) : [],
    disabled: !!s.disabled,
    markdownOnly: !!s.markdownOnly,
    promptOnly: !!s.promptOnly,
    runOnEdit: !!s.runOnEdit,
    substituteRegex: typeof s.substituteRegex === 'boolean' ? Number(s.substituteRegex) : Number(s.substituteRegex ?? 0),
    minDepth: s.minDepth === undefined || s.minDepth === null || (s.minDepth as unknown) === '' ? null : Number(s.minDepth),
    maxDepth: s.maxDepth === undefined || s.maxDepth === null || (s.maxDepth as unknown) === '' ? null : Number(s.maxDepth),
  };
}
