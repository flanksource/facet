import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNTIME_CONTRACT, RUNTIME_TOOLS } from './contract.js';

const src = join(import.meta.dirname, '..');
const scaffoldSources = ['builders/facet-directory.ts', 'builders/themes.ts', 'generators/html-source.ts'];

/** Facet specifiers the CLI's generated scaffold and loaders import from whichever runtime is active. */
function scaffoldSpecifiers(): string[] {
  const found = scaffoldSources.flatMap(file => [...readFileSync(join(src, file), 'utf8').matchAll(/@flanksource\/facet\/[A-Za-z][A-Za-z0-9._/-]*/g)].map(([match]) => match));
  return [...new Set(found)].sort();
}

// A runtime built for one contract must work with every CLI of the same contract. When either list
// below changes, a CLI of the old contract can no longer render with the new runtimes (or the reverse):
// bump RUNTIME_CONTRACT in contract.ts and record the new lists here.
describe('runtime contract', () => {
  it('pins the tools and scaffold specifiers that runtimes of this contract must provide', () => {
    expect({ contract: RUNTIME_CONTRACT, tools: [...RUNTIME_TOOLS].sort(), scaffold: scaffoldSpecifiers() }).toEqual({
      contract: 1,
      tools: [
        '@flanksource/page-runtime-build/dependencies',
        '@oxc-node/core/importer',
        '@oxc-node/core/package.json',
        '@tailwindcss/vite',
        'lightningcss',
        'rolldown/utils',
        'sharp',
        'tailwindcss/package.json',
      ],
      scaffold: [
        '@flanksource/facet/Classified',
        '@flanksource/facet/Document',
        '@flanksource/facet/MdxCodeBlock',
        '@flanksource/facet/Page',
        '@flanksource/facet/Theme',
        '@flanksource/facet/dist/components/',
        '@flanksource/facet/dist/styles.css',
        '@flanksource/facet/page-styles',
        '@flanksource/facet/tailwind-preset',
      ],
    });
  });
});
