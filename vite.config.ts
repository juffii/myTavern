import { createLogger, defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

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

export default defineConfig({
  root: 'src/web',
  customLogger: logger,
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  plugins: [react()],
  resolve: {
    alias: {
      '@core': fileURLToPath(new URL('./src/core', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
      // SentencePiece tokenizers read their model through fs (st/tokenizers.ts provides the bytes)
      fs: fileURLToPath(new URL('./src/web/st/fs-shim.ts', import.meta.url)),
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
    },
  },
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
    // the page loads tiktoken on demand; tests count synchronously, as the server does
    setupFiles: ['src/core/tiktoken.ts'],
  },
} as any);
