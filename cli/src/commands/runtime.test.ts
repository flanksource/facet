import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePublishedRuntime } from '../../test/fixtures/published-runtime.js';
import { setDefaultRuntime } from '../runtime/default.js';
import { clicky, facet } from '../runtime/layers.js';
import { publishNamedRuntime } from '../runtime/named.js';
import { registerRuntimeCommands } from './runtime.js';

let scratch: string;
let cache: string;
let stdout: string[];
let stderr: string[];

beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = realpathSync(mkdtempSync(resolve('../.tmp/runtime-command-')));
  cache = join(scratch, 'cache');
  vi.stubEnv('FACET_CACHE_DIR', cache);
  stdout = [];
  stderr = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { stdout.push(String(line)); });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => { stderr.push(String(line)); });
});
afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

const publish = (options: { cache: string; name: 'facet' | 'clicky-ui'; version: string }) => publishNamedRuntime({
  cache: options.cache, name: options.name, version: options.version,
  prepare: async root => writePublishedRuntime(root, { libraries: [options.name === 'facet' ? facet : clicky], versions: { [facet]: options.version, [clicky]: options.version } }),
});

/** A Facet checkout whose build published into <checkout>/.tmp/facet-runtime, linked as the cache default. */
async function linkedFacetDefault(version: string) {
  const checkout = join(scratch, 'facet-checkout');
  const store = join(checkout, '.tmp/facet-runtime');
  mkdirSync(checkout, { recursive: true });
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: facet, version }));
  const build = await publish({ cache: store, name: 'facet', version });
  await setDefaultRuntime({ source: checkout, link: true, cache });
  return { store, build };
}

async function runtimeCommand(...args: string[]) {
  const program = new Command().exitOverride();
  registerRuntimeCommands(program);
  await program.parseAsync(['runtime', ...args], { from: 'user' });
}

describe('facet runtime list', () => {
  it('shows a linked default with its checkout store and resolved build when the shared store is empty', async () => {
    const { store, build } = await linkedFacetDefault('0.1.77');

    await runtimeCommand('list');

    expect({ stdout, stderr, exitCode: process.exitCode }).toEqual({
      stdout: [
        'Cache defaults',
        `facet      facet@0.1.77  linked     ${build.root}`,
        `           cache folder  ${store}`,
      ],
      stderr: [],
      exitCode: undefined,
    });
  });

  it('lists the shared store first, then each installed default by selector', async () => {
    await publish({ cache, name: 'clicky-ui', version: '0.3.97' });
    await setDefaultRuntime({ source: 'clicky-ui', cache });

    await runtimeCommand('list');

    expect(stdout.map(line => line.replace(/\s+/g, ' ').replace(/ \d{4}-.*$/, ''))).toEqual([
      'Runtime Registered (UTC) Git',
      'clicky-ui@0.3.97',
      'Cache defaults',
      expect.stringMatching(/^clicky-ui clicky-ui@0\.3\.97 installed \/.*named-runtimes\/clicky-ui\/0\.3\.97\//),
    ]);
  });

  it('prints the install hints only when the store is empty and no default is set', async () => {
    await runtimeCommand('list');

    expect({ stdout, stderr: stderr[0] }).toEqual({ stdout: [], stderr: 'No named Facet runtimes installed.' });
  });

  it('adds the defaults to the JSON listing', async () => {
    const { store, build } = await linkedFacetDefault('0.1.77');

    await runtimeCommand('list', '--json');

    expect(JSON.parse(stdout.join('\n'))).toEqual({
      runtimes: [],
      defaults: [{ library: 'facet', mode: 'link', selector: 'facet@0.1.77', root: build.root, cache: store }],
    });
  });

  it('keeps --selectors to the shared store and reports defaults on stderr', async () => {
    await publish({ cache, name: 'facet', version: '0.1.85' });
    const { store, build } = await linkedFacetDefault('0.1.77');

    await runtimeCommand('list', '--selectors');

    expect({ stdout, stderr: stderr.join('\n').replace(/ +/g, ' ') }).toEqual({
      stdout: ['facet@0.1.85'],
      stderr: `Cache defaults\nfacet facet@0.1.77 linked ${build.root}\n cache folder ${store}`,
    });
  });

  it('reports an unusable default as an error naming the --clear fix, instead of hiding it', async () => {
    mkdirSync(join(cache, 'defaults'), { recursive: true });
    writeFileSync(join(cache, 'defaults', 'facet.json'), JSON.stringify({ schema: 1, mode: 'copy', name: 'facet' }));

    await runtimeCommand('list');

    expect({ stdout, stderr, exitCode: process.exitCode }).toEqual({
      stdout: [],
      stderr: [expect.stringMatching(/^Error: Invalid Facet runtime default at .*facet\.json; remove it with facet runtime default --clear facet$/)],
      exitCode: 1,
    });
  });
});
