/**
 * check / try_run: whether files will work, without opening the card. Syntax checks use acorn
 * (loaded from the CDN on first use); MVU checks load the card's schema script in this iframe.
 */
import { regexFromString, runRegexScript } from '@core/regex';
import type { PresetPrompt, RegexScript, WorldEntry } from '@core/st/types';
import { entryImage, entryType, isImageType } from '@core/worldinfo/file-types';
import { g } from './env';
import * as F from './format';
import type { FileRec } from './store';

export interface Issue { level: 'error' | 'warning'; path: string; message: string }
export interface Target { path: string; file: FileRec }

const ACORN = 'https://testingcf.jsdelivr.net/npm/acorn@8.14.1/dist/acorn.mjs';
let acornLoad: Promise<any> | null = null;
const acorn = () => (acornLoad ??= import(/* @vite-ignore */ ACORN).catch(err => {
  acornLoad = null;
  throw err;
}));

type Parsed = { ast: any } | { error: any } | undefined;
/** undefined = could not parse (acorn unavailable). */
async function parseJs(code: string, module: boolean): Promise<Parsed> {
  let parser: any;
  try {
    parser = await acorn();
  } catch {
    return undefined;
  }
  try {
    return { ast: parser.parse(code, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script', allowAwaitOutsideFunction: true, allowHashBang: true, allowReturnOutsideFunction: !module, locations: true }) };
  } catch (error) {
    return { error };
  }
}

const parseError = (error: any, firstLine: number) =>
  `line ${(error.loc?.line ?? 1) + firstLine - 1}: ${String(error.message).replace(/\s*\(\d+:\d+\)$/, '')}`;

/** null = fine; undefined = could not check (acorn unavailable). Lines count from `firstLine`. */
export async function syntaxError(code: string, module: boolean, firstLine = 1): Promise<string | null | undefined> {
  const r = await parseJs(code, module);
  if (!r) return undefined;
  return 'error' in r ? parseError(r.error, firstLine) : null;
}

/** Lines of template literals that write \${…}: it prints as is instead of interpolating. */
function escapedInterpolations(ast: any, firstLine: number): number[] {
  const lines: number[] = [];
  const walk = (n: any): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    const raw: string | undefined = n.type === 'TemplateElement' ? n.value?.raw : undefined;
    const at = raw?.indexOf('\\${') ?? -1;
    if (at >= 0) lines.push(n.loc.start.line + raw!.slice(0, at).split('\n').length - 1 + firstLine - 1);
    for (const k in n) if (k !== 'loc') walk(n[k]);
  };
  walk(ast);
  return lines;
}

/** A script's syntax error, or what is likely wrong although it parses. */
async function scriptIssues(code: string, module: boolean, firstLine: number): Promise<Array<[Issue['level'], string]>> {
  const r = await parseJs(code, module);
  if (!r) return [['warning', 'acorn could not be loaded: the script syntax check was skipped']];
  if ('error' in r) return [['error', parseError(r.error, firstLine)]];
  const lines = escapedInterpolations(r.ast, firstLine);
  return lines.length ? [['warning', `line ${lines.join(', ')}: a template literal has \\\${…}, which shows as written instead of inserting the value; to insert it, write \${…}`]] : [];
}

const isFrontend = (text: string) => ['html>', '<head>', '<body'].some(tag => text.includes(tag));

/** `<script>` blocks of an HTML text: JavaScript ones only. */
async function htmlScriptIssues(html: string, firstLine: number): Promise<Array<[Issue['level'], string]>> {
  const out: Array<[Issue['level'], string]> = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    const type = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase();
    if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue;
    if (!m[2].trim()) continue;
    const start = firstLine + html.slice(0, m.index! + m[0].indexOf('>') + 1).split('\n').length - 1;
    const found = await scriptIssues(m[2], type === 'module', start);
    if (found.some(([, msg]) => msg.startsWith('acorn could not be loaded'))) return found;
    out.push(...found.map(([level, msg]): [Issue['level'], string] => [level, `<script> ${msg}`]));
  }
  return out;
}

