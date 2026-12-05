import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

/** A Facet checkout and the Clicky UI checkout it links, as `facet runtime install|default <checkout> --link` registers them. */
export interface LinkedCheckout { facetRoot: string; clickyUiRoot: string }

function isFacetCheckout(root: string): boolean {
  return existsSync(join(root, 'cli/src/cli.ts')) && existsSync(join(root, 'package.json'))
    && JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name === '@flanksource/facet';
}

/** Validates a Facet checkout for a linked runtime: it links a local Clicky UI checkout, and both have built their runtime artifacts. */
export function resolveLinkedCheckout(root: string): LinkedCheckout {
  if (!isFacetCheckout(root)) throw new Error(`--link requires a Facet checkout at ${root}; pass the @flanksource/facet checkout directory as the source`);
  const facetRoot = realpathSync(root);
  const linkedUi = join(facetRoot, 'node_modules/@flanksource/clicky-ui');
  if (!existsSync(join(linkedUi, 'package.json'))) throw new Error(`--link requires local clicky-ui linked at ${linkedUi}`);
  const clickyUiRoot = realpathSync(linkedUi);
  if (clickyUiRoot.split(/[\\/]/).includes('node_modules')) throw new Error(`--link requires a local clicky-ui checkout, received installed package ${clickyUiRoot}`);
  for (const library of [facetRoot, clickyUiRoot]) {
    if (!existsSync(join(library, 'dist/runtime/importmap.json'))) throw new Error(`--link is missing ${library}/dist/runtime/importmap.json; run \`pnpm --dir ${library} run build:artifacts\``);
  }
  return { facetRoot, clickyUiRoot };
}
