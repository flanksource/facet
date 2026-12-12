import { existsSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { snapshotPackageManifest } from '../builders/consumer-dependencies.js';
import { resolveRuntimeChain, runtimeSelection, type RuntimeChain } from '../runtime/chain.js';
import { resolveHTMLRuntime } from './html-runtime.js';
import { installedRuntimePayload } from '../runtime/installed.js';
import { clicky, facet, readRuntimeLayers } from '../runtime/layers.js';

vi.mock('../builders/consumer-dependencies.js', () => ({ snapshotPackageManifest: vi.fn() }));
vi.mock('../runtime/installed.js', () => ({ installedRuntimePayload: vi.fn() }));
vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>(), existsSync: vi.fn() }));
vi.mock('../runtime/chain.js', () => ({ resolveRuntimeChain: vi.fn(), runtimeSelection: vi.fn() }));
vi.mock('../runtime/layers.js', async importOriginal => ({ ...await importOriginal<typeof import('../runtime/layers.js')>(), readRuntimeLayers: vi.fn() }));

const versions = { [facet]: '1.2.3', [clicky]: '4.5.6', react: '19.0.0' };
const pins = { [facet]: versions[facet], [clicky]: versions[clicky] };
const git = { commit: 'a'.repeat(40), tag: `v${versions[facet]}`, dirty: false };
const bundledChain = { projects: [], links: [{ library: 'facet', version: versions[facet], source: 'bundled' }, { library: 'clicky-ui', version: versions[clicky], source: 'bundled' }] };
const provides = (provided: Record<string, string>) => vi.mocked(readRuntimeLayers).mockReturnValue({ versions: provided } as ReturnType<typeof readRuntimeLayers>);

beforeEach(() => {
  vi.mocked(resolveRuntimeChain).mockResolvedValue(bundledChain as unknown as RuntimeChain);
  provides(versions);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  { npm: true, git: { ...git, tag: 'v2.0.0' }, hasDocument: true, expected: { [facet]: '2.0.0', [clicky]: versions[clicky] } },
  { npm: true, git: { ...git, tag: 'v2.0.0', dirty: true }, hasDocument: true, expected: undefined },
  { npm: undefined, git: undefined, hasDocument: true, expected: undefined },
] as const)('pins a cache default facet only when it is a clean npm release ($npm, $git.dirty)', async ({ npm, git: runtimeGit, hasDocument, expected }) => {
  vi.mocked(existsSync).mockReturnValue(hasDocument);
  provides({ ...versions, [facet]: '2.0.0' });
  vi.mocked(installedRuntimePayload).mockReturnValue({ npm: true, git, versions, facetVersion: versions[facet] } as ReturnType<typeof installedRuntimePayload>);
  vi.mocked(resolveRuntimeChain).mockResolvedValue({ projects: [], links: [
    { library: 'facet', version: '2.0.0', source: 'default', root: '/default', runtime: { root: '/default', version: '2.0.0', npm, git: runtimeGit } },
    bundledChain.links[1],
  ] } as unknown as RuntimeChain);
  vi.mocked(snapshotPackageManifest).mockResolvedValue(undefined);
  expect(await resolveHTMLRuntime({})).toEqual(expected);
});

it.each([
  { npm: true, git, expected: pins },
  { npm: true, git: { ...git, dirty: true }, expected: undefined },
  { npm: true, git: undefined, expected: undefined },
  { npm: undefined, git, expected: undefined },
] as const)('requires npm provenance and a clean release for the default runtime ($npm, $git.dirty)', async ({ npm, git, expected }) => {
  vi.mocked(installedRuntimePayload).mockReturnValue({ npm, git, versions, facetVersion: versions[facet] } as ReturnType<typeof installedRuntimePayload>);
  expect(await resolveHTMLRuntime({})).toEqual(expected);
});

