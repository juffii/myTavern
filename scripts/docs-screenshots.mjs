// The screenshots of the docs site, made again from the current UI: docs/public/screenshots/<zh|en>/<name>.png.
//
//   npm run docs:screenshots                  every picture, in Chinese and English
//   npm run docs:screenshots -- --build       build the page first (also done when the build folder is missing)
//   npm run docs:screenshots -- --lang en     one language
//   npm run docs:screenshots -- --only chat,lyra
//
// Each language runs its own myTavern server on a free port, with a throwaway data folder under
// data/docs-shots/ that holds the example data written below (a character card, a persona, a worldbook, a
// short chat and a small extension that gives the AI two tools). The built-in Lyra is installed by the
// server, as on a fresh install. Replies come from the offline mock connection, so no API key or network is
// needed. The login page's picture comes from a second server of its own, with user accounts on and two
// example users. The page is built into data/docs-shots/web, leaving dist/web alone. The browser is the installed
// Chrome or Edge (BROWSER_EXECUTABLE to choose another), as for the browser tests.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';

const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
process.chdir(repo);
const { STData } = await import('../src/server/stdata.ts');
const { normalizeCard, normalizeWorldEntry } = await import('../src/core/st/card.ts');
// Tavern Helper is a third-party extension, installed from Git; as for the browser tests, it is copied from a
// SillyTavern install on this computer (ST_EXTENSIONS_DIR, or ../SillyTavern), and without one Lyra is left out
const { UPSTREAM, hasUpstream, installUpstream } = await import('../tests/browser/upstream.mjs');

const argv = process.argv.slice(2);
const option = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const LANGS = (option('--lang') ?? 'zh,en').split(',');
const ONLY = option('--only')?.split(',');
const work = path.join(repo, 'data', 'docs-shots');
const webDir = path.join(work, 'web');
const outRoot = path.join(repo, 'docs', 'public', 'screenshots');
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

// ---------------------------------------------------------------------------------------------------------
// The example data, one set per language
// ---------------------------------------------------------------------------------------------------------

