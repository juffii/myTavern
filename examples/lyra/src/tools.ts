/** Lyra's tools: file operations on the store, check / try_run, and the task list. */
import { ctx, g } from './env';
import * as F from './format';
import type { WorldEntry } from '@core/st/types';
import { entryImage } from '@core/worldinfo/file-types';
import { checkFile, checkMvu, syntaxError, tryRun, type Issue, type Target } from './checks';
import { baseOf, collectionListing, containersOf, current, createCard, isContainerBase, openAvatar, resolve, rootListing, ROOTS, ToolError, WORKSPACE, type Container, type FileRec } from './store';
import { PLAY_TOOLS } from './play';
import { SHELL_TOOLS } from './shell';

/** Text of each file as the model last read or wrote it; editing a file it has not seen is refused. */
const seen = new Map<string, string>();
/** A script of the open card changed: restart the scripts after this reply, not while a tool runs. */
let reloadPending = false;

const keyOf = (base: string, rel: string) => `${base}/${rel}`;
const READ_LIMIT = 30000;

const missing = (base: string) => `${base} does not exist${base.startsWith('characters/') ? ` (to create a card, write ${base}/character.yaml)` : ''}`;

function requireFile(r: ReturnType<typeof resolve>, path: string): void {
  if (!r.base || !isContainerBase(r.base)) throw new ToolError('the path must name a file, such as characters/<card>/description.txt');
  if (!r.container) throw new ToolError(missing(r.base));
  if (!r.rel) throw new ToolError(`${path} is a directory: list it with list_files`);
}

const isOpenCardScript = (base: string, rel: string) => {
  const open = openAvatar();
  return !!open && base === `characters/${open.replace(/\.png$/i, '')}` && rel.startsWith('scripts/');
};

function matcher(match?: string): (name: string) => boolean {
  if (!match) return () => true;
  const re = match.match(/^\/(.+)\/([a-z]*)$/i);
  if (re) {
    const regex = new RegExp(re[1], re[2]);
    return name => regex.test(name);
  }
  // a|b without slashes means either name: models write it that way
  const parts = match.toLowerCase().split('|').map(s => s.trim()).filter(Boolean);
  return name => parts.some(p => name.toLowerCase().includes(p));
}

function tree(files: FileRec[], prefix: string): string[] {
  const lines: string[] = [];
  let dirs: string[] = [];
  for (const f of files) {
    const parts = f.rel.slice(prefix.length).split('/');
    const name = parts.pop()!;
    let depth = 0;
    while (depth < parts.length && dirs[depth] === parts[depth]) depth++;
    for (let i = depth; i < parts.length; i++) {
      const dir = `${prefix}${parts.slice(0, i + 1).join('/')}/`;
      const count = files.filter(x => x.rel.startsWith(dir)).length;
      lines.push(`${'  '.repeat(i)}${parts[i]}/ ${count}`);
    }
    dirs = parts;
    const size = f.kind === 'info' ? '' : ` ${f.size} chars`;
    lines.push(`${'  '.repeat(parts.length)}${name}${f.flags.length ? ` ${f.flags.join(' ')}` : ''}${size}`);
  }
  return lines;
}

async function listFiles({ path = '', match }: { path?: string; match?: string }): Promise<string> {
  const r = resolve(path);
  const test = matcher(match);
  if (!r.base) return rootListing();
  if (!isContainerBase(r.base)) {
    const lines = (await collectionListing(r.base)).filter(l => test(l));
    return lines.length ? `${r.base}/\n${lines.join('\n')}` : `${r.base}/ has nothing${match ? ' that matches' : ''}`;
  }
  if (!r.container) throw new ToolError(missing(r.base));
  const all = await r.container.files();
  if (!all.length && r.container.scope !== 'characters' && r.container.scope !== WORKSPACE) {
    const exists = r.container.scope === 'worldbooks' ? ctx().worldNames.includes(r.container.name) : ctx().getPresetManager('openai').getAllPresets().includes(r.container.name);
    if (!exists) throw new ToolError(`${r.base} does not exist`);
  }
  const prefix = r.rel ? `${r.rel}/` : '';
  if (r.rel && !all.some(f => f.rel.startsWith(prefix))) {
    throw new ToolError(all.some(f => f.rel === r.rel) ? `${path} is a file: read it with read_file` : `no such directory: ${path}`);
  }
  const inDir = all.filter(f => f.rel.startsWith(prefix));
  const shown = inDir.filter(f => test(f.rel.slice(prefix.length)));
  const unit = r.container.scope === 'worldbooks' ? 'entries' : 'files';
  const head = `${r.base}/${prefix} ${inDir.length} ${unit}${match ? `, ${shown.length} match` : ''}`;
  const lines = [head, ...tree(shown, prefix)];
  if (!r.rel && !match && r.container.footer) lines.push(...(await r.container.footer()));
  return lines.join('\n');
}

