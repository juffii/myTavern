/**
 * The file tree the tools work on: characters/<card>/…, worldbooks/<book>/<entry>.txt,
 * presets/<preset>/<prompt>.txt, workspace/….
 * Reads and writes go to the raw data (world books and presets through SillyTavern's own functions,
 * cards through Tavern Helper and writeExtensionField), so fields the files do not show are kept.
 */
import type { Character, PresetPrompt, RegexScript, WorldBook, WorldEntry } from '@core/st/types';
import { ctx, g } from './env';
import * as YAML from 'yaml';
import * as F from './format';

export class ToolError extends Error {}

export const ROOTS = ['characters', 'worldbooks', 'presets', 'workspace'] as const;
/** the tools' own folder on this computer (scripts, notes): plain files, also where shell commands start */
export const WORKSPACE = 'workspace';

export type Kind = 'info' | 'text' | 'greeting' | 'regex' | 'script' | 'vars' | 'legacy' | 'entry' | 'prompt' | 'params';
export interface FileRec {
  /** path inside its card / book / preset */
  rel: string;
  text: string;
  kind: Kind;
  flags: string[];
  /** characters of the body, for listings */
  size: number;
  raw?: unknown;
  readonly?: boolean;
}
export interface Container {
  scope: (typeof ROOTS)[number];
  name: string;
  files(): Promise<FileRec[]>;
  write(rel: string, text: string): Promise<{ rel: string; note?: string }>;
  remove(rel: string): Promise<string | void>;
  move(rel: string, to?: string, before?: string): Promise<string>;
  /** extra lines under a listing */
  footer?(): Promise<string[]>;
  /** one file, when files() leaves some texts out (large files) */
  read?(rel: string): Promise<FileRec | null>;
}

/** characters/<card>, worldbooks/<book>, presets/<preset>, or the workspace itself */
export const baseOf = (c: Container): string => (c.scope === WORKSPACE ? WORKSPACE : `${c.scope}/${c.name}`);
/** whether `base` is one card, book, preset or the workspace (files are inside it), not a whole root */
export const isContainerBase = (base: string): boolean => base === WORKSPACE || base.includes('/');

export const splitPath = (path: string): string[] => String(path ?? '').replaceAll('\\', '/').split('/').map(s => s.trim()).filter(Boolean);
const bodySize = (text: string) => F.splitFile(text).body.length;
const clone = <T>(v: T): T => structuredClone(v);

// ---- character cards ---------------------------------------------------------------------------

interface CardRef { avatar: string; stem: string; name: string }

function cardRefs(): CardRef[] {
  return ctx().characters.map(c => ({ avatar: c.avatar, stem: c.avatar.replace(/\.png$/i, ''), name: c.name }));
}
export function openAvatar(): string | undefined {
  const c = ctx();
  return c.characterId === undefined ? undefined : c.characters[Number(c.characterId)]?.avatar;
}
export function findCard(stem: string): CardRef | undefined {
  const refs = cardRefs();
  return refs.find(r => r.stem === stem) ?? (refs.filter(r => r.name === stem).length === 1 ? refs.find(r => r.name === stem) : undefined);
}
async function loadCard(ref: CardRef): Promise<Character['data']> {
  const c = ctx();
  const open = c.characterId === undefined ? undefined : c.characters[Number(c.characterId)];
  if (open?.avatar === ref.avatar && open.data && !open.shallow) return clone(open.data);
  const res = await fetch(`/api/characters/${encodeURIComponent(ref.avatar)}`, { cache: 'no-cache' });
  if (!res.ok) throw new ToolError(`reading the character card failed: ${res.status}`);
  return ((await res.json()) as Character).data;
}

interface TH { scripts: Array<F.ScriptItem | F.ScriptFolder>; variables: Record<string, unknown>; [key: string]: unknown }
function readTH(data: Character['data']): TH {
  const ext = (data.extensions ?? {}) as Record<string, any>;
  let th = ext.tavern_helper;
  if (Array.isArray(th)) th = Object.fromEntries(th);
  th = th && typeof th === 'object' ? clone(th) : {};
  if (!Array.isArray(th.scripts)) th.scripts = Array.isArray(ext.TavernHelper_scripts) ? clone(ext.TavernHelper_scripts) : [];
  if (!th.variables || typeof th.variables !== 'object') th.variables = clone(ext.TavernHelper_characterScriptVariables ?? {});
  return th as TH;
}

const LEGACY: Array<[string, (d: Character['data']) => string]> = [
  ['personality.txt', d => d.personality], ['scenario.txt', d => d.scenario], ['example_dialogue.txt', d => d.mes_example],
  ['system_prompt.txt', d => d.system_prompt], ['post_history_instructions.txt', d => d.post_history_instructions],
  ['character_note.txt', d => (d.extensions as any)?.depth_prompt?.prompt ?? ''],
];