const TEXT = {
  zh: {
    locale: 'zh-CN',
    language: 'zh-cn',
    // the login page's two users (with user accounts): the default user, and one with a password
    login: { owner: '阿远', other: '小林' },
    char: {
      name: '米拉',
      description: '{{char}} 是港口小镇灯塔湾的制图师，二十多岁，短发，袖口总沾着墨水。她熟悉镇上每一条小路和附近海岸的潮水，说话直接，偶尔带点玩笑。',
      personality: '直率、细心、爱开玩笑',
      scenario: '{{user}} 刚到灯塔湾，走进了米拉的制图铺。',
      first_mes: '*米拉把一张还没画完的海图摊在桌上，用铅笔压住被风掀起的一角，抬头看你。*\n\n“又来了个问路的？说吧，你想去灯塔湾的哪儿？”',
      tags: ['示例', '奇幻'],
      creator: 'myTavern',
      creator_notes: 'myTavern 文档截图用的示例角色。',
    },
    persona: { name: '阿远', description: '{{user}} 是一个刚到灯塔湾的旅人，背着相机，喜欢在海边收集小东西。' },
    world: '灯塔湾',
    entries: [
      { comment: '灯塔湾', constant: true, content: '灯塔湾是一个建在海湾北岸的小镇，镇子东头的白色灯塔已经有一百多年。镇上的人以捕鱼和修船为生。' },
      { comment: '旧码头', key: ['旧码头', '码头'], content: '旧码头在镇子西边，木栈桥有一半已经废弃。去北礁石滩要从旧码头沿海堤往北走，大约一个小时。' },
      { comment: '北礁石滩', key: ['礁石滩', '海玻璃'], content: '北礁石滩只在退潮时露出来，石缝里常能捡到被海水磨圆的海玻璃，绿色的最多。涨潮很快，礁石根部的海藻浮起来时就该往回走了。' },
      { comment: '渔市', key: ['渔市', '市场'], content: '渔市每天清晨在灯塔下的空地上开张，太阳升高后就散了。' },
    ],
    history: [
      ['user', '我想去北边的礁石滩看看，听说那里能捡到海玻璃。'],
      ['char', '*她用铅笔在海图北侧点了点。*\n\n“礁石滩啊，海玻璃确实有，绿色的最多。不过那片滩只有退潮的时候才露出来，路也得从旧码头绕过去。”'],
    ],
    ask: '那今天下午去来得及吗？',
    say: '*米拉翻开桌角那本磨旧的潮汐簿。*\n\n“我先查一下今天的潮水。”',
    tide: { place: '北礁石滩', date: '今天' },
    tideResult: '北礁石滩 · 今天\n最低潮：15:40（水位 0.3 米）\n开始涨潮：17:10\n日落：18:05',
    after: '“三点四十退到最低，五点十分开始涨。你两点半从旧码头出发，路上一个钟头，到了还有一个多小时可以慢慢找。”\n\n*她在海图上画了一条虚线。*“记住，看到礁石根部的海藻浮起来，就往回走。”',
    noteAsk: '帮我把礁石滩的潮水时间记到世界书里，下次就不用再查了。',
    note: { title: '北礁石滩的潮水', keys: ['潮水', '涨潮'], content: '今天北礁石滩 15:40 最低潮，17:10 开始涨潮。从旧码头出发步行约一小时。' },
    noteAfter: '*米拉在潮汐簿上折了个角。*“记下了。下次你再问礁石滩，我就不用翻书了。”',
    lyraAsk: '世界书里的条目怎样按关键词触发？',
    lyraSay: '我先读一下文档里讲条目激活的那一页。',
    lyraAfter: '关键词条目（绿灯）在扫描到的文字里出现任意一个「主要关键字」时激活。关键字可以是普通文字，也可以写成 `/pattern/flags` 形式的正则表达式。\n\n扫描看的是最近的几条消息，条数由「扫描深度」决定，可以全局设置，也可以在条目里单独设置。需要更多条件时，用「可选过滤器」加上次要关键字：「与任意」要求其中至少一个也出现，「与所有」要求全部出现。打开「递归扫描」后，已激活条目的内容也会再被扫描，从而激活更多条目。',
  },
  en: {
    locale: 'en-US',
    language: 'en',
    login: { owner: 'Ren', other: 'Lin' },
    char: {
      name: 'Mira',
      description: '{{char}} is the mapmaker of Lanternbay, a small harbour town. She is in her twenties, keeps her hair short and always has ink on her cuffs. She knows every lane in town and the tides along the coast, speaks plainly and likes a joke.',
      personality: 'Direct, careful, playful',
      scenario: '{{user}} has just arrived in Lanternbay and walks into Mira\'s map shop.',
      first_mes: '*Mira spreads an unfinished sea chart across the table, pins a corner the wind keeps lifting with her pencil, and looks up at you.*\n\n"Another one asking the way? Go on, where in Lanternbay do you want to go?"',
      tags: ['Example', 'Fantasy'],
      creator: 'myTavern',
      creator_notes: 'Example character for the myTavern docs screenshots.',
    },
    persona: { name: 'Ren', description: '{{user}} is a traveller who has just arrived in Lanternbay, carries a camera and likes collecting small things by the sea.' },
    world: 'Lanternbay',
    entries: [
      { comment: 'Lanternbay', constant: true, content: 'Lanternbay is a small town on the north shore of a bay. The white lighthouse at the east end of town is more than a hundred years old. People here live from fishing and mending boats.' },
      { comment: 'Old pier', key: ['old pier', 'pier'], content: 'The old pier lies west of town; half of its boardwalk is no longer used. The way to the North Reef runs from the old pier along the sea wall, about an hour on foot.' },
      { comment: 'North Reef', key: ['reef', 'sea glass'], content: 'The North Reef only shows at low tide. Sea glass worn smooth by the water collects between the rocks, green most of all. The tide comes in fast: when the weed at the foot of the rocks starts to float, it is time to head back.' },
      { comment: 'Fish market', key: ['fish market', 'market'], content: 'The fish market opens every morning on the square below the lighthouse and packs up once the sun is high.' },
    ],
    history: [
      ['user', 'I\'d like to see the reef up north. I heard you can find sea glass there.'],
      ['char', '*She taps the north edge of the chart with her pencil.*\n\n"The reef, huh. There\'s sea glass all right, mostly green. But it only shows at low tide, and you have to go round by the old pier."'],
    ],
    ask: 'Can I still make it this afternoon?',
    say: '*Mira opens the worn tide book on the corner of the table.*\n\n"Let me check today\'s tides first."',
    tide: { place: 'North Reef', date: 'today' },
    tideResult: 'North Reef · today\nLow tide: 15:40 (0.3 m)\nTide turns: 17:10\nSunset: 18:05',
    after: '"Lowest at twenty to four, and it turns at ten past five. Leave the old pier at half past two, it\'s an hour\'s walk, and you\'ll have more than an hour to look around."\n\n*She draws a dotted line across the chart.* "And remember: once the weed at the foot of the rocks starts to float, head back."',
    noteAsk: 'Could you note the reef\'s tide times in the worldbook, so we don\'t have to look them up again?',
    note: { title: 'North Reef tides', keys: ['tide', 'high tide'], content: 'Today the North Reef is at its lowest at 15:40 and the tide turns at 17:10. About an hour on foot from the old pier.' },
    noteAfter: '*Mira folds down a corner of the tide book.* "Noted. Next time you ask about the reef, I won\'t have to look it up."',
    lyraAsk: 'How do worldbook entries trigger on keywords?',
    lyraSay: 'Let me read the page of the docs about entry activation first.',
    lyraAfter: 'A selective entry (green) activates when any one of its Primary Keywords appears in the scanned text. A keyword is plain text, or a regular expression written as `/pattern/flags`.\n\nThe scan looks at the last few messages, as many as the Scan Depth says, set globally or per entry. For more conditions, the Optional Filter adds secondary keywords: AND ANY requires at least one of them as well, AND ALL requires all of them. With Recursive Scan on, the content of activated entries is scanned again and can activate further entries.',
  },
};

