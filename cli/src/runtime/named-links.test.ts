import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteNamedRuntime, listNamedRuntimes, openNamedRuntime, publishNamedRuntime, type RuntimeLink } from './named.js';

let cache: string;
let checkout: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  cache = realpathSync(mkdtempSync(resolve('../.tmp/named-links-')));
  checkout = join(cache, 'clicky-ui/packages/ui');
  mkdirSync(checkout, { recursive: true });
});
afterEach(() => rmSync(cache, { recursive: true, force: true }));

const run = promisify(execFile);
const name = 'facet-link';
const version = '0.1.77';

const link = (overrides: Partial<RuntimeLink> = {}): RuntimeLink => ({
  id: 'clicky-ui', library: '@flanksource/clicky-ui', checkout, build: 'dist/runtime/link.json', ...overrides,
});

function publish(links?: RuntimeLink[]) {
  return publishNamedRuntime({ cache, name, version, ...(links && { links }), prepare: async () => ({}) });
}

function listRuntimes(...flags: string[]) {
  return run(process.execPath, [resolve(import.meta.dirname, '../loaders/source.mjs'), resolve(import.meta.dirname, '../cli.ts'), 'runtime', 'list', ...flags], {
    env: { ...process.env, FACET_CACHE_DIR: cache },
  });
}

describe('runtime links', () => {
  it('records the links contract in the manifest and the index in base-first order', async () => {
    const links = [link(), link({ id: 'facet', library: '@flanksource/facet', checkout: join(cache, 'facet') })];
    const build = await publish(links);
    expect(JSON.parse(readFileSync(join(build.root, 'facet-runtime.json'), 'utf8')).links).toEqual(links);
    expect(listNamedRuntimes(cache)[0]?.links).toEqual(links);
    const runtime = await openNamedRuntime({ cache, selector: `${name}@${version}` });
    try { expect(runtime.links).toEqual(links); }
    finally { runtime.close(); }
  });

  it('surfaces links in the JSON and text listings', async () => {
    const links = [link()];
    const build = await publish(links);
    expect(JSON.parse((await listRuntimes('--json')).stdout)).toEqual({
      runtimes: [{ selector: `${name}@${version}`, name, version, builtAt: build.builtAt, path: build.root, links }],
      defaults: [],
    });
    expect((await listRuntimes()).stdout.split('\n').slice(1, 3).map(line => line.trim())).toEqual([
      expect.stringMatching(/^facet-link@0\.1\.77 /),
      `link clicky-ui  @flanksource/clicky-ui  ${checkout}  ${join(checkout, 'dist/runtime/link.json')}`,
    ]);
  });

  const invalid: Array<[string, () => RuntimeLink[]]> = [
    ['an empty links array', () => []],
    ['a relative checkout', () => [link({ checkout: 'clicky-ui/packages/ui' })]],
    ['a non-canonical checkout', () => [link({ checkout: `${checkout}/../ui` })]],
    ['a checkout reached through a symlink', () => {
      const alias = join(cache, 'alias');
      symlinkSync(checkout, alias);
      return [link({ checkout: alias })];
    }],
    ['an absolute build path', () => [link({ build: '/tmp/link.json' })]],
    ['a build path escaping the checkout', () => [link({ build: '../link.json' })]],
    ['a backslash build path', () => [link({ build: 'dist\\runtime\\link.json' })]],
    ['an uppercase link id', () => [link({ id: 'Clicky' })]],
    ['an invalid library name', () => [link({ library: 'Clicky UI' })]],
    ['duplicate ids', () => [link(), link({ library: '@flanksource/facet' })]],
    ['duplicate libraries', () => [link(), link({ id: 'other' })]],
    ['an unknown field', () => [{ ...link(), extra: true } as RuntimeLink]],
  ];

  it.each(invalid)('rejects %s when publishing', async (_label, links) => {
    await expect(publish(links())).rejects.toThrow('Invalid runtime links');
    expect(listNamedRuntimes(cache)).toEqual([]);
  });

  it('keeps a runtime whose checkout later became a symlink listable, replaceable and deletable, rejecting only the open', async () => {
    const stale = await publish([link()]);
    rmSync(checkout, { recursive: true });
    symlinkSync(join(cache, 'clicky-ui'), checkout);
    expect(listNamedRuntimes(cache).map(entry => entry.root)).toEqual([stale.root]);
    await expect(openNamedRuntime({ cache, selector: `${name}@${version}` })).rejects.toThrow('must be an absolute realpath');
    const replacement = await publish();
    expect(listNamedRuntimes(cache).map(entry => entry.root)).toEqual([replacement.root]);
    const second = await publish([link({ checkout: join(cache, 'clicky-ui') })]);
    await deleteNamedRuntime(cache, `${name}@${version}`);
    expect(listNamedRuntimes(cache)).toEqual([]);
    expect(second.links).toHaveLength(1);
  });

  it('rejects hand-edited manifest links when opening a runtime folder', async () => {
    const build = await publish();
    const path = join(build.root, 'facet-runtime.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...manifest, links: [link({ build: '../link.json' })] }));
    await expect(openNamedRuntime({ cache, selector: build.root })).rejects.toThrow('Invalid runtime links');
  });
});
