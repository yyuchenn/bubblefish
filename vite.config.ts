import { cp } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

const publicAssets = fileURLToPath(new URL('./public', import.meta.url));

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    svelte(),
    tailwindcss(),
    mode === 'desktop' && {
      name: 'desktop-public-assets',
      apply: 'build',
      async writeBundle({ dir }) {
        if (dir) {
          await cp(publicAssets, dir, {
            recursive: true,
            // The desktop compiler already embeds these font files.
            filter: (path) => basename(dirname(path)) !== 'typst-fonts' || !path.endsWith('.ttf'),
          });
        }
      },
    },
  ],
  // The archived app and generated plugin HTML belong to separate builds.
  optimizeDeps: { entries: ['index.html', 'tests/fixtures/header/index.html'] },
  define: { __DESKTOP__: JSON.stringify(mode === 'desktop') },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    watch: { ignored: ['**/legacy/**', '**/target/**', '**/.cache/**', '**/src-tauri/gen/**'] },
  },
  build: {
    target: 'es2022',
    outDir: mode === 'desktop' ? 'dist/desktop' : 'dist/web',
    copyPublicDir: mode !== 'desktop',
  },
  clearScreen: false,
}));
