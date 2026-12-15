import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { libraryCode, writePublishedRuntime } from '../../test/fixtures/published-runtime.js';
import { catalogPackage, catalogVersion, clicky, facet } from './layers.js';
import { linkRuntimeModules, readPublishedGraph } from './published-graph.js';

const clickyVersion = '1.5.0';
const facetVersion = '2.0.0';

let scratch: string;
beforeEach(() => { scratch = realpathSync(mkdtempSync(join(process.cwd(), '.tmp', 'published-graph-'))); });
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const runtime = (name: string, options: Parameters<typeof writePublishedRuntime>[1] = {}) => {
  const root = join(scratch, name);
  writePublishedRuntime(root, options);
  return root;
};

const served = (graph: ReturnType<typeof readPublishedGraph>, specifier: string) =>
  readFileSync(graph.files[graph.map.imports[specifier]!]!, 'utf8');

describe('readPublishedGraph across independent runtime roots', () => {
  it('composes a clicky-ui runtime and a facet runtime built at different versions', () => {
    const clickyRoot = runtime('clicky', { libraries: [clicky], versions: { [clicky]: clickyVersion } });
    const facetRoot = runtime('facet', { libraries: [facet], versions: { [facet]: facetVersion } });

    const graph = readPublishedGraph([{ directory: clickyRoot }, { directory: facetRoot }]);

    expect({
      versions: { facet: graph.versions[facet], clicky: graph.versions[clicky] },
      facet: graph.map.imports[facet],
      react: graph.map.imports.react,
      facetFile: graph.files[graph.map.imports[facet]!]!.startsWith(`${facetRoot}/`),
      reactFile: graph.files[graph.map.imports.react!]!.startsWith(`${clickyRoot}/`),
      roots: graph.roots,
    }).toEqual({
      versions: { facet: facetVersion, clicky: clickyVersion },
      facet: `/npm/${facet}@${facetVersion}/entry.mjs`,
      react: `/npm/${clicky}@${clickyVersion}/entry.mjs`,
      facetFile: true,
      reactFile: true,
      roots: [{ root: clickyRoot, libraries: [clicky] }, { root: facetRoot, libraries: [facet] }],
    });
  });

  it('reads a combined runtime that carries both libraries', () => {
    const combined = runtime('combined');

    const graph = readPublishedGraph([{ directory: combined }]);

    expect(graph.roots).toEqual([{ root: combined, libraries: [clicky, facet] }]);
    expect(served(graph, facet)).toBe(libraryCode(`${facet}@1.0.0`));
  });

  it('takes a library from the runtime that declares it, even when a lower runtime carries the same version', () => {
    const combined = runtime('combined');
    const facetRoot = runtime('facet', { libraries: [facet] });

    const graph = readPublishedGraph([{ directory: combined, libraries: [clicky] }, { directory: facetRoot }]);

    expect(graph.files[graph.map.imports[facet]!]!.startsWith(`${facetRoot}/`)).toBe(true);
  });

  it('rejects a chain that takes one library from two runtimes', () => {
    const combined = runtime('combined');
    const facetRoot = runtime('facet', { libraries: [facet] });

    expect(() => readPublishedGraph([{ directory: combined }, { directory: facetRoot }]))
      .toThrow(`${facet} is provided by both ${combined} and ${facetRoot}`);
  });

  it('rejects a chain with no runtime for a library', () => {
    const clickyRoot = runtime('clicky', { libraries: [clicky] });

    expect(() => readPublishedGraph([{ directory: clickyRoot }])).toThrow(`No runtime in the chain provides ${facet}`);
  });

  it('serves each catalog export from the runtime that published it, the lowest runtime winning a shared specifier', () => {
    const clickyRoot = runtime('clicky', { libraries: [clicky], catalog: { specifier: 'left-pad', package: 'left-pad', version: '1.3.0', layer: 'clicky', code: 'export default "clicky left-pad";' } });
    const facetRoot = runtime('facet', { libraries: [facet], catalog: { specifier: 'right-pad', package: 'right-pad', version: '2.0.0', layer: 'facet', code: 'export default "facet right-pad";' } });
    const projectRoot = runtime('project', { libraries: [], catalog: { specifier: 'left-pad', package: 'left-pad', version: '9.9.9', layer: 'project', code: 'export default "project left-pad";' } });

    const graph = readPublishedGraph([{ directory: clickyRoot }, { directory: facetRoot }, { directory: projectRoot }]);

    expect({
      left: served(graph, 'left-pad'),
      right: served(graph, 'right-pad'),
      leftVersion: graph.versions['left-pad'],
    }).toEqual({ left: 'export default "clicky left-pad";', right: 'export default "facet right-pad";', leftVersion: '1.3.0' });
  });
});

