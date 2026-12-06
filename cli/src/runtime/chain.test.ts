import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePublishedRuntime, type PublishedRuntimeOptions } from '../../test/fixtures/published-runtime.js';
import { activeRuntimeIdentity, loadRuntimeChain, resolveRuntimeChain, withRuntimeChain, type RuntimeChain } from './chain.js';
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

describe('loadRuntimeChain', () => {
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