const EXTENSION = 'harbor-tools';

/** The extension's code: a tide table (reads nothing of myTavern's) and a note in the chat's worldbook (asks first). */
const extensionCode = L => `
const ctx = SillyTavern.getContext();
ctx.registerFunctionTool({
  name: 'check_tide',
  displayName: 'Tide table',
  description: 'Look up the tide times of a place on the coast near Lanternbay for a day.',
  parameters: { type: 'object', properties: { place: { type: 'string' }, date: { type: 'string' } }, required: ['place'] },
  action: async () => ${JSON.stringify(L.tideResult)},
});
ctx.registerFunctionTool({
  name: 'save_note',
  displayName: 'Save note',
  description: 'Save a note as an entry of the worldbook of this chat\\'s character.',
  parameters: { type: 'object', properties: { title: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } }, content: { type: 'string' } }, required: ['title', 'content'] },
  action: async ({ title, keys, content }) => {
    const c = SillyTavern.getContext();
    const name = c.characters[c.characterId]?.data?.extensions?.world;
    const book = structuredClone(await c.loadWorldInfo(name));
    const uids = Object.keys(book.entries).map(Number);
    const uid = Math.max(-1, ...uids) + 1;
    const model = book.entries[uids.find(u => !book.entries[u].constant)];
    book.entries[uid] = { ...model, uid, displayIndex: uid, comment: title, key: keys ?? [], content, constant: false, order: 100 };
    await c.saveWorldInfo(name, book);
    return 'Saved the entry "' + title + '" in the worldbook ' + name + '.';
  },
});
`;