describe('readPublishedGraph catalog files shared by several runtimes', () => {
  const sha384 = (code: string) => `sha384-${createHash('sha384').update(code).digest('base64')}`;
  const shared = { specifier: '@vercel/oidc', package: '@vercel/oidc', version: '3.2.0', layer: 'clicky-ui' };
  const target = `${catalogPackage}@${catalogVersion}/clicky-ui/@vercel/oidc.mjs`;

  it('composes runtimes whose builds of one package file differ, taking the file and its digest from the lowest runtime', () => {
    const lowest = 'export default "oidc built by the lowest runtime";';
    const higher = 'export default "oidc built by the bundled runtime";';
    const clickyRoot = runtime('clicky', { libraries: [clicky], catalog: { ...shared, code: lowest } });
    const facetRoot = runtime('facet', { libraries: [facet] });
    const bundledRoot = runtime('bundled', { libraries: [], catalog: { ...shared, code: higher } });

    const graph = readPublishedGraph([{ directory: clickyRoot }, { directory: facetRoot }, { directory: bundledRoot }]);

    expect({
      served: served(graph, '@vercel/oidc'),
      composedDigest: graph.integrity[target],
      catalogDigest: graph.catalog.integrity[target],
    }).toEqual({ served: lowest, composedDigest: sha384(lowest), catalogDigest: sha384(lowest) });
  });

  it('still rejects a runtime whose catalog contradicts the digest of a library file', () => {
    const clickyRoot = runtime('clicky', { libraries: [clicky] });
    const facetRoot = runtime('facet', { libraries: [facet] });
    const projectRoot = runtime('project', { libraries: [] });
    const layersPath = join(projectRoot, 'runtime-layers.json');
    const layers = JSON.parse(readFileSync(layersPath, 'utf8'));
    layers.browserCatalog.integrity[`${facet}@1.0.0/entry.mjs`] = sha384('export default "tampered";');
    writeFileSync(layersPath, JSON.stringify(layers));

    expect(() => readPublishedGraph([{ directory: clickyRoot }, { directory: facetRoot }, { directory: projectRoot }]))
      .toThrow(`Conflicting runtime export integrity for ${facet}@1.0.0/entry.mjs`);
  });
});

describe('linkRuntimeModules', () => {
  it('links each library from the runtime that provides it and every other package from the lowest runtime', () => {
    const combined = runtime('combined');
    const facetRoot = runtime('facet', { libraries: [facet] });
    const graph = readPublishedGraph([{ directory: combined, libraries: [clicky] }, { directory: facetRoot }]);
    const out = join(scratch, 'modules');

    linkRuntimeModules({ roots: graph.roots, out });

    expect({
      facet: readlinkSync(join(out, facet)),
      clicky: readlinkSync(join(out, clicky)),
    }).toEqual({
      facet: join(facetRoot, 'node_modules', facet),
      clicky: join(combined, 'node_modules', clicky),
    });
  });

  it('refuses to overwrite an existing module directory', () => {
    const combined = runtime('combined');
    const graph = readPublishedGraph([{ directory: combined }]);
    const out = join(scratch, 'modules');
    linkRuntimeModules({ roots: graph.roots, out });

    expect(() => linkRuntimeModules({ roots: graph.roots, out })).toThrow(`Runtime module directory ${out} already exists`);
  });
});
