import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';
import { installModules } from './install.js';
import { defaultModuleNpmrc } from './manifest.js';

test('applies the selected environment workspace overrides during installation', async () => {
  await mkdir(resolve('.tmp'), { recursive: true });
  const root = await mkdtemp(resolve('.tmp/install-overrides-'));
  try {
    for (const [directory, version] of [['original', '1.0.0'], ['override', '2.0.0']]) {
      await mkdir(join(root, directory));
      await writeFile(join(root, directory, 'package.json'), JSON.stringify({ name: 'example-dependency', version }));
    }
    const environment = join(root, 'environment');
    await mkdir(environment);
    await writeFile(join(environment, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@11.22.0', dependencies: { 'example-dependency': `link:${join(root, 'original')}` }, pnpm: { overrides: { 'example-dependency': `link:${join(root, 'override')}` } } }));
    await writeFile(join(environment, '.npmrc'), defaultModuleNpmrc());
    const progress = new PassThrough().setEncoding('utf8');
    let output = '';
    progress.on('data', chunk => { output += chunk; });
    await installModules(environment, { progress });
    expect(await realpath(join(environment, 'node_modules/example-dependency'))).toBe(await realpath(join(root, 'override')));
    expect(output).toMatch(/Progress: |Done in /);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);

test('installs a package published within the minimum release age', async () => {
  await mkdir(resolve('.tmp'), { recursive: true });
  const root = await mkdtemp(resolve('.tmp/install-release-age-'));
  await mkdir(join(root, 'package'));
  await writeFile(join(root, 'package/package.json'), JSON.stringify({ name: 'example-fresh', version: '1.0.0' }));
  execFileSync('tar', ['-czf', 'fresh.tgz', 'package'], { cwd: root });
  const tarball = await readFile(join(root, 'fresh.tgz'));
  const registry = createServer((request, response) => {
    if (request.url?.endsWith('.tgz')) return void response.end(tarball);
    const published = new Date().toISOString();
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      name: 'example-fresh',
      'dist-tags': { latest: '1.0.0' },
      modified: published,
      time: { created: published, modified: published, '1.0.0': published },
      versions: { '1.0.0': { name: 'example-fresh', version: '1.0.0', dist: {
        tarball: `http://${request.headers.host}/example-fresh/-/example-fresh-1.0.0.tgz`,
        integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
      } } },
    }));
  });
  await new Promise<void>(done => registry.listen(0, '127.0.0.1', done));
  try {
    const environment = join(root, 'environment');
    await mkdir(environment);
    await writeFile(join(environment, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@11.22.0', dependencies: { 'example-fresh': '1.0.0' } }));
    await writeFile(join(environment, '.npmrc'), `${defaultModuleNpmrc()}\nregistry=http://127.0.0.1:${(registry.address() as AddressInfo).port}/\n`);
    await installModules(environment);
    expect(JSON.parse(await readFile(join(environment, 'node_modules/example-fresh/package.json'), 'utf8'))).toEqual({ name: 'example-fresh', version: '1.0.0' });
    // pnpm 12 refuses to add the exclusion to a JSON workspace file, where pnpm 11 rewrites it inline.
    expect(await readFile(join(environment, 'pnpm-workspace.yaml'), 'utf8')).toMatch(/^minimumReleaseAgeExclude:\n +- '?example-fresh@1\.0\.0/m);
  } finally {
    registry.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
