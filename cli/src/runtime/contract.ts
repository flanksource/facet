/**
 * The version of the agreement between a Facet CLI and the runtimes it renders with. A CLI uses a
 * cached runtime only when both carry the same contract, whatever their Facet versions. Bump it when
 * a runtime must provide something new to the CLI, or provides something in a different shape:
 * the tools below, the facet specifiers the generated scaffold imports, or the runtime directory
 * layout. `contract.test.ts` pins the first two.
 */
export const RUNTIME_CONTRACT = 1;

/** Packages the CLI resolves by name from the active runtime instead of bundling them. */
export const RUNTIME_TOOLS = [
  '@flanksource/page-runtime-build/dependencies',
  '@oxc-node/core/importer',
  '@oxc-node/core/package.json',
  '@tailwindcss/vite',
  'lightningcss',
  'rolldown/utils',
  'sharp',
  'tailwindcss/package.json',
] as const;

export type RuntimeTool = typeof RUNTIME_TOOLS[number];
