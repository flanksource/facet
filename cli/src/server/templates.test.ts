import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverTemplates, resolveLocalTemplate } from './templates.js';

const component = 'export default () => null;\n';
let root: string | undefined;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe('discoverTemplates', () => {
  it('resolves a name shared by a file and a folder of its parts to the file', async () => {
    root = await mkdtemp(join(tmpdir(), 'facet-templates-'));
    await writeFile(join(root, 'vocabulary.tsx'), component);
    await mkdir(join(root, 'vocabulary'));
    await writeFile(join(root, 'vocabulary', 'authorization.tsx'), component);
    await mkdir(join(root, 'invoice'));
    await writeFile(join(root, 'invoice', 'index.tsx'), component);

    const templates = await discoverTemplates(root);

    expect(templates.map(({ name, entryFile, consumerRoot }) => ({ name, entryFile, consumerRoot })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'invoice', entryFile: 'index.tsx', consumerRoot: join(root, 'invoice') },
      { name: 'vocabulary', entryFile: 'vocabulary.tsx', consumerRoot: root },
    ]);
    expect(resolveLocalTemplate('vocabulary', templates)?.entryFile).toBe('vocabulary.tsx');
  });
});