// pictures for the example character and persona, drawn here so that nothing comes from elsewhere
const MIRA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d3557"/><stop offset="0.6" stop-color="#457b9d"/><stop offset="1" stop-color="#f4a261"/></linearGradient>
    <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a6f97"/><stop offset="1" stop-color="#013a63"/></linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#sky)"/>
  <circle cx="300" cy="330" r="46" fill="#ffd6a5" opacity="0.9"/>
  <rect y="380" width="400" height="220" fill="url(#sea)"/>
  <path d="M0 395 Q50 385 100 395 T200 395 T300 395 T400 395" stroke="#a9d6e5" stroke-width="3" fill="none" opacity="0.6"/>
  <path d="M0 440 Q50 430 100 440 T200 440 T300 440 T400 440" stroke="#a9d6e5" stroke-width="2" fill="none" opacity="0.4"/>
  <polygon points="40,600 70,330 130,330 160,600" fill="#3d405b"/>
  <polygon points="150,600 175,420 400,420 400,600" fill="#2b2d42"/>
  <polygon points="82,330 118,330 112,190 88,190" fill="#f1faee"/>
  <rect x="84" y="235" width="32" height="18" fill="#e63946"/>
  <rect x="86" y="290" width="28" height="18" fill="#e63946"/>
  <rect x="80" y="160" width="40" height="30" fill="#ffe66d"/>
  <polygon points="76,160 124,160 100,128" fill="#e63946"/>
  <polygon points="120,175 400,120 400,230" fill="#ffe66d" opacity="0.25"/>
  <circle cx="60" cy="70" r="2" fill="#fff"/><circle cx="160" cy="40" r="1.5" fill="#fff"/><circle cx="250" cy="90" r="2" fill="#fff"/><circle cx="350" cy="50" r="1.5" fill="#fff"/>
</svg>`;
const PERSONA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#90be6d"/><stop offset="1" stop-color="#277da1"/></linearGradient></defs>
  <rect width="400" height="400" fill="url(#g)"/>
  <circle cx="200" cy="200" r="120" fill="none" stroke="#f8f9fa" stroke-width="14"/>
  <polygon points="200,95 228,200 200,305 172,200" fill="#f8f9fa"/>
  <polygon points="200,95 228,200 172,200" fill="#f94144"/>
  <circle cx="200" cy="200" r="14" fill="#277da1"/>
</svg>`;

/** The example data in a fresh myTavern library, with the extension installed. */
async function writeFixture(dir, L) {
  const appDir = path.join(dir, 'app');
  // the default user's folder (data/default-user), laid out as a SillyTavern user directory
  const userDir = path.join(appDir, 'default-user');
  const lib = new STData(userDir);
  const png = svg => sharp(Buffer.from(svg)).png().toBuffer();
  const avatar = await lib.createCharacter(normalizeCard({ ...L.char, extensions: { world: L.world } }, `${L.char.name}.png`), await png(MIRA_SVG));
  await lib.saveWorld(L.world, { entries: Object.fromEntries(L.entries.map((e, uid) => [uid, normalizeWorldEntry({ uid, order: 100 + uid * 10, ...e }, uid)])) });
  const personaFile = await lib.saveUserAvatar('persona.png', await png(PERSONA_SVG));
  const ext = path.join(userDir, 'extensions', EXTENSION);
  fs.mkdirSync(ext, { recursive: true });
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({ display_name: 'Harbor Tools', js: 'index.js', author: 'myTavern docs', version: '1.0.0' }, null, 2));
  fs.writeFileSync(path.join(ext, 'index.js'), extensionCode(L));
  const tavernHelper = hasUpstream(UPSTREAM.tavernHelper);
  if (tavernHelper) installUpstream(appDir, UPSTREAM.tavernHelper);
  // an empty SillyTavern folder: this myTavern runs on its own
  fs.mkdirSync(path.join(dir, 'st'), { recursive: true });
  return { appDir, stDir: path.join(dir, 'st'), avatar, personaFile, tavernHelper };
}

// ---------------------------------------------------------------------------------------------------------
// Build, server, browser
// ---------------------------------------------------------------------------------------------------------