const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

/** A picture of the workspace as content parts: the model sees the picture itself (web/st/tool-pictures.ts). */
async function readPicture(rel: string, path: string): Promise<Array<Record<string, unknown>>> {
  const read = ctx().workspace?.dataUrl;
  if (!read) throw new ToolError('this version of myTavern cannot show pictures to you');
  const url = await read(rel);
  if (!url) throw new ToolError(`no such file: ${path}`);
  const kb = Math.round((url.length - url.indexOf(',') - 1) * 0.75 / 1024);
  return [{ type: 'text', text: `The picture ${path} (${kb} KB) is attached below.` }, { type: 'image_url', image_url: { url } }];
}

async function readFile({ path, offset, limit }: { path: string; offset?: number; limit?: number }): Promise<string | Array<Record<string, unknown>>> {
  const r = resolve(path);
  requireFile(r, path);
  if (r.container?.scope === WORKSPACE && PICTURE.test(r.rel)) return readPicture(r.rel, path);
  const cur = await current(path);
  if (!cur) throw new ToolError(`no such file: ${path}`);
  seen.set(keyOf(r.base, r.rel), cur.text);
  // an image entry: its settings and caption, and the picture itself
  const picture = cur.file.kind === 'entry' ? entryImage(cur.file.raw as WorldEntry) : null;
  if (picture) return [{ type: 'text', text: `${cur.text || '(no caption)'}\n\nThe picture of ${path} is attached below.` }, { type: 'image_url', image_url: { url: picture } }];
  if (!cur.text) return '(empty file)';
  const lines = cur.text.split('\n');
  if (offset !== undefined || limit !== undefined) {
    const start = Math.max(1, Math.floor(offset ?? 1));
    const end = Math.min(lines.length, start - 1 + Math.max(1, Math.floor(limit ?? lines.length)));
    if (start > lines.length) throw new ToolError(`the file has only ${lines.length} lines`);
    const rest = end < lines.length ? `\n… (lines ${end + 1}-${lines.length} not read: continue with offset: ${end + 1})` : '';
    return `(lines ${start}-${end} of ${lines.length})\n${lines.slice(start - 1, end).join('\n')}${rest}`;
  }
  if (cur.text.length <= READ_LIMIT) return cur.text;
  let used = 0, n = 0;
  while (n < lines.length && used + lines[n].length + 1 <= READ_LIMIT) used += lines[n++].length + 1;
  n = Math.max(n, 1);
  return `${lines.slice(0, n).join('\n')}\n… (${lines.length} lines, ${cur.text.length} characters; lines 1-${n} shown: read the rest with offset/limit)`;
}

