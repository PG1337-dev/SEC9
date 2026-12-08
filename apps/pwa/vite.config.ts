import { defineConfig } from 'vite';

export default defineConfig({
  resolve: {
    dedupe: ['preact', 'preact/hooks', 'preact/jsx-runtime'],
  },
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
});