/** `<initvar>` blocks outside `<UpdateVariable>`: the regexes that fold and hide update blocks miss them. */
const bareInitvar = (text: string) => /<initvar>/i.test(text.replace(/<update(?:variable)?>(?:[\s\S]*?<\/update(?:variable)?>|[\s\S]*$)/gi, ''));

/** ST regexFromString with the reason it fails. */
function regexError(find: string): string | null {
  if (regexFromString(find)) return null;
  try {
    const m = find.match(/(\/?)(.+)\1([a-z]*)/i);
    if (!m) return 'the expression is empty';
    new RegExp(m[2], m[3]);
  } catch (err) {
    return (err as Error).message;
  }
  return 'it cannot be parsed';
}

async function ejsError(content: string): Promise<string | null | undefined> {
  if (!content.includes('<%')) return null;
  const ejs = g.EjsTemplate;
  if (!ejs) return undefined;
  try {
    await ejs.compileTemplate(content);
    return null;
  } catch (err) {
    return String((err as Error).message ?? err);
  }
}

export async function checkFile({ path, file }: Target): Promise<Issue[]> {
  const issues: Issue[] = [];
  const add = (level: Issue['level'], message: string) => issues.push({ level, path, message });
  const firstBodyLine = F.bodyLine(file.text) + 1;
  switch (file.kind) {
    case 'regex': {
      const r = file.raw as RegexScript;
      if (!(Number(r.substituteRegex) && r.findRegex.includes('{{'))) {
        const err = regexError(r.findRegex);
        if (err) add('error', `find_regex does not compile: ${err}`);
      }
      if (!r.placement?.length) add('warning', 'source is empty: this regex applies to nothing');
      if (/<update\(\?:variable\)\?>/i.test(r.findRegex) && r.findRegex.includes('.*'))
        add('warning', 'the update-block regex uses .*: when a preset\'s chain of thought mentions <UpdateVariable>, it matches from there to the real update block, folding the story away or hiding it from the AI. Use the pattern in the knowledge base [MVU] Overview and setup');
      const replace = r.replaceString ?? '';
      if (isFrontend(replace)) {
        if (!replace.includes('```')) add('warning', 'the replacement is a web page but is not wrapped in a ``` code block: Tavern Helper will not render it as a UI');
        if (!r.markdownOnly || r.promptOnly) add('warning', `the replacement is a web page but the destination is ${F.regexScope(r)}: the whole HTML ${r.promptOnly ? 'is sent to the AI' : 'is written into the message text'}. A UI regex normally has destination: { display: true, prompt: false }`);
      }
      for (const [level, e] of await htmlScriptIssues(replace, firstBodyLine)) add(level, e);
      break;
    }
    case 'script':
      for (const [level, e] of await scriptIssues((file.raw as F.ScriptItem).content ?? '', true, firstBodyLine)) add(level, e);
      break;
    case 'greeting':
      for (const [level, e] of await htmlScriptIssues(file.text, 1)) add(level, e);
      if (bareInitvar(file.text)) add('error', '<initvar> is not inside <UpdateVariable>: the variable regexes miss it, so the whole YAML block is shown to the player and sent to the AI. Write <UpdateVariable><initvar>…</initvar></UpdateVariable>');
      break;
    case 'entry': {
      const e = file.raw as WorldEntry;
      const err = await ejsError(e.content ?? '');
      if (err) add('error', `EJS does not compile: ${err}`);
      else if (err === undefined) add('warning', 'the Prompt Template extension is off: the EJS check was skipped');
      if (!e.disable && !e.constant && !e.vectorized && !e.key?.length) add('warning', 'selective with no keys: only recursion, scripts or the like can activate it');
      if (!e.disable && !(e.content ?? '').trim()) add('warning', 'the content is empty');
      if (isImageType(entryType(e.comment ?? '')) && !entryImage(e)) add('warning', 'an image entry with no picture: only its caption is sent');
      // the title's extension says what the content is; with macros or EJS it only parses once rendered
      const type = entryType(e.comment ?? '');
      const body = e.content ?? '';
      if ((type === 'json' || type === 'yaml') && body.trim() && !/\{\{|<%/.test(body)) {
        try {
          if (type === 'json') JSON.parse(body);
          else g.YAML.parse(body);
        } catch (parseError) {
          add('warning', `the name ends in .${type} but the content is not valid ${type.toUpperCase()}: ${(parseError as Error).message.split('\n')[0]}`);
        }
      }
      break;
    }
    case 'prompt': {
      const err = await ejsError((file.raw as PresetPrompt).content ?? '');
      if (err) add('error', `EJS does not compile: ${err}`);
      break;
    }
  }
  return issues;
}

// ---- MVU ---------------------------------------------------------------------------------------

/**
 * Run a schema script here and take its Schema: either `export const Schema` or what it passes to
 * registerMvuSchema (imports of mvu_zod.js are replaced so nothing is registered).
 */
export async function loadSchema(code: string): Promise<any> {
  const holder = globalThis as any;
  let registered: unknown;
  holder.__cardWriterRegister = (schema: unknown) => void (registered = schema);
  const source = code.replace(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*mvu_zod[^'"]*['"]\s*;?/g, (_m, names: string) =>
    names.split(',').map(n => n.trim()).filter(Boolean).map(n => {
      const [orig, alias] = n.split(/\s+as\s+/).map(s => s.trim());
      return `const ${alias || orig} = globalThis.__cardWriterRegister;`;
    }).join('\n'));
  const url = URL.createObjectURL(new Blob([`${source}\n;export const __cardWriterSchema = typeof Schema === 'undefined' ? undefined : Schema;`], { type: 'text/javascript' }));
  try {
    const mod = await import(/* @vite-ignore */ url);
    // registerMvuSchema usually runs in $(() => …), which jQuery defers
    for (let i = 0; i < 3 && !registered && !mod.__cardWriterSchema; i++) await new Promise(r => setTimeout(r, 0));
    const schema = mod.__cardWriterSchema ?? registered;
    if (!schema || typeof schema.safeParse !== 'function') throw new Error('the script has no schema: it should export const Schema = z.object(...), or call registerMvuSchema(Schema)');
    return schema;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function firstDifference(a: unknown, b: unknown, path = ''): string | null {
  if (F.same(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a as object), ...Object.keys(b as object)])) {
      const d = firstDifference((a as any)[k], (b as any)[k], path ? `${path}.${k}` : k);
      if (d) return d;
    }
  }
  return path || '(root)';
}

const prettify = (error: any): string => (typeof g.z?.prettifyError === 'function' ? g.z.prettifyError(error) : String(error?.message ?? error));

/** Parse with the schema and check that parsing the result again changes nothing. */
export function parseWith(schema: any, data: unknown): { ok: true; data: unknown; note?: string } | { ok: false; error: string } {
  const first = schema.safeParse(data);
  if (!first.success) return { ok: false, error: prettify(first.error) };
  const second = schema.safeParse(first.data);
  if (!second.success) return { ok: false, error: `parsing the parsed data again fails (the schema is not idempotent):\n${prettify(second.error)}` };
  const diff = firstDifference(first.data, second.data);
  return diff ? { ok: true, data: first.data, note: `parsing the parsed data again changes ${diff}: the schema is not idempotent, which breaks incremental updates` } : { ok: true, data: first.data };
}

/**
 * Where a variable path leaves the schema (zod 4), or null when it stays inside. Record keys and
 * array indexes are free; past a primitive, union or the like there is nothing more to tell.
 */
export function schemaPathError(schema: any, parts: string[]): string | null {
  let cur = schema;
  for (let i = 0; i < parts.length; i++) {
    for (let unwrap = 0; cur?._zod && unwrap < 20; unwrap++) {
      const def = cur._zod.def;
      if (def.type === 'pipe') cur = def.in.type === 'transform' ? def.out : def.in;
      else if (def.innerType) cur = def.innerType;
      else if (def.type === 'lazy') cur = def.getter();
      else break;
    }
    const def = cur?._zod?.def;
    if (!def) return null;
    if (def.type === 'object') {
      if (!(parts[i] in def.shape)) return `${parts.slice(0, i).join('.') || '(root)'} has no ${parts[i]}; it has: ${Object.keys(def.shape).join(', ')}`;
      cur = def.shape[parts[i]];
    } else if (def.type === 'record') cur = def.valueType;
    else if (def.type === 'array') cur = def.element;
    else return null;
  }
  return null;
}

/** `stat_data.…` paths that EJS (getvar and friends) or variable macros read with a literal path. */
function statPaths(content: string): string[] {
  const found = [
    ...content.matchAll(/\b(?:getvar|getMessageVar|getLocalVar|getChatVar)\s*\(\s*(['"`])stat_data\.(?<path>[^'"`$]+)\1/g),
    ...content.matchAll(/\{\{(?:format_message_variable|get_message_variable|getvar)::stat_data\.(?<path>[^}]+)\}\}/g),
  ].map(m => m.groups!.path.trim());
  return [...new Set(found)];
}

export async function checkMvu(scripts: Target[], entries: Target[], greetings: Target[] = []): Promise<Issue[]> {
  const enabled = scripts.filter(s => (s.file.raw as F.ScriptItem).enabled !== false);
  const content = (t: Target) => (t.file.raw as F.ScriptItem).content ?? '';
  const schemaScript = enabled.find(s => content(s).includes('registerMvuSchema'));
  if (!schemaScript && !enabled.some(s => /MagVarUpdate/i.test(content(s)))) return [];
  const issues: Issue[] = [];
  const entry = (t: Target) => t.file.raw as WorldEntry;
  const where = scripts[0]?.path.replace(/\/scripts\/.*$/, '') ?? '';
  const init = entries.filter(t => /initvar/i.test(entry(t).comment));
  if (!init.length) issues.push({ level: 'warning', path: where, message: 'an MVU card needs a worldbook entry whose name contains [initvar], holding the initial variables' });
  for (const t of init) if (!entry(t).disable) issues.push({ level: 'warning', path: t.path, message: 'keep the [initvar] entry disabled: it only initializes variables and should not be sent to the AI' });
  if (!entries.some(t => /\[mvu_update\]/i.test(entry(t).comment))) issues.push({ level: 'warning', path: where, message: 'no entry starts with [mvu_update] (the update rules, the output format)' });
  if (!entries.some(t => !entry(t).disable && entry(t).content?.includes('stat_data'))) issues.push({ level: 'warning', path: where, message: 'no entry shows the AI the current variables (such as a variable list with {{format_message_variable::stat_data}})' });
  if (!schemaScript) {
    issues.push({ level: 'warning', path: where, message: 'no script registers a schema (registerMvuSchema): variable updates are not validated' });
    return issues;
  }
  let schema: any;
  try {
    schema = await loadSchema(content(schemaScript));
  } catch (err) {
    issues.push({ level: 'error', path: schemaScript.path, message: `the schema failed to load: ${(err as Error).message}` });
    return issues;
  }
  const blocks = [
    ...init.map(t => ({ path: t.path, yaml: entry(t).content ?? '' })),
    ...greetings.flatMap(t => [...t.file.text.matchAll(/<initvar>([\s\S]*?)<\/initvar>/gi)].map(m => ({ path: t.path, yaml: m[1] }))),
  ];
  for (const t of blocks) {
    let data: unknown;
    try {
      data = g.YAML.parse(t.yaml) ?? {};
    } catch (err) {
      issues.push({ level: 'error', path: t.path, message: `the initial variables are not valid YAML: ${(err as Error).message}` });
      continue;
    }
    const r = parseWith(schema, data);
    if (!r.ok) issues.push({ level: 'error', path: t.path, message: `the initial variables do not fit the schema:\n${r.error}` });
    else if (r.note) issues.push({ level: 'error', path: schemaScript.path, message: r.note });
  }
  for (const t of entries) {
    if (entry(t).disable) continue;
    for (const path of statPaths(entry(t).content ?? '')) {
      const err = schemaPathError(schema, path.split('.'));
      if (err) issues.push({ level: 'error', path: t.path, message: `it reads stat_data.${path}, which is not in the schema (${err}): it always gets the default` });
    }
  }
  return issues;
}

// ---- try_run -----------------------------------------------------------------------------------

const MAX_OUTPUT = 20000;
const clip = (text: string) => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (the result has ${text.length} characters; the first ${MAX_OUTPUT} are shown)` : text);

function getPath(data: unknown, path: string): unknown {
  let cur: any = data;
  for (const part of path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
}

function parseInput(input: string): unknown {
  try {
    return input.trim() ? g.YAML.parse(input) : {};
  } catch (err) {
    throw new Error(`input is not valid YAML: ${(err as Error).message}`);
  }
}

async function render(content: string, input: string): Promise<string> {
  if (!content.includes('<%') && !content.includes('{{')) return 'This text has no EJS or macros: it is sent as it is';
  const data = parseInput(input) ?? {};
  let out = content;
  if (content.includes('<%')) {
    const ejs = g.EjsTemplate;
    if (!ejs) throw new Error('the Prompt Template extension is off: EJS cannot run');
    const env = await ejs.prepareContext();
    const read = (key: string, opts: any = {}) => getPath(data, key) ?? opts?.defaults;
    Object.defineProperty(env, 'variables', { value: data, configurable: true });
    for (const name of ['getvar', 'getLocalVar', 'getGlobalVar', 'getMessageVar']) env[name] = read;
    out = await ejs.evalTemplate(content, env);
  }
  out = out.replace(/\{\{(format_message_variable|get_message_variable|getvar|get_chat_variable|format_chat_variable)::([^}]+)\}\}/g, (_m, _name: string, key: string) => {
    const v = getPath(data, key.trim());
    return v == null ? '' : typeof v === 'object' ? F.dumpYaml(v).trimEnd() : String(v);
  });
  return out;
}

export async function tryRun(file: FileRec, input: string): Promise<string> {
  switch (file.kind) {
    case 'regex': {
      const r = file.raw as RegexScript;
      if (!regexFromString(r.findRegex)) throw new Error(`find_regex does not compile: ${regexError(r.findRegex)}`);
      const substitute = (t: string) => (typeof g.substitudeMacros === 'function' ? g.substitudeMacros(t) : t);
      const out = runRegexScript({ ...r, disabled: false }, input, { substitute, substituteEscaped: substitute });
      const scope = F.regexScope(r);
      const where = scope === 'the message text' ? 'it rewrites the saved message itself' : scope === 'display' ? 'only what is shown changes' : scope === 'prompt' ? 'only what is sent to the AI changes' : 'what is shown and what is sent to the AI change';
      return out === input ? 'No match: the text is unchanged' : `Destination: ${scope} (${where}). The result:\n${clip(out)}`;
    }
    case 'entry':
    case 'prompt':
      return clip(await render((file.raw as WorldEntry | PresetPrompt).content ?? '', input));
    case 'script': {
      const code = (file.raw as F.ScriptItem).content ?? '';
      if (!code.includes('registerMvuSchema') && !/export\s+const\s+Schema\b/.test(code)) throw new Error('only MVU schema scripts can be run (with registerMvuSchema or export const Schema)');
      const schema = await loadSchema(code);
      const r = parseWith(schema, parseInput(input));
      if (!r.ok) return `Parsing failed:\n${r.error}`;
      return clip(`Parsed:\n${F.dumpYaml(r.data)}${r.note ? `\nNote: ${r.note}` : ''}`);
    }
  }
  throw new Error('this kind of file cannot be run. try_run takes regexes, entries and preset prompts with EJS or macros, and MVU schema scripts');
}
