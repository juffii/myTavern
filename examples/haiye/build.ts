/**
 * Build the example card 骇夜 from this folder, laid out like Lyra's (examples/lyra/build.ts, whose
 * readers it uses): characters/骇夜/…, worldbooks/骇夜/<folder>/<entry>, presets/骇夜·主持/<prompt>.txt.
 * The two scripts are bundled from src/: 骇夜·引擎 (src/engine-script.ts: the tools and macros) and
 * 骇夜·界面 (src/ui/index.ts: the HUD, the windows, the action list, the notices). The opening page
 * (src/opening/page.html) goes into the regex 骇夜·开局, which shows it in place of the greeting's
 * placeholder; four more regexes show the action list of a player's message as tags.
 * Output: dist/骇夜.json (the card, with its worldbook and scripts) and dist/骇夜·主持.json (the preset).
 * With --docs, also copies both to docs/public/examples/haiye/ for the docs site. With --install, writes
 * them into the default user's folder (data/default-user) now; reload the page afterwards.
 *
 *   npx tsx examples/haiye/build.ts [--docs] [--install]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { convertWorldInfoToCharacterBook } from '../../src/core/st/card';
import type { RegexScript } from '../../src/core/st/types';
import * as F from '../lyra/src/format';
import { readPreset, readWorld } from '../lyra/build';

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(root, '../..');
const NAME = '骇夜';
const PRESET = '骇夜·主持';

const stableId = (seed: string) => {
  const h = crypto.createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const exists = (file: string) => fs.existsSync(file);
const files = (dir: string, ext: string) => (exists(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(ext)).sort() : []);

/** The greeting's placeholder, which the regex 骇夜·开局 replaces with the opening page. */
export const OPENING = '[骇夜·开局]';

/** A regex that only changes what is shown (the prompt keeps the text). placement: 1 the player's input, 2 the AI's output. */
function displayRegex(name: string, find: string, replace: string, placement: number): RegexScript {
  return {
    id: stableId(`regex:${name}`), scriptName: name, findRegex: find, replaceString: replace, trimStrings: [],
    placement: [placement], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true,
    substituteRegex: 0, minDepth: null, maxDepth: null,
  };
}

