import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPublishedGraph } from './published-graph.js';

export function loadPublishedRuntime(root: string, pinned?: string) {
  const styles = join(root, 'node_modules/@flanksource/facet/dist/styles.css');
  if (!existsSync(styles)) throw new Error(`Facet runtime ${pinned ?? root} is missing ${styles}; rebuild the runtime`);
  const graph = readPublishedGraph([{ directory: root }]);
  const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const ssrPackages = Object.keys(dependencies ?? {}).filter(name => !Object.hasOwn(graph.versions, name));
  return { root, pinned, nodeModules: join(root, 'node_modules'), compiledCache: root, graph, ssrPackages };
}
