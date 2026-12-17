/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  // Git integration tests already spawn multiple subprocesses per worker.
  // Spawning Git and syncing temporary workspaces can outlast the five-second
  // default on a busy desktop. Product latency assertions have their own budgets.
  test: { maxWorkers: 3, minWorkers: 1, testTimeout: 15_000, hookTimeout: 15_000 },
  plugins: [
    react(),
    {
      name: 'manuscript-diff-languages',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === 'lowlight' && importer?.replaceAll('\\', '/').includes('/@git-diff-view/lowlight/'))
          return path.resolve(__dirname, 'src/lib/version-languages.ts');
      },
    },
  ],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('/node_modules/')) return;
          if (/\/(?:react|react-dom|scheduler)\//.test(id) && !id.includes('/@git-diff-view/'))
            return 'react-runtime';
          if (id.includes('/@lezer/')) return 'language-parser';
          if (id.includes('/@codemirror/') || id.includes('/@uiw/')) return 'text-editor';
        },
      },
    },
  },
  server: { port: 5173, strictPort: true },
});
