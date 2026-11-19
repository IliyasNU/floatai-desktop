import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildManifest } from './src/manifest';
import { loadOrCreatePublicKey } from './build/extensionKey';
import { renderIconPng } from './build/icons';

const root = fileURLToPath(new URL('.', import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version: string };

/** Генерирует manifest.json и PNG-значки прямо в сборку. */
function extensionAssets(test: boolean): Plugin {
  return {
    name: 'floatai-extension-assets',
    generateBundle() {
      const manifest = buildManifest({
        version: pkg.version,
        test,
        key: test ? undefined : loadOrCreatePublicKey(root),
      });
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify(manifest, null, 2) });
      for (const size of [16, 32, 48, 128]) {
        this.emitFile({ type: 'asset', fileName: `icons/icon-${size}.png`, source: renderIconPng(size) });
      }
    },
  };
}

// Первый проход: service worker + страницы расширения. Content script собирается отдельно (vite.content.config.ts).
export default defineConfig(({ mode }) => {
  const test = mode === 'test-build';
  return {
    root,
    publicDir: false,
    plugins: [react(), extensionAssets(test)],
    define: { __FLOATAI_TEST__: JSON.stringify(test) },
    build: {
      outDir: test ? 'dist-test' : 'dist',
      emptyOutDir: true,
      target: 'chrome127',
      modulePreload: false,
      sourcemap: false,
      rollupOptions: {
        input: {
          background: resolve(root, 'src/background/index.ts'),
          options: resolve(root, 'options.html'),
          explain: resolve(root, 'explain.html'),
        },
        output: {
          entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  };
});
