import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * Content scripts, each one IIFE file that chrome.scripting.executeScript loads from the extension package:
 * - bootstrap.js: the click-mode listener for automatic start and the next quiz page;
 * - content.js: the question and chat engine, without React;
 * - ui.js: the chat window (React, Markdown, styles).
 * scripts/build-content.mjs builds each one with FLOATAI_ENTRY set. Nothing is fetched at run time.
 */
export const CONTENT_ENTRIES = {
  bootstrap: 'src/content/bootstrap.ts',
  content: 'src/content/index.ts',
  ui: 'src/content/uiEntry.tsx',
} as const;

export default defineConfig(({ mode }) => {
  const test = mode === 'test-build';
  const name = (process.env.FLOATAI_ENTRY ?? 'content') as keyof typeof CONTENT_ENTRIES;
  const entry = CONTENT_ENTRIES[name];
  if (!entry) throw new Error(`Unknown content entry ${name}`);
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
        entry: resolve(root, entry),
        formats: ['iife'],
        name: `FloatAI_${name}`,
        fileName: () => `${name}.js`,
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  };
});