/** Write `text` to an existing or new file; shared by write_file and edit_file. */
async function save(path: string, text: string, done: string): Promise<string> {
  const r = resolve(path);
  if (r.base.startsWith('characters/') && !r.container && r.rel === 'character.yaml') {
    const base = await createCard(r.base.slice('characters/'.length), text);
    const created = await current(`${base}/character.yaml`);
    if (created) seen.set(keyOf(base, 'character.yaml'), created.text);
    return `Created the character card ${base}/`;
  }
  requireFile(r, path);
  const before = await current(path);
  if (before?.file.readonly) throw new ToolError(`${path} is read-only`);
  // an empty file (a new card's description or greeting) has nothing to lose
  if (before?.text) {
    const known = seen.get(keyOf(r.base, r.rel));
    if (known === undefined) throw new ToolError(`read ${path} with read_file before changing it (after the page reloads, the chat changes or older context is summarized, files read before must be read again)`);
    if (known !== before.text) throw new ToolError(`${path} changed since you last read it: read it again before changing it`);
  }
  const ownScript = isOpenCardScript(r.base, r.rel);
  if (ownScript) {
    const err = await syntaxError(F.splitFile(text).body, true, F.bodyLine(text) + 1);
    if (err) throw new ToolError(`this script is running in this chat; with a syntax error it is not saved: ${err}`);
  }
  const res = await r.container!.write(r.rel, text);
  const after = await current(`${r.base}/${res.rel}`);
  const notes: string[] = [];
  if (res.note) notes.push(res.note);
  if (after) {
    seen.set(keyOf(r.base, res.rel), after.text);
    if (after.text !== text && after.file.kind !== 'params') {
      const body = F.splitFile(after.text);
      notes.push(body.hasMeta && body.body === F.splitFile(text).body
        ? `Settings normalized (defaults left out and the like); the settings block now:\n${after.text.slice(0, after.text.length - body.body.length).trimEnd()}`
        : 'The saved text is not exactly what was written: read it again before changing it');
    }
    const issues = await checkFile({ path: `${r.base}/${res.rel}`, file: after.file });
    for (const i of issues) notes.push(`${i.level}: ${i.message}`);
  }
  if (ownScript) {
    reloadPending = true;
    notes.push('This script is running in this chat: the change takes effect after this reply');
  }
  return [`${done} ${r.base}/${res.rel}`, ...notes].join('\n');
}

async function writeFile({ path, content, append }: { path: string; content: string; append?: boolean }): Promise<string> {
  if (typeof content !== 'string') throw new ToolError('content is missing');
  const exists = await current(path).catch(() => null);
  if (append && exists) return save(path, exists.text + content, `Appended ${content.length} characters to`);
  return save(path, content, exists ? 'Replaced' : 'Created');
}

async function editFile({ path, old, new: next, all }: { path: string; old: string; new: string; all?: boolean }): Promise<string> {
  const r = resolve(path);
  requireFile(r, path);
  const cur = await current(path);
  if (!cur) throw new ToolError(`no such file: ${path}`);
  if (!old) throw new ToolError('old must not be empty');
  if (typeof next !== 'string') throw new ToolError('new is missing');
  const count = cur.text.split(old).length - 1;
  if (!count) throw new ToolError('old was not found: it must match the file exactly, spaces and line breaks included');
  if (count > 1 && !all) throw new ToolError(`old occurs ${count} times: include more surrounding text to make it unique, or set all: true to replace every one`);
  const text = all ? cur.text.split(old).join(next) : cur.text.replace(old, () => next);
  return save(path, text, all && count > 1 ? `Replaced ${count} occurrences in` : 'Edited');
}

async function deleteFile({ path }: { path: string }): Promise<string> {
  const r = resolve(path);
  requireFile(r, path);
  if (!(await current(path))) throw new ToolError(`no such file: ${path}`);
  const note = await r.container!.remove(r.rel);
  seen.delete(keyOf(r.base, r.rel));
  if (isOpenCardScript(r.base, r.rel)) reloadPending = true;
  return [`Deleted ${path}`, note].filter(Boolean).join('\n');
}

async function moveFile({ from, to, before }: { from: string; to?: string; before?: string }): Promise<string> {
  const r = resolve(from);
  requireFile(r, from);
  const rel = (p: string | undefined, label: string) => {
    if (!p) return undefined;
    const x = resolve(p);
    if (x.base !== r.base) throw new ToolError(`${label} must be in the same ${r.container!.scope === WORKSPACE ? 'workspace' : 'card, worldbook or preset'} as from (${r.base})`);
    return x.rel;
  };
  // a picture of the workspace moves into a worldbook as an image entry
  if (r.container!.scope === WORKSPACE && PICTURE.test(r.rel) && to && resolve(to).container?.scope === 'worldbooks') {
    const target = resolve(to);
    const url = await ctx().workspace?.dataUrl?.(r.rel);
    if (!url) throw new ToolError(`no such picture: ${from}`);
    const placed = await target.container!.addImage!(target.rel, url);
    await ctx().workspace!.remove(r.rel);
    return `Moved ${from} into ${target.base}/${placed}, an image entry (its content is the caption: write one with edit_file after reading it)`;
  }
  const toRel = rel(to, 'to'), beforeRel = rel(before, 'before');
  // a worldbook folder moves with the entries in it
  let moving = [r.rel];
  if (r.container!.scope === 'worldbooks') {
    const files = await r.container!.files();
    if (!files.some(f => f.rel === r.rel)) moving = files.filter(f => f.rel.startsWith(`${r.rel}/`)).map(f => f.rel);
    if (!moving.length) throw new ToolError(`no such file or folder: ${from}`);
  } else if (!(await current(from))) throw new ToolError(`no such file: ${from}`);
  const message = await r.container!.move(r.rel, toRel, beforeRel);
  for (const old of toRel ? moving : []) {
    if (!seen.has(keyOf(r.base, old))) continue;
    seen.delete(keyOf(r.base, old));
    const next = `${toRel}${old.slice(r.rel.length)}`;
    const moved = await current(`${r.base}/${next}`);
    if (moved) seen.set(keyOf(r.base, next), moved.text);
  }
  if (isOpenCardScript(r.base, r.rel)) reloadPending = true;
  return message;
}

