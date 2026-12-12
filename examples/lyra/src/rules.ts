/**
 * Lyra's permission rules, kept across chats, as Claude Code's `permissions.allow` / `permissions.deny`:
 * the user's own (for every chat), and a folder's (for the chats whose working directory is in it). A rule is
 * a kind of access with what it covers in parentheses, or the kind alone for all of it:
 *
 * | Rule | Covers |
 * |---|---|
 * | Bash, Bash(npm run test:*), Bash(git status) | commands on this computer: a prefix (`:*`), an exact command, or with `*` anywhere |
 * | Read(src/**), Edit(src/**), Edit(D:/notes/*.md) | reading / changing files (Edit includes reading); relative to the rule's folder |
 * | WebFetch(domain:github.com), WebSearch | reading a site's pages (its subdomains too), searching the web |
 * | SlashCommand(/echo) | a slash command |
 * | Lorebook(name), Preset(name), Character(name) | changing (and reading) a worldbook, preset or character card |
 * | PlayTest(name), Plugin(id), Messages | playing a character card, a server plugin's routes, the chat's messages |
 *
 * Names may hold `*`. A deny rule wins over an allow rule. A command made of several (`a && b`, `a | b`,
 * `a; b`) is allowed only when every part is, and denied when any part is; a command that runs another
 * inside it (`$(…)`, backquotes) is never allowed by a rule.
 */
import type { PermissionAccess, PermissionTarget } from '@core/st/types';

export interface RuleSet { allow?: string[]; deny?: string[] }
/** rules and the folder their relative paths start from (null: none) */
export interface Rules { set: RuleSet; base: string | null }
export interface Access { target: PermissionTarget; access: PermissionAccess; /** a command, or a file's path */ detail?: string }

const KINDS = ['Bash', 'Read', 'Edit', 'WebFetch', 'WebSearch', 'SlashCommand', 'Lorebook', 'Preset', 'Character', 'PlayTest', 'Plugin', 'Messages'] as const;
type Kind = (typeof KINDS)[number];

/** `Bash(npm run test:*)` → { kind: 'Bash', spec: 'npm run test:*' }; null when it is not a rule. */
export function parseRule(text: string): { kind: Kind; spec?: string } | null {
  const m = String(text ?? '').trim().match(/^([A-Za-z]+)(?:\((.*)\))?$/s);
  if (!m || !(KINDS as readonly string[]).includes(m[1])) return null;
  const spec = m[2]?.trim();
  return { kind: m[1] as Kind, ...(spec ? { spec } : {}) };
}

const slash = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '');
const isAbsolute = (p: string) => /^([A-Za-z]:\/|\/)/.test(p);

/** A glob as a regular expression over a whole path: * within a segment, ** across them, ? one character. */
function globRegExp(glob: string, flags = ''): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, flags);
}

