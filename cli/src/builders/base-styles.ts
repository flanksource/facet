import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { cascadeOrder } from '@flanksource/page-runtime/styles';
import { pageStyles, wrapFacetStylesInLayer } from '../../../dist/page-styles/index.mjs';

interface StyleGraph {
  map: { imports: Record<string, string> };
  files: Record<string, string>;
}

type Recipe = Pick<typeof pageStyles, 'name' | 'layer' | 'base' | 'extends'>;

/** Preset inheritance replaces compiler inputs only. Every library still owns its base styles. */
export function baseStyles(options: { root: string; graph?: StyleGraph; facet: string; theme?: string }) {
  const requireLibrary = createRequire(join(options.root, 'package.json'));
  const resolve = (specifier: string) => {
    if (!options.graph) return requireLibrary.resolve(specifier);
    const file = options.graph.files[options.graph.map.imports[specifier]];
    if (!file) throw new Error(`Published runtime is missing ${specifier}`);
    return file;
  };
  const layers = new Set<string>();
  const sheets = new Set<string>();
  const visiting = new Set<string>();
  const inherited: string[] = [];
  function inherit(name: string) {
    if (visiting.has(name)) throw new Error(`Circular page style inheritance at ${name}`);
    visiting.add(name);
    const { pageStyles: recipe } = requireLibrary(resolve(`${name}/page-styles`)) as { pageStyles: Recipe };
    if (recipe?.name !== name || !recipe.base?.length) throw new Error(`Invalid page styles for ${name}`);
    for (const parent of recipe.extends ?? []) inherit(parent);
    visiting.delete(name);
    layers.add(recipe.layer);
    for (const specifier of recipe.base) {
      if (sheets.has(specifier)) continue;
      sheets.add(specifier);
      inherited.push(readFileSync(resolve(specifier), 'utf8'));
    }
  }
  for (const name of pageStyles.extends ?? []) inherit(name);
  layers.add(pageStyles.layer);
  if (options.theme) layers.add(options.theme);
  const source = options.graph ? resolve(pageStyles.base[0]) : options.facet;
  const facet = wrapFacetStylesInLayer(readFileSync(source, 'utf8'));
  // Preserve leading font imports before any rule blocks.
  const start = facet.indexOf('@layer facet {');
  if (start < 0) throw new Error('Facet stylesheet has no facet layer');
  return [cascadeOrder([...layers]), facet.slice(0, start), ...inherited, facet.slice(start)].join('\n');
}