// ---- search ------------------------------------------------------------------------------------

const SEARCH_MAX = 80;

function searcher(pattern: string): (line: string) => boolean {
  const re = pattern.match(/^\/(.+)\/([a-z]*)$/i);
  if (re) {
    let regex: RegExp;
    try {
      regex = new RegExp(re[1], re[2].replace('g', ''));
    } catch (err) {
      throw new ToolError(`the regular expression is invalid: ${(err as Error).message}`);
    }
    return line => regex.test(line);
  }
  const needle = pattern.toLowerCase();
  return line => line.toLowerCase().includes(needle);
}

/** The containers a search path covers; a whole card brings its bound worldbook along. */
async function searchScope(path: string): Promise<Array<{ container: Container; base: string; prefix: string }>> {
  const r = resolve(path);
  if (!r.base) return ROOTS.flatMap(root => containersOf(root).map(c => ({ container: c, base: baseOf(c), prefix: '' })));
  if (!isContainerBase(r.base)) return containersOf(r.base).map(c => ({ container: c, base: baseOf(c), prefix: '' }));
  if (!r.container) throw new ToolError(`${r.base} does not exist`);
  const out = [{ container: r.container, base: r.base, prefix: r.rel }];
  if (r.container.scope === 'characters' && !r.rel) {
    const info = (await r.container.files()).find(f => f.kind === 'info');
    const world = info ? F.cardInfoFromText(info.text).worldbook : '';
    if (world && ctx().worldNames.includes(world)) {
      const book = resolve(`worldbooks/${world}`);
      out.push({ container: book.container!, base: book.base, prefix: '' });
    }
  }
  return out;
}

async function search({ pattern, path = '' }: { pattern: string; path?: string }): Promise<string> {
  if (!pattern) throw new ToolError('pattern must not be empty');
  const test = searcher(String(pattern));
  const hits: string[] = [];
  let total = 0, files = 0;
  for (const { container, base, prefix } of await searchScope(path)) {
    for (const f of await container.files()) {
      if (prefix && f.rel !== prefix && !f.rel.startsWith(`${prefix}/`)) continue;
      const lines = f.text.split('\n');
      const found: string[] = [];
      if (test(f.rel)) found.push('  (the file name matches)');
      lines.forEach((line, i) => {
        if (!test(line)) return;
        const text = line.length > 240 ? `${line.slice(0, 240)}…` : line;
        found.push(`  ${i + 1}: ${text}`);
      });
      if (!found.length) continue;
      files++;
      total += found.length;
      if (hits.length < SEARCH_MAX) hits.push(`${base}/${f.rel}`, ...found.slice(0, Math.max(1, SEARCH_MAX - hits.length)));
    }
  }
  if (!total) return `"${pattern}" was not found`;
  const more = total + files > hits.length ? `\n… (${total} matches in ${files} files; only some are shown: narrow path or use a more specific pattern)` : '';
  return `${total} matches in ${files} files:\n${hits.join('\n')}${more}`;
}

