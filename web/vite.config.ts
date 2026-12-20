import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: {
    // scripts/lib/pq-core.ts imports @noble/post-quantum: resolve it from web/node_modules
    // so `pnpm --dir web install` alone (CI, Pages) is enough to build.
    dedupe: ['@noble/post-quantum'],
  },
  server: {
    // deployments/, fixtures/ and scripts/lib/ live one level up.
    fs: { allow: ['..'] },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
});