interface ScriptPlace { rel: string; folder?: F.ScriptFolder; list: Array<F.ScriptItem | F.ScriptFolder>; item: F.ScriptItem }
function scriptPlaces(trees: Array<F.ScriptItem | F.ScriptFolder>): ScriptPlace[] {
  const out: ScriptPlace[] = [];
  const level = (list: Array<F.ScriptItem | F.ScriptFolder>, prefix: string, folder?: F.ScriptFolder) => {
    const scripts = list.filter((t): t is F.ScriptItem => t.type !== 'folder');
    F.uniqueStems(scripts, s => s.name, s => s.id.slice(0, 8)).forEach((stem, i) => out.push({ rel: `${prefix}${stem}.js`, folder, list, item: scripts[i] }));
  };
  level(trees, 'scripts/');
  const folders = trees.filter((t): t is F.ScriptFolder => t.type === 'folder');
  F.uniqueStems(folders, f => f.name, f => f.id.slice(0, 8)).forEach((stem, i) => level(folders[i].scripts, `scripts/${stem}/`, folders[i]));
  return out;
}

function cardContainer(ref: CardRef): Container {
  const index = () => ctx().characters.findIndex(c => c.avatar === ref.avatar);
  const writeExtension = async (key: string, value: unknown) => {
    const i = index();
    if (i < 0) throw new ToolError(`character card ${ref.stem} does not exist`);
    await ctx().writeExtensionField(i, key, value);
  };
  const patch = (fields: Record<string, unknown>) => g.replaceCharacter(ref.avatar, fields);
  const greetings = (d: Character['data']) => [d.first_mes ?? '', ...(d.alternate_greetings ?? [])];
  const regexStems = (list: RegexScript[]) => F.uniqueStems(list, r => r.scriptName, r => String(r.id).slice(0, 8));
  const greetingIndex = (rel: string) => {
    const m = rel.match(/^greetings\/(\d+)\.txt$/);
    if (!m) throw new ToolError("a greeting's path is greetings/<number>.txt, numbered from 0");
    return Number(m[1]);
  };

  const container: Container = {
    scope: 'characters',
    name: ref.stem,
    async files() {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const files: FileRec[] = [
        { rel: 'character.yaml', text: F.cardInfoText({ name: d.name, creator: d.creator ?? '', version: d.character_version ?? '', worldbook: ext.world ?? '' }), kind: 'info', flags: [], size: 0 },
        { rel: 'description.txt', text: d.description ?? '', kind: 'text', flags: [], size: (d.description ?? '').length },
        { rel: 'creator_notes.txt', text: d.creator_notes ?? '', kind: 'text', flags: [], size: (d.creator_notes ?? '').length },
      ];
      greetings(d).forEach((t, i) => files.push({ rel: `greetings/${i}.txt`, text: t, kind: 'greeting', flags: [], size: t.length }));
      const regexes = (ext.regex_scripts ?? []) as RegexScript[];
      regexStems(regexes).forEach((stem, i) => {
        const r = regexes[i];
        files.push({ rel: `regex/${stem}.txt`, text: F.regexText(r), kind: 'regex', raw: r, size: (r.replaceString ?? '').length,
          flags: [...(r.disabled ? ['disabled'] : []), `→ ${F.regexScope(r)}`] });
      });
      const th = readTH(d);
      for (const p of scriptPlaces(th.scripts)) {
        files.push({ rel: p.rel, text: F.scriptText(p.item), kind: 'script', raw: p.item, size: (p.item.content ?? '').length,
          flags: [...(p.item.enabled === false ? ['disabled'] : []), ...(p.folder && !p.folder.enabled ? ['folder disabled'] : [])] });
      }
      if (Object.keys(th.variables).length) {
        const text = F.dumpYaml(th.variables);
        files.push({ rel: 'variables.yaml', text, kind: 'vars', flags: [], size: text.length });
      }
      for (const [name, get] of LEGACY) {
        const text = get(d) ?? '';
        if (text) files.push({ rel: `legacy/${name}`, text, kind: 'legacy', flags: ['read-only'], size: text.length, readonly: true });
      }
      return files;
    },
    async footer() {
      const d = await loadCard(ref);
      const world = (d.extensions as any)?.world;
      if (!world) return ['No worldbook is bound (to bind one, write its name as `worldbook` in character.yaml)'];
      const book = await ctx().loadWorldInfo(world);
      return [book ? `Bound worldbook: worldbooks/${world}/ (${Object.keys(book.entries ?? {}).length} entries)` : `The bound worldbook ${world} does not exist`];
    },
    async write(rel, text) {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const [head] = rel.split('/');
      switch (head) {
        case 'character.yaml': {
          const info = F.cardInfoFromText(text);
          if (info.name !== undefined && info.name !== d.name) throw new ToolError('name cannot be changed here (the author renames a card in the app)');
          const fields: Record<string, unknown> = {};
          if (info.creator !== undefined) fields.creator = info.creator;
          if (info.version !== undefined) fields.version = info.version;
          let note: string | undefined;
          if (info.worldbook !== undefined) {
            fields.worldbook = info.worldbook || null;
            if (info.worldbook && !ctx().worldNames.includes(info.worldbook)) {
              await ctx().saveWorldInfo(info.worldbook, { entries: {} });
              note = `Created the empty worldbook worldbooks/${info.worldbook}/`;
            }
          }
          await patch(fields);
          return { rel, note };
        }
        case 'description.txt': await patch({ description: text }); return { rel };
        case 'creator_notes.txt': await patch({ creator_notes: text }); return { rel };
        case 'greetings': {
          const list = greetings(d);
          const i = greetingIndex(rel);
          if (i > list.length) throw new ToolError(`greetings are numbered without gaps: the next one is greetings/${list.length}.txt`);
          list[i] = text;
          await patch({ first_messages: list });
          return { rel };
        }
        case 'regex': {
          const m = rel.match(/^regex\/([^/]+)\.txt$/);
          if (!m) throw new ToolError("a regex's path is regex/<name>.txt");
          const list = clone((ext.regex_scripts ?? []) as RegexScript[]);
          const at = regexStems(list).indexOf(m[1]);
          const prev = at >= 0 ? list[at] : undefined;
          const next = F.regexFromText(prev?.scriptName ?? m[1], text, prev ? { id: String(prev.id) } : undefined);
          if (prev) list[at] = { ...next } as RegexScript;
          else list.push(next);
          await writeExtension('regex_scripts', list);
          return { rel };
        }
        case 'scripts': {
          const m = rel.match(/^scripts\/(?:([^/]+)\/)?([^/]+)\.js$/);
          if (!m) throw new ToolError("a script's path is scripts/<name>.js or scripts/<folder>/<name>.js");
          const th = readTH(d);
          const place = scriptPlaces(th.scripts).find(p => p.rel === rel);
          if (place) {
            const at = place.list.indexOf(place.item);
            place.list[at] = F.scriptFromText(place.item.name, text, place.item);
          } else {
            let list = th.scripts;
            if (m[1]) {
              let folder = th.scripts.find((t): t is F.ScriptFolder => t.type === 'folder' && F.fileStem(t.name) === m[1]);
              if (!folder) th.scripts.push(folder = { type: 'folder', enabled: true, name: m[1], id: F.uuid(), icon: 'fa-solid fa-folder', scripts: [] });
              list = folder.scripts;
            }
            list.push(F.scriptFromText(m[2], text));
          }
          await writeExtension('tavern_helper', th);
          return { rel };
        }
        case 'variables.yaml': {
          let vars: unknown;
          try {
            vars = g.YAML.parse(text) ?? {};
          } catch (err) {
            throw new ToolError(`not valid YAML: ${(err as Error).message}`);
          }
          if (typeof vars !== 'object' || Array.isArray(vars)) throw new ToolError('variables.yaml must be YAML `key: value` pairs');
          const th = readTH(d);
          th.variables = vars as Record<string, unknown>;
          await writeExtension('tavern_helper', th);
          return { rel };
        }
        case 'legacy': throw new ToolError('legacy/ is read-only: Tavern Helper and current cards no longer use these fields; put the text in the worldbook or description.txt');
      }
      throw new ToolError('a character card has no such file. Writable files: character.yaml, description.txt, creator_notes.txt, greetings/<number>.txt, regex/<name>.txt, scripts/<name>.js, variables.yaml');
    },
    async remove(rel) {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const files = await container.files();
      if (!files.some(f => f.rel === rel)) throw new ToolError(`no such file: ${rel}`);
      const [head] = rel.split('/');
      if (head === 'greetings') {
        const list = greetings(d);
        const i = greetingIndex(rel);
        list.splice(i, 1);
        await patch({ first_messages: list.length ? list : [''] });
        return i < list.length ? `The greetings after it moved up one number; there are ${Math.max(list.length, 1)} now` : undefined;
      }
      if (head === 'regex') {
        const list = (ext.regex_scripts ?? []) as RegexScript[];
        const stems = regexStems(list);
        await writeExtension('regex_scripts', list.filter((_, i) => `regex/${stems[i]}.txt` !== rel));
        return;
      }
      if (head === 'scripts') {
        const th = readTH(d);
        const place = scriptPlaces(th.scripts).find(p => p.rel === rel)!;
        place.list.splice(place.list.indexOf(place.item), 1);
        if (place.folder && !place.folder.scripts.length) th.scripts.splice(th.scripts.indexOf(place.folder), 1);
        await writeExtension('tavern_helper', th);
        return;
      }
      if (head === 'variables.yaml') {
        const th = readTH(d);
        th.variables = {};
        await writeExtension('tavern_helper', th);
        return;
      }
      throw new ToolError('this file cannot be deleted; to empty it, write empty content');
    },
    async move(rel, to, before) {
      const d = await loadCard(ref);
      const ext = (d.extensions ?? {}) as Record<string, any>;
      const [head] = rel.split('/');
      if (to && to.split('/')[0] !== head) throw new ToolError('a file moves only among files of its own kind');
      if (before && before.split('/')[0] !== head) throw new ToolError('before must be a file of the same kind');
      if (head === 'greetings') {
        if (to) throw new ToolError('greetings have no names: use before to change their order');
        const list = greetings(d);
        const i = greetingIndex(rel);
        if (i >= list.length) throw new ToolError(`no such file: ${rel}`);
        const [item] = list.splice(i, 1);
        const j = before ? greetingIndex(before) : list.length + 1;
        list.splice(j > i ? j - 1 : j, 0, item);
        await patch({ first_messages: list });
        return 'Reordered the greetings; their numbers changed with it';
      }
      if (head === 'regex') {
        const list = clone((ext.regex_scripts ?? []) as RegexScript[]);
        const stems = regexStems(list);
        const at = stems.findIndex(s => `regex/${s}.txt` === rel);
        if (at < 0) throw new ToolError(`no such file: ${rel}`);
        const [item] = list.splice(at, 1);
        stems.splice(at, 1);
        if (to) {
          const m = to.match(/^regex\/([^/]+)\.txt$/);
          if (!m) throw new ToolError("a regex's path is regex/<name>.txt");
          if (stems.includes(m[1])) throw new ToolError(`${to} already exists`);
          item.scriptName = m[1];
        }
        const j = before ? stems.findIndex(s => `regex/${s}.txt` === before) : -1;
        if (before && j < 0) throw new ToolError(`no such file: ${before}`);
        list.splice(j >= 0 ? j : to ? at : list.length, 0, item);
        await writeExtension('regex_scripts', list);
        return to ? `Renamed to ${to}` : 'Reordered';
      }
      if (head === 'scripts') {
        const th = readTH(d);
        const places = scriptPlaces(th.scripts);
        const from = places.find(p => p.rel === rel);
        if (!from) throw new ToolError(`no such file: ${rel}`);
        const target = to ?? rel;
        const m = target.match(/^scripts\/(?:([^/]+)\/)?([^/]+)\.js$/);
        if (!m) throw new ToolError("a script's path is scripts/<name>.js or scripts/<folder>/<name>.js");
        if (to && to !== rel && places.some(p => p.rel === to)) throw new ToolError(`${to} already exists`);
        const anchor = before ? places.find(p => p.rel === before) : undefined;
        if (before && !anchor) throw new ToolError(`no such file: ${before}`);
        const fromAt = from.list.indexOf(from.item);
        from.list.splice(fromAt, 1);
        if (to) from.item.name = m[2];
        let list = th.scripts;
        if (m[1]) {
          let folder = th.scripts.find((t): t is F.ScriptFolder => t.type === 'folder' && F.fileStem(t.name) === m[1]);
          if (!folder) th.scripts.push(folder = { type: 'folder', enabled: true, name: m[1], id: F.uuid(), icon: 'fa-solid fa-folder', scripts: [] });
          list = folder.scripts;
        }
        if (anchor && anchor.list !== list) throw new ToolError('before must be in the same folder as the target');
        const j = anchor ? list.indexOf(anchor.item) : to && list === from.list ? fromAt : list.length;
        list.splice(j, 0, from.item);
        if (from.folder && !from.folder.scripts.length) th.scripts.splice(th.scripts.indexOf(from.folder), 1);
        await writeExtension('tavern_helper', th);
        return to ? `Moved to ${to}` : 'Reordered';
      }
      throw new ToolError('only greetings, regexes and scripts can be moved');
    },
  };
  return container;
}