/** A name pattern with `*` anywhere. */
const nameMatches = (pattern: string, name: string) => new RegExp(`^${pattern.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(name);

/** Whether a path pattern (absolute, or relative to `base`) covers `path`, a file or a folder. */
function pathMatches(pattern: string, path: string, base: string | null): boolean {
  const p = slash(pattern);
  const full = isAbsolute(p) ? p : base ? `${slash(base)}/${p}` : null;
  if (!full) return false;
  const re = globRegExp(full, /^[A-Za-z]:/.test(full) ? 'i' : '');
  const target = slash(path);
  // a folder is covered when what is in it is: src/** covers src
  return re.test(target) || re.test(`${target}/_`);
}

/** The parts of a command: split at &&, ||, ;, | and line ends outside quotes. */
export function commandParts(command: string): string[] {
  const parts: string[] = [];
  let cur = '', quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i];
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '\\' && i + 1 < command.length) { cur += c + command[++i]; continue; }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') { parts.push(cur); cur = ''; i++; continue; }
    if (c === ';' || c === '|' || c === '\n') { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts.map(p => p.trim()).filter(Boolean);
}

function commandMatches(spec: string | undefined, part: string): boolean {
  if (!spec) return true;
  if (spec.endsWith(':*')) {
    const prefix = spec.slice(0, -2).trim();
    return part === prefix || part.startsWith(`${prefix} `);
  }
  return spec.includes('*') ? nameMatches(spec, part) : part === spec;
}

/** Whether one rule covers an access that is not a command. */
function covers(rule: { kind: Kind; spec?: string }, a: Access, base: string | null): boolean {
  const { target, access } = a;
  const spec = rule.spec;
  const named = (name: string) => !spec || nameMatches(spec, name);
  switch (rule.kind) {
    case 'Read':
    case 'Edit':
      if (target.kind !== 'files' || (rule.kind === 'Read' && access !== 'read')) return false;
      return !spec || pathMatches(spec, a.detail || target.name, base);
    case 'WebFetch':
      if (target.kind !== 'web' || !target.name) return false;
      if (!spec) return true;
      if (!spec.startsWith('domain:')) return false;
      return target.name === spec.slice(7) || target.name.endsWith(`.${spec.slice(7)}`);
    case 'WebSearch': return target.kind === 'web' && !target.name;
    case 'SlashCommand': return target.kind === 'command' && (!spec || nameMatches(spec.replace(/^\//, ''), target.name));
    case 'Lorebook': return target.kind === 'world' && access !== 'run' && named(target.name);
    case 'Preset': return target.kind === 'preset' && access !== 'run' && named(target.name);
    case 'Character': return target.kind === 'character' && access !== 'run' && !!target.name && named(target.name.replace(/\.png$/i, ''));
    case 'PlayTest': return target.kind === 'character' && access === 'run' && named(target.name.replace(/\.png$/i, ''));
    case 'Plugin': return target.kind === 'plugin' && named(target.name);
    case 'Messages': return target.kind === 'messages';
    default: return false;
  }
}

/** The rule of `which` in the sets that covers `a`, if any (a command: one rule per part). */
function find(all: Rules[], which: 'allow' | 'deny', a: Access, part?: string): string | undefined {
  for (const { set, base } of all) {
    for (const text of set[which] ?? []) {
      const rule = parseRule(text);
      if (!rule) continue;
      if (part !== undefined ? rule.kind === 'Bash' && commandMatches(rule.spec, part) : covers(rule, a, base)) return text;
    }
  }
  return undefined;
}

/** What the rules say of `a`: denied (by which rule), allowed, or nothing. */
export function verdict(all: Rules[], a: Access): { allow: boolean; rule: string } | undefined {
  if (a.target.kind === 'shell') {
    const parts = commandParts(a.detail ?? '');
    if (!parts.length) return undefined;
    for (const part of parts) {
      const denied = find(all, 'deny', a, part);
      if (denied) return { allow: false, rule: denied };
    }
    // a command run inside another is not what the rule names
    if (/[`]|\$\(/.test(a.detail ?? '')) return undefined;
    const allowed = parts.map(part => find(all, 'allow', a, part));
    return allowed.every(Boolean) ? { allow: true, rule: allowed.join(', ') } : undefined;
  }
  const denied = find(all, 'deny', a);
  if (denied) return { allow: false, rule: denied };
  const allowed = find(all, 'allow', a);
  return allowed ? { allow: true, rule: allowed } : undefined;
}

/** commands whose second (or third) word is what they do: `npm run test`, `git status`, `npx vite` */
const TWO_WORDS = new Set(['git', 'npx', 'node', 'python', 'python3', 'py', 'cargo', 'go', 'docker', 'yarn', 'pnpm', 'bun', 'deno', 'make', 'pip', 'uv', 'dotnet', 'mvn', 'gradle']);

/** The prefix rule offered for a command part: `npm run test:*`, `git status:*`, `ls:*`. */
function commandRule(part: string): string {
  const words = part.split(/\s+/);
  const n = (words[0] === 'npm' || words[0] === 'pnpm' || words[0] === 'yarn') && words[1] === 'run' ? 3 : TWO_WORDS.has(words[0]) || words[0] === 'npm' ? 2 : 1;
  return `Bash(${words.slice(0, Math.min(n, words.length)).join(' ')}:*)`;
}

/**
 * The rules offered when the user always allows `a` in the folder `base`: the parts of a command by
 * prefix, a file's folder (relative to `base` when it is inside), the resource by name. None for a
 * command that runs another inside it.
 */
export function suggestRules(a: Access, base: string | null, paths: string[] = []): string[] {
  const { target, access } = a;
  switch (target.kind) {
    case 'shell': {
      if (/[`]|\$\(/.test(a.detail ?? '')) return [];
      return [...new Set(commandParts(a.detail ?? '').map(commandRule))];
    }
    case 'files': {
      const where = (paths.length ? paths : [a.detail || target.name]).map(p => slash(p));
      const folders = [...new Set(where.map(p => (paths.length || a.detail ? p.replace(/\/[^/]*$/, '') : p)))];
      const rel = (dir: string) => {
        const b = base ? slash(base) : '';
        if (b && (dir.toLowerCase() === b.toLowerCase())) return '**';
        if (b && dir.toLowerCase().startsWith(`${b.toLowerCase()}/`)) return `${dir.slice(b.length + 1)}/**`;
        return `${dir}/**`;
      };
      return [...new Set(folders.map(d => `${access === 'read' ? 'Read' : 'Edit'}(${rel(d)})`))];
    }
    case 'web': return [target.name ? `WebFetch(domain:${target.name})` : 'WebSearch'];
    case 'command': return [`SlashCommand(/${target.name})`];
    case 'world': return [`Lorebook(${target.name})`];
    case 'preset': return [`Preset(${target.name})`];
    case 'character': return target.name ? [`${access === 'run' ? 'PlayTest' : 'Character'}(${target.name.replace(/\.png$/i, '')})`] : [];
    case 'plugin': return [`Plugin(${target.name})`];
    case 'messages': return ['Messages'];
    default: return [];
  }
}
