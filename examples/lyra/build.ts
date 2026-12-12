/**
 * Build Lyra, myTavern's assistant, from this folder, which is laid out like the tools' file tree:
 *   characters/Lyra/…   worldbooks/Lyra/<folder>/<entry>.md (the docs)   presets/Lyra/<prompt>.txt (+ parameters.yaml)
 * A folder may hold `_order.txt` (one file name per line; in a worldbook, subfolder names too) to fix
 * the order of its files. A worldbook's subfolders become its entries' folders, and a file's name its
 * entry's title, the extension being the entry's type (core/worldinfo/file-types.ts).
 * Every docs page starts its text with a line "Purpose: …"; the book's first entry, its index, is
 * built from those lines and `worldbooks/Lyra/_index.txt` (the `<entry-list/>` line is replaced by the list).
 * Output: dist/Lyra.json (card with its worldbook and the tool script) and dist/Lyra-preset.json.
 * With --builtin (run by npm run build), also writes dist/builtin/Lyra.json, which the server installs on
 * start (src/server/builtin.ts). With --install, writes the card, book and preset into the default user's
 * folder (data/default-user) now; reload the page afterwards.
 *
 *   npx tsx examples/lyra/build.ts [--builtin] [--install]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import * as YAML from 'yaml';
import { convertWorldInfoToCharacterBook } from '../../src/core/st/card';
import type { PresetPrompt, RegexScript, WorldEntry } from '../../src/core/st/types';
import * as F from './src/format';
import { entryTitle, entryType, extensionOf, imageMime, isImageType } from '../../src/core/worldinfo/file-types';
import { installBundle, type BuiltinBundle } from '../../src/server/builtin';

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(root, '../..');
export const NAME = 'Lyra';

/** Stable ids, so a rebuilt card replaces its scripts and regexes instead of duplicating them. */
const stableId = (seed: string) => {
  const h = crypto.createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const exists = (file: string) => fs.existsSync(file);

/** Files of a folder in order (with `dirs`, its subfolders too): those `_order.txt` lists first, the rest by name. */
function ordered(dir: string, ext: string | ((file: string) => boolean), dirs = false): string[] {
  if (!exists(dir)) return [];
  const wanted = typeof ext === 'string' ? (f: string) => f.endsWith(ext) : ext;
  const files = fs.readdirSync(dir).filter(f => !f.startsWith('_') && (wanted(f) || (dirs && fs.statSync(path.join(dir, f)).isDirectory())));
  const listed = exists(path.join(dir, '_order.txt')) ? read(path.join(dir, '_order.txt')).split('\n').map(s => s.trim().replace(/\/$/, '')).filter(Boolean) : [];
  for (const f of listed) if (!files.includes(f)) throw new Error(`${dir}/_order.txt lists ${f}, which does not exist`);
  return [...listed, ...files.filter(f => !listed.includes(f)).sort((a, b) => a.localeCompare(b, 'en'))];
}
const stem = (file: string) => file.replace(/\.[^.]+$/, '');

/** `yaml` is the iframe's global YAML; the bundle carries none of its own. */
const yamlFromGlobal: Plugin = {
  name: 'yaml-global',
  setup(b) {
    b.onResolve({ filter: /^yaml$/ }, () => ({ path: 'yaml', namespace: 'yaml-global' }));
    b.onLoad({ filter: /.*/, namespace: 'yaml-global' }, () => ({
      contents: 'const Y = globalThis.YAML;\nexport const parse = (...a) => Y.parse(...a);\nexport const stringify = (...a) => Y.stringify(...a);\nexport const Document = Y.Document;\nexport const visit = Y.visit;\n',
      loader: 'js',
    }));
  },
};

export async function bundleTools(): Promise<string> {
  const out = await build({
    entryPoints: [path.join(root, 'src/index.ts')],
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', write: false, charset: 'utf8', legalComments: 'none',
    alias: { '@core': path.join(repo, 'src/core') },
    external: ['https://*'],
    plugins: [yamlFromGlobal],
    banner: { js: "// Lyra's tools, built by examples/lyra/build.ts in the myTavern repository; the source is examples/lyra/src/" },
    logLevel: 'warning',
  });
  return out.outputFiles[0].text;
}

const INDEX_NAME = 'Index';
const LIST_LINE = '<entry-list/>';
const PURPOSE = 'Purpose:';

/** an entry file; `image` is a picture's data URL (an image entry, captioned by `text`) */
interface SourceEntry { folder: string; name: string; text: string; image?: string }

/** The docs index: each entry's purpose line, under its folder, indented like Glob lists folders. */
function indexText(template: string, entries: SourceEntry[]): string {
  const lines: string[] = [];
  let open: string[] = [];
  for (const { folder, name, text, image } of entries) {
    if (image) continue;
    const purpose = F.splitFile(text).body.split('\n').map(l => l.trim()).find(Boolean) ?? '';
    const where = folder ? `${folder}/${name}` : name;
    if (!purpose.startsWith(PURPOSE)) throw new Error(`the docs page ${where} must start with a line "${PURPOSE} …"`);
    const parts = folder ? folder.split('/') : [];
    let same = 0;
    while (same < parts.length && open[same] === parts[same]) same++;
    for (let i = same; i < parts.length; i++) lines.push(`${'  '.repeat(i)}${parts[i]}/`);
    open = parts;
    lines.push(`${'  '.repeat(parts.length)}${name}: ${purpose.slice(PURPOSE.length).trim()}`);
  }
  const list = lines.join('\n');
  if (!template.includes(LIST_LINE)) throw new Error(`_index.txt needs a line ${LIST_LINE}`);
  // the index is sent every request: a macro or template tag in it would run
  if (/\{\{|<%/.test(list)) throw new Error('a docs purpose line must not have macros (double braces) or EJS tags');
  return template.replace(LIST_LINE, list);
}

/**
 * A worldbook's folder: entry files and subfolders (the entries' folders), each folder in its own order.
 * A file's name is its entry's title and the extension its type (.txt is left off the title).
 */
function readEntries(dir: string, folder = ''): SourceEntry[] {
  return ordered(dir, f => !!extensionOf(f), true).flatMap(name => (fs.statSync(path.join(dir, name)).isDirectory()
    ? readEntries(path.join(dir, name), folder ? `${folder}/${name}` : name)
    : [entryFile(path.join(dir, name), folder, entryTitle(name))]));
}

function entryFile(file: string, folder: string, name: string): SourceEntry {
  const type = entryType(name);
  if (!isImageType(type)) return { folder, name, text: read(file) };
  return { folder, name, text: '', image: `data:${imageMime(type)};base64,${fs.readFileSync(file).toString('base64')}` };
}

export function readWorld(dir: string): WorldEntry[] {
  const files = readEntries(dir);
  const template = path.join(dir, '_index.txt');
  if (exists(template)) files.unshift({ folder: '', name: INDEX_NAME, text: indexText(read(template), files) });
  return files.map(({ folder, name, text, image }, i) => F.entryFromText(name, text, { uid: i, displayIndex: i, folder, image }));
}

export function readPreset(dir: string): Record<string, unknown> | null {
  if (!exists(dir)) return null;
  const params = exists(path.join(dir, 'parameters.yaml')) ? (YAML.parse(read(path.join(dir, 'parameters.yaml'))) ?? {}) : {};
  const prompts: PresetPrompt[] = [];
  const order: Array<{ identifier: string; enabled: boolean }> = [];
  for (const file of ordered(dir, '.txt')) {
    const source = read(path.join(dir, file));
    const { meta } = F.splitFile(source);
    let prompt: PresetPrompt, enabled: boolean;
    if (meta.marker) {
      const identifier = String(meta.marker);
      if (!(F.MARKERS as readonly string[]).includes(identifier)) throw new Error(`${file}: unknown marker ${identifier}; markers: ${F.MARKERS.join(', ')}`);
      ({ prompt, enabled } = F.promptFromText(stem(file), source, { identifier, name: stem(file), system_prompt: true, marker: true }));
    } else {
      ({ prompt, enabled } = F.promptFromText(stem(file), source));
      prompt.identifier = stableId(`prompt:${stem(file)}`);
    }
    prompts.push(prompt);
    order.push({ identifier: prompt.identifier, enabled });
  }
  return { ...params, prompts, prompt_order: [{ character_id: 100001, order }] };
}

export async function buildCard(): Promise<{ card: Record<string, any>; world: WorldEntry[]; preset: Record<string, unknown> | null }> {
  const cardDir = path.join(root, 'characters', NAME);
  const info = F.cardInfoFromText(read(path.join(cardDir, 'character.yaml')));
  const text = (file: string) => (exists(path.join(cardDir, file)) ? read(path.join(cardDir, file)) : '');
  const greetings = ordered(path.join(cardDir, 'greetings'), '.txt').map(f => read(path.join(cardDir, 'greetings', f)));
  const regexes: RegexScript[] = ordered(path.join(cardDir, 'regex'), '.txt')
    .map(f => F.regexFromText(stem(f), read(path.join(cardDir, 'regex', f)), { id: stableId(`regex:${stem(f)}`) }));
  const tools = F.scriptFromText('Lyra tools', F.joinFile({ info: "Lyra's tools (Read, Write, Edit, Glob, Grep, Bash and the rest). The source is examples/lyra/src/ in the myTavern repository" }, await bundleTools()));
  tools.id = stableId('script:Lyra tools');
  const scripts = [tools, ...ordered(path.join(cardDir, 'scripts'), '.js').map(f => {
    const s = F.scriptFromText(stem(f), read(path.join(cardDir, 'scripts', f)));
    s.id = stableId(`script:${stem(f)}`);
    return s;
  })];
  const worldName = info.worldbook || NAME;
  const world = readWorld(path.join(root, 'worldbooks', worldName));
  const data = {
    name: info.name || NAME,
    description: text('description.txt'),
    personality: '', scenario: '', mes_example: '', system_prompt: '', post_history_instructions: '',
    first_mes: greetings[0] ?? '',
    alternate_greetings: greetings.slice(1),
    creator_notes: text('creator_notes.txt'),
    tags: [],
    creator: info.creator ?? '',
    character_version: info.version ?? '',
    extensions: {
      talkativeness: '0.5', fav: false, world: worldName, depth_prompt: { prompt: '', depth: 4, role: 'system' },
      regex_scripts: regexes,
      tavern_helper: { scripts, variables: {} },
      // what a chat without messages shows in its middle (core/st/new-chat.ts)
      ...(exists(path.join(cardDir, 'new_chat.yaml')) ? { mytavern: { new_chat: YAML.parse(read(path.join(cardDir, 'new_chat.yaml'))) } } : {}),
    },
    character_book: convertWorldInfoToCharacterBook(worldName, world),
  };
  const card = {
    spec: 'chara_card_v3', spec_version: '3.0',
    name: data.name, description: data.description, personality: '', scenario: '', first_mes: data.first_mes, mes_example: '',
    creatorcomment: data.creator_notes, avatar: 'none', talkativeness: '0.5', fav: false, tags: [],
    data,
  };
  return { card, world, preset: readPreset(path.join(root, 'presets', NAME)) };
}

/** Write the card, its book and the preset into the default user's folder, replacing earlier builds. */
async function install(bundle: BuiltinBundle): Promise<void> {
  const { STData } = await import('../../src/server/stdata');
  const { DEFAULT_USER_HANDLE, moveToUserFolder } = await import('../../src/server/user-migration');
  const config = exists(path.join(repo, 'config.json')) ? JSON.parse(read(path.join(repo, 'config.json'))) : {};
  const dataDir = path.resolve(repo, config.dataDir ?? 'data');
  // a data folder from before user folders is moved first, as the server does when it starts
  moveToUserFolder(dataDir);
  const userRoot = path.join(dataDir, DEFAULT_USER_HANDLE);
  await installBundle(new STData(userRoot, path.join(userRoot, 'backups')), bundle);
  console.log(`Installed into ${userRoot}: the card ${NAME}.png, the worldbook ${bundle.card.data.extensions.world}${bundle.preset ? `, the preset ${NAME}` : ''}. Reload the page to use them`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { card, world, preset } = await buildCard();
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, `${NAME}.json`), JSON.stringify(card, null, 2));
  const chars = world.reduce((n, e) => n + (e.content?.length ?? 0), 0);
  console.log(`dist/${NAME}.json: worldbook ${world.length} entries, ${chars} characters; ${card.data.extensions.tavern_helper.scripts.length} scripts`);
  if (preset) {
    fs.writeFileSync(path.join(dist, `${NAME}-preset.json`), JSON.stringify(preset, null, 2));
    console.log(`dist/${NAME}-preset.json: ${(preset.prompts as unknown[]).length} prompts`);
  }
  // the card's picture: characters/Lyra/avatar.png (a 2:3 PNG, as SillyTavern's cards)
  const picture = path.join(root, 'characters', NAME, 'avatar.png');
  const bundle: BuiltinBundle = { name: NAME, card, world, preset, ...(exists(picture) ? { avatar: fs.readFileSync(picture).toString('base64') } : {}) };
  // npm run build: the copy the server installs on start (src/server/builtin.ts)
  if (process.argv.includes('--builtin')) {
    fs.mkdirSync(path.join(repo, 'dist/builtin'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'dist/builtin', `${NAME}.json`), JSON.stringify(bundle));
  }
  if (process.argv.includes('--install')) await install(bundle);
}
