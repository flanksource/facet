import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePublishedRuntime, type PublishedRuntimeOptions } from '../../test/fixtures/published-runtime.js';
import { activeRuntimeIdentity, loadRuntimeChain, registeredProjectRuntimes, resolveRuntimeChain, runtimeSelection, selectRuntimes, withRuntimeChain, type RuntimeChain } from './chain.js';
import { setDefaultRuntime } from './default.js';
import { clicky, facet } from './layers.js';
import { publishNamedRuntime } from './named.js';

vi.mock('./installed.js', () => ({ installedRuntime: async () => ({ root: bundled }) }));

let scratch: string;
let cache: string;
let bundled: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/runtime-chain-')));
  cache = join(scratch, 'cache');
  bundled = join(scratch, 'bundled');
  writePublishedRuntime(bundled, { clickyRange: '^1.0.0', tools: { vite: '8.0.0' } });
  vi.stubEnv('FACET_CACHE_DIR', cache);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

const publish = (options: { name: 'facet' | 'clicky-ui'; version: string; store?: string } & PublishedRuntimeOptions) => publishNamedRuntime({
  cache: options.store ?? cache, name: options.name, version: options.version,
  prepare: async root => writePublishedRuntime(root, {
    libraries: [options.name === 'facet' ? facet : clicky],
    versions: { [facet]: options.version, [clicky]: options.version },
    ...options,
  }),
});

const resolveChain = () => resolveRuntimeChain({ cache, bundled });
const summary = (chain: RuntimeChain) => chain.links.map(link => `${link.library}@${link.version} ${link.source}${link.mode ? `:${link.mode}` : ''}`);

it('pins the same default runtime for the cache key and rendering until the request finishes', async () => {
  const before = await activeRuntimeIdentity();
  await withRuntimeChain(async () => {
    const cacheKey = await activeRuntimeIdentity();
    await publish({ name: 'facet', version: '2.0.0', clickyRange: '^1.0.0' });
    await setDefaultRuntime({ source: 'facet', cache });

    expect({ cacheKey, renderChain: (await resolveRuntimeChain()).id }).toEqual({ cacheKey: before, renderChain: before });
  });
  expect(await activeRuntimeIdentity()).not.toBe(before);
});

