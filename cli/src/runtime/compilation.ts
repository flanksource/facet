import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const facetStylesFile = 'facet-styles.css';

export function runtimeStylesPath(root: string): string {
  const checkoutStyles = join(root, facetStylesFile);
  return existsSync(checkoutStyles) ? checkoutStyles : join(root, 'node_modules/@flanksource/facet/dist/styles.css');
}
