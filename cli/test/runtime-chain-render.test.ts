import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installedRuntime } from '../src/runtime/installed.js';
import { clicky, facet, layersFile } from '../src/runtime/layers.js';
import { readPublishedGraph, validatePublishedGraph, type RuntimeRoot } from '../src/runtime/published-graph.js';

const checkout = resolve(import.meta.dirname, '../..');
const plugin = resolve(import.meta.dirname, '../assets/plugins/facet-runtime.mjs');
const renderer = resolve(import.meta.dirname, 'fixtures/render-chain.mjs');

/** A facet-only runtime made from the checkout's own build, independent of the runtime that supplies clicky-ui. */
function writeFacetRuntime(root: string): string {
  const { version } = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8')) as { version: string };
  const path = `node_modules/${facet}`;
  mkdirSync(join(root, path), { recursive: true });
  cpSync(join(checkout, 'package.json'), join(root, path, 'package.json'));
  for (const directory of ['dist', 'remark']) cpSync(join(checkout, directory), join(root, path, directory), { recursive: true });
  const browserPackages = { [`${facet}@${version}`]: { name: facet, version, path, direct: true } };
  writeFileSync(join(root, layersFile), JSON.stringify({ versions: { [facet]: version }, browserPackages, browserCatalog: { versions: {}, imports: {}, scopes: {}, remaps: {}, integrity: {} } }));
  return version;
}

describe('a render graph composed from independent runtime directories', () => {
  let scratch: string;
  let chain: RuntimeRoot[];
  let base: string;
  let facetRoot: string;
  let facetVersion: string;

  beforeAll(async () => {
    scratch = realpathSync(mkdtempSync(join(process.cwd(), '.tmp', 'runtime-chain-')));
    base = realpathSync((await installedRuntime()).root);
    facetRoot = join(scratch, 'facet');
    facetVersion = writeFacetRuntime(facetRoot);
    chain = [{ directory: base, libraries: [clicky] }, { directory: facetRoot }];
  });
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it('takes facet from its own runtime and React from the clicky-ui runtime, with every file verified', () => {
    validatePublishedGraph(chain);
    const graph = readPublishedGraph(chain);
    const located = (specifier: string, root: string) => graph.files[graph.map.imports[specifier]!]!.startsWith(`${root}/`);

    expect({
      avatar: located(`${facet}/Avatar`, facetRoot),
      preset: located(`${facet}/tailwind-preset`, facetRoot),
      react: located('react', base),
      clickyPreset: located(`${clicky}/tailwind-preset`, base),
      facet: graph.versions[facet],
    }).toEqual({ avatar: true, preset: true, react: true, clickyPreset: true, facet: facetVersion });
  });

  it("renders a hook-using facet component with clicky-ui's React and loads facet's preset over clicky-ui's, in plain Node", () => {
    const graphFile = join(scratch, 'graph.json');
    writeFileSync(graphFile, JSON.stringify(readPublishedGraph(chain)));

    const result = JSON.parse(execFileSync(process.execPath, [renderer, plugin, graphFile], { encoding: 'utf8' })) as { html: string; presetExtendsClicky: boolean };

    expect({ id: /id=":R[^"]*:"/.test(result.html), initials: result.html.includes('AL'), presetExtendsClicky: result.presetExtendsClicky })
      .toEqual({ id: true, initials: true, presetExtendsClicky: true });
  });
});