describe('resolveRuntimeChain', () => {
  it('uses the bundled runtime for both libraries when the cache has nothing else', async () => {
    const chain = await resolveChain();

    expect({ links: summary(chain), roots: chain.roots, notices: chain.notices })
      .toEqual({ links: ['facet@1.0.0 bundled', 'clicky-ui@1.0.0 bundled'], roots: [{ directory: realpathSync(bundled), libraries: [clicky, facet] }], notices: [] });
  });

  it('takes facet from a cache default built at another facet version, and clicky-ui from the bundled runtime', async () => {
    const facetBuild = await publish({ name: 'facet', version: '2.0.0', clickyRange: '^1.0.0' });
    await setDefaultRuntime({ source: 'facet', cache });

    const chain = await resolveChain();

    expect({ links: summary(chain), roots: chain.roots }).toEqual({
      links: ['facet@2.0.0 default:install', 'clicky-ui@1.0.0 bundled'],
      roots: [{ directory: realpathSync(bundled), libraries: [clicky] }, { directory: facetBuild.root, libraries: [facet] }],
    });
  });

  it('keeps an installed default older than the bundled runtime but notices it, naming both versions and the fixes', async () => {
    await publish({ name: 'facet', version: '0.9.0', clickyRange: '^1.0.0' });
    await setDefaultRuntime({ source: 'facet', cache });

    const chain = await resolveChain();

    expect({ links: summary(chain), notices: chain.notices }).toEqual({
      links: ['facet@0.9.0 default:install', 'clicky-ui@1.0.0 bundled'],
      notices: [`Cache default ${facet}@0.9.0 (installed) is older than the bundled ${facet}@1.0.0; run facet runtime default --clear facet to use the bundled runtime, or install a newer one with facet runtime default <checkout|facet@version>`],
    });
  });

  it('notices a linked default older than the bundled runtime with the checkout store to rebuild', async () => {
    const store = join(scratch, 'checkout/.tmp/facet-runtime');
    mkdirSync(join(scratch, 'checkout'), { recursive: true });
    writeFileSync(join(scratch, 'checkout/package.json'), JSON.stringify({ name: facet, version: '0.9.0' }));
    await publish({ name: 'facet', version: '0.9.0', clickyRange: '^1.0.0', store });
    await setDefaultRuntime({ source: join(scratch, 'checkout'), link: true, cache });

    const chain = await resolveChain();

    expect(chain.notices).toEqual([`Cache default ${facet}@0.9.0 (linked, ${store}) is older than the bundled ${facet}@1.0.0; run facet runtime default --clear facet to use the bundled runtime, or rebuild the checkout so it publishes a newer one into that store`]);
  });

  it('gives no notice for a default at the bundled version', async () => {
    await publish({ name: 'facet', version: '1.0.0', clickyRange: '^1.0.0' });
    await setDefaultRuntime({ source: 'facet', cache });

    expect((await resolveChain()).notices).toEqual([]);
  });

  it('skips a default built for another runtime contract with one notice naming how to clear it', async () => {
    const facetBuild = await publish({ name: 'facet', version: '2.0.0' });
    await setDefaultRuntime({ source: 'facet', cache });
    const manifest = join(facetBuild.root, 'facet-runtime.json');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), contract: 0 }));

    const chain = await resolveChain();

    expect({ links: summary(chain), notices: chain.notices }).toEqual({
      links: ['facet@1.0.0 bundled', 'clicky-ui@1.0.0 bundled'],
      notices: [expect.stringMatching(/^Cache default facet skipped: .*runtime contract 0.*; run facet runtime default --clear facet to stop using it$/)],
    });
  });

  it('skips a default whose build was deleted', async () => {
    const facetBuild = await publish({ name: 'facet', version: '2.0.0' });
    await setDefaultRuntime({ source: 'facet', cache });
    rmSync(facetBuild.root, { recursive: true });

    const chain = await resolveChain();

    expect({ links: summary(chain), notices: chain.notices.length }).toEqual({ links: ['facet@1.0.0 bundled', 'clicky-ui@1.0.0 bundled'], notices: 1 });
  });

  it("skips a clicky-ui default outside facet's peer range", async () => {
    await publish({ name: 'clicky-ui', version: '2.0.0' });
    await setDefaultRuntime({ source: 'clicky-ui', cache });

    const chain = await resolveChain();

    expect({ links: summary(chain), notices: chain.notices }).toEqual({
      links: ['facet@1.0.0 bundled', 'clicky-ui@1.0.0 bundled'],
      notices: [`Cache default clicky-ui skipped: ${clicky}@2.0.0 does not satisfy ${facet} 1.0.0's peer range ^1.0.0; run facet runtime default --clear clicky-ui to stop using it`],
    });
  });

  it('fails when no runtime provides a clicky-ui inside the selected facet peer range', async () => {
    await publish({ name: 'facet', version: '2.0.0', clickyRange: '^3.0.0' });
    await setDefaultRuntime({ source: 'facet', cache });

    await expect(resolveChain()).rejects.toThrow(`No Facet runtime provides ${clicky} satisfying ^3.0.0 (required by ${facet} 2.0.0); considered ${clicky}@1.0.0 (bundled)`);
  });

  it('follows each new build of a linked checkout', async () => {
    const store = join(scratch, 'checkout/.tmp/facet-runtime');
    mkdirSync(join(scratch, 'checkout'), { recursive: true });
    writeFileSync(join(scratch, 'checkout/package.json'), JSON.stringify({ name: facet, version: '2.0.0' }));
    await publish({ name: 'facet', version: '2.0.0', store });
    await setDefaultRuntime({ source: join(scratch, 'checkout'), link: true, cache });
    const before = await resolveChain();

    const rebuilt = await publish({ name: 'facet', version: '2.0.0', store });
    const after = await resolveChain();

    expect({ facet: after.links[0]!.root, changed: after.id !== before.id }).toEqual({ facet: rebuilt.root, changed: true });
  });

  it('prefers a newer compatible runtime in the shared store over the bundled one, but never an older one', async () => {
    await publish({ name: 'facet', version: '0.9.0' });
    const newer = await publish({ name: 'facet', version: '1.5.0' });

    const chain = await resolveChain();

    expect({ links: summary(chain), facet: chain.links[0]!.root }).toEqual({ links: ['facet@1.5.0 store', 'clicky-ui@1.0.0 bundled'], facet: newer.root });
  });
});