// ---- world books -------------------------------------------------------------------------------

function sortedEntries(book: WorldBook): WorldEntry[] {
  return (Object.values(book.entries ?? {}) as WorldEntry[]).sort((a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid) || a.uid - b.uid);
}

async function loadBook(name: string): Promise<WorldBook | null> {
  if (!ctx().worldNames.includes(name)) return null;
  const book = await ctx().loadWorldInfo(name);
  return book ? clone(book) : null;
}

function worldContainer(name: string): Container {
  const stems = (entries: WorldEntry[]) => F.uniqueStems(entries, e => e.comment, e => String(e.uid));
  const entryName = (rel: string) => {
    const m = rel.match(/^([^/]+)\.txt$/);
    if (!m) throw new ToolError("an entry's path is worldbooks/<book>/<entry>.txt");
    return m[1];
  };
  const save = async (book: WorldBook, entries: WorldEntry[]) => {
    await ctx().saveWorldInfo(name, { ...book, entries: Object.fromEntries(entries.map(e => [String(e.uid), e])) });
  };
  const container: Container = {
    scope: 'worldbooks',
    name,
    async files() {
      const book = await loadBook(name);
      if (!book) return [];
      const entries = sortedEntries(book);
      return stems(entries).map((stem, i) => ({
        rel: `${stem}.txt`, text: F.entryText(entries[i]), kind: 'entry' as const, raw: entries[i], flags: F.entryFlags(entries[i]), size: (entries[i].content ?? '').length,
      }));
    },
    async write(rel, text) {
      const stem = entryName(rel);
      const book = (await loadBook(name)) ?? { entries: {} };
      const entries = sortedEntries(book);
      const at = stems(entries).indexOf(stem);
      if (at >= 0) {
        const prev = entries[at];
        entries[at] = F.entryFromText(prev.comment, text, { uid: prev.uid, displayIndex: prev.displayIndex });
      } else {
        const uid = entries.reduce((m, e) => Math.max(m, e.uid), -1) + 1;
        const displayIndex = entries.reduce((m, e) => Math.max(m, e.displayIndex ?? e.uid), -1) + 1;
        entries.push(F.entryFromText(stem, text, { uid, displayIndex }));
      }
      const created = !ctx().worldNames.includes(name);
      await save(book, entries);
      return { rel, note: created ? `Created the worldbook worldbooks/${name}/` : undefined };
    },
    async remove(rel) {
      const book = await loadBook(name);
      if (!book) throw new ToolError(`worldbook ${name} does not exist`);
      const entries = sortedEntries(book);
      const at = stems(entries).indexOf(entryName(rel));
      if (at < 0) throw new ToolError(`no such file: ${rel}`);
      entries.splice(at, 1);
      await save(book, entries);
    },
    async move(rel, to, before) {
      const book = await loadBook(name);
      if (!book) throw new ToolError(`worldbook ${name} does not exist`);
      const entries = sortedEntries(book);
      const list = stems(entries);
      const at = list.indexOf(entryName(rel));
      if (at < 0) throw new ToolError(`no such file: ${rel}`);
      const [item] = entries.splice(at, 1);
      list.splice(at, 1);
      if (to) {
        const next = entryName(to);
        if (list.includes(next)) throw new ToolError(`${to} already exists`);
        item.comment = next;
      }
      const j = before ? list.indexOf(entryName(before)) : -1;
      if (before && j < 0) throw new ToolError(`no such file: ${before}`);
      entries.splice(j < 0 ? (before || !to ? entries.length : at) : j, 0, item);
      entries.forEach((e, i) => (e.displayIndex = i));
      await save(book, entries);
      return to ? `Renamed to ${to}` : 'Reordered the list (the order entries are inserted in is still position.order)';
    },
  };
  return container;
}

