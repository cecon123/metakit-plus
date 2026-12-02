import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

function copyExtensionStaticAssets() {
  return {
    name: 'copy-extension-static-assets',
    closeBundle() {
      const root = process.cwd();
      const dist = path.resolve(root, 'dist');
      fs.mkdirSync(dist, { recursive: true });

      const copyFile = (relSrc, relDest = relSrc) => {
        const src = path.resolve(root, relSrc);
        const dest = path.resolve(dist, relDest);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      };

      // Copy & normalize manifest.json for dist/
      const manifest = JSON.parse(fs.readFileSync(path.resolve(root, 'manifest.json'), 'utf8'));
      manifest.action.default_popup = 'src/ui/popup.html';
      manifest.background.service_worker = 'background/service-worker.js';
      fs.writeFileSync(path.resolve(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

      // Copy icons & content scripts (IIFE scripts injected into MAIN & ISOLATED worlds)
      for (const rel of [
        'src/icons/icon16.png',
        'src/icons/icon48.png',
        'src/icons/icon128.png',
        'src/content/inject.js',
        'src/content/content.js',
      ]) {
        copyFile(rel);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), copyExtensionStaticAssets()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    minify: 'esbuild',
    rollupOptions: {
      input: {
        popup: path.resolve(process.cwd(), 'src/ui/popup.html'),
        vault: path.resolve(process.cwd(), 'src/ui/vault.html'),
        'background/service-worker': path.resolve(process.cwd(), 'src/background/service-worker.js'),
      },
      output: {
        entryFileNames: (chunkInfo) => {
          if (chunkInfo.name === 'background/service-worker') {
            return 'background/service-worker.js';
          }
          return 'assets/[name]-[hash].js';
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
