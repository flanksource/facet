import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readBuildGit } from './build-git.js';
import { RUNTIME_CONTRACT } from './contract.js';
import { openNamedRuntime, deleteNamedRuntime, listNamedRuntimes, publishNamedRuntime, pruneSupersededBuilds } from './named.js';
import { writePublishedRuntime } from '../../test/fixtures/published-runtime.js';

let cache: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  cache = mkdtempSync(resolve('../.tmp/named-runtime-'));
});
afterEach(() => rmSync(cache, { recursive: true, force: true }));

const name = 'clicky-ui';
const version = '1.2.0';
const run = promisify(execFile);

function publish(prepare = (root: string) => writeFileSync(join(root, 'marker'), 'built')) {
  return publishNamedRuntime({ cache, name, version, prepare: async root => { prepare(root); return {}; } });
}

function runtimeCommand(...args: string[]) {
  return run(process.execPath, [
    resolve(import.meta.dirname, '../loaders/source.mjs'),
    resolve(import.meta.dirname, '../cli.ts'),
    'runtime', ...args,
  ], { env: { ...process.env, FACET_CACHE_DIR: cache } });
}

function listRuntimes(...flags: string[]) {
  return runtimeCommand('list', ...flags);
}

describe('named runtimes', () => {
  it('explains how to build the first runtime while preserving empty selector and JSON output', async () => {
    const empty = await listRuntimes();
    expect(empty.stdout).toBe('');
    expect(empty.stderr).toContain('No named Facet runtimes installed.');
    expect(empty.stderr).toContain('facet runtime build [project-dir]');

    const json = await listRuntimes('--json');
    expect(JSON.parse(json.stdout)).toEqual({ runtimes: [], defaults: [] });
    expect(json.stderr).not.toContain('facet runtime build [project-dir]');
  });

  it('lists build time for older runtimes without recorded Git metadata', async () => {
    const build = await publish();
    const selector = `${name}@${version}`;

    expect((await listRuntimes()).stdout.split('\n')[1]?.split(/ {2,}/)).toEqual([selector, build.builtAt, 'Unknown']);
    expect((await listRuntimes('--selectors')).stdout).toBe(`${selector}\n`);
    expect(JSON.parse((await listRuntimes('--json')).stdout)).toEqual({
      runtimes: [{ selector, name, version, builtAt: build.builtAt, path: build.root }],
      defaults: [],
    });
  });

  it('records the project commit and dirty state at build time', async () => {
    const project = join(cache, 'project');
    mkdirSync(project);
    const git = (...args: string[]) => run('git', args, { cwd: project });
    await git('init', '--quiet');
    writeFileSync(join(project, 'package.json'), '{}');
    await git('add', 'package.json');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'Initial project');
    const commit = (await git('rev-parse', 'HEAD')).stdout.trim();
    expect(await readBuildGit(project)).toEqual({ commit, dirty: false });
    writeFileSync(join(project, 'new.tsx'), 'export default () => null');
    const provenance = await readBuildGit(project);
    const build = await publishNamedRuntime({ cache, name, version, git: provenance, prepare: async () => ({}) });
    await git('add', 'new.tsx');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'Add a page');

    const selector = `${name}@${version}`;
    expect((await listRuntimes()).stdout.split('\n')[1]?.split(/ {2,}/)).toEqual([selector, build.builtAt, `${commit.slice(0, 12)} (dirty)`]);
    expect(JSON.parse((await listRuntimes('--json')).stdout)).toEqual({
      runtimes: [{ selector, name, version, builtAt: build.builtAt, path: build.root, git: { commit, dirty: true } }],
      defaults: [],
    });
    const runtime = await openNamedRuntime({ cache, selector: build.root });
    try { expect(runtime.git).toEqual({ commit, dirty: true }); }
    finally { runtime.close(); }
  });

  it('replaces a version for new readers while preserving a leased build', async () => {
    const first = await publish();
    const original = await openNamedRuntime({ cache, selector: name });
    try {
      const second = await publish();
      expect(listNamedRuntimes(cache).map(build => build.root)).toEqual([second.root]);
      expect(original.root).toEqual(first.root);
      const exact = await openNamedRuntime({ cache, selector: `${name}@${version}` });
      expect(exact.root).toEqual(second.root);
      exact.close();
      await expect(deleteNamedRuntime(cache, name)).rejects.toThrow('in use');
    } finally { original.close(); }
    await deleteNamedRuntime(cache, `${name}@${version}`);
    expect(listNamedRuntimes(cache)).toEqual([]);
  });

  it('preserves the current build when preparation fails', async () => {
    const first = await publish();
    await expect(publish(() => { throw new Error('failed compilation'); })).rejects.toThrow('failed compilation');
    expect(listNamedRuntimes(cache).map(build => build.root)).toEqual([first.root]);
  });

  it('serializes concurrent publication and validates delete selectors', async () => {
    const builds = await Promise.all([publish(), publish()]);
    expect(new Set(builds.map(build => build.id)).size).toBe(2);
    const [current] = listNamedRuntimes(cache);
    expect(builds.map(build => build.id)).toContain(current!.id);
    await expect(deleteNamedRuntime(cache, current!.root)).rejects.toThrow('name or name@version');
  });

  it('opens the same runtime after copying its folder out of the cache', async () => {
    const original = await publish();
    const folder = join(cache, 'exported');
    cpSync(original.root, folder, { recursive: true });
    await deleteNamedRuntime(cache, name);
    const exported = await openNamedRuntime({ cache, selector: folder });
    expect(exported).toMatchObject({ id: original.id, name, version, root: realpathSync(folder) });
    exported.close();
  });

  it('rejects --link for a runtime folder because it only registers Facet checkouts', async () => {
    const original = await publish();
    await expect(runtimeCommand('install', original.root, '--link')).rejects.toThrow('--link requires a Facet checkout');
  });

  it('registers a local runtime as a copy independent of its source', async () => {
    const original = await publishNamedRuntime({
      cache, name, version, artifactBuiltAt: '2026-07-22T18:00:00.000Z',
      git: { commit: 'a'.repeat(40), tag: `v${version}`, dirty: false },
      prepare: async root => {
        writeFileSync(join(root, 'marker'), 'built');
        return writePublishedRuntime(root);
      },
    });
    const folder = join(cache, 'exported');
    cpSync(original.root, folder, { recursive: true });
    await deleteNamedRuntime(cache, name);
    const sourceLease = join('.leases', '999999999-source');
    mkdirSync(join(folder, '.leases'), { recursive: true });
    writeFileSync(join(folder, sourceLease), '');
    symlinkSync('marker', join(folder, 'entry'));
    const sourceManifest = readFileSync(join(folder, 'facet-runtime.json'), 'utf8');
    const { stdout } = await runtimeCommand('install', folder);
    const installed = stdout.trim();
    expect(statSync(join(installed, 'marker')).ino).not.toBe(statSync(join(folder, 'marker')).ino);
    expect(readFileSync(join(folder, 'facet-runtime.json'), 'utf8')).toBe(sourceManifest);
    expect(existsSync(join(installed, sourceLease))).toBe(false);
    rmSync(folder, { recursive: true });

    const runtime = await openNamedRuntime({ cache, selector: `${name}@${version}` });
    try {
      expect(runtime).toMatchObject({ name, version, root: installed, artifactBuiltAt: original.artifactBuiltAt, git: original.git });
      expect(runtime.id).not.toBe(original.id);
      expect(readFileSync(join(runtime.root, 'entry'), 'utf8')).toBe('built');
    } finally { runtime.close(); }
  });

  it('rejects an incompatible local runtime without replacing the current registration', async () => {
    const original = await publish();
    const folder = join(cache, 'incompatible');
    cpSync(original.root, folder, { recursive: true });
    const manifest = join(folder, 'facet-runtime.json');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), abi: '0' }));

    await expect(runtimeCommand('install', folder)).rejects.toThrow('Node ABI 0');
    expect(listNamedRuntimes(cache).map(build => build.root)).toEqual([original.root]);
  });

  it('removes the builds a publication supersedes that no process is reading, keeping the leased one until it closes', async () => {
    const leased = await publish();
    const reader = await openNamedRuntime({ cache, selector: leased.root });
    const unread = await publish();
    const current = await publish();
    const whileRead = [leased, unread, current].map(build => existsSync(build.root));

    reader.close();
    const removed = await pruneSupersededBuilds(cache, name);

    expect({ whileRead, removed, left: [leased, unread, current].map(build => existsSync(build.root)) })
      .toEqual({ whileRead: [true, false, true], removed: [leased.root], left: [false, false, true] });
  });

  it('stores a scoped project runtime under its package name and selects its newest build with @latest', async () => {
    const scoped = '@example/report-kit';
    await publishNamedRuntime({ cache, name: scoped, version: '1.0.0', prepare: async () => ({}) });
    const newest = await publishNamedRuntime({ cache, name: scoped, version: '1.1.0', requires: { '@flanksource/facet': '^1.0.0' }, prepare: async () => ({}) });

    const latest = await openNamedRuntime({ cache, selector: `${scoped}@latest` });
    latest.close();

    expect({
      listed: listNamedRuntimes(cache).map(build => `${build.name}@${build.version}`),
      directory: existsSync(join(cache, 'named-runtimes', '@example+report-kit')),
      latest: latest.root, requires: latest.requires,
    }).toEqual({
      listed: [`${scoped}@1.1.0`, `${scoped}@1.0.0`], directory: true,
      latest: newest.root, requires: { '@flanksource/facet': '^1.0.0' },
    });
    await expect(publishNamedRuntime({ cache, name: scoped, version: 'latest', prepare: async () => ({}) })).rejects.toThrow('cannot be published as a version');
  });

  it('records the runtime contract it was built for', async () => {
    const runtime = await publish();

    expect(JSON.parse(readFileSync(join(runtime.root, 'facet-runtime.json'), 'utf8')).contract).toBe(RUNTIME_CONTRACT);
  });

  it.each([
    ['another runtime contract', { contract: RUNTIME_CONTRACT + 1 }, `runtime contract ${RUNTIME_CONTRACT + 1}`],
    ['no runtime contract', { contract: undefined }, 'runtime contract none'],
  ])('rejects a runtime built for %s', async (_case, change, message) => {
    const original = await publish();
    const folder = join(cache, 'other-contract');
    cpSync(original.root, folder, { recursive: true });
    const manifest = join(folder, 'facet-runtime.json');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), ...change }));

    await expect(openNamedRuntime({ cache, selector: folder })).rejects.toThrow(`${message}; rebuild it for runtime contract ${RUNTIME_CONTRACT}`);
  });

  it.each(['missing file', 'conflicting integrity'])('preserves the current registration on a browser graph with %s', async (failure) => {
    const original = await publish();
    const folder = join(cache, 'incomplete');
    cpSync(original.root, folder, { recursive: true });
    writePublishedRuntime(folder);
    let message: string;
    if (failure === 'missing file') {
      rmSync(join(folder, 'browser-packages/facet/entry.mjs'));
      message = 'browser-packages/facet/entry.mjs';
    } else {
      const path = join(folder, 'runtime-layers.json');
      const layers = JSON.parse(readFileSync(path, 'utf8'));
      layers.browserCatalog.integrity['@flanksource/facet@1.0.0/entry.mjs'] = `sha384-${'A'.repeat(64)}`;
      writeFileSync(path, JSON.stringify(layers));
      message = 'Conflicting runtime export integrity';
    }
    await expect(runtimeCommand('install', folder)).rejects.toThrow(message);
    expect(listNamedRuntimes(cache).map(build => build.root)).toEqual([original.root]);
  });
});
