import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writePublishedRuntime } from '../../test/fixtures/published-runtime.js';
import { clicky, facet, layersFile, readRuntimeLayers } from './layers.js';
import { buildLibraryRuntime, publishLibraryRuntime } from './library-runtime.js';
import { checkoutRuntimeStore, readDefaultRuntime } from './default.js';
import { listNamedRuntimes } from './named.js';
import { readPublishedGraph, validateRuntimeFiles } from './published-graph.js';

let scratch: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/library-runtime-')));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const write = (path: string, content: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
const sha384 = (code: string) => `sha384-${createHash('sha384').update(code).digest('base64')}`;
const version = '2.0.0';

/**
 * A built Facet checkout: its fragment lists its own entry, a direct dependency (clsx, resolvable from the
 * checkout) and a transitive one that pnpm keeps only in its virtual store (fixture-transitive). Lookups walk up
 * parent directories as Node does, so the transitive package must not be one the repo itself installs.
 */
function facetCheckout(options: { tamper?: boolean } = {}) {
  const checkout = join(scratch, 'facet');
  const files = {
    [`${facet}@${version}/dist/index.js`]: 'export const facet = true;',
    'clsx@2.1.1/dist/clsx.mjs': 'export default function clsx() {}',
    'fixture-transitive@3.2.4/src/index.js': 'export const max = Math.max;',
  };
  const fragment = {
    fragment: 1, name: facet, imports: { [facet]: `${facet}@${version}/dist/index.js` },
    scopes: { [`${facet}@${version}/`]: { clsx: 'clsx@2.1.1/dist/clsx.mjs', 'fixture-transitive': 'fixture-transitive@3.2.4/src/index.js' } },
    remaps: {}, aliases: {}, inherits: ['react'], integrity: Object.fromEntries(Object.entries(files).map(([url, code]) => [url, sha384(code)])),
  };
  write(join(checkout, 'package.json'), JSON.stringify({ name: facet, version, dependencies: { clsx: '^2.1.1' }, peerDependencies: { [clicky]: '^1.0.0' } }));
  write(join(checkout, 'dist/index.js'), options.tamper ? 'export const facet = false;' : files[`${facet}@${version}/dist/index.js`]);
  write(join(checkout, 'dist/styles.css'), '.facet {}');
  write(join(checkout, 'dist/runtime/importmap.json'), JSON.stringify(fragment));
  write(join(checkout, 'dist/runtime/barrels.json'), '{"modules":[],"barrels":{}}');
  // pnpm's layout: each package lives in a store directory beside links to its own dependencies.
  const store = join(scratch, 'store');
  const clsx = join(store, 'clsx@2.1.1/node_modules/clsx');
  write(join(clsx, 'package.json'), JSON.stringify({ name: 'clsx', version: '2.1.1', license: 'MIT', dependencies: { 'fixture-transitive': '^3.2.0' } }));
  write(join(clsx, 'LICENSE'), 'clsx license');
  write(join(clsx, 'dist/clsx.mjs'), files['clsx@2.1.1/dist/clsx.mjs']);
  write(join(clsx, 'dist/unused.mjs'), 'not part of the runtime');
  const d3 = join(store, 'fixture-transitive@3.2.4/node_modules/fixture-transitive');
  write(join(d3, 'package.json'), JSON.stringify({ name: 'fixture-transitive', version: '3.2.4' }));
  write(join(d3, 'src/index.js'), files['fixture-transitive@3.2.4/src/index.js']);
  symlinkSync(d3, join(store, 'clsx@2.1.1/node_modules/fixture-transitive'));
  mkdirSync(join(checkout, 'node_modules'), { recursive: true });
  symlinkSync(clsx, join(checkout, 'node_modules/clsx'));
  return checkout;
}

describe('buildLibraryRuntime', () => {
  it("builds a facet-only runtime from a checkout's build and installed packages, and composes it with a separate clicky-ui runtime", async () => {
    const out = join(scratch, 'runtime');
    await buildLibraryRuntime({ checkout: facetCheckout(), out });
    const clickyRoot = join(scratch, 'clicky');
    writePublishedRuntime(clickyRoot, { libraries: [clicky], versions: { [clicky]: '1.5.0' } });

    validateRuntimeFiles(out);
    const graph = readPublishedGraph([{ directory: clickyRoot }, { directory: out }]);
    const layers = readRuntimeLayers(out)!;

    expect({
      versions: layers.versions,
      packages: Object.keys(layers.browserPackages).sort(),
      catalog: Object.keys(layers.browserCatalog.imports).length,
      facet: graph.files[graph.map.imports[facet]!]!.startsWith(`${realpathSync(out)}/`),
      d3: readFileSync(graph.files[`/npm/fixture-transitive@3.2.4/src/index.js`]!, 'utf8'),
      unusedCopied: existsSync(join(out, layers.browserPackages['clsx@2.1.1']!.path, 'dist/unused.mjs')),
      license: existsSync(join(out, layers.browserPackages['clsx@2.1.1']!.path, 'LICENSE')),
      styles: existsSync(join(out, 'node_modules', facet, 'dist/styles.css')),
      layersFile: existsSync(join(out, layersFile)),
    }).toEqual({
      versions: { [facet]: version },
      packages: [`${facet}@${version}`, 'clsx@2.1.1', 'fixture-transitive@3.2.4'],
      catalog: 0,
      facet: true,
      d3: 'export const max = Math.max;',
      unusedCopied: false,
      license: true,
      styles: true,
      layersFile: true,
    });
  });

  it('refuses a checkout whose built files no longer match its import map', async () => {
    await expect(buildLibraryRuntime({ checkout: facetCheckout({ tamper: true }), out: join(scratch, 'runtime') }))
      .rejects.toThrow(`Runtime asset ${facet}@${version}/dist/index.js failed integrity verification`);
  });

  it('names the package it cannot find among the installed dependencies', async () => {
    const checkout = facetCheckout();
    rmSync(join(scratch, 'store/clsx@2.1.1/node_modules/fixture-transitive'));

    await expect(buildLibraryRuntime({ checkout, out: join(scratch, 'runtime') }))
      .rejects.toThrow(`fixture-transitive@3.2.4 is in ${facet}'s import map but not installed in ${checkout}; run pnpm install there`);
  });

  it("publishes each build into the checkout's store, prunes the one it replaces, and can link the cache default to it", async () => {
    const checkout = facetCheckout();
    const cache = join(scratch, 'cache');

    const first = await publishLibraryRuntime({ checkout, cache, setDefault: 'link' });
    const second = await publishLibraryRuntime({ checkout, cache });

    expect({
      firstGone: existsSync(first.root),
      current: listNamedRuntimes(join(checkout, checkoutRuntimeStore)).map(build => build.root),
      pointer: readDefaultRuntime('facet', cache),
    }).toEqual({
      firstGone: false,
      current: [second.root],
      pointer: expect.objectContaining({ mode: 'link', name: 'facet', cache: realpathSync(join(checkout, checkoutRuntimeStore)) }),
    });
  });

  it('rejects a directory that is not a built Facet or Clicky UI checkout', async () => {
    const other = join(scratch, 'other');
    write(join(other, 'package.json'), JSON.stringify({ name: 'report', version: '1.0.0' }));

    await expect(buildLibraryRuntime({ checkout: other, out: join(scratch, 'runtime') })).rejects.toThrow(`${other} is not a Facet or Clicky UI checkout`);
  });
});