function build() {
  console.log('Building the page into data/docs-shots/web …');
  // an absolute folder: Vite's root is src/web, which a relative one would be read against
  const run = spawnSync(process.execPath, [path.join(repo, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', webDir, '--emptyOutDir', '--logLevel', 'warn'], { stdio: 'inherit' });
  if (run.status !== 0) throw new Error('The page build failed');
}

function buildLyra() {
  console.log('Building the built-in Lyra into dist/builtin …');
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'examples/lyra/build.ts', '--builtin'], { stdio: 'inherit' });
  if (run.status !== 0) throw new Error('Building Lyra failed');
}

function startServer(fixture, extraEnv = {}) {
  // nothing of this computer's own myTavern: its config file, data folder, password or SillyTavern folder
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MYTAVERN_|ST_)/.test(k)));
  Object.assign(env, {
    ST_DATA_DIR: fixture.stDir,
    MYTAVERN_DATA_DIR: fixture.appDir,
    MYTAVERN_CONFIG: path.join(fixture.appDir, 'config.json'),
    MYTAVERN_WEB_DIR: webDir,
    MYTAVERN_PORT: '0',
    MYTAVERN_AUTH: 'off',
    MYTAVERN_LOG: 'off',
    ...extraEnv,
  });
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  let log = '';
  child.stderr.on('data', b => { log += b; });
  const url = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`The server did not start in time\n${log}`)), 30000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`The server exited (${code})\n${log}`)); });
    child.stdout.on('data', b => {
      const m = String(b).match(/server on (http:\/\/[^\s]+)/);
      if (m) { clearTimeout(timeout); resolve(m[1]); }
    });
  });
  return { child, url };
}

const executablePath = process.env.BROWSER_EXECUTABLE || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => fs.existsSync(p));

// ---------------------------------------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------------------------------------

