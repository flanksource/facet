import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installNamedRuntime } from './install-named.js';
import { listNamedRuntimes, publishNamedRuntime } from './named.js';
import { writePublishedRuntime } from '../../test/fixtures/published-runtime.js';
import { runtimeStylesPath } from './compilation.js';

const fixture = vi.hoisted(() => ({ shipped: '' }));
vi.mock('./installed.js', () => ({ installedRuntime: async () => ({ root: fixture.shipped }) }));

const browserPackages = { '@flanksource/facet@0.1.77': { name: '@flanksource/facet', version: '0.1.77', path: 'browser-packages/facet' } };
const stubBuilder = `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
interface Options { libraryDir: string; outDir: string; entries: Record<string, string>; defines: Record<string, string | boolean | number>; base?: unknown }
export async function buildLinkRuntime(options: Options) {
  const manifest = JSON.parse(readFileSync(join(options.libraryDir, 'package.json'), 'utf8')) as { name: string; version: string };
  const build = { link: 1, library: manifest.name, version: manifest.version, libraryDir: options.libraryDir, outDir: options.outDir, entries: options.entries, defines: options.defines, base: options.base ?? null };
  writeFileSync(join(options.outDir, 'link.json'), JSON.stringify(build));
  return build;
}
`;

let scratch: string;
let facet: string;
let ui: string;
let cache: string;
let report: string[];

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const write = (path: string, content = '') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const install = (source: string, link = true) => installNamedRuntime({ source, link, report: line => report.push(line) });

function createFixtures(): void {
  const monorepo = join(scratch, 'clicky-ui');
  ui = join(monorepo, 'packages/ui');
  const pageRuntime = join(monorepo, 'packages/page-runtime');
  facet = join(scratch, 'facet');
  write(join(ui, 'package.json'), JSON.stringify({
    name: '@flanksource/clicky-ui', version: '0.3.82',
    exports: {
      './react-grab': { types: './dist/react-grab/index.d.ts', import: './dist/react-grab/index.js' },
      './runtime/*': './dist/runtime/*',
      '.': { types: './dist/index.d.ts', import: './dist/index.js', require: './dist/index.cjs' },
      './data': { types: './dist/data.d.ts', import: './dist/data.js' },
      './comments/gavel': { import: './dist/comments-gavel.js' },
      './styles.css': './dist/styles.css',
      './oxlint-plugins': './oxlint-plugins/clicky-ui.js',
    },
  }));
  for (const file of ['dist/index.js', 'dist/data.js', 'dist/comments-gavel.js', 'dist/react-grab/index.js', 'dist/styles.css', 'dist/runtime/barrels.json']) write(join(ui, file));
  write(join(ui, 'dist/runtime/importmap.json'), JSON.stringify({ name: '@flanksource/clicky-ui', imports: { '@flanksource/clicky-ui': '/ui/index.js' } }));
  for (const file of ['src/index.ts', 'src/data.ts', 'src/comments-gavel.ts', 'src/data.test.ts']) write(join(ui, file));
  write(join(monorepo, '.gitignore'), 'dist/\n');
  git(monorepo, 'init', '--quiet');
  git(monorepo, 'add', '.');
  git(monorepo, 'commit', '--quiet', '-m', 'Initial');
  git(monorepo, 'tag', 'v1.2.3');
  write(join(ui, 'src/untracked.ts'));

  write(join(pageRuntime, 'package.json'), JSON.stringify({ name: '@flanksource/page-runtime', exports: { './build/dependencies': './dist/build/dependencies.mjs', './link/build': './src/link/build.ts' } }));
  write(join(pageRuntime, 'dist/build/dependencies.mjs'));
  write(join(pageRuntime, 'src/link/build.ts'), stubBuilder);

  write(join(facet, 'package.json'), JSON.stringify({
    name: '@flanksource/facet', version: '0.1.77',
    exports: {
      '.': { types: './dist/components/index.d.ts', import: './dist/components/index.js' },
      './styles.css': './dist/styles.css',
      './page-styles': { import: './dist/page-styles/index.mjs' },
      './runtime/*': './dist/runtime/*',
      './tailwind-preset': { import: './dist/page-styles/preset.mjs' },
      './cli': { import: './cli/dist/index.mjs' },
      './*': { types: './dist/components/*.d.ts', import: './dist/components/*.js' },
      './package.json': './package.json',
    },
  }));
  write(join(facet, 'cli/src/cli.ts'));
  write(join(facet, 'dist/runtime/importmap.json'), JSON.stringify({ name: '@flanksource/facet', imports: {} }));
  for (const file of ['dist/components/index.js', 'dist/components/Page.js', 'dist/components/diagram/Arrow.js', 'dist/components/Page.d.ts', 'dist/components/Page.js.map', 'dist/page-styles/preset.mjs', 'dist/page-styles/index.mjs', 'dist/styles.css']) write(join(facet, file));
  for (const file of ['src/components/index.tsx', 'src/components/Page.tsx', 'src/components/Page.test.tsx', 'src/components/diagram/Arrow.tsx', 'src/page-styles/preset.mjs']) write(join(facet, file));
  write(join(facet, '.gitignore'), 'dist/\nnode_modules/\n');
  git(facet, 'init', '--quiet');
  git(facet, 'add', '.');
  git(facet, 'commit', '--quiet', '-m', 'Initial');
  mkdirSync(join(facet, 'node_modules/@flanksource'), { recursive: true });
  symlinkSync(ui, join(facet, 'node_modules/@flanksource/clicky-ui'), 'junction');
  symlinkSync(pageRuntime, join(facet, 'node_modules/@flanksource/page-runtime'), 'junction');
  symlinkSync(realpathSync(resolve('node_modules/@oxc-node')), join(facet, 'node_modules/@oxc-node'), 'junction');

  fixture.shipped = join(scratch, 'shipped');
  write(join(fixture.shipped, 'runtime-layers.json'), JSON.stringify({ versions: {}, browserPackages, browserCatalog: {} }));
  write(join(fixture.shipped, 'browser-packages/facet/package.json'), '{}');
}

beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/install-link-')));
  cache = join(scratch, 'cache');
  report = [];
  vi.stubEnv('FACET_CACHE_DIR', cache);
  createFixtures();
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(scratch, { recursive: true, force: true }); });

describe('facet runtime install --link', () => {
  it('snapshots the Facet checkout stylesheet independently of the shipped runtime', async () => {
    const checkoutStyles = join(facet, 'dist/styles.css');
    const shippedStyles = join(fixture.shipped, 'node_modules/@flanksource/facet/dist/styles.css');
    write(checkoutStyles, '.checkout { color: red; }');
    write(shippedStyles, '.shipped { color: blue; }');

    const installed = await install(facet);
    write(checkoutStyles, '.checkout { color: green; }');

    expect([readFileSync(runtimeStylesPath(installed.root), 'utf8'), readFileSync(shippedStyles, 'utf8')]).toEqual([
      '.checkout { color: red; }', '.shipped { color: blue; }',
    ]);
  });

  it('registers a facet-link runtime whose manifest links the Clicky UI and Facet checkouts', async () => {
    const installed = await install(facet);
    const manifest = readJson(join(installed.root, 'facet-runtime.json'));
    expect(manifest).toMatchObject({ schema: 1, name: 'facet-link', version: '0.1.77', browserPackages, git: { commit: git(facet, 'rev-parse', 'HEAD'), dirty: false } });
    expect(manifest.links).toEqual([
      { id: 'clicky-ui', library: '@flanksource/clicky-ui', checkout: ui, build: 'dist/runtime/link.json' },
      { id: 'facet', library: '@flanksource/facet', checkout: facet, build: 'dist/runtime/link.json' },
    ]);
    expect(listNamedRuntimes(cache).map(({ name, version, links }) => ({ name, version, links }))).toEqual([{ name: 'facet-link', version: '0.1.77', links: manifest.links }]);
    expect(existsSync(join(installed.root, 'runtime-layers.json'))).toBe(true);
  });

  it('builds Clicky UI first with every browser subpath export mapped to source and the checkout git constants', async () => {
    await install(facet);
    const build = readJson(join(ui, 'dist/runtime/link.json'));
    const commit = git(ui, 'rev-parse', '--short', 'HEAD');
    expect(build).toEqual({
      link: 1, library: '@flanksource/clicky-ui', version: '0.3.82', libraryDir: ui, outDir: join(ui, 'dist/runtime'), base: null,
      entries: {
        '@flanksource/clicky-ui': 'src/index.ts',
        '@flanksource/clicky-ui/data': 'src/data.ts',
        '@flanksource/clicky-ui/comments/gavel': 'src/comments-gavel.ts',
      },
      defines: { __CLICKY_COMMIT__: commit, __CLICKY_TAG__: 'v1.2.3', __CLICKY_DATE__: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), __CLICKY_DIRTY__: true },
    });
  });

  it('builds Facet on the Clicky UI fragment with wildcard exports mapped to source', async () => {
    await install(facet);
    expect(readJson(join(facet, 'dist/runtime/link.json'))).toEqual({
      link: 1, library: '@flanksource/facet', version: '0.1.77', libraryDir: facet, outDir: join(facet, 'dist/runtime'), defines: {},
      base: readJson(join(ui, 'dist/runtime/importmap.json')),
      entries: {
        '@flanksource/facet': 'src/components/index.tsx',
        '@flanksource/facet/index': 'src/components/index.tsx',
        '@flanksource/facet/Page': 'src/components/Page.tsx',
        '@flanksource/facet/diagram/Arrow': 'src/components/diagram/Arrow.tsx',
        '@flanksource/facet/tailwind-preset': 'src/page-styles/preset.mjs',
      },
    });
  });

  it('reports the built-only exports that stay on the checkout dist', async () => {
    await install(facet);
    expect(report).toEqual([
      '@flanksource/clicky-ui: 3 source entries linked; 1 built-only exports stay on dist: @flanksource/clicky-ui/react-grab',
      '@flanksource/facet: 5 source entries linked; 1 built-only exports stay on dist: @flanksource/facet/page-styles',
    ]);
  });

  it('rejects a source that is not a Facet checkout', async () => {
    const other = join(scratch, 'other');
    write(join(other, 'package.json'), '{"name":"example"}');
    await expect(install(other)).rejects.toThrow(`--link requires a Facet checkout at ${other}`);
    expect(listNamedRuntimes(cache)).toEqual([]);
  });

  it.each(['facet', 'clicky-ui'])('rejects --link with the shipped %s runtime', async source => {
    await expect(install(source)).rejects.toThrow('--link requires a Facet checkout path');
  });

  it('registers a local runtime folder as an independent copy without --link', async () => {
    const seed = await publishNamedRuntime({ cache: join(scratch, 'seed'), name: 'copied', version: '1.0.0', prepare: async root => { write(join(root, 'marker'), 'built'); return writePublishedRuntime(root); } });
    await expect(install(seed.root)).rejects.toThrow('--link requires a Facet checkout');
    const installed = await install(seed.root, false);
    expect(installed.name).toBe('copied');
    expect(statSync(join(installed.root, 'marker')).ino).not.toBe(statSync(join(seed.root, 'marker')).ino);
    expect(installed.links).toBeUndefined();
  });

  it('rejects copying a linked runtime folder without --link, since the copy would keep its checkout references', async () => {
    const linked = await install(facet);
    await expect(install(linked.root, false)).rejects.toThrow('is a linked runtime that references its Facet checkouts');
    expect(listNamedRuntimes(cache).map(({ name }) => name)).toEqual(['facet-link']);
  });

  it.each([
    ['Clicky UI fragment', () => join(ui, 'dist/runtime/importmap.json'), () => ui],
    ['Facet fragment', () => join(facet, 'dist/runtime/importmap.json'), () => facet],
    ['Facet built export', () => join(facet, 'dist/components/index.js'), () => facet],
    ['Clicky UI built export', () => join(ui, 'dist/data.js'), () => ui],
  ])('fails with the build command when the %s is missing', async (_label, missing, library) => {
    rmSync(missing());
    await expect(install(facet)).rejects.toThrow(`run \`pnpm --dir ${library()} run build:artifacts\``);
    expect(listNamedRuntimes(cache)).toEqual([]);
  });

  it('fails when a linked checkout exposes no browser exports', async () => {
    const manifest = readJson(join(ui, 'package.json'));
    write(join(ui, 'package.json'), JSON.stringify({ ...manifest, exports: { './styles.css': './dist/styles.css' } }));
    await expect(install(facet)).rejects.toThrow('@flanksource/clicky-ui exposes no browser exports');
  });
});