// ---- presets -----------------------------------------------------------------------------------

type PresetData = { prompts: PresetPrompt[]; prompt_order: Array<{ character_id: number; order: Array<{ identifier: string; enabled: boolean }> }>; [key: string]: unknown };

async function loadPreset(name: string): Promise<PresetData | null> {
  const pm = ctx().getPresetManager('openai');
  if (!pm.getAllPresets().includes(name)) return null;
  const data = await pm.getPresetSettings(name);
  if (!data) return null;
  const copy = clone(data) as PresetData;
  copy.prompts ??= [];
  copy.prompt_order ??= [];
  return copy;
}
function orderOf(p: PresetData) {
  let o = p.prompt_order.find(x => Number(x.character_id) === 100001) ?? p.prompt_order.find(x => Number(x.character_id) === 100000) ?? p.prompt_order[0];
  if (!o) p.prompt_order.push(o = { character_id: 100001, order: [] });
  return o.order;
}
function promptItems(p: PresetData) {
  const items = orderOf(p).map(o => ({ order: o, prompt: p.prompts.find(x => x.identifier === o.identifier) })).filter(x => x.prompt) as Array<{ order: { identifier: string; enabled: boolean }; prompt: PresetPrompt }>;
  const stems = F.uniqueStems(items, x => x.prompt.name || x.prompt.identifier, x => x.prompt.identifier.slice(0, 8));
  return items.map((x, i) => ({ ...x, rel: `${stems[i]}.txt` }));
}

