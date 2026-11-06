import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const serverPort = Number(process.env.MYTAVERN_PORT ?? 8100);
const target = { target: `http://127.0.0.1:${serverPort}`, changeOrigin: true };

export default defineConfig({
  root: 'src/web',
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
    chunkSizeWarningLimit: 4000,
  },
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
  },
} as any);
