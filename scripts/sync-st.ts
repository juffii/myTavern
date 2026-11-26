/**
 * Refresh the files myTavern takes from a SillyTavern release: its stylesheets, the HTML templates of the
 * built-in extensions ported from its code (Data Bank), the images and sounds
 * they and the UI use, the zh-cn / zh-tw locales, the export names of ST's modules (for third-party
 * extensions), ST's lib.js and constants.js, the model lists of its connection panel, and the default
 * chat completion preset ST gives every new user.
 *
 *   npx tsx scripts/sync-st.ts <SillyTavern folder>
 *
 * Run it against the ST version myTavern follows; the libraries ST ships as files (jQuery, jQuery UI,
 * toastr, select2, Font Awesome, Noto Sans) are npm packages pinned to ST's versions in package.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { moduleExports } from '../src/server/extensions';

const st = process.argv[2];
if (!st || !fs.existsSync(path.join(st, 'public', 'style.css'))) throw new Error('Usage: npx tsx scripts/sync-st.ts <SillyTavern folder>');
const pub = path.join(st, 'public');
const root = path.resolve(import.meta.dirname, '..');
const styles = path.join(root, 'src/web/styles');
const serverST = path.join(root, 'src/server/st');
const read = (file: string) => fs.readFileSync(file, 'utf8');
const write = (file: string, text: string | Buffer) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const version: string = JSON.parse(read(path.join(st, 'package.json'))).version;

// ---- stylesheets: those src/web/styles/index.ts imports, with the files they @import ----------------
/** ST path → path under src/web/styles */
const target = (stPath: string) => stPath.replace(/^scripts\/extensions\//, 'extensions/');
const ENTRY = [
  'style.css', 'css/jquery-ui.min.css', 'css/st-tailwind.css', 'css/toggle-dependent.css', 'css/world-info.css', 'css/extensions-panel.css',
  'css/mobile-styles.css', 'css/macros.css', 'css/file-form.css', 'css/popup.css', 'css/promptmanager.css', 'css/tags.css', 'css/animations.css',
  'css/scrollable-button.css', 'css/streaming-display.css', 'css/backgrounds.css', 'css/select2-overrides.css',
  'scripts/extensions/quick-reply/style.css', 'scripts/extensions/regex/style.css', 'scripts/extensions/attachments/style.css',
];
/** imports of files ST serves from elsewhere, and where they go */
const MOVED: Record<string, string> = { '/lib/dialog-polyfill.css': 'css/dialog-polyfill.css' };
for (const dir of ['style.css', 'css', 'extensions']) fs.rmSync(path.join(styles, dir), { recursive: true, force: true });
const images = new Set(['ai4.png', 'five.png', 'logo.png', 'user-default.png', 'claude.svg', 'openai.svg']);
const copied = new Set<string>();
function copyStyle(stPath: string) {
  if (copied.has(stPath)) return;
  copied.add(stPath);
  let css = read(path.join(pub, stPath));
  css = css.replace(/@import\s+(?:url\()?\s*(['"]?)([^'")]+)\1\s*\)?/g, (all, quote, spec: string) => {
    const moved = MOVED[spec];
    if (moved) {
      copyStyle.moved(spec, moved);
      return `@import url(${quote}${path.posix.relative(path.posix.dirname(target(stPath)), moved)}${quote})`;
    }
    if (!spec.startsWith('/') && !/^[a-z]+:/i.test(spec)) copyStyle(path.posix.join(path.posix.dirname(stPath), spec));
    return all;
  });
  for (const m of css.matchAll(/url\(\s*['"]?\/img\/([^'")]+)/g)) images.add(m[1]);
  write(path.join(styles, target(stPath)), css);
}
copyStyle.moved = (spec: string, to: string) => {
  if (copied.has(to)) return;
  copied.add(to);
  write(path.join(styles, to), read(path.join(pub, spec)));
};
for (const entry of ENTRY) copyStyle(entry);

// ---- images and sounds at ST's URLs (public/) ----------------------------------------------------------
for (const image of images) write(path.join(root, 'public/img', image), fs.readFileSync(path.join(pub, 'img', image)));
write(path.join(root, 'public/sounds/message.mp3'), fs.readFileSync(path.join(pub, 'sounds/message.mp3')));
// the tab icon, which style.css also shows at /favicon.ico
write(path.join(root, 'public/favicon.ico'), fs.readFileSync(path.join(pub, 'favicon.ico')));
// the HTML templates of the built-in extensions myTavern ports from ST's own code (served at ST's URLs)
// (Image Generation's index.js is myTavern's copy of ST's: it is not refreshed from here)
for (const ext of ['attachments', 'stable-diffusion']) {
  const dir = path.join(pub, 'scripts/extensions', ext);
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.html'))) write(path.join(root, 'public/scripts/extensions', ext, file), fs.readFileSync(path.join(dir, file)));
}
write(path.join(root, 'public/scripts/extensions/stable-diffusion/style.css'), fs.readFileSync(path.join(pub, 'scripts/extensions/stable-diffusion/style.css')));
// ST's own templates for the parts of ST myTavern ports (prompt itemization, the API key manager)
for (const file of ['itemizationChat.html', 'itemizationText.html', 'secretKeyManager.html', 'secretKeyManagerListItem.html']) write(path.join(root, 'public/scripts/templates', file), fs.readFileSync(path.join(pub, 'scripts/templates', file)));

// ---- locales: the languages myTavern has its own strings for -----------------------------------------
const languages = fs.readdirSync(path.join(root, 'src/web/strings')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5));
const langList = (JSON.parse(read(path.join(pub, 'locales/lang.json'))) as Array<{ lang: string }>).filter(l => languages.includes(l.lang));
write(path.join(root, 'src/web/locales/lang.json'), JSON.stringify(langList, null, 4) + '\n');
for (const { lang } of langList) write(path.join(root, `src/web/locales/${lang}.json`), read(path.join(pub, `locales/${lang}.json`)));

// ---- page script ST loads beside its libraries -------------------------------------------------------
write(path.join(root, 'src/web/st/select2-search-placeholder.js'), read(path.join(pub, 'lib/select2-search-placeholder.js')));

// ---- server: module export names, lib.js, constants.js, model lists ----------------------------------
function jsFiles(dir: string, rel = ''): string[] {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap(entry => {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return child === 'extensions/third-party' ? [] : jsFiles(dir, child);
    return /\.m?js$/.test(entry.name) ? [child] : [];
  });
}
const modules: Record<string, Awaited<ReturnType<typeof moduleExports>>> = {};
for (const key of ['script.js', 'lib.js', ...jsFiles(path.join(pub, 'scripts')).map(f => `scripts/${f}`)].sort()) {
  const source = read(path.join(pub, key));
  // minified bundles and workers that are not ES modules export nothing
  try { modules[key] = await moduleExports(source); } catch { continue; }
  if (!modules[key].names.length && !modules[key].star.length) delete modules[key];
}
write(path.join(serverST, 'modules.json'), JSON.stringify({ version, modules }) + '\n');
write(path.join(serverST, 'lib.js'), read(path.join(pub, 'lib.js')));
write(path.join(serverST, 'constants.js'), read(path.join(pub, 'scripts/constants.js')));
write(path.join(serverST, 'default-preset.json'), read(path.join(st, 'default/content/presets/openai/Default.json')));
// ComfyUI workflows ST puts in a new user's user/workflows
for (const file of ['Default_Comfy_Workflow.json', 'Char_Avatar_Comfy_Workflow.json']) write(path.join(serverST, 'workflows', file), read(path.join(st, 'default/content', file)));

// model choices of ST's connection panel, with their labels and order
const html = read(path.join(pub, 'index.html'));
const catalog: Record<string, Array<{ id: string; name: string }>> = {};
for (const m of html.matchAll(/<select[^>]*id="model_([a-z0-9_]+)_select"[^>]*>([\s\S]*?)<\/select>/g)) {
  catalog[m[1]] = [...m[2].matchAll(/<option[^>]*value="([^"]+)"[^>]*>([\s\S]*?)<\/option>/g)]
    .map(o => ({ id: o[1], name: o[2].replace(/<[^>]+>/g, '').trim() }))
    .filter(o => o.id !== 'custom' && !o.id.startsWith('---'));
}
write(path.join(serverST, 'models.json'), JSON.stringify(catalog, null, 1) + '\n');

console.log(`SillyTavern ${version}: ${copied.size} stylesheets, ${images.size} images, locales ${langList.map(l => l.lang).join(', ')}, ${Object.keys(modules).length} modules, ${Object.keys(catalog).length} model lists`);