/** The parameters parameters.yaml shows and takes, by the preset's own field names. */
const PARAMS: Record<string, 'number' | 'boolean' | 'effort'> = {
  temperature: 'number', top_p: 'number', top_k: 'number', frequency_penalty: 'number', presence_penalty: 'number',
  openai_max_context: 'number', openai_max_tokens: 'number', stream_openai: 'boolean', reasoning_effort: 'effort',
  show_thoughts: 'boolean', squash_system_messages: 'boolean', names_behavior: 'number', seed: 'number',
};
const EFFORTS = ['auto', 'min', 'low', 'medium', 'high', 'max'];
const PARAMS_FILE = 'parameters.yaml';
const COPY_KEY = 'copy_from';

function paramsText(p: PresetData): string {
  const shown: Record<string, unknown> = {};
  for (const k of Object.keys(PARAMS)) if (p[k] !== undefined) shown[k] = p[k];
  return `# the preset's request parameters; what each one does: the knowledge base entry on preset parameters\n${F.dumpYaml(shown)}`;
}

/** The parameters of parameters.yaml's text, checked; copy_from names the preset a new one copies. */
function parseParams(text: string): { params: Record<string, unknown>; copyFrom?: string } {
  let data: unknown;
  try {
    data = YAML.parse(text) ?? {};
  } catch (err) {
    throw new ToolError(`parameters.yaml is not valid YAML: ${(err as Error).message}`);
  }
  if (typeof data !== 'object' || Array.isArray(data)) throw new ToolError('parameters.yaml must be YAML `key: value` pairs');
  const params: Record<string, unknown> = {};
  let copyFrom: string | undefined;
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (k === COPY_KEY) { copyFrom = String(v ?? '').trim() || undefined; continue; }
    const type = PARAMS[k];
    if (!type) throw new ToolError(`unknown parameter \`${k}\`; valid: ${Object.keys(PARAMS).join(', ')}, ${COPY_KEY} (only when creating a preset)`);
    if (type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) throw new ToolError(`${k} must be a number`);
    if (type === 'boolean' && typeof v !== 'boolean') throw new ToolError(`${k} must be true or false`);
    if (type === 'effort' && !EFFORTS.includes(String(v))) throw new ToolError(`${k} must be one of: ${EFFORTS.join(', ')}`);
    params[k] = v;
  }
  return { params, copyFrom };
}

