/**
 * What myTavern takes from the SillyTavern release it follows (written by scripts/sync-st.ts): the
 * export names of ST's modules, ST's lib.js and constants.js, the model lists of its connection panel,
 * and the default chat completion preset ST gives every new user.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build, type Plugin } from 'esbuild';
import type { ModuleExports } from '../extensions';
import type { Preset } from '../../core/st/types';

const dir = path.dirname(fileURLToPath(import.meta.url));
const modules = JSON.parse(fs.readFileSync(path.join(dir, 'modules.json'), 'utf8')) as { version: string; modules: Record<string, ModuleExports> };

/** the SillyTavern version these files come from */
export const stVersion = modules.version;

/** Export names of ST module `key` (path under ST's public folder, e.g. `scripts/popup.js`). */
export const stModuleExports = (key: string): ModuleExports | undefined => (Object.hasOwn(modules.modules, key) ? modules.modules[key] : undefined);

/** ST's constants.js: it imports nothing and only declares values, so it is served as it is. */
export const stConstantsSource = () => fs.readFileSync(path.join(dir, 'constants.js'), 'utf8');

/** model choices of ST's connection panel by its select id (`model_<id>_select`), with labels and order */
export const stModelCatalog = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8')) as Record<string, Array<{ id: string; name: string }>>;

/** ST's default/content/presets/openai/Default.json */
export const stDefaultPreset = () => JSON.parse(fs.readFileSync(path.join(dir, 'default-preset.json'), 'utf8')) as Preset;

/**
 * The libraries of ST's lib.js that the page loads for itself, by package: src/web/st/globals.ts hands them
 * over as `__myTavernPageLibs`, and /lib.js gives extensions those, as ST's own code and its extensions share
 * the one copy in ST's lib.js. A second copy would be a megabyte more to download, and a separate instance: a
 * DOMPurify without the page's hooks, a Handlebars without its helpers.
 */
const PAGE_LIBS = ['lodash', 'fuse.js', 'dompurify', 'highlight.js', 'localforage', 'handlebars', 'diff-match-patch', '@iconfu/svg-inject', 'showdown', 'moment', '@popperjs/core', 'droll', 'yaml', '@mozilla/readability'];
/** the complete bundle, for a document that is not the app's page nor a frame of it */
const STANDALONE = '/lib.js?standalone';

/**
 * lib.js with each import of a page library as a default import, which is what the stand-in module has, and
 * for each such package the same value as lib.js's complete bundle exports it (`from`). An import written in
 * a way this does not know stays as it is, and that package is bundled.
 */
function importsOfPageLibs(source: string): { source: string; fallbacks: Map<string, string> } {
  const fallbacks = new Map<string, string>();
  const rewritten = source.replace(/^import\s+(.+?)\s+from\s+'([^']+)';?[ \t]*$/gm, (statement, clause: string, spec: string) => {
    if (!PAGE_LIBS.includes(spec) || fallbacks.has(spec)) return statement;
    const whole = /^(?:\*\s+as\s+)?([\w$]+)$/.exec(clause);
    if (whole) {
      fallbacks.set(spec, `from.${whole[1]}`);
      return `import ${whole[1]} from '${spec}';`;
    }
    const pairs = /^\{([^}]*)\}$/.exec(clause)?.[1].split(',').map(part => part.trim()).filter(Boolean).map(part => part.split(/\s+as\s+/));
    if (!pairs?.length || !pairs.every(pair => pair.length <= 2 && pair.every(name => /^[\w$]+$/.test(name)))) return statement;
    const lib = `__pageLib${fallbacks.size}`;
    fallbacks.set(spec, `{ ${pairs.map(([name, local = name]) => `${name}: from.${local}`).join(', ')} }`);
    return `import ${lib} from '${spec}';\nconst { ${pairs.map(([name, local]) => (local ? `${name}: ${local}` : name)).join(', ')} } = ${lib};`;
  });
  return { source: rewritten, fallbacks };
}