describe('project runtimes', () => {
  const kit = '@example/report-kit';
  const publishProject = (options: { version: string; requires?: Record<string, string> }) => publishNamedRuntime({
    cache, name: kit, version: options.version, requires: options.requires,
    prepare: async root => writePublishedRuntime(root, {
      libraries: [], tools: { [kit]: options.version },
      catalog: { specifier: kit, package: kit, version: options.version, layer: 'project', code: `export const kit = ${JSON.stringify(options.version)};` },
    }),
  });
  afterEach(() => selectRuntimes([], cache));

  it('composes a project runtime above the libraries and serves its exports from its own root', async () => {
    const project = await publishProject({ version: '1.0.0', requires: { [facet]: '^1.0.0' } });
    const plain = await resolveChain();

    const chain = await resolveRuntimeChain({ cache, bundled, projects: [kit] });
    const loaded = loadRuntimeChain(chain, cache);

    expect({
      roots: chain.roots, label: chain.label, changed: chain.id !== plain.id,
      kitVersion: loaded.graph.versions[kit], kitImport: loaded.graph.catalog.imports[kit],
      kitModule: readlinkSync(join(loaded.nodeModules, kit)), facetModule: readlinkSync(join(loaded.nodeModules, facet)),
    }).toEqual({
      roots: [{ directory: realpathSync(bundled), libraries: [clicky, facet] }, { directory: project.root, libraries: [] }],
      label: `facet@1.0.0 (bundled) + clicky-ui@1.0.0 (bundled) + ${kit}@1.0.0`, changed: true,
      kitVersion: '1.0.0', kitImport: '@flanksource/facet-template-runtime@0.0.0/project/@example/report-kit.mjs',
      kitModule: join(project.root, 'node_modules', kit), facetModule: join(realpathSync(bundled), 'node_modules', facet),
    });
  });

  it('keeps a project runtime across a new facet build without rebuilding it', async () => {
    const project = await publishProject({ version: '1.0.0', requires: { [facet]: '>=1.0.0' } });
    const before = await resolveRuntimeChain({ cache, bundled, projects: [kit] });
    await publish({ name: 'facet', version: '2.0.0', clickyRange: '^1.0.0' });

    const after = await resolveRuntimeChain({ cache, bundled, projects: [kit] });

    expect({ links: summary(after), project: after.projects.map(link => link.root), changed: after.id !== before.id })
      .toEqual({ links: ['facet@2.0.0 store', 'clicky-ui@1.0.0 bundled'], project: [project.root], changed: true });
  });

  it('fails when the chain is outside the Facet range the project runtime was built for', async () => {
    await publishProject({ version: '1.0.0', requires: { [facet]: '^2.0.0' } });

    await expect(resolveRuntimeChain({ cache, bundled, projects: [kit] }))
      .rejects.toThrow(`Runtime ${kit}@1.0.0 requires ${facet}@^2.0.0; the chain provides ${facet}@1.0.0`);
  });

  it('pins a library and adds a project runtime from --runtime selectors, including @latest', async () => {
    const facetBuild = await publish({ name: 'facet', version: '0.9.0', clickyRange: '^1.0.0' });
    await publishProject({ version: '1.0.0' });
    const newest = await publishProject({ version: '1.1.0' });

    await selectRuntimes(['facet@0.9.0', `${kit}@latest`], cache);
    const chain = await resolveChain();

    expect({ links: summary(chain), facet: chain.links[0]!.root, projects: chain.projects.map(link => link.root), selection: runtimeSelection()?.selectors })
      .toEqual({ links: ['facet@0.9.0 selected', 'clicky-ui@1.0.0 bundled'], facet: facetBuild.root, projects: [newest.root], selection: ['facet@0.9.0', `${kit}@latest`] });
  });

  it('finds the newest registered project runtime that satisfies a template dependency range', async () => {
    await publishProject({ version: '1.0.0' });
    const compatible = await publishProject({ version: '1.4.0' });
    await publishProject({ version: '2.0.0' });

    expect(registeredProjectRuntimes({ [kit]: '^1.0.0', 'left-pad': '^1.0.0' }, cache)).toEqual([compatible.root]);
  });

  it('selects a prerelease project runtime only when the template dependency range names a prerelease, as npm does', async () => {
    const stable = await publishProject({ version: '1.1.0' });
    const beta = await publishProject({ version: '1.2.3-beta.1' });

    expect({ plain: registeredProjectRuntimes({ [kit]: '^1.0.0' }, cache), prerelease: registeredProjectRuntimes({ [kit]: '^1.2.3-beta.0' }, cache) })
      .toEqual({ plain: [stable.root], prerelease: [beta.root] });
  });
});

describe('loadRuntimeChain', () => {
  it('keeps a tools-only bundle below active runtime catalogs', async () => {
    const entry = { specifier: '@vercel/oidc', package: '@vercel/oidc', version: '3.2.0', layer: 'clicky-ui' };
    writePublishedRuntime(bundled, { catalog: { ...entry, code: 'export default "bundled";' } });
    const active = await publish({ name: 'facet', version: '2.0.0', catalog: { ...entry, code: 'export default "active";' } });
    await publish({ name: 'clicky-ui', version: '2.0.0' });

    const { graph } = loadRuntimeChain(await resolveChain(), cache);

    expect(graph.files[graph.map.imports[entry.specifier]!]).toBe(join(active.root, 'browser-packages/template-runtime/clicky-ui/@vercel/oidc.mjs'));
  });

  it('composes the chain once and links each library from its runtime and tools from the bundled runtime', async () => {
    const facetBuild = await publish({ name: 'facet', version: '2.0.0', tools: { vite: '9.0.0' } });
    await setDefaultRuntime({ source: 'facet', cache });
    const chain = await resolveChain();

    const first = loadRuntimeChain(chain, cache);
    const second = loadRuntimeChain(chain, cache);

    expect({
      root: first.root, same: second.root === first.root,
      graph: existsSync(join(first.root, 'graph.json')),
      facet: readlinkSync(join(first.nodeModules, facet)),
      vite: readlinkSync(join(first.nodeModules, 'vite')),
      version: first.graph.versions[facet],
    }).toEqual({
      root: join(cache, 'graphs', chain.id), same: true, graph: true,
      facet: join(facetBuild.root, 'node_modules', facet),
      vite: join(realpathSync(bundled), 'node_modules', 'vite'),
      version: '2.0.0',
    });
  });
});