function regexScripts(): RegexScript[] {
  const page = read(path.join(root, 'src/opening/page.html')).trim();
  // a replacement expands {{macros}}, $1 and $<name>: the page must have none
  if (/\{\{|\$\d|\$</.test(page)) throw new Error('src/opening/page.html: no "{{", "$" before a digit or "<" in a regex replacement');
  if (page.includes('```')) throw new Error('src/opening/page.html: no ``` inside the code block');
  // the message decodes entities before Tavern Helper draws the page
  if (/&(#\d+|[a-z]+);/i.test(page)) throw new Error('src/opening/page.html: no HTML entities (they are decoded on the way into the message)');
  return [
    displayRegex('骇夜·开局', `/${OPENING.replace(/[[\]]/g, '\\$&')}/g`, `\`\`\`html\n${page}\n\`\`\``, 2),
    // the action list in a player's message: each line a tag, the block a row under the text
    displayRegex('骇夜·行动·一项', '/^▸ ?(.+)$/gm', '<span class="hy-act">$1</span>', 1),
    displayRegex('骇夜·行动·已办', '/^✓ ?(.+)$/gm', '<span class="hy-act hy-done">✓ $1</span>', 1),
    displayRegex('骇夜·行动·开头', '/<行动>\\s*/g', '<div class="hy-acts"><b>行动</b>', 1),
    displayRegex('骇夜·行动·结尾', '/\\s*<\\/行动>/g', '</div>', 1),
  ];
}

async function bundle(entry: string, title: string): Promise<string> {
  const out = await build({
    entryPoints: [path.join(root, entry)],
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', write: false, charset: 'utf8', legalComments: 'none',
    banner: { js: `// ${title}, built by examples/haiye/build.ts in the myTavern repository; the source is examples/haiye/src/` },
    logLevel: 'warning',
  });
  return out.outputFiles[0].text;
}

async function script(name: string, entry: string, meta: Record<string, unknown>) {
  const s = F.scriptFromText(name, F.joinFile(meta, await bundle(entry, name)));
  s.id = stableId(`script:${name}`);
  return s;
}

export async function buildCard() {
  const cardDir = path.join(root, 'characters', NAME);
  const info = F.cardInfoFromText(read(path.join(cardDir, 'character.yaml')));
  const text = (file: string) => (exists(path.join(cardDir, file)) ? read(path.join(cardDir, file)) : '');
  const greetings = files(path.join(cardDir, 'greetings'), '.txt').map(f => read(path.join(cardDir, 'greetings', f)));
  const regexes = regexScripts();
  const scripts = [
    await script('骇夜·引擎', 'src/engine-script.ts', { info: '骇夜的四个工具（判定、变动、查阅、抉择）和三个宏（{{骇夜角色}}、{{骇夜导演}}、{{骇夜状态}}）。源码在 myTavern 仓库的 examples/haiye/src/' }),
    await script('骇夜·界面', 'src/ui/index.ts', { info: '骇夜的左上角小地图和五个浮动面板（角色、地图、物品、线索、记录）、售卖机、输入框上方的行动列表、结算单和退房；也替第一条消息里的开局页建角色。源码在 myTavern 仓库的 examples/haiye/src/ui/' }),
  ];
  const worldName = info.worldbook || NAME;
  const world = readWorld(path.join(root, 'worldbooks', worldName));
  const data = {
    name: info.name || NAME,
    description: text('description.txt'),
    personality: '', scenario: '', mes_example: '', system_prompt: '', post_history_instructions: '',
    first_mes: greetings[0] ?? '',
    alternate_greetings: greetings.slice(1),
    creator_notes: text('creator_notes.txt'),
    tags: ['无限流', '规则怪谈', '恐怖', '示例'],
    creator: info.creator ?? '',
    character_version: info.version ?? '',
    extensions: {
      talkativeness: '0.5', fav: false, world: worldName, depth_prompt: { prompt: '', depth: 4, role: 'system' },
      regex_scripts: regexes,
      tavern_helper: { scripts, variables: {} },
    },
    character_book: convertWorldInfoToCharacterBook(worldName, world),
  };
  const card = {
    spec: 'chara_card_v3', spec_version: '3.0',
    name: data.name, description: data.description, personality: '', scenario: '', first_mes: data.first_mes, mes_example: '',
    creatorcomment: data.creator_notes, avatar: 'none', talkativeness: '0.5', fav: false, tags: data.tags,
    data,
  };
  return { card, world, preset: readPreset(path.join(root, 'presets', PRESET)) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { card, world, preset } = await buildCard();
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  const cardJson = JSON.stringify(card, null, 2), presetJson = JSON.stringify(preset, null, 2);
  fs.writeFileSync(path.join(dist, `${NAME}.json`), cardJson);
  fs.writeFileSync(path.join(dist, `${PRESET}.json`), presetJson);
  const chars = world.reduce((n, e) => n + (e.content?.length ?? 0), 0);
  console.log(`dist/${NAME}.json: worldbook ${world.length} entries, ${chars} characters; scripts ${card.data.extensions.tavern_helper.scripts.map(s => `${s.name} ${s.content.length}`).join(', ')}`);
  console.log(`dist/${PRESET}.json: ${(preset?.prompts as unknown[]).length} prompts`);
  if (process.argv.includes('--docs')) {
    const out = path.join(repo, 'docs/public/examples/haiye');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `${NAME}.json`), cardJson);
    fs.writeFileSync(path.join(out, `${PRESET}.json`), presetJson);
    console.log(`copied to ${path.relative(repo, out)}`);
  }
  if (process.argv.includes('--install')) {
    const { STData } = await import('../../src/server/stdata');
    const { DEFAULT_USER_HANDLE, moveToUserFolder } = await import('../../src/server/user-migration');
    const { installBundle } = await import('../../src/server/builtin');
    const config = exists(path.join(repo, 'config.json')) ? JSON.parse(read(path.join(repo, 'config.json'))) : {};
    const dataDir = path.resolve(repo, config.dataDir ?? 'data');
    moveToUserFolder(dataDir);
    const userRoot = path.join(dataDir, DEFAULT_USER_HANDLE);
    const lib = new STData(userRoot, path.join(userRoot, 'backups'));
    await installBundle(lib, { name: NAME, card, world, preset: null });
    await lib.savePreset(PRESET, preset as never);
    console.log(`Installed into ${userRoot}: the card ${NAME}, the worldbook ${NAME}, the preset ${PRESET}. Reload the page to use them`);
  }
}