it.each([
  { npm: true, git: undefined, links: undefined, hasDocument: true, expected: pins },
  { npm: true, git: undefined, links: undefined, hasDocument: false, expected: undefined },
  { npm: true, git, links: undefined, hasDocument: false, expected: pins },
  { npm: true, git: { ...git, dirty: true }, links: undefined, hasDocument: true, expected: undefined },
  { npm: true, git, links: [{ id: 'facet' }], hasDocument: true, expected: undefined },
  { npm: undefined, git, links: undefined, hasDocument: true, expected: undefined },
] as const)('uses the selected pins only for a clean npm registration with a published document runtime ($npm, $git.dirty, $links, $hasDocument)', async ({ npm, git, links, hasDocument, expected }) => {
  vi.mocked(existsSync).mockReturnValue(hasDocument);
  const runtime = { root: '/runtime', version: versions[facet], npm, git, links };
  vi.mocked(runtimeSelection).mockReturnValue({ libraries: { facet: '/runtime', 'clicky-ui': '/runtime' }, projects: [], selectors: ['facet'] });
  vi.mocked(resolveRuntimeChain).mockResolvedValue({ projects: [], links: [
    { library: 'facet', version: versions[facet], source: 'selected', root: '/runtime', runtime },
    { library: 'clicky-ui', version: versions[clicky], source: 'selected', root: '/runtime', runtime },
  ] } as unknown as RuntimeChain);
  expect(await resolveHTMLRuntime({})).toEqual(expected);
  expect(installedRuntimePayload).not.toHaveBeenCalled();
  expect(snapshotPackageManifest).not.toHaveBeenCalled();
});

it("judges a clicky-ui registration copied from the shipped runtime by the Facet release tag it carries, not by its Clicky UI version label", async () => {
  const runtime = { root: '/runtime', version: versions[clicky], npm: true, git, links: undefined };
  vi.mocked(runtimeSelection).mockReturnValue({ libraries: { facet: '/runtime', 'clicky-ui': '/runtime' }, projects: [], selectors: ['clicky-ui'] });
  vi.mocked(resolveRuntimeChain).mockResolvedValue({ projects: [], links: [
    { library: 'facet', version: versions[facet], source: 'selected', root: '/runtime', runtime },
    { library: 'clicky-ui', version: versions[clicky], source: 'selected', root: '/runtime', runtime },
  ] } as unknown as RuntimeChain);
  vi.mocked(existsSync).mockReturnValue(false);

  expect(await resolveHTMLRuntime({})).toEqual(pins);
  vi.mocked(readRuntimeLayers).mockReturnValue({ versions: { ...versions, [facet]: '1.2.4' } } as ReturnType<typeof readRuntimeLayers>);
  expect(await resolveHTMLRuntime({})).toBeUndefined();
});

it('bundles when a project runtime is in the chain, since npm cannot serve its packages', async () => {
  vi.mocked(installedRuntimePayload).mockReturnValue({ npm: true, git, versions, facetVersion: versions[facet] } as ReturnType<typeof installedRuntimePayload>);
  vi.mocked(resolveRuntimeChain).mockResolvedValue({ ...bundledChain, projects: [{ name: '@example/report-kit', version: '1.0.0', root: '/project' }] } as unknown as RuntimeChain);
  expect(await resolveHTMLRuntime({ skipModules: true })).toBeUndefined();
});

it('bundles for a workspace dependency in the default runtime', async () => {
  vi.mocked(installedRuntimePayload).mockReturnValue({ npm: true, git, versions, facetVersion: versions[facet] } as ReturnType<typeof installedRuntimePayload>);
  vi.mocked(snapshotPackageManifest).mockResolvedValue(JSON.stringify({ dependencies: { [clicky]: 'link:/workspace/clicky-ui' } }));
  expect(await resolveHTMLRuntime({})).toBeUndefined();
  expect(await resolveHTMLRuntime({ skipModules: true })).toEqual(pins);
});