/** A preset with only the usual markers, for parameters.yaml written to a preset that does not exist. */
function emptyPreset(): PresetData {
  const marker = (identifier: string, name: string): PresetPrompt => ({ identifier, name, system_prompt: true, marker: true } as PresetPrompt);
  const prompts: PresetPrompt[] = [
    { identifier: 'main', name: 'Main Prompt', role: 'system', content: '', system_prompt: true } as PresetPrompt,
    marker('worldInfoBefore', 'World Info (before)'), marker('personaDescription', 'Persona Description'),
    marker('charDescription', 'Char Description'), marker('charPersonality', 'Char Personality'), marker('scenario', 'Scenario'),
    marker('worldInfoAfter', 'World Info (after)'), marker('dialogueExamples', 'Chat Examples'), marker('chatHistory', 'Chat History'),
  ];
  return {
    temperature: 1, top_p: 1, openai_max_context: 128000, openai_max_tokens: 4000, stream_openai: true,
    prompts, prompt_order: [{ character_id: 100001, order: prompts.map(x => ({ identifier: x.identifier, enabled: true })) }],
  };
}

function presetContainer(name: string): Container {
  const nameOf = (rel: string) => {
    const m = rel.match(/^([^/]+)\.txt$/);
    if (!m) throw new ToolError("a prompt's path is presets/<preset>/<prompt>.txt");
    return m[1];
  };
  const must = async () => {
    const p = await loadPreset(name);
    if (!p) throw new ToolError(`preset ${name} does not exist; to create it, write presets/${name}/parameters.yaml (${COPY_KEY}: <an existing preset> copies one)`);
    return p;
  };
  const save = (p: PresetData) => ctx().getPresetManager('openai').savePreset(name, p);
  return {
    scope: 'presets',
    name,
    async files() {
      const p = await loadPreset(name);
      if (!p) return [];
      const params = paramsText(p);
      return [{ rel: PARAMS_FILE, text: params, kind: 'params' as const, flags: [], size: params.length }, ...promptItems(p).map(x => ({
        rel: x.rel, text: F.promptText(x.prompt, x.order.enabled !== false), kind: 'prompt' as const, raw: x.prompt, size: (x.prompt.content ?? '').length,
        flags: [...(x.order.enabled === false ? ['disabled'] : []), ...(x.prompt.marker ? ['marker'] : []), ...(Number(x.prompt.injection_position) === 1 ? [`in_chat depth ${x.prompt.injection_depth ?? 4}`] : [])],
      }))];
    },
    async write(rel, text) {
      if (rel === PARAMS_FILE) {
        const { params, copyFrom } = parseParams(text);
        const existing = await loadPreset(name);
        if (existing) {
          await save({ ...existing, ...params });
          return { rel, note: copyFrom ? `${COPY_KEY} only applies when creating a preset; ignored` : undefined };
        }
        let base = emptyPreset();
        if (copyFrom) {
          const source = await loadPreset(copyFrom);
          if (!source) throw new ToolError(`the ${COPY_KEY} preset ${copyFrom} does not exist`);
          base = source;
        }
        await save({ ...base, ...params });
        return { rel, note: `Created the preset ${name}${copyFrom ? ` (a copy of ${copyFrom})` : ''}` };
      }
      const p = await must();
      const items = promptItems(p);
      const found = items.find(x => x.rel === rel);
      const { prompt, enabled } = F.promptFromText(found ? found.prompt.name || nameOf(rel) : nameOf(rel), text, found?.prompt);
      if (found) {
        p.prompts[p.prompts.indexOf(found.prompt)] = prompt;
        found.order.enabled = enabled;
      } else {
        p.prompts.push(prompt);
        orderOf(p).push({ identifier: prompt.identifier, enabled });
      }
      await save(p);
      return { rel };
    },
    async remove(rel) {
      if (rel === PARAMS_FILE) throw new ToolError('parameters.yaml cannot be deleted');
      const p = await must();
      const found = promptItems(p).find(x => x.rel === rel);
      if (!found) throw new ToolError(`no such file: ${rel}`);
      if (found.prompt.marker) throw new ToolError('a marker cannot be deleted; set enabled: false instead');
      const order = orderOf(p);
      order.splice(order.indexOf(found.order), 1);
      p.prompts.splice(p.prompts.indexOf(found.prompt), 1);
      await save(p);
    },
    async move(rel, to, before) {
      if (rel === PARAMS_FILE) throw new ToolError('parameters.yaml cannot be moved or renamed');
      const p = await must();
      const items = promptItems(p);
      const found = items.find(x => x.rel === rel);
      if (!found) throw new ToolError(`no such file: ${rel}`);
      if (to) {
        const next = nameOf(to);
        if (items.some(x => x !== found && x.rel === to)) throw new ToolError(`${to} already exists`);
        found.prompt.name = next;
      }
      if (before || !to) {
        const anchor = before ? items.find(x => x.rel === before) : undefined;
        if (before && !anchor) throw new ToolError(`no such file: ${before}`);
        const order = orderOf(p);
        order.splice(order.indexOf(found.order), 1);
        order.splice(anchor ? order.indexOf(anchor.order) : order.length, 0, found.order);
      }
      await save(p);
      return to ? `Renamed to ${to}` : 'Reordered';
    },
  };
}