async function check({ paths }: { paths: string[] }): Promise<string> {
  const list = Array.isArray(paths) ? paths : [paths];
  if (!list.length) throw new ToolError('paths needs at least one path');
  const targets = new Map<string, Target>();
  const mvu: Array<{ scripts: Target[]; entries: Target[]; greetings: Target[] }> = [];
  const issues: Issue[] = [];
  for (const path of list) {
    const r = resolve(path);
    if (!r.base.includes('/')) throw new ToolError(`${path} is not one card, worldbook or preset`);
    if (!r.container) throw new ToolError(`${r.base} does not exist`);
    const files = await r.container.files();
    const picked = r.rel ? files.filter(f => f.rel === r.rel || f.rel.startsWith(`${r.rel}/`)) : files;
    if (!picked.length) throw new ToolError(`${path} was not found`);
    for (const f of picked) targets.set(keyOf(r.base, f.rel), { path: keyOf(r.base, f.rel), file: f });
    if (r.container.scope === 'characters' && !r.rel) {
      const targetsOf = (kind: string) => picked.filter(f => f.kind === kind).map(f => ({ path: keyOf(r.base, f.rel), file: f }));
      const scripts = targetsOf('script');
      const info = F.cardInfoFromText(picked.find(f => f.kind === 'info')!.text);
      let entries: Target[] = [];
      if (info.worldbook) {
        const book = resolve(`worldbooks/${info.worldbook}`);
        if (!ctx().worldNames.includes(info.worldbook)) {
          issues.push({ level: 'error', path: `${r.base}/character.yaml`, message: `the bound worldbook ${info.worldbook} does not exist` });
        } else {
          entries = (await book.container!.files()).map(f => ({ path: keyOf(book.base, f.rel), file: f }));
          for (const t of entries) targets.set(t.path, t);
        }
      }
      mvu.push({ scripts, entries, greetings: targetsOf('greeting') });
    }
  }
  for (const t of targets.values()) issues.push(...(await checkFile(t)));
  for (const m of mvu) issues.push(...(await checkMvu(m.scripts, m.entries, m.greetings)));
  issues.sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  const errors = issues.filter(i => i.level === 'error').length;
  const summary = issues.length
    ? `Checked ${targets.size} files: ${errors} errors, ${issues.length - errors} warnings`
    : `Checked ${targets.size} files: these checks found nothing (they do not cover what the AI does, how UIs look or runtime errors)`;
  return [...issues.map(i => `${i.level} ${i.path}: ${i.message}`), summary].join('\n');
}

async function tryRunFile({ path, input }: { path: string; input: string }): Promise<string> {
  const r = resolve(path);
  requireFile(r, path);
  const cur = await current(path);
  if (!cur) throw new ToolError(`no such file: ${path}`);
  return tryRun(cur.file, String(input ?? ''));
}

// ---- task list ---------------------------------------------------------------------------------

type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed' };
const TODO_PROMPT = 'lyra-todo';
const MARK = { completed: '[x]', in_progress: '[>]', pending: '[ ]' } as const;
const renderTodos = (todos: Todo[]) => todos.map(t => `${MARK[t.status]} ${t.content}`).join('\n');

function showTodos(todos: Todo[]): void {
  if (todos.some(t => t.status !== 'completed')) {
    g.injectPrompts([{ id: TODO_PROMPT, position: 'in_chat', depth: 0, role: 'system', should_scan: false,
      content: `Your task list ([x] done, [>] in progress, [ ] to do; update it with the todo tool):\n${renderTodos(todos)}` }]);
  } else g.uninjectPrompts([TODO_PROMPT]);
}
let todosPending = false;
/** a reply is being generated (held-back changes wait for its end) */
let generating = false;
const storedTodos = (): Todo[] => {
  const list = g.getVariables({ type: 'chat' })?.Lyra?.todo;
  return Array.isArray(list) ? list : [];
};

async function todo({ todos }: { todos: Todo[] }): Promise<string> {
  if (!Array.isArray(todos)) throw new ToolError('todos must be a list');
  for (const t of todos) {
    if (!t || typeof t.content !== 'string' || !t.content.trim()) throw new ToolError('every item needs content');
    if (!(t.status in MARK)) throw new ToolError('status must be pending, in_progress or completed');
  }
  const list = todos.map(t => ({ content: t.content.trim(), status: t.status }));
  const before = storedTodos();
  const finished = list.filter(t => t.status === 'completed' && !before.some(b => b.content === t.content && b.status === 'completed'));
  await g.updateVariablesWith(vars => ({ ...vars, Lyra: { ...vars.Lyra, todo: list } }), { type: 'chat' });
  // The injection sits before the reply in progress, so changing it now would break the prompt cache
  // of every step already sent; the reply ends with the list in this result, the next one gets the injection.
  if (generating) todosPending = true;
  else showTodos(list);
  const doing = list.filter(t => t.status === 'in_progress').length;
  const open = list.some(t => t.status !== 'completed');
  return [
    list.length ? renderTodos(list) : '(the list is empty)',
    ...(doing > 1 ? ['Note: keep one item in progress at a time'] : []),
    ...(finished.length ? [`Just marked done: ${finished.map(t => `"${t.content}"`).join(', ')}. Compare what each item says (contents, counts) with what exists — list_files shows files and sizes. Set anything not done back to in_progress, or report the gap.`] : []),
    ...(open ? ['The list is updated; this is not the end of the reply: go on with the item in progress (or start the next one), and stop only when the author has to decide something.'] : []),
  ].join('\n');
}

