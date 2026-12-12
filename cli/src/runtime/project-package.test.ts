import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installProjectPackage } from './project-package.js';

let scratch: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/project-package-')));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const name = '@example/report-project';

function project(manifest: object = {}) {
  const source = join(scratch, 'source');
  write(join(source, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', exports: './dist/index.mjs', files: ['dist'], ...manifest }));
  write(join(source, 'dist/index.mjs'), 'export const report = 1;');
  write(join(source, 'src/private.ts'), 'not published');
  return source;
}

describe('installProjectPackage', () => {
  it('unpacks what the project publishes as its package in node_modules, at the version the runtime is built as', async () => {
    const root = join(scratch, 'runtime');
    mkdirSync(root);

    await installProjectPackage({ source: project(), root, name, version: '2.0.0' });

    const installed = join(root, 'node_modules', name);
    expect({
      manifest: JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')),
      entry: readFileSync(join(installed, 'dist/index.mjs'), 'utf8'),
      unpublished: existsSync(join(installed, 'src')),
      leftovers: existsSync(join(root, 'project-package.tgz')),
    }).toEqual({
      manifest: { name, version: '2.0.0', type: 'module', exports: './dist/index.mjs', files: ['dist'] },
      entry: 'export const report = 1;',
      unpublished: false,
      leftovers: false,
    });
  });

  it('fails when the project already depends on itself instead of replacing the installed package', async () => {
    const root = join(scratch, 'runtime');
    write(join(root, 'node_modules', name, 'package.json'), '{}');

    await expect(installProjectPackage({ source: project(), root, name, version: '1.0.0' }))
      .rejects.toThrow(`${join(root, 'node_modules', name)} already exists; ${name} cannot depend on itself`);
  });
});