/** The languages of the whole highlight.js that its `common` set, which the page has, leaves out. */
function extraHighlightLanguages(): string[] {
  const hljs = path.join(path.dirname(createRequire(import.meta.url).resolve('highlight.js/package.json')), 'lib');
  const languages = (file: string) => [...fs.readFileSync(path.join(hljs, file), 'utf8').matchAll(/registerLanguage\('([^']+)', require\('\.\/languages\/([^']+)'\)\)/g)].filter(m => m[1] === m[2]).map(m => m[1]);
  const common = new Set(languages('common.js'));
  return languages('index.js').filter(name => !common.has(name));
}

/** The module that stands in for a page library inside the bundle. */
function pageLibModule(spec: string, fallback: string): string {
  const lines = [
    `import { page, standalone } from 'mytavern-page-libs';`,
    `let lib = page?.[${JSON.stringify(spec)}];`,
    `if (lib === undefined) { const from = await standalone(); lib = ${fallback}; }`,
  ];
  if (spec === 'highlight.js') {
    // ST's lib.js has every language; the page's instance gets the rest when an extension asks for lib.js
    const extra = extraHighlightLanguages();
    extra.forEach((name, i) => lines.push(`import language${i} from 'highlight.js/lib/languages/${name}';`));
    lines.push(`if (page) for (const [name, language] of [${extra.map((name, i) => `[${JSON.stringify(name)}, language${i}]`).join(', ')}]) if (!lib.getLanguage(name)) lib.registerLanguage(name, language);`);
  }
  lines.push('export default lib;');
  return lines.join('\n');
}

/** where the page's libraries are: this document, or the app's page above a frame (a card's interface) */
const PAGE_LIBS_REGISTRY = `
export const page = (() => {
  for (const get of [() => window, () => window.parent, () => window.top]) {
    try { const libs = get().__myTavernPageLibs; if (libs) return libs; } catch { /* a frame of another site */ }
  }
})();
let loading;
export const standalone = () => (loading ??= import(${JSON.stringify(STANDALONE)}).then(module => module.default));
`;

const libBundles = new Map<boolean, Promise<string>>();
/**
 * ST's /lib.js: lib.js bundled with the libraries it names, as ST builds it with webpack on start.
 * The libraries the page has come from the page (PAGE_LIBS); `standalone` bundles every one.
 */
export function stLibBundle(standalone = false): Promise<string> {
  const known = libBundles.get(standalone);
  if (known) return known;
  const entry = path.join(dir, 'lib.js');
  let fallbacks = new Map<string, string>();
  const pageLibs: Plugin = {
    name: 'page-libs',
    setup(build) {
      build.onLoad({ filter: /[\\/]st[\\/]lib\.js$/ }, args => {
        if (path.resolve(args.path) !== entry) return null;
        const shared = importsOfPageLibs(fs.readFileSync(entry, 'utf8'));
        fallbacks = shared.fallbacks;
        return { contents: shared.source, loader: 'js', resolveDir: dir };
      });
      build.onResolve({ filter: /^[^./]/ }, args => {
        if (args.path === 'mytavern-page-libs') return { path: 'registry', namespace: 'page-lib' };
        return path.resolve(args.importer) === entry && fallbacks.has(args.path) ? { path: args.path, namespace: 'page-lib' } : null;
      });
      build.onResolve({ filter: /^\/lib\.js\?/ }, args => ({ path: args.path, external: true }));
      build.onLoad({ filter: /.*/, namespace: 'page-lib' }, args => ({
        contents: args.path === 'registry' ? PAGE_LIBS_REGISTRY : pageLibModule(args.path, fallbacks.get(args.path)!),
        loader: 'js',
        resolveDir: dir,
      }));
    },
  };
  const bundle = build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    minify: true,
    write: false,
    logLevel: 'silent',
    plugins: standalone ? [] : [pageLibs],
  }).then(result => result.outputFiles[0].text).catch(error => { libBundles.delete(standalone); throw error; });
  libBundles.set(standalone, bundle);
  return bundle;
}
