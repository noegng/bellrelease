import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    // prototype-c/deployments/ and scripts/lib/ live one level up.
    fs: { allow: ['..'] },
  },
  build: {
    target: 'es2022',
  },
});