// ---- the workspace -----------------------------------------------------------------------------

/** texts up to this size come with the listing (for search); larger ones are read one at a time */
const WORKSPACE_TEXT_MAX = 200_000;

function workspaceApi() {
  const w = ctx().workspace;
  if (!w) throw new ToolError('this version of myTavern has no workspace');
  return w;
}

async function workspaceRec(path: string, size: number): Promise<FileRec> {
  try {
    const text = (await workspaceApi().read(path)) ?? '';
    return { rel: path, text, kind: 'text', flags: [], size: text.length };
  } catch {
    return { rel: path, text: '', kind: 'text', flags: [`binary, ${size} bytes`], size, readonly: true };
  }
}

function workspaceContainer(): Container {
  return {
    scope: WORKSPACE,
    name: '',
    async files() {
      const { files } = await workspaceApi().list();
      return Promise.all(files.map(f => (f.size <= WORKSPACE_TEXT_MAX
        ? workspaceRec(f.path, f.size)
        : { rel: f.path, text: '', kind: 'text' as Kind, flags: [`${f.size} bytes, too large to list: read it with read_file`], size: f.size })));
    },
    async read(rel) {
      const f = (await workspaceApi().list()).files.find(x => x.path === rel);
      return f ? workspaceRec(f.path, f.size) : null;
    },
    async write(rel, text) {
      await workspaceApi().write(rel, text);
      return { rel };
    },
    async remove(rel) {
      if (!(await workspaceApi().remove(rel))) throw new ToolError(`no such file: ${WORKSPACE}/${rel}`);
    },
    async move(rel, to) {
      if (!to) throw new ToolError('workspace files have no order: give move_file a `to`');
      const parts = splitPath(to);
      const target = (parts[0] === WORKSPACE ? parts.slice(1) : parts).join('/');
      await workspaceApi().move(rel, target);
      return `Renamed to ${WORKSPACE}/${target}`;
    },
  };
}

