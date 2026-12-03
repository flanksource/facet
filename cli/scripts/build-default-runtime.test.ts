import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { repository } from '../../package.json';
import { packageRuntime, runtimeInstallManifest } from './build-default-runtime.js';
import { runtimePlatform, runtimePlatformName } from '../src/runtime/platform.js';

it('ships exact dependency versions, platform and provenance metadata without leaking install credentials', async () => {
  const parent = resolve('../.tmp');
  mkdirSync(parent, { recursive: true });
  const scratch = mkdtempSync(join(parent, 'runtime-package-'));
  try {
    const root = join(scratch, 'environment');
    mkdirSync(join(root, 'node_modules/react'), { recursive: true });
    writeFileSync(join(root, 'node_modules/react/package.json'), '{"name":"react","version":"18.3.1"}');
    writeFileSync(join(root, '.npmrc'), '//registry.npmjs.org/:_authToken=example-token\n');
    writeFileSync(join(root, 'package.json'), '{"dependencies":{"react":"^18"}}');
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
    const out = join(scratch, 'package');
    const facet = { version: '1.2.3', repository };
    const git = { commit: 'a'.repeat(40), tag: `v${facet.version}`, dirty: false };
    await expect(packageRuntime({ root, out, facet, dependencies: ['react'] })).rejects.toThrow('credentials');
    rmSync(join(root, '.npmrc'));
    await packageRuntime({ root, out, facet, dependencies: ['react'], git, npm: true });
    expect(JSON.parse(readFileSync(join(out, 'default-runtime.json'), 'utf8'))).toMatchObject({
      facetVersion: facet.version, target: runtimePlatform(), versions: { react: '18.3.1' },
      builtAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/), git, npm: true,
      archiveBytes: statSync(join(out, 'default-runtime.tgz')).size,
    });
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))).toMatchObject({
      name: `@flanksource/facet-runtime-${runtimePlatformName()}`,
      version: facet.version,
      repository: { type: 'git', url: 'https://github.com/flanksource/facet' },
      os: [process.platform],
      cpu: [process.arch],
    });
    expect(execFileSync('tar', ['-tzf', join(out, 'default-runtime.tgz')], { encoding: 'utf8' })).toContain('node_modules/react/package.json');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it('bounds the layered archive and ships precompiled editors with one copy of the native toolchain', () => {
  const archive = resolve(import.meta.dirname, '../assets/runtimes', runtimePlatformName(), 'default-runtime.tgz');
  const paths = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\n');
  expect(statSync(archive).size).toBeLessThan(128 * 1024 * 1024);
  expect(paths.filter(path => /\.map$|\.d\.[cm]?ts$|^\.\/packages\/|node_modules\/(?:pdfjs-dist|@napi-rs\/canvas[^/]*|monaco-editor|monaco-yaml|@codemirror|@lexical|lexical|rollup|@rollup\/rollup-[^/]*)\/|@flanksource\/facet\/cli\//.test(path))).toEqual([]);
  expect(paths.filter(path => /rolldown-binding\..*\.node$/.test(path))).toHaveLength(1);
  expect(paths.filter(path => /lightningcss\..*\.node$/.test(path))).toHaveLength(1);
  expect(paths.filter(path => path.startsWith('./page-runtime/'))).toEqual([]);
  for (const [name, specifier] of [['facet', '@flanksource/facet'], ['clicky-ui', '@flanksource/clicky-ui/mdx-editor']]) {
    const path = `./node_modules/@flanksource/${name}/dist/runtime/importmap.json`;
    const { imports, integrity } = JSON.parse(execFileSync('tar', ['-xOf', archive, path], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
    expect(integrity[imports[specifier!]]).toMatch(/^sha384-/);
  }
  const { browserCatalog } = JSON.parse(execFileSync('tar', ['-xOf', archive, './runtime-layers.json'], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }));
  expect(browserCatalog.integrity[browserCatalog.imports['@flanksource/icons/mi']]).toMatch(/^sha384-/);
});

it('pins each locally shipped library across the whole tree so nested dependents never install its registry copy', () => {
  const manifest = { name: 'facet-runtime', dependencies: { react: '19.0.0' }, pnpm: { overrides: { rolldown: '1.0.0' } } };
  const dependencies = { '@acme/ui': '2.0.0', react: '19.0.0' };
  const shipped = { '@acme/ui': 'packages/acme-ui-2.0.0.tgz' };
  expect(runtimeInstallManifest({ manifest, dependencies, shipped })).toEqual({
    name: 'facet-runtime',
    dependencies: { '@acme/ui': 'file:./packages/acme-ui-2.0.0.tgz', react: '19.0.0' },
    pnpm: { overrides: { rolldown: '1.0.0', '@acme/ui': 'file:./packages/acme-ui-2.0.0.tgz' } },
  });
});