// ---- registration ------------------------------------------------------------------------------

const path = (description: string) => ({ type: 'string', description });
const lines = (...parts: string[]) => parts.join('\n');

export const TOOLS = [
  {
    name: 'list_files', run: listFiles,
    format: (a: any) => `list_files ${a.path || '/'}${a.match ? ` match=${a.match}` : ''}`,
    description: lines(
      'Lists a directory of the file tree, with each file\'s state and size. myTavern\'s character cards, worldbooks and presets are read and written as files:',
      '- characters/<card>/: character.yaml (name (read-only), creator, version, worldbook = the bound book), description.txt, creator_notes.txt (shown to players, not sent to the AI), greetings/0.txt… (0 is the first message, 1 on are alternate greetings), regex/<name>.txt, scripts/[<folder>/]<name>.js (Tavern Helper scripts), variables.yaml (card variables), legacy/ (personality, scenario and other old fields; read-only)',
      '- worldbooks/<book>/[<folder>/…/]<entry>.<type>: folders nest and only organize the book (they change nothing about activation or order of insertion). The extension is the entry\'s type, part of its name as in a file manager: .txt (plain text; left out of the name), .md, .json, .yaml, .html, .xml tell what the content is (it is sent as text all the same). .png, .jpg, .webp, .gif are image entries: they activate like any entry and their picture goes with the user message where they are placed; their content is the caption, read_file shows the picture, and a picture the author put in workspace/ becomes one with move_file to worldbooks/<book>/<name>.png',
      '- presets/<preset>/parameters.yaml (request parameters) and <prompt>.txt (markers such as chatHistory can only be reordered and switched on or off)',
      '- workspace/: your own folder of plain text files (scripts, notes, plans). shell commands start there; playtest and preview_prompt save their full results under workspace/playtest/.',
      'Your knowledge base is worldbooks/Lyra/; its index is in your context.',
      '',
      'Usage:',
      '- No path lists the roots; a root such as characters lists its cards, books or presets.',
      '- match filters by name: a substring, several joined with |, or /regex/. Use it on large books instead of listing everything.',
      '- To find text inside files, use search; to read a file, read_file.',
    ),
    parameters: { type: 'object', properties: { path: path('Directory, such as characters/<card>, worldbooks/<book>, characters/<card>/regex; empty for the roots'), match: { type: 'string', description: 'Filter by name: substring, a|b, or /regex/' } } },
  },
  {
    name: 'read_file', run: readFile,
    format: (a: any) => `read_file ${a.path}`,
    description: lines(
      'Reads a file. Entries, regexes, scripts and preset prompts start with a settings block — YAML between two --- lines, in Tavern Helper\'s object shapes, listing only values that differ from the defaults — and the body follows. The shapes: knowledge base Tools/File format.md.',
      '',
      'Usage:',
      '- edit_file and write_file refuse to change an existing file you have not read. After the page reloads, the chat changes or older context is summarized, read it again.',
      '- Files over 30000 characters come back in part: continue with offset (the first line, from 1) and limit (lines). When you know which part you need, read only that part.',
      '- Knowledge base entries are files too: worldbooks/Lyra/<folder>/<entry>.md. Read the entries for a task before working on it.',
      '- A picture in workspace/ (png, jpg, webp, gif) comes back as the picture itself, for you to look at: a screenshot you took with mt-eval --shot, or a picture the author put there. Each picture costs about 1-1.6k tokens.',
    ),
    parameters: { type: 'object', properties: { path: path('The file'), offset: { type: 'integer', description: 'First line to read, from 1' }, limit: { type: 'integer', description: 'Number of lines' } }, required: ['path'] },
  },
  {
    name: 'write_file', run: writeFile,
    format: (a: any) => `write_file ${a.path}`,
    description: lines(
      'Creates a file, or replaces a whole file.',
      '',
      'When to use: a new file, or rewriting most of one. To change part of a file, use edit_file.',
      '',
      'Usage:',
      '- Replacing an existing file requires having read it, unchanged since; otherwise the write is refused.',
      '- The path decides what is created: characters/<card>/character.yaml creates a card; worldbooks/<book>/[<folder>/…]<entry>.<type> creates an entry of that type (and its folders, and the book when it does not exist); greetings/<n>.txt must follow the last number; workspace/<path> is a plain file with no settings block.',
      '- Entries, regexes, scripts and preset prompts must start with a settings block (two --- lines, even with nothing between them). Write only values that differ from the defaults; the result shows the settings as saved. Shapes: knowledge base Tools/File format.md.',
      '- One reply can only output so much: write a long file (a large UI, a long script) in parts with append: true, each part a complete unit (a function, a CSS block, a component). A file cut off mid-way is broken.',
      '- Quick checks run after saving and their errors and warnings come back with the result: fix errors before moving on.',
    ),
    parameters: { type: 'object', properties: { path: path('The file'), content: { type: 'string', description: 'The whole file; with append, the part to add to the end' }, append: { type: 'boolean', description: 'Add content to the end of the existing file' } }, required: ['path', 'content'] },
  },
  {
    name: 'edit_file', run: editFile,
    format: (a: any) => `edit_file ${a.path}`,
    description: lines(
      'Replaces old with new in a file.',
      '',
      'Usage:',
      '- old must match the file exactly, spaces and line breaks included, and occur once; otherwise the edit fails. Include more surrounding text to make it unique, or set all: true to replace every occurrence.',
      '- You must have read the file, unchanged since, or the edit is refused.',
      '- Settings blocks are edited the same way.',
      '- To rewrite most of a file, use write_file instead of copying the whole old text into old.',
    ),
    parameters: { type: 'object', properties: { path: path('The file'), old: { type: 'string', description: 'The exact text to replace' }, new: { type: 'string', description: 'The text to put in its place' }, all: { type: 'boolean', description: 'Replace every occurrence' } }, required: ['path', 'old', 'new'] },
  },
  {
    name: 'delete_file', run: deleteFile,
    format: (a: any) => `delete_file ${a.path}`,
    description: lines(
      'Deletes one file: an entry, regex, script, greeting, preset prompt, variables.yaml or a workspace file. Whole cards, worldbooks and presets cannot be deleted with tools.',
      '',
      '- Deleting what the author wrote needs their agreement first.',
      '- Deleting a greeting renumbers the ones after it.',
    ),
    parameters: { type: 'object', properties: { path: path('The file') }, required: ['path'] },
  },
  {
    name: 'move_file', run: moveFile,
    format: (a: any) => `move_file ${a.from}${a.to ? ` → ${a.to}` : ''}`,
    description: lines(
      'Renames or moves a file (to), or moves it in its list (before: in front of that file or folder; neither: to the end of its folder).',
      '',
      '- List order matters for regexes, scripts and preset prompts (they run or are sent in that order) and greetings (it is their numbering). A worldbook entry\'s insertion order is position.order in its settings, not its place in the list.',
      '- Moves stay within one card, worldbook or preset; scripts can move into and out of folders. Workspace files can be renamed to any path in workspace/.',
      '- A worldbook folder moves (or is renamed) with every entry in it: from is the folder, to its new path. An entry moves to another folder with a to in that folder; before must be in the folder it moves to.',
    ),
    parameters: { type: 'object', properties: { from: path('The file (or worldbook folder) to move'), to: path('Its new path'), before: path('Move it in front of this file or folder') }, required: ['from'] },
  },
  {
    name: 'search', run: search,
    format: (a: any) => `search ${a.pattern}${a.path ? ` in ${a.path}` : ''}`,
    description: lines(
      'Searches file contents and returns each file with its matching lines and line numbers.',
      '',
      'When to use: finding where a variable, tag, entry or phrase is used; looking something up in your knowledge base (path: worldbooks/Lyra). For counting, cross-checking or anything beyond finding lines, use shell.',
      '',
      'Usage:',
      '- pattern is text (case-insensitive) or /regex/.',
      '- path narrows it: worldbooks/<book>, characters/<card> (with its bound worldbook), characters/<card>/regex, a root such as worldbooks, or workspace. Without path everything is searched, which is slow.',
      '- At most 80 lines come back; when the result says there are more, narrow path or pattern.',
    ),
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'Text or /regex/' }, path: path('Where to search') }, required: ['pattern'] },
  },
  {
    name: 'check', run: check,
    format: (a: any) => `check ${(Array.isArray(a.paths) ? a.paths : [a.paths]).join(' ')}`,
    description: lines(
      'Static checks, free and fast: do regexes compile, will UI regexes render, the syntax of scripts and of <script> in HTML, do EJS templates compile, can entries be activated at all. A whole card is checked with its bound worldbook; an MVU card also gets its variable entries checked, its initial variables parsed with its schema, and the stat_data paths its EJS reads looked up in the schema.',
      '',
      'When to use: after a group of changes, and before saying a card works.',
      '',
      'Not covered: what the AI is sent or does, how a UI looks, errors at runtime. For those use try_run, preview_prompt, playtest, or shell with mt-eval. A clean check means these checks passed — not that the card works.',
    ),
    parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Files or directories, such as characters/<card> or worldbooks/<book>/<entry>.md' } }, required: ['paths'] },
  },
  {
    name: 'try_run', run: tryRunFile,
    format: (a: any) => `try_run ${a.path}`,
    description: lines(
      'Runs one file on an input you give and returns the result, free:',
      '- a regex: input is a sample message; returns the text after replacement and what the regex changes (display, prompt or the message text);',
      '- an entry or preset prompt with EJS or macros: input is YAML variables (such as stat_data: …); returns the rendered text;',
      '- an MVU schema script (registerMvuSchema or export const Schema): input is YAML data; returns the parsed data or the errors.',
      '',
      'When to use: each EJS branch with variables that take it; a regex on messages in their real format, including one cut off mid-stream with no closing tag; a schema with the initial variables and with values an AI may get wrong (numbers as strings, missing fields, out of range).',
      'To see a file in the whole prompt, use preview_prompt.',
    ),
    parameters: { type: 'object', properties: { path: path('The file'), input: { type: 'string', description: 'A sample message, or YAML data' } }, required: ['path', 'input'] },
  },
  {
    name: 'todo', run: todo,
    format: () => 'todo',
    description: lines(
      'Keeps a task list for work of several steps or turns; skip it for simple tasks.',
      '',
      '- Pass the whole list each time; it replaces the old one.',
      '- Write each item as a result you can check when it is done (which files, how many), not a direction.',
      '- One item in_progress at a time. Mark it completed as soon as it is done, and only then: an item marked completed tells the author it is done.',
      '- While items are open, the list is added to the end of your context in every request.',
    ),
    parameters: {
      type: 'object',
      properties: { todos: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, required: ['content', 'status'] } } },
      required: ['todos'],
    },
  },
] as const;

