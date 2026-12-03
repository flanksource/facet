import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// The component package had tests but no runner: `cli/vitest.config.ts` globs
// are relative to `cli/`, so `src/**/*.test.tsx` was never executed anywhere.
export default defineConfig({
  resolve: {
    alias: {
      '@src': resolve(__dirname, './src'),
      '@facet': resolve(__dirname, './src/components/index.tsx'),
      '@flanksource/facet': resolve(__dirname, './src/components/index.tsx'),
    },
    // vocabularies/ renders the diagram-designer examples, which own a facet-managed install; resolve them against this checkout's copies.
    dedupe: ['react', 'react-dom', '@flanksource/clicky-ui', '@flanksource/icons'],
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}', 'vocabularies/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/.facet/**', 'dist/**', 'cli/**'],
  },
});
