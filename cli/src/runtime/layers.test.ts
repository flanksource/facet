import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { snapshotTree, staticScriptExports, unpackLayerManifest } from './layers.js';

test('drops project dependencies and override rules owned by the base layer', () => {
  const versions = { '@example/shared': '1.1.0', react: '18.3.1' };
  const manifest = { dependencies: { '@example/shared': '2.0.0', react: '^19', extra: '3.0.0' }, pnpm: { overrides: { 'extra>@example/shared@^2': '2.0.0', 'extra>helper': '4.0.0' } } };
  const lines: string[] = [];
  expect(unpackLayerManifest(manifest, versions, line => lines.push(line))).toEqual({ dependencies: { extra: '3.0.0' }, pnpm: { overrides: { 'extra>helper': '4.0.0' } } });
  expect(lines).toEqual([
    'Using @example/shared@1.1.0 from the runtime (project requested 2.0.0)',
    'Using react@18.3.1 from the runtime (project requested ^19)',
  ]);
});

test('selects only module-scope exports without import or export syntax as static scripts', async () => {
  const scratch = resolve(import.meta.dirname, '../../../.tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'runtime-static-'));
  try {
    const files: Record<string, string> = {
      'esm/package.json': '{"name":"@example/esm","type":"module"}',
      'esm/dist/index.js': "import { helper } from './helper.js'; export const value = helper;",
      'esm/dist/side-effect.js': "import './index.js';",
      'esm/dist/static/boot.js': "(() => { window.boot = () => import('./chunk.js'); })();",
      'esm/dist/static/worker.mjs': 'self.onmessage = () => {};',
      'cjs/package.json': '{"name":"@example/cjs"}',
      'cjs/index.js': 'module.exports = { value: 1 };',
    };
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), source);
    }
    const entry = (path: string) => ({ browser: join(root, path), node: join(root, path), version: '1.0.0' });
    expect(await staticScriptExports({
      '@example/esm': entry('esm/dist/index.js'),
      '@example/esm/side-effect': entry('esm/dist/side-effect.js'),
      '@example/esm/static/boot.js': entry('esm/dist/static/boot.js'),
      '@example/esm/static/worker.mjs': entry('esm/dist/static/worker.mjs'),
      '@example/cjs': entry('cjs/index.js'),
    })).toEqual(['@example/esm/static/boot.js', '@example/esm/static/worker.mjs']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('fails on a module-scope export that does not parse instead of treating it as a static script', async () => {
  const scratch = resolve(import.meta.dirname, '../../../.tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'runtime-static-'));
  try {
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    const broken = join(root, 'broken.js');
    writeFileSync(broken, 'export const = ;');
    await expect(staticScriptExports({ '@example/broken': { browser: broken, node: broken, version: '1.0.0' } })).rejects.toThrow(broken);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('keeps inherited runtime indexes and chunks readable after the base is deleted', () => {
  const scratch = resolve(import.meta.dirname, '../../../.tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'runtime-link-'));
  try {
    const base = join(root, 'base');
    const derived = join(root, 'derived');
    const entries = { 'runtime.json': '{"imports":{"example":"layers/clicky-ui/entry.mjs"}}', 'layers/clicky-ui/entry.mjs': "export const example = 'base';" };
    const directory = join(base, 'browser-packages');
    mkdirSync(join(directory, 'layers/clicky-ui'), { recursive: true });
    for (const [file, value] of Object.entries(entries)) writeFileSync(join(directory, file), value);
    snapshotTree(directory, join(derived, 'browser-packages'));
    rmSync(base, { recursive: true });
    expect(Object.fromEntries(Object.keys(entries).map(file => [file, readFileSync(join(derived, 'browser-packages', file), 'utf8')]))).toEqual(entries);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
