import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProjectLayer, checkEnvironmentPeers, checkMissingPeers } from './build-layers.js';
import { createRuntimeBuildProgress } from './build-progress.js';
import { layersFile, type RuntimeCompiler } from './layers.js';

let scratch: string;
let root: string;
let chainModules: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/build-layers-')));
  root = join(scratch, 'project');
  chainModules = join(scratch, 'chain/node_modules');
  mkdirSync(chainModules, { recursive: true });
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const install = (directory: string, name: string, manifest: object = {}, files: Record<string, string> = {}) => {
  write(join(directory, name, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }));
  for (const [file, content] of Object.entries(files)) write(join(directory, name, file), content);
};
const sha384 = (code: string) => `sha384-${createHash('sha384').update(code).digest('base64')}`;
const progress = () => createRuntimeBuildProgress(new PassThrough());

describe('checkMissingPeers', () => {
  const kit = '@example/report-kit';

  it('names a mandatory peer that neither the project nor the chain provides', () => {
    install(join(root, 'node_modules'), 'example-charts', { peerDependencies: { d3: '^7.0.0', react: '^18.0.0', 'example-theme': '^2.0.0' }, peerDependenciesMeta: { 'example-theme': { optional: true } } });
    install(chainModules, 'react');

    expect(() => checkMissingPeers({ root, names: ['example-charts'], chainModules }))
      .toThrow('example-charts requires peer d3@^7.0.0, which neither the project nor the Facet runtime provides; add d3 to the project dependencies');
  });

  it('accepts peers installed by the project or linked from the chain, and optional peers nobody provides', () => {
    install(join(root, 'node_modules'), kit, { peerDependencies: { d3: '^7.0.0', react: '^18.0.0', 'example-theme': '*' }, peerDependenciesMeta: { 'example-theme': { optional: true } } });
    install(join(root, 'node_modules'), 'd3');
    install(chainModules, 'react');

    expect(() => checkMissingPeers({ root, names: [kit], chainModules })).not.toThrow();
  });
});

describe('checkEnvironmentPeers', () => {
  const plugin = (peers: Record<string, string>) => install(join(root, 'node_modules'), 'example-plugin', { peerDependencies: peers });

  it('rejects a dependency environment whose mandatory peer neither it nor the render chain provides', () => {
    plugin({ 'required-peer': '^1.0.0' });

    expect(() => checkEnvironmentPeers({ root, names: ['example-plugin'], inherited: {}, chainModules }))
      .toThrow('example-plugin requires peer required-peer@^1.0.0, which neither the project nor the Facet runtime provides; add required-peer to the project dependencies');
  });

  it('still rejects a peer the chain provides at an incompatible version', () => {
    plugin({ react: '^17.0.0' });
    install(chainModules, 'react');

    expect(() => checkEnvironmentPeers({ root, names: ['example-plugin'], inherited: { react: '18.3.1' }, chainModules }))
      .toThrow('example-plugin requires react@^17.0.0; the Facet runtime provides react@18.3.1');
  });

  it('accepts peers the chain provides at a compatible version', () => {
    plugin({ react: '^18.0.0' });
    install(chainModules, 'react');

    expect(() => checkEnvironmentPeers({ root, names: ['example-plugin'], inherited: { react: '18.3.1' }, chainModules })).not.toThrow();
  });
});

describe('buildProjectLayer', () => {
  const kit = '@example/report-kit';
  const inheritedId = 'example-icons@2.0.0';
  const unrelatedId = 'example-fonts@3.0.0';
  const inheritedPackages = {
    [inheritedId]: { name: 'example-icons', version: '2.0.0', path: 'browser-packages/icons', direct: true },
    [unrelatedId]: { name: 'example-fonts', version: '3.0.0', path: 'browser-packages/fonts' },
  };

  /** A compiler that exports one module of `kit` and one extra file inside the chain's example-icons package. */
  function fakeCompiler() {
    const kitCode = 'export const kit = 1;';
    const iconCode = 'export const extra = 1;';
    const kitUrl = `${kit}@1.0.0/index.mjs`;
    const iconUrl = `${inheritedId}/extra.mjs`;
    const iconSource = join(scratch, 'icons-source');
    write(join(iconSource, 'package.json'), JSON.stringify({ name: 'example-icons', version: '2.0.0' }));
    write(join(iconSource, 'extra.mjs'), iconCode);
    const entry = join(root, 'node_modules', kit, 'index.mjs');
    return {
      discoverRuntimeExports: vi.fn(() => ({ [kit]: { browser: entry, node: entry, version: '1.0.0' } })),
      buildBrowserRuntimeExports: vi.fn(async () => ({
        fragment: { fragment: 1, name: 'project', imports: { [kit]: kitUrl }, scopes: {}, remaps: {}, aliases: {}, inherits: [], integrity: { [kitUrl]: sha384(kitCode), [iconUrl]: sha384(iconCode) } },
        versions: { [kit]: '1.0.0' },
        packages: { [`${kit}@1.0.0`]: join(root, 'node_modules', kit), [inheritedId]: iconSource },
        files: { [kitUrl]: entry, [iconUrl]: join(iconSource, 'extra.mjs') },
      })),
    } as unknown as RuntimeCompiler;
  }

  function projectInstall() {
    write(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.0.0' }));
    install(join(root, 'node_modules'), kit, { version: '1.0.0' }, { 'index.mjs': 'export const kit = 1;' });
  }

  const build = (extras = [kit], api = fakeCompiler()) => buildProjectLayer({
    root, api, npmrc: '', progress: progress(), extras, chainModules,
    inherited: { versions: { react: '18.3.1', 'example-icons': '2.0.0' }, browserPackages: inheritedPackages },
  });

  it('keeps an inherited browser package entry when the project wrote files under it, and drops the ones it did not touch', async () => {
    projectInstall();

    const layers = await build();

    expect({
      packages: Object.keys(layers.browserPackages).sort(),
      icons: layers.browserPackages[inheritedId],
      file: existsSync(join(root, 'browser-packages/icons/extra.mjs')),
      saved: JSON.parse(readFileSync(join(root, layersFile), 'utf8')).browserPackages[inheritedId]?.path,
    }).toEqual({
      packages: [inheritedId, `${kit}@1.0.0`].sort(),
      icons: inheritedPackages[inheritedId],
      file: true,
      saved: 'browser-packages/icons',
    });
  });

  it("builds the project package's own exports beside its dependencies and records its version, so renders import it from the runtime instead of installing it", async () => {
    projectInstall();
    const project = '@example/report-project';
    install(join(root, 'node_modules'), project, { version: '4.5.6' }, { 'index.mjs': 'export const project = 1;' });
    const api = fakeCompiler();

    const layers = await build([kit, project], api);

    expect({ versions: layers.versions, discovered: vi.mocked(api.discoverRuntimeExports).mock.calls.map(([call]) => call.packages) })
      .toEqual({ versions: { [kit]: '1.0.0', [project]: '4.5.6' }, discovered: [[kit, project]] });
  });
});
