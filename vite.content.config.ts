import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));

// Второй проход: content script одним IIFE-файлом — его внедряет chrome.scripting.executeScript.
export default defineConfig(({ mode }) => {
  const test = mode === 'test-build';
  return {
    root,
    publicDir: false,
    plugins: [react()],
    define: {
      __FLOATAI_TEST__: JSON.stringify(test),
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: test ? 'dist-test' : 'dist',
      emptyOutDir: false,
      target: 'chrome127',
      sourcemap: false,
      minify: 'esbuild',
      cssCodeSplit: false,
      lib: {
        entry: resolve(root, 'src/content/index.tsx'),
        formats: ['iife'],
        name: 'FloatAIContent',
        fileName: () => 'content.js',
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  };
});
