import { createLogger, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const serverPort = Number(process.env.MYTAVERN_PORT ?? 8100);
const target = { target: `http://127.0.0.1:${serverPort}`, changeOrigin: true };

// Known, harmless build messages that would otherwise bury real ones on every Start.bat rebuild.
// jQuery UI's stylesheet points at icon sprites that neither ST nor myTavern ship (no UI uses them).
const logger = createLogger();
const warnOnce = logger.warnOnce;
logger.warnOnce = (msg, options) => {
  if (/images\/ui-icons_\w+\.png referenced in .* didn't resolve at build time/.test(msg)) return;
  warnOnce(msg, options);
};
type BuildWarning = { code?: string; plugin?: string; message: string; id?: string };
const QUIET_WARNINGS: Array<(w: BuildWarning) => boolean> = [
  // `await import()` here breaks import cycles; it was never meant to split chunks
  w => w.plugin === 'vite:reporter' && w.message.includes('dynamic import will not move module into another chunk'),
  // Node-only branches of the tokenizer packages, never run in the page
  w => w.plugin === 'vite:resolve' && /Module "module" has been externalized .* imported by ".*[\\/]node_modules[\\/]@agnai[\\/]/.test(w.message),
  // zod places two @__PURE__ comments where Rollup drops them
  w => w.code === 'INVALID_ANNOTATION' && /[\\/]node_modules[\\/]zod[\\/]/.test(w.id ?? w.message),
];

type ModuleInfo = { isEntry: boolean; importers: readonly string[] } | null;
type GetModuleInfo = (id: string) => ModuleInfo;
/** Whether `id` is a root or a root reaches it through static imports (Vite's former splitVendorChunkPlugin test). */
function reachedFrom(isRoot: (id: string, info: NonNullable<ModuleInfo>) => boolean, id: string, getModuleInfo: GetModuleInfo, cache: Map<string, boolean>, stack: string[] = []): boolean {
  const known = cache.get(id);
  if (known !== undefined) return known;
  if (stack.includes(id)) return false;
  const info = getModuleInfo(id);
  const result = !!info && (isRoot(id, info) || info.importers.some(importer => reachedFrom(isRoot, importer, getModuleInfo, cache, [...stack, id])));
  cache.set(id, result);
  return result;
}
const fromEntry = new Map<string, boolean>(), fromPrelude = new Map<string, boolean>();
// main.tsx's first imports: the tab's guard, which runs before any other module, and the page libraries that set
// the jQuery globals the jQuery plugins read as they load
const PRELUDE = /[\\/]src[\\/]web[\\/]st[\\/](tab-page|page-libs)\.ts$/;
/**
 * The packages the page starts with, in a chunk of their own: they change only with package-lock.json, so a
 * rebuild of myTavern's code leaves the browser's copy (and the service worker's) good. What loads on demand
 * (Monaco, pdf.js, the tokenizer tables) stays out, in its own chunks as before. That chunk runs before the
 * app's, so the prelude goes in it too and keeps its place ahead of the packages; stylesheets stay in the
 * app's one stylesheet, in their order.
 */
function vendorChunk(id: string, { getModuleInfo }: { getModuleInfo: GetModuleInfo }): string | undefined {
  if (/\.(css|scss|less)(\?|$)/.test(id)) return undefined;
  if (reachedFrom(root => PRELUDE.test(root), id, getModuleInfo, fromPrelude)) return 'vendor';
  if (/[\\/]node_modules[\\/]/.test(id) && reachedFrom((_, info) => info.isEntry, id, getModuleInfo, fromEntry)) return 'vendor';
  return undefined;
}

/**
 * The built scripts and stylesheets, compressed once here instead of by the server on every download:
 * `<file>.br` and `<file>.gz` beside each (the server sends the one the browser accepts, server/index.ts).
 * Brotli at its highest level is a fifth smaller than what the server's gzip makes of the page's scripts.
 */
function precompress(): Plugin {
  const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip);
  let dir = '';
  return {
    name: 'mytavern-precompress',
    apply: 'build',
    configResolved(config) { dir = path.resolve(config.root, config.build.outDir, config.build.assetsDir); },
    async closeBundle() {
      if (!fs.existsSync(dir)) return;
      const files = fs.readdirSync(dir).filter(name => /\.(m?js|css|json|svg|wasm)$/.test(name)).map(name => path.join(dir, name));
      await Promise.all(files.map(async file => {
        const raw = await fs.promises.readFile(file);
        if (raw.length < 1024) return;
        const [br, gz] = await Promise.all([
          brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
          gzip(raw, { level: 9 }),
        ]);
        await Promise.all([fs.promises.writeFile(`${file}.br`, br), fs.promises.writeFile(`${file}.gz`, gz)]);
      }));
    },
  };
}

export default defineConfig({
  root: 'src/web',
  // the version the page shows (welcome screen, user settings): package.json's
  define: { __MYTAVERN_VERSION__: JSON.stringify(JSON.parse(fs.readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')).version) },
  customLogger: logger,
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  plugins: [react(), precompress()],
  resolve: {
    alias: {
      '@core': fileURLToPath(new URL('./src/core', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
      // SentencePiece tokenizers read their model through fs (st/tokenizers.ts provides the bytes)
      fs: fileURLToPath(new URL('./src/web/st/fs-shim.ts', import.meta.url)),
      // the page carries the whole of lodash as ST's `_`: the functions myTavern's own code imports come from
      // that copy instead of a second one (the server and the tests keep lodash-es, which Node loads as it is)
      ...(process.env.VITEST ? {} : { 'lodash-es': 'lodash' }),
    },
  },
  server: {
    port: 5173,
    // regex keys: a plain '/api' prefix would also capture source files such as /api.ts.
    // Besides myTavern's API this forwards what the server answers at SillyTavern's URLs (extension
    // files, the ST modules extensions import, avatars, backgrounds).
    proxy: {
      '^/api/': target,
      '^/scripts/': target,
      '^/(script|lib)\.js$': target,
      '^/(characters|backgrounds|User%20Avatars|User Avatars)/': target,
      '^/user/(images|files)/': target,
      '^/(thumbnail|csrf-token|version)': target,
      // with accounts, the login page and its redirects are the server's
      '^/login(\\?|$)': target,
    },
  },
  // the tokenizer worker (st/tokenizer-worker.ts) loads its tokenizers with dynamic imports: a module worker
  worker: { format: 'es' },
  build: {
    outDir: fileURLToPath(new URL('./dist/web', import.meta.url)),
    emptyOutDir: true,
    assetsDir: 'mt-assets',
    // Monaco and the tokenizer tables are single large chunks, loaded only when something needs them
    chunkSizeWarningLimit: 10000,
    rollupOptions: {
      onwarn(warning: BuildWarning, warn: (warning: BuildWarning) => void) {
        if (!QUIET_WARNINGS.some(quiet => quiet(warning))) warn(warning);
      },
      output: { manualChunks: vendorChunk },
    },
  },
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
    // the page loads tiktoken on demand; tests count synchronously, as the server does
    setupFiles: ['src/core/tiktoken.ts'],
  },
} as any);
