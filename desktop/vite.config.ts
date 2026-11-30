import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'out/renderer'),
    emptyOutDir: true,
    target: 'chrome140',
    sourcemap: false,
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'src/renderer/index.html'),
        capture: resolve(__dirname, 'src/renderer/capture.html'),
      },
    },
  },
});
