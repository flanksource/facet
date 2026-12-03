import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePublishedRuntime } from '../../test/fixtures/published-runtime.js';
import { readBuildGit } from '../runtime/build-git.js';
import { RUNTIME_CONTRACT } from '../runtime/contract.js';
import { setDefaultRuntime } from '../runtime/default.js';
import { devRuntime } from '../runtime/dev.js';
import { installedRuntime, installedRuntimePayload } from '../runtime/installed.js';
import { clicky, facet } from '../runtime/layers.js';
import { publishNamedRuntime } from '../runtime/named.js';
import { runtimePlatform, runtimePlatformName } from '../runtime/platform.js';
import { Logger } from '../utils/logger.js';
import { checkActiveRuntime, inspectRuntimes, renderRuntimeInventory } from './doctor-runtime.js';

vi.mock('../runtime/installed.js', { spy: true });
vi.mock('../runtime/dev.js', { spy: true });

const builtAt = '2026-07-22T18:00:00.000Z';
const version = '1.2.0';
const tag = `v${version}`;
const archiveBytes = 4096;
let scratch: string;
let cache: string;

beforeEach(() => {
  const parent = resolve('../.tmp');
  mkdirSync(parent, { recursive: true });
  scratch = realpathSync(mkdtempSync(join(parent, 'doctor-runtimes-')));
  cache = join(scratch, 'cache');
  vi.stubEnv('FACET_CACHE_DIR', cache);
  vi.stubEnv('FACET_DEV_ROOT', undefined);
  vi.mocked(devRuntime).mockReturnValue(undefined);
  vi.mocked(installedRuntimePayload).mockReturnValue({
    schema: 1, facetVersion: version, target: runtimePlatform(), sha256: 'a'.repeat(64), versions: {},
    builtAt, archiveBytes, git: { tag, commit: 'b'.repeat(40), dirty: false },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

function gitFixture() {
  const checkout = join(scratch, 'checkout');
  mkdirSync(checkout);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.com');
  git('config', 'commit.gpgSign', 'false');
  writeFileSync(join(checkout, 'package.json'), '{}');
  git('add', 'package.json');
  git('commit', '--quiet', '-m', 'Create package');
  git('-c', 'tag.gpgSign=false', 'tag', '-a', tag, '-m', 'Tag package');
  return { checkout, git, commit: git('rev-parse', 'HEAD') };
}

describe('doctor active runtime check', () => {
  const facetDefault = async (contract?: number) => {
    const bundled = join(scratch, 'bundled');
    writePublishedRuntime(bundled);
    vi.mocked(installedRuntime).mockResolvedValue({ root: bundled, nodeModules: join(bundled, 'node_modules'), identity: 'a'.repeat(64) });
    const build = await publishNamedRuntime({ cache, name: 'facet', version: '2.0.0', prepare: async root => writePublishedRuntime(root, { libraries: [facet], versions: { [facet]: '2.0.0' } }) });
    await setDefaultRuntime({ source: 'facet', cache });
    if (contract !== undefined) {
      const manifest = join(build.root, 'facet-runtime.json');
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), contract }));
    }
    return build;
  };

  it('names the cache default it renders with, and the contract, platform and ABI it was matched on', async () => {
    const build = await facetDefault();

    expect(await checkActiveRuntime()).toEqual({
      id: 'global-modules', name: 'Active page runtime', status: 'pass',
      message: `${facet}@2.0.0 (cache default, installed) ${build.root}; ${clicky}@1.0.0 (bundled) ${join(scratch, 'bundled')}; runtime contract ${RUNTIME_CONTRACT}, ${runtimePlatformName()}, Node ABI ${process.versions.modules}`,
    });
  });

  it('warns with the reason when a cache default cannot be used', async () => {
    await facetDefault(RUNTIME_CONTRACT + 1);

    expect(await checkActiveRuntime()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining(`${facet}@1.0.0 (bundled)`),
      hint: expect.stringMatching(/^Cache default facet skipped: .*runtime contract 2/),
    });
  });
});

