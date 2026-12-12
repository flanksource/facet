import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePublishedRuntime } from '../../test/fixtures/published-runtime.js';
import { registerRuntimeFolder } from './install-named.js';
import { clicky, facet } from './layers.js';
import { listNamedRuntimes, openNamedRuntime, publishNamedRuntime, pruneSupersededBuilds } from './named.js';

const hooks = vi.hoisted(() => ({ afterNextLock: undefined as undefined | (() => Promise<void>) }));
// Lets a test run a second publication in the gap after the next runtime lock is released.
vi.mock('../utils/file-lease.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../utils/file-lease.js')>();
  return {
    ...actual,
    withFileLock: async <T>(path: string, run: () => T | Promise<T>, options?: { timeoutMs?: number }): Promise<T> => {
      const result = await actual.withFileLock(path, run, options);
      const hook = hooks.afterNextLock;
      hooks.afterNextLock = undefined;
      await hook?.();
      return result;
    },
  };
});

let cache: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  cache = realpathSync(mkdtempSync(resolve('../.tmp/named-publish-')));
});
afterEach(() => rmSync(cache, { recursive: true, force: true }));

const kit = '@example/report-kit';
const publishKit = (options: { version?: string; requires?: Parameters<typeof publishNamedRuntime>[0]['requires']; store?: string } = {}) => publishNamedRuntime({
  cache: options.store ?? cache, name: kit, version: options.version ?? '1.0.0', requires: options.requires,
  prepare: async root => writePublishedRuntime(root, {
    libraries: [], tools: { [kit]: '1.0.0' },
    catalog: { specifier: kit, package: kit, version: '1.0.0', layer: 'project', code: 'export const kit = 1;' },
  }),
});

describe('publishNamedRuntime', () => {
  it('records requirements computed once the build is prepared', async () => {
    let installed = false;
    const build = await publishNamedRuntime({
      cache, name: kit, version: '1.0.0',
      requires: () => installed ? { [facet]: '^1.0.0 >=1.2.0' } : undefined,
      prepare: async () => { installed = true; return {}; },
    });

    expect({ returned: build.requires, stored: JSON.parse(readFileSync(join(build.root, 'facet-runtime.json'), 'utf8')).requires })
      .toEqual({ returned: { [facet]: '^1.0.0 >=1.2.0' }, stored: { [facet]: '^1.0.0 >=1.2.0' } });
  });

  it('never returns a build that a publication in the gap after its lock supersedes and prunes', async () => {
    let concurrent: Awaited<ReturnType<typeof publishKit>> | undefined;
    hooks.afterNextLock = async () => { concurrent = await publishKit(); };

    const returned = await publishKit();

    expect({ returnedExists: existsSync(returned.root), concurrentExists: existsSync(concurrent!.root), differs: returned.root !== concurrent!.root })
      .toEqual({ returnedExists: true, concurrentExists: true, differs: true });
    expect(await pruneSupersededBuilds(cache, kit)).toEqual([returned.root]);
  });
});

describe('registerRuntimeFolder', () => {
  it('keeps the Facet and Clicky UI ranges a project runtime was built for', async () => {
    const requires = { [facet]: '^1.0.0 >=1.2.0', [clicky]: '^2.0.0' };
    const built = await publishKit({ requires });
    const store = join(cache, 'registered');

    const registered = await registerRuntimeFolder({ folder: built.root, cache: store });

    const [listed] = listNamedRuntimes(store);
    const opened = await openNamedRuntime({ cache: store, selector: kit });
    opened.close();
    expect({ requires: registered.requires, opened: opened.requires, listed: listed?.root }).toEqual({ requires, opened: requires, listed: registered.root });
  });
});
