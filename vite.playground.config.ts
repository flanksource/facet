import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

// Builds the Fill-PDF playground island as ES modules: a small entry
// (playground-form.js + playground-form.css) that imports lazily loaded chunks
// (clicky-ui's Monaco editor and its workers load only on demand). The output
// directory is packed with the page-runtime static files into
// cli/assets/playground-assets.tgz by cli/scripts/pack-playground-assets.cjs,
// unpacked once into the shared cache, and served by `facet serve` under
// /playground-form/. The entry (src/playground/index.ts) assigns
// window.FacetPlayground for the form and browser-runtime islands.
export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['react', 'react-dom'] },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  // clicky-ui ships already-compiled CSS; bypass facet's root Tailwind/PostCSS
  // pipeline so its `@layer` rules are not re-processed (which errors without a
  // matching `@tailwind` directive).
  css: { postcss: { plugins: [] } },
  worker: { format: 'es' },
  build: {
    outDir: resolve(import.meta.dirname, 'cli/assets/playground-form'),
    emptyOutDir: true,
    cssCodeSplit: false,
    minify: true,
    lib: {
      entry: resolve(import.meta.dirname, 'src/playground/index.ts'),
      formats: ['es'],
      fileName: () => 'playground-form.js',
    },
    rolldownOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.name && asset.name.endsWith('.css') ? 'playground-form.css' : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