export function install(): void {
  const st = ctx();
  for (const t of [...TOOLS, ...PLAY_TOOLS, ...SHELL_TOOLS]) {
    st.registerFunctionTool({
      name: t.name,
      description: t.description,
      parameters: t.parameters as unknown as Record<string, unknown>,
      formatMessage: (args: any) => t.format(args ?? {}),
      action: async (args: any) => {
        try {
          return await (t.run as (a: any) => Promise<string>)(args ?? {});
        } catch (err) {
          return `Failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      },
    });
  }
  showTodos(storedTodos());
  g.eventOn(g.tavern_events.CHAT_CHANGED, () => {
    seen.clear();
    todosPending = false;
    showTodos(storedTodos());
  });
  // older messages were replaced by a summary: the file texts read there are no longer in the context
  g.eventOn('mytavern_context_compacted', () => seen.clear());
  // changes held back while a reply runs
  const afterReply = () => {
    generating = false;
    if (todosPending) {
      todosPending = false;
      showTodos(storedTodos());
    }
    if (!reloadPending) return;
    reloadPending = false;
    g.replaceScriptTrees(g.getScriptTrees({ type: 'character' }), { type: 'character' });
  };
  g.eventOn(g.tavern_events.GENERATION_STARTED, () => { generating = true; });
  g.eventOn(g.tavern_events.GENERATION_ENDED, afterReply);
  g.eventOn(g.tavern_events.GENERATION_STOPPED, afterReply);
}