describe('doctor runtime inventory', () => {
  it('uses the recorded exact tag, dirty flag, and build time to classify distributions', async () => {
    const { checkout, git, commit } = gitFixture();
    await publishNamedRuntime({ cache, name: 'tagged', version, git: await readBuildGit(checkout), artifactBuiltAt: builtAt, prepare: async () => ({}) });
    writeFileSync(join(checkout, 'change.ts'), 'export {};');
    await publishNamedRuntime({ cache, name: 'dirty', version, git: await readBuildGit(checkout), prepare: async () => ({}) });
    git('add', 'change.ts');
    git('commit', '--quiet', '-m', 'Add source');
    await publishNamedRuntime({ cache, name: 'untagged', version, git: await readBuildGit(checkout), prepare: async () => ({}) });
    await publishNamedRuntime({ cache, name: 'legacy', version, prepare: async () => ({}) });

    const { runtimes, warnings } = await inspectRuntimes();
    expect(warnings).toEqual([]);
    expect(runtimes).toMatchObject([
      { selector: `facet@${version} (bundled)`, type: 'dist-git', sizeBytes: archiveBytes, sizeBasis: 'archive', builtAt },
      { selector: `dirty@${version}`, type: 'dist-local', git: { commit, tag, dirty: true } },
      { selector: `legacy@${version}`, type: 'dist-local' },
      { selector: `tagged@${version}`, type: 'dist-git', git: { commit, tag, dirty: false }, builtAt },
      { selector: `untagged@${version}`, type: 'dist-local', git: { commit: git('rev-parse', 'HEAD'), dirty: false } },
    ]);
    expect(runtimes[4]?.git?.tag).toBeUndefined();
    const logger = new Logger();
    const log = vi.spyOn(logger, 'log').mockImplementation(() => {});
    renderRuntimeInventory(runtimes, logger);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`dist-local · ${tag}-dirty`));
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`dist-git · ${tag}`));
  });

  it('reads live linked checkout state and measures only regular files inside the runtime', async () => {
    const { checkout, commit } = gitFixture();
    const build = 'dist/runtime/link.json';
    mkdirSync(join(checkout, 'dist/runtime'), { recursive: true });
    writeFileSync(join(checkout, '.git/info/exclude'), 'dist/\n');
    writeFileSync(join(checkout, build), '{}');
    const links = [{ id: 'facet', library: '@flanksource/facet', checkout, build }];
    const runtime = await publishNamedRuntime({ cache, name: 'linked', version, links, git: { commit, tag, dirty: false }, prepare: async root => {
      writeFileSync(join(root, 'payload'), 'hello');
      symlinkSync(checkout, join(root, 'external'));
      mkdirSync(join(root, '.leases'));
      writeFileSync(join(root, '.leases', 'lease'), 'leased');
      return {};
    } });
    writeFileSync(join(checkout, 'edit.ts'), 'export {};');

    const { runtimes, warnings } = await inspectRuntimes();
    expect(warnings).toEqual([]);
    expect(runtimes).toContainEqual(expect.objectContaining({
      selector: `linked@${version}`, type: 'src-local', builtAt: runtime.builtAt,
      sizeBytes: lstatSync(join(runtime.root, 'facet-runtime.json')).size + Buffer.byteLength('hello'),
      sizeBasis: 'runtime-directory', git: { commit, tag, dirty: false },
      links: [{ ...links[0], git: { commit, tag, dirty: true } }],
    }));
  });

  it('reports active dev inputs with an artifact modification timestamp', async () => {
    const { checkout: facetRoot, commit } = gitFixture();
    const clickyUiRoot = join(facetRoot, 'clicky');
    const compilerRoot = join(facetRoot, 'compiler');
    const compiler = join(compilerRoot, 'dependencies.mjs');
    mkdirSync(join(facetRoot, 'node_modules/@flanksource'), { recursive: true });
    mkdirSync(compilerRoot);
    symlinkSync(compilerRoot, join(facetRoot, 'node_modules/@flanksource/page-runtime'));
    const time = new Date(builtAt);
    for (const root of [facetRoot, clickyUiRoot]) {
      mkdirSync(join(root, 'dist/runtime'), { recursive: true });
      const manifest = join(root, 'dist/runtime/importmap.json');
      writeFileSync(manifest, '{}');
      utimesSync(manifest, time, time);
    }
    writeFileSync(compiler, 'export {};');
    utimesSync(compiler, time, time);
    vi.mocked(devRuntime).mockReturnValue({ facetRoot, clickyUiRoot, compiler });

    const { runtimes, warnings } = await inspectRuntimes();
    expect(warnings).toEqual([]);
    expect(runtimes[1]).toMatchObject({
      selector: '--dev', type: 'dist-local', path: facetRoot, git: { commit, tag, dirty: true },
      sizeBasis: 'dev-artifacts', sizeBytes: Buffer.byteLength('{}{}export {};'), builtAt, builtAtSource: 'artifact-mtime',
      links: [{ checkout: facetRoot }, { checkout: clickyUiRoot }, { checkout: compilerRoot }],
    });
  });

  it('warns about missing builds and missing link artifacts while reporting other runtimes', async () => {
    const { checkout } = gitFixture();
    const missing = await publishNamedRuntime({ cache, name: 'missing', version, prepare: async () => ({}) });
    const links = [{ id: 'facet', library: '@flanksource/facet', checkout, build: 'dist/runtime/link.json' }];
    await publishNamedRuntime({ cache, name: 'linked', version, links, prepare: async () => ({}) });
    await publishNamedRuntime({ cache, name: 'broken', version, prepare: async () => ({}) });
    const index = join(cache, 'named-runtimes/broken/index.json');
    writeFileSync(index, '{');
    rmSync(missing.root, { recursive: true });

    const { runtimes, warnings } = await inspectRuntimes();
    expect(runtimes).toHaveLength(3);
    expect(warnings).toEqual([
      expect.stringContaining(join(cache, 'named-runtimes/broken')),
      expect.stringContaining(join(checkout, 'dist/runtime/link.json')),
      expect.stringContaining(missing.root),
    ]);
  });
});
