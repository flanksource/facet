import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writePublishedRuntime } from '../../test/fixtures/published-runtime.js';
import { clearDefaultRuntime, openDefaultRuntime, readDefaultRuntime, setDefaultRuntime } from './default.js';
import { clicky, facet } from './layers.js';
import { publishNamedRuntime } from './named.js';

let scratch: string;
let cache: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/default-runtime-')));
  cache = join(scratch, 'cache');
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const publish = (options: { cache: string; name: string; version: string; libraries: string[] }) => publishNamedRuntime({
  cache: options.cache, name: options.name, version: options.version,
  prepare: async root => writePublishedRuntime(root, { libraries: options.libraries, versions: { [facet]: options.version, [clicky]: options.version } }),
});

/** A checkout whose build published its runtime into <checkout>/.tmp/facet-runtime, as `pnpm run build` does. */
async function checkout(name: string, library: string, version: string) {
  const root = join(scratch, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: library, version }));
  const build = await publish({ cache: join(root, '.tmp/facet-runtime'), name: library === facet ? 'facet' : 'clicky-ui', version, libraries: [library] });
  return { root, build };
}

describe('cache default runtimes', () => {
  it('has no default until one is set', () => {
    expect([readDefaultRuntime('facet', cache), readDefaultRuntime('clicky-ui', cache)]).toEqual([undefined, undefined]);
  });

  it('pins an installed default to the build that was current when it was set', async () => {
    const first = await publish({ cache, name: 'facet', version: '2.0.0', libraries: [facet] });

    const pointer = await setDefaultRuntime({ source: 'facet', cache });
    await publish({ cache, name: 'facet', version: '2.1.0', libraries: [facet] });
    const opened = await openDefaultRuntime(readDefaultRuntime('facet', cache)!, cache);

    try {
      expect({ mode: pointer.mode, version: pointer.version, id: pointer.id, opened: opened.root }).toEqual({ mode: 'install', version: '2.0.0', id: first.id, opened: first.root });
    } finally { opened.close(); }
  });

  it('follows the newest build of a linked checkout without re-linking', async () => {
    const { root } = await checkout('facet-checkout', facet, '3.0.0');

    const pointer = await setDefaultRuntime({ source: root, link: true, cache });
    const rebuilt = await publish({ cache: join(root, '.tmp/facet-runtime'), name: 'facet', version: '3.0.0', libraries: [facet] });
    const opened = await openDefaultRuntime(readDefaultRuntime('facet', cache)!, cache);

    try {
      expect({ mode: pointer.mode, cache: pointer.cache, opened: opened.root }).toEqual({ mode: 'link', cache: join(root, '.tmp/facet-runtime'), opened: rebuilt.root });
    } finally { opened.close(); }
  });

  it('installs a checkout build as an immutable copy in the shared store', async () => {
    const { root, build } = await checkout('clicky-checkout', clicky, '1.4.0');

    const pointer = await setDefaultRuntime({ source: root, cache });
    const opened = await openDefaultRuntime(pointer, cache);

    try {
      expect({
        mode: pointer.mode, name: pointer.name, version: pointer.version,
        copied: opened.root.startsWith(join(cache, 'named-runtimes', 'clicky-ui', '1.4.0')) && opened.root !== build.root,
      }).toEqual({ mode: 'install', name: 'clicky-ui', version: '1.4.0', copied: true });
    } finally { opened.close(); }
  });

  it('rejects a runtime that does not provide the library its name says', async () => {
    await publish({ cache, name: 'clicky-ui', version: '1.0.0', libraries: [facet] });

    await expect(setDefaultRuntime({ source: 'clicky-ui', cache })).rejects.toThrow(`Runtime clicky-ui@1.0.0 does not provide ${clicky}`);
    expect(readDefaultRuntime('clicky-ui', cache)).toBeUndefined();
  });

  it('rejects a checkout that has not published a runtime', async () => {
    const root = join(scratch, 'unbuilt');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: facet, version: '1.0.0' }));

    await expect(setDefaultRuntime({ source: root, link: true, cache })).rejects.toThrow(`${root} has not published a Facet runtime; run pnpm run build there first`);
  });

  it('clears a default and leaves no partial files behind', async () => {
    await publish({ cache, name: 'facet', version: '2.0.0', libraries: [facet] });
    await setDefaultRuntime({ source: 'facet', cache });

    expect(clearDefaultRuntime('facet', cache)).toBe(true);
    expect({ pointer: readDefaultRuntime('facet', cache), files: readdirSync(join(cache, 'defaults')), again: clearDefaultRuntime('facet', cache) })
      .toEqual({ pointer: undefined, files: [], again: false });
  });

  it('fails loudly on a malformed pointer instead of ignoring it', () => {
    mkdirSync(join(cache, 'defaults'), { recursive: true });
    writeFileSync(join(cache, 'defaults', 'facet.json'), JSON.stringify({ schema: 1, mode: 'copy', name: 'facet' }));

    expect(() => readDefaultRuntime('facet', cache)).toThrow(`Invalid Facet runtime default at ${join(cache, 'defaults', 'facet.json')}`);
  });
});