const written = [];
async function save(page, lang, name, options = {}) {
  if (ONLY && !ONLY.includes(name)) return;
  // passing notices ("Invoking tool …") are not part of the picture
  await page.evaluate(() => { window.toastr?.clear(); document.querySelector('#toast-container')?.remove(); return document.fonts.ready; });
  // no hover highlight on the icon clicked last
  await page.mouse.move(4, (page.viewportSize()?.height ?? 600) / 2);
  await page.waitForTimeout(300);
  // a desktop picture holds what is on show (the chat column, an open panel, a floating window) and not the
  // empty screen beside it, which would be half the picture
  const clip = options.clip ?? await page.evaluate(() => {
    if (innerWidth < 700) return null;
    const shown = el => {
      const r = el.getBoundingClientRect(), style = getComputedStyle(el);
      return r.width > 40 && r.height > 40 && r.right > 0 && r.left < innerWidth && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0 ? r : null;
    };
    const rects = [...document.querySelectorAll('#sheld, #top-settings-holder, .drawer-content.openDrawer')].map(shown).filter(Boolean);
    for (const el of document.querySelectorAll('body > *, body > * > *')) {
      if (getComputedStyle(el).position !== 'fixed' && !(el instanceof HTMLDialogElement && el.open)) continue;
      const r = shown(el);
      if (r && r.width < innerWidth - 2) rects.push(r);
    }
    if (!rects.length) return null;
    const left = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left))) - 16), right = Math.min(innerWidth, Math.ceil(Math.max(...rects.map(r => r.right))) + 16);
    return { x: left, y: 0, width: right - left, height: innerHeight };
  });
  const raw = await page.screenshot({ type: 'png', ...options, ...(clip ? { clip } : {}) });
  const file = path.join(outRoot, lang, `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // a palette PNG: a fraction of the size of the full-colour one, the same to the eye for a UI
  await sharp(raw).png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 }).toFile(file);
  written.push({ file: path.relative(repo, file), size: fs.statSync(file).size });
  console.log(`  ${lang}/${name}.png ${Math.round(fs.statSync(file).size / 1024)} KB`);
}

const wanted = (...names) => !ONLY || names.some(n => ONLY.includes(n));

/** In the page: the user's words stay in the chat, and the mock connection receives its script for them. */
function scriptReplies(scripts) {
  const c = window.SillyTavern.getContext();
  window.__docsScripts = { ...window.__docsScripts, ...scripts };
  if (window.__docsHooked) return;
  window.__docsHooked = true;
  c.eventSource.on(c.eventTypes.CHAT_COMPLETION_SETTINGS_READY, data => {
    for (const m of data.messages) {
      const said = typeof m.content === 'string' ? window.__docsScripts[m.content.trim()] : undefined;
      if (m.role === 'user' && said) m.content = said;
    }
  });
}

/**
 * In the page: the reply's last part, after its tool calls. The mock connection's own words there are a fixed
 * test sentence; the example's words replace them. A user message of this run shows the persona's picture
 * through the URL the chat file names for it; when this server does not serve that URL, the message is left to
 * show the current persona's picture, as the messages written before it do.
 */
async function writeLastReply(text) {
  const c = window.SillyTavern.getContext();
  const last = c.chat.at(-1);
  last.mes = text;
  if (last.swipes) last.swipes[last.swipe_id ?? 0] = text;
  for (const m of c.chat) {
    if (!m.is_user || !String(m.force_avatar ?? '').startsWith('User Avatars/')) continue;
    const res = await fetch(`/${encodeURI(m.force_avatar)}`, { method: 'HEAD' });
    if (!/^image\//.test(res.headers.get('content-type') ?? '')) delete m.force_avatar;
  }
  await c.saveChat();
  await c.reloadCurrentChat();
}

async function shoot(browser, lang) {
  const L = TEXT[lang];
  const dir = fs.mkdtempSync(path.join(work, `run-${lang}-`));
  const fixture = await writeFixture(dir, L);
  const server = startServer(fixture);
  let context;
  try {
    const url = await server.url;
    const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
    if (path.resolve(bootstrap.st?.dir ?? '') !== path.resolve(fixture.stDir)) throw new Error('Refusing to go on: the server does not use the fixture');
    const settings = await fetch(`${url}/api/settings`).then(r => r.json());
    const th = settings.extensionSettings?.tavern_helper ?? {};
    await fetch(`${url}/api/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personas: [{ avatar: fixture.personaFile, name: L.persona.name, description: L.persona.description }],
        personaAvatar: fixture.personaFile,
        // the extension may read the worldbook it notes into; changing it is asked
        // and Lyra may read her own worldbook, the docs
        appPermissions: {
          [`extension:${EXTENSION}`]: { name: EXTENSION, grants: [{ kind: 'world', name: L.world, access: 'read' }] },
          'character:Lyra.png': { name: 'Lyra', grants: [{ kind: 'world', name: 'Lyra', access: 'read' }] },
        },
        // no background summary job writing into the chat while the pictures are taken
        extensionSettings: {
          ...settings.extensionSettings,
          context_manager: { ...settings.extensionSettings?.context_manager, compression: { enabled: false } },
          // Tavern Helper's scripts on, as its first start in SillyTavern leaves them (Lyra's card is trusted by the server)
          ...(fixture.tavernHelper ? { tavern_helper: { ...th, script: { ...th.script, enabled: { ...th.script?.enabled, global: true } } } } : {}),
        },
      }),
    });

    context = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 2, locale: L.locale, colorScheme: 'dark' });
    await context.addInitScript(language => { localStorage.setItem('language', language); }, L.language);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length >= 2, null, { timeout: 30000 });
    await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'check_tide'), null, { timeout: 30000 });

    await page.evaluate(scriptReplies, {
      [L.ask]: `[[mock-say ${L.say}]] [[mock-tool check_tide ${JSON.stringify(L.tide)}]]`,
      [L.noteAsk]: `[[mock-tool save_note ${JSON.stringify(L.note)}]]`,
    });

    // the chat with the example character: the greeting and the earlier turn as written
    await page.evaluate(async ({ name, history }) => {
      const c = window.SillyTavern.getContext();
      await c.selectCharacterById(c.characters.findIndex(x => x.name === name));
      for (const [who, mes] of history) c.chat.push({ name: who === 'user' ? c.name1 : c.name2, is_user: who === 'user', mes, send_date: Date.now(), extra: {} });
      await c.saveChat();
      await c.reloadCurrentChat();
    }, { name: L.char.name, history: L.history });

    const idle = () => page.waitForFunction(() => !document.body.classList.contains('mt-generating'), null, { timeout: 30000 });
    const send = async text => {
      await page.locator('#send_textarea').fill(text);
      await page.locator('#send_but').click();
    };

    // a reply that calls a tool, reads the result and goes on
    await send(L.ask);
    await idle();
    await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.extra?.tool_invocations?.length));
    await page.evaluate(writeLastReply, L.after);
    await page.waitForTimeout(500);
    // open the tool call
    for (const s of await page.locator('#chat .mt_process > summary').all()) await s.click();
    await page.waitForTimeout(300);
    await save(page, lang, 'chat');

    // the permission prompt: a tool of the extension wants to change the worldbook
    await send(L.noteAsk);
    const panel = page.locator('#mt-approval');
    await panel.waitFor({ timeout: 30000 });
    await page.waitForTimeout(500);
    await save(page, lang, 'permission');
    await panel.locator('[data-choice="mytavern:allow"]').click();
    await idle();
    await page.evaluate(writeLastReply, L.noteAfter);

    // panels
    const drawer = async (icon, name, then) => {
      await page.locator(icon).click();
      await page.waitForTimeout(800);
      if (then) await then();
      await save(page, lang, name);
      await page.locator(icon).click();
      await page.waitForTimeout(500);
    };
    await drawer('#rightNavDrawerIcon', 'characters');
    await drawer('#API-status-top', 'connections', async () => {
      // the mock connection, connected
      await page.locator('#api_button_openai').click();
      await page.waitForTimeout(1500);
    });
    await drawer('#WIDrawerIcon', 'world-info', async () => {
      await page.locator(`.mt-wi-tree-row[title="${L.world}"]`).click();
      await page.waitForTimeout(800);
    });
    if (wanted('context')) {
      await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/ctx-open occupancy'));
      await page.waitForTimeout(2500);
      await save(page, lang, 'context');
      await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/ctx-open occupancy'));
      await page.keyboard.press('Escape');
      await page.reload();
      await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length >= 2, null, { timeout: 30000 });
    }

    // Lyra: her tools are a Tavern Helper script, so she works only where Tavern Helper is installed
    if (wanted('lyra') && fixture.tavernHelper) {
      await page.evaluate(scriptReplies, { [L.lyraAsk]: `[[mock-say ${L.lyraSay}]] [[mock-tool Read ${JSON.stringify({ file_path: 'worldbooks/Lyra/Usage/World Info/Entries and activation.md' })}]]` });
      // with her own preset, as her docs say
      await page.evaluate(async () => {
        const c = window.SillyTavern.getContext();
        await c.executeSlashCommandsWithOptions('/preset Lyra');
        await c.selectCharacterById(c.characters.findIndex(x => x.name === 'Lyra'));
      });
      await page.waitForTimeout(1000);
      await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'Read'), null, { timeout: 30000 });
      await send(L.lyraAsk);
      await idle();
      await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.extra?.tool_invocations?.length), null, { timeout: 30000 });
      await page.evaluate(writeLastReply, L.lyraAfter);
      await page.waitForTimeout(800);
      await save(page, lang, 'lyra');
    } else if (wanted('lyra')) console.log('  lyra: left out, Tavern Helper was not found (set ST_EXTENSIONS_DIR to a SillyTavern extensions folder that has JS-Slash-Runner)');

    if (errors.length) console.log('Page errors:', errors);

    // the chat on a phone
    if (wanted('chat-phone')) {
      const phone = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: L.locale, colorScheme: 'dark' });
      try {
        await phone.addInitScript(language => { localStorage.setItem('language', language); }, L.language);
        const p = await phone.newPage();
        await p.goto(url);
        await p.waitForFunction(() => window.SillyTavern?.getContext().characters?.length >= 2, null, { timeout: 30000 });
        await p.evaluate(async name => {
          const c = window.SillyTavern.getContext();
          await c.selectCharacterById(c.characters.findIndex(x => x.name === name));
        }, L.char.name);
        await p.waitForTimeout(1500);
        const first = p.locator('#chat .mt_process > summary').first();
        await first.click();
        await p.waitForTimeout(300);
        // the tool call in the middle of the screen, the words before it above
        await first.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await p.evaluate(() => { document.querySelector('#chat').scrollTop += 120; });
        await p.waitForTimeout(500);
        await save(p, lang, 'chat-phone');
      } finally { await phone.close().catch(() => {}); }
    }
  } finally {
    await context?.close().catch(() => {});
    server.child.kill();
    await new Promise(r => server.child.exitCode !== null ? r() : server.child.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
}

/**
 * The login page, on a server of its own with user accounts: the default user (the owner, under the example
 * persona's name and picture) and a second user with a password, whose tile is chosen.
 */
async function shootLogin(browser, lang) {
  if (!wanted('login')) return;
  const L = TEXT[lang];
  const dir = fs.mkdtempSync(path.join(work, `run-login-${lang}-`));
  const fixture = { stDir: path.join(dir, 'st'), appDir: path.join(dir, 'app') };
  for (const d of Object.values(fixture)) fs.mkdirSync(d, { recursive: true });
  const server = startServer(fixture, { MYTAVERN_ACCOUNTS: '1' });
  let context;
  try {
    const url = await server.url;
    // the only user, without a password, is signed in by /login; it names itself and adds the other
    const signIn = await fetch(`${url}/login`, { redirect: 'manual' });
    const cookie = signIn.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const post = async (route, body) => {
      const res = await fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`${route}: ${res.status} ${await res.text()}`);
    };
    const picture = async svg => `data:image/png;base64,${(await sharp(Buffer.from(svg)).resize(256, 256, { fit: 'cover' }).png().toBuffer()).toString('base64')}`;
    await post('/api/users/change-name', { handle: 'default-user', name: L.login.owner });
    await post('/api/users/change-avatar', { handle: 'default-user', avatar: await picture(PERSONA_SVG) });
    await post('/api/users/create', { handle: 'lin', name: L.login.other, password: 'docs-example' });
    await post('/api/users/change-avatar', { handle: 'lin', avatar: await picture(MIRA_SVG) });

    context = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 2, locale: L.locale, colorScheme: 'dark' });
    await context.addInitScript(language => { localStorage.setItem('language', language); }, L.language);
    const page = await context.newPage();
    await page.goto(`${url}/login`);
    await page.locator('#userList .userSelect').nth(1).waitFor();
    await page.locator('#userList .userSelect[data-handle="lin"]').click();
    await page.locator('#passwordEntryBlock').waitFor();
    await page.evaluate(() => document.activeElement?.blur());
    // the dialog and a margin of the page around it
    const box = await page.locator('#dialogue_popup').boundingBox();
    const margin = 48;
    const clip = { x: Math.max(0, box.x - margin), y: Math.max(0, box.y - margin), width: box.width + 2 * margin, height: box.height + 2 * margin };
    await save(page, lang, 'login', { clip });
  } finally {
    await context?.close().catch(() => {});
    server.child.kill();
    await new Promise(r => server.child.exitCode !== null ? r() : server.child.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
}

// ---------------------------------------------------------------------------------------------------------

fs.mkdirSync(work, { recursive: true });
// runs that were stopped before they cleaned up
for (const name of fs.readdirSync(work)) if (/^run-/.test(name)) fs.rmSync(path.join(work, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
if (argv.includes('--build') || !fs.existsSync(path.join(webDir, 'index.html'))) build();
if (!fs.existsSync(path.join(repo, 'dist', 'builtin', 'Lyra.json'))) buildLyra();
if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chrome, Edge or Chromium');
const browser = await chromium.launch({ executablePath, headless: true });
let failed = false;
try {
  for (const lang of LANGS) {
    console.log(`Pictures in ${lang}:`);
    if (!ONLY || ONLY.some(name => name !== 'login')) await shoot(browser, lang);
    await shootLogin(browser, lang);
  }
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await browser.close().catch(() => {});
}
if (failed) process.exit(1);
const total = written.reduce((n, w) => n + w.size, 0);
console.log(`${written.length} pictures, ${Math.round(total / 1024)} KB in all`);
