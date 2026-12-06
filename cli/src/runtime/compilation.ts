import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPublishedGraph } from './published-graph.js';

export const facetStylesFile = 'facet-styles.css';

export function runtimeStylesPath(root: string): string {
  const checkoutStyles = join(root, facetStylesFile);
  return existsSync(checkoutStyles) ? checkoutStyles : join(root, 'node_modules/@flanksource/facet/dist/styles.css');
}

export function loadPublishedRuntime(root: string, pinned?: string) {
  const stylesPath = runtimeStylesPath(root);
  if (!existsSync(stylesPath)) throw new Error(`Facet runtime ${pinned ?? root} is missing ${stylesPath}; rebuild the runtime`);
  const graph = readPublishedGraph([{ directory: root }]);
  const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const ssrPackages = Object.keys(dependencies ?? {}).filter(name => !Object.hasOwn(graph.versions, name));
  return { root, pinned, nodeModules: join(root, 'node_modules'), compiledCache: root, graph, ssrPackages, stylesPath };
}
