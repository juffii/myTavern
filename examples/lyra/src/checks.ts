/**
 * Checks run on every file the file tools save: whether it will work, without opening the character.
 * Syntax checks use acorn (loaded from the CDN on first use).
 */
import { regexFromString } from '@core/regex';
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

/**
 * Why `content`'s EJS does not compile, or null; undefined when Prompt Template is off, false when it did
 * not answer (versions whose compileTemplate waits on a worker file they do not ship).
 */
async function ejsError(content: string): Promise<string | null | undefined | false> {
  if (!content.includes('<%')) return null;
  const ejs = g.EjsTemplate;
  if (!ejs) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const noAnswer = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 10000); });
  try {
    return await Promise.race([ejs.compileTemplate(content).then(() => null), noAnswer]);
  } catch (err) {
    return String((err as Error).message ?? err);
  } finally {
    clearTimeout(timer);
  }
}

/** The issue an EJS check reports, if any. */
function ejsIssue(err: string | null | undefined | false): [Issue['level'], string] | null {
  if (err) return ['error', `EJS does not compile: ${err}`];
  if (err === undefined) return ['warning', 'the Prompt Template extension is off: the EJS check was skipped'];
  if (err === false) return ['warning', 'Prompt Template did not answer the EJS check (updating it may help): the check was skipped'];
  return null;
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
      break;
    case 'entry': {
      const e = file.raw as WorldEntry;
      const ejs = ejsIssue(await ejsError(e.content ?? ''));
      if (ejs) add(...ejs);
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
      // a preset prompt says nothing when Prompt Template is off
      const err = await ejsError((file.raw as PresetPrompt).content ?? '');
      const ejs = err === undefined ? null : ejsIssue(err);
      if (ejs) add(...ejs);
      break;
    }
  }
  return issues;
}
