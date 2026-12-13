import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProjectRuntime } from './build-named.js';
import { buildProjectLayer } from './build-layers.js';
import { installModules } from './install.js';
import { installProjectPackage } from './project-package.js';
import { publishNamedRuntime } from './named.js';
import { toolPath } from './tools.js';

vi.mock('./chain.js', () => ({
  resolveRuntimeChain: vi.fn(async () => ({ label: 'the render chain', links: [], roots: [] })),
  checkRequirements: vi.fn(),
  loadRuntimeChain: vi.fn(() => ({ graph: { versions: {} }, nodeModules: '/chain/node_modules' })),
  extendRuntimeChain: vi.fn(() => ({ roots: [] })),
}));
vi.mock('./installed.js', () => ({ installedRuntimePayload: vi.fn(() => ({ versions: {} })) }));
vi.mock('./build-git.js', () => ({ readBuildGit: vi.fn(async () => undefined) }));
vi.mock('./tools.js', () => ({ toolPath: vi.fn() }));
vi.mock('./named.js', () => ({ publishNamedRuntime: vi.fn() }));
vi.mock('./install.js', () => ({ installModules: vi.fn() }));
vi.mock('./project-package.js', () => ({ installProjectPackage: vi.fn(), packDirectory: vi.fn() }));
vi.mock('./build-layers.js', () => ({ buildProjectLayer: vi.fn(async () => ({ browserPackages: {} })), buildRuntimeBase: vi.fn(), installRuntimePeers: vi.fn() }));
vi.mock('./published-graph.js', () => ({ readPublishedGraph: vi.fn() }));

const name = '@example/report-project';
let scratch: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/build-project-runtime-')));
});
afterEach(() => {
  vi.clearAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

const progress = { output: process.stderr, stage: vi.fn(), detail: vi.fn(), done: vi.fn() };

describe('buildProjectRuntime', () => {
  it('builds a runtime holding only the project package when the chain provides everything the project depends on', async () => {
    const project = join(scratch, 'project');
    const root = join(scratch, 'runtime');
    mkdirSync(project);
    mkdirSync(root);
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name, version: '1.0.0', peerDependencies: { '@flanksource/facet': '^1.0.0' } }));
    const compiler = join(scratch, 'compiler.mjs');
    writeFileSync(compiler, 'export function discoverRuntimeExports() {}');
    vi.mocked(toolPath).mockResolvedValue(compiler);
    vi.mocked(publishNamedRuntime).mockImplementation(async options => {
      await options.prepare(root);
      return { name: options.name, version: options.version } as Awaited<ReturnType<typeof publishNamedRuntime>>;
    });

    await buildProjectRuntime({ project, progress, cache: join(scratch, 'cache') });

    expect({
      installed: vi.mocked(installModules).mock.calls.length,
      packaged: vi.mocked(installProjectPackage).mock.calls.map(([call]) => call.name),
      discovered: vi.mocked(buildProjectLayer).mock.calls.map(([call]) => call.extras),
    }).toEqual({ installed: 0, packaged: [name], discovered: [[name]] });
  });
});