// ---- resolving paths ---------------------------------------------------------------------------

export interface Resolved {
  container?: Container;
  /** path of the container, e.g. characters/Lyra */
  base: string;
  rel: string;
}

export function resolve(path: string): Resolved {
  const parts = splitPath(path);
  if (!parts.length) return { base: '', rel: '' };
  const [root, name, ...rest] = parts;
  if (!(ROOTS as readonly string[]).includes(root)) throw new ToolError(`a path starts with ${ROOTS.map(x => `${x}/`).join(', ')}`);
  if (root === WORKSPACE) return { container: workspaceContainer(), base: WORKSPACE, rel: parts.slice(1).join('/') };
  if (!name) return { base: root, rel: '' };
  const base = `${root}/${name}`;
  const rel = rest.join('/');
  if (root === 'characters') {
    const ref = findCard(name);
    return { container: ref ? cardContainer(ref) : undefined, base: ref ? `characters/${ref.stem}` : base, rel };
  }
  if (root === 'worldbooks') return { container: worldContainer(name), base, rel };
  return { container: presetContainer(name), base, rel };
}

/** Text of a file, or null when it does not exist; throws for directories. */
export async function current(path: string): Promise<{ text: string; file: FileRec; base: string } | null> {
  const r = resolve(path);
  if (!r.container || !r.rel) return null;
  const one = await r.container.read?.(r.rel);
  if (one) return { text: one.text, file: one, base: r.base };
  const files = await r.container.files();
  const file = files.find(f => f.rel === r.rel);
  if (file) return { text: file.text, file, base: r.base };
  if (files.some(f => f.rel.startsWith(`${r.rel}/`))) throw new ToolError(`${path} is a directory: list it with list_files`);
  return null;
}

/** New card from characters/<name>/character.yaml. */
export async function createCard(stem: string, text: string): Promise<string> {
  const info = F.cardInfoFromText(text);
  const name = info.name || stem;
  if (cardRefs().some(r => r.name === name)) throw new ToolError(`a character card named ${name} already exists`);
  if (info.worldbook && !ctx().worldNames.includes(info.worldbook)) await ctx().saveWorldInfo(info.worldbook, { entries: {} });
  const ok = await g.createCharacter(name, { creator: info.creator ?? '', version: info.version ?? '', worldbook: info.worldbook || null });
  if (!ok) throw new ToolError(`creating the character card ${name} failed`);
  const ref = cardRefs().find(r => r.name === name);
  if (!ref) throw new ToolError(`created the character card ${name} but cannot find it`);
  return `characters/${ref.stem}`;
}

/** Every card, book and preset under `root` (characters, worldbooks or presets), or the workspace. */
export function containersOf(root: string): Container[] {
  if (root === 'characters') return cardRefs().map(cardContainer);
  if (root === 'worldbooks') return [...ctx().worldNames].map(worldContainer);
  if (root === WORKSPACE) return ctx().workspace ? [workspaceContainer()] : [];
  return ctx().getPresetManager('openai').getAllPresets().map(presetContainer);
}

export async function rootListing(): Promise<string> {
  const pm = ctx().getPresetManager('openai');
  const files = await ctx().workspace?.list().then(w => w.files.length).catch(() => null);
  return [
    `characters/ ${cardRefs().length} cards`, `worldbooks/ ${ctx().worldNames.length} books`, `presets/ ${pm.getAllPresets().length} presets`,
    ...(files == null ? [] : [`workspace/ ${files} files (your own scripts and notes; shell commands start here)`]),
  ].join('\n');
}

export async function collectionListing(root: string): Promise<string[]> {
  if (root === 'characters') {
    const open = openAvatar();
    return cardRefs().map(r => `${r.stem}/${r.name !== r.stem ? ` (shown as ${r.name})` : ''}${r.avatar === open ? ' ← this chat' : ''}`);
  }
  if (root === 'worldbooks') {
    const open = openAvatar();
    const bound = open ? ((ctx().characters.find(c => c.avatar === open)?.data?.extensions as any)?.world as string | undefined) : undefined;
    return [...ctx().worldNames].map(n => `${n}/${n === bound ? " ← this chat's card's worldbook" : ''}`);
  }
  const pm = ctx().getPresetManager('openai');
  const selected = pm.getSelectedPresetName();
  return pm.getAllPresets().map(n => `${n}/${n === selected ? ' ← in use' : ''}`);
}

export { bodySize };
