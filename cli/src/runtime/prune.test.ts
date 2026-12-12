import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withFileLock } from '../utils/file-lease.js';
import { environmentSchema } from './environment.js';
import { openNamedRuntime, publishNamedRuntime } from './named.js';
import { pruneRuntimeCache } from './prune.js';

let cache: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  cache = realpathSync(mkdtempSync(resolve('../.tmp/runtime-prune-')));
});
afterEach(() => rmSync(cache, { recursive: true, force: true }));

const day = 86_400_000;
const now = Date.parse('2026-12-11T12:00:00Z');
const identity = (char: string) => char.repeat(64);

function write(path: string, content = '') {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function environment(name: string, options: { schema?: number; usedDaysAgo: number }) {
  const ready = join(cache, 'environments', name, '.ready.json');
  write(ready, JSON.stringify({ ...(options.schema !== undefined && { schema: options.schema }), identity: name.slice(0, 64) }));
  const used = new Date(now - options.usedDaysAgo * day);
  utimesSync(ready, used, used);
  return dirname(ready);
}

async function layout() {
  const superseded = await publishNamedRuntime({ cache, name: '@example/report-kit', version: '1.0.0', prepare: async root => { write(join(root, 'marker'), 'old'); return {}; } });
  const lease = await openNamedRuntime({ cache, selector: superseded.root });
  const current = await publishNamedRuntime({ cache, name: '@example/report-kit', version: '1.0.0', prepare: async root => { write(join(root, 'marker'), 'new'); return {}; } });
  lease.close();
  const payload = join(cache, 'runtimes', 'current');
  const otherPayload = join(cache, 'runtimes', 'other');
  write(join(payload, 'node_modules/marker'));
  write(join(otherPayload, 'node_modules/marker'), 'x'.repeat(1024));
  const liveGraph = join(cache, 'graphs', 'live');
  const deadGraph = join(cache, 'graphs', 'dead');
  write(join(liveGraph, 'graph.json'), JSON.stringify({ roots: [{ root: payload }, { root: current.root }] }));
  write(join(deadGraph, 'graph.json'), JSON.stringify({ roots: [{ root: otherPayload }] }));
  write(join(cache, 'dev', 'leftover'));
  return {
    superseded: superseded.root, current: current.root, payload, otherPayload, liveGraph, deadGraph,
    recent: environment(identity('a'), { schema: environmentSchema, usedDaysAgo: 1 }),
    unused: environment(identity('b'), { schema: environmentSchema, usedDaysAgo: 40 }),
    earlierLayout: environment(identity('c'), { usedDaysAgo: 0 }),
  };
}

describe('pruneRuntimeCache', () => {
  it('lists superseded builds, other CLI runtimes, orphaned graphs, stale environments and removed features without deleting on a dry run', async () => {
    const paths = await layout();

    const pruned = await pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, dryRun: true, now });

    expect({
      pruned: pruned.map(({ kind, path }) => `${kind} ${path}`).sort(),
      otherPayloadBytes: pruned.find(entry => entry.path === paths.otherPayload)?.bytes,
      kept: Object.values(paths).every(existsSync),
    }).toEqual({
      pruned: [
        `environment ${paths.earlierLayout}`, `environment ${paths.unused}`, `graph ${paths.deadGraph}`,
        `named build ${paths.superseded}`, `obsolete ${join(cache, 'dev')}`, `shipped runtime ${paths.otherPayload}`,
      ].sort(),
      otherPayloadBytes: 1024,
      kept: true,
    });
  });

  it('removes what it lists and keeps the current runtime, live graph and recent environments', async () => {
    const paths = await layout();

    await pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });

    expect(Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, existsSync(path)]))).toEqual({
      superseded: false, current: true, payload: true, otherPayload: false, liveGraph: true, deadGraph: false,
      recent: true, unused: false, earlierLayout: false,
    });
  });
});

/** Holds the lock file at `path` until the returned release is called. */
async function holdLock(path: string): Promise<() => void> {
  mkdirSync(dirname(path), { recursive: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await new Promise<void>((acquired, failed) => { withFileLock(path, () => { acquired(); return held; }).catch(failed); });
  return release;
}

const settledWithin = (task: Promise<unknown>, ms: number) => Promise.race([task.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);

describe('pruneRuntimeCache and readers taking a lease', () => {
  const sha = identity('a');
  const payloads = () => ({
    payload: join(cache, 'runtimes', sha),
    extraction: join(cache, 'runtimes', `${sha}.tmp-6f1b1c5e-0000-4000-8000-000000000003`),
  });

  for (const kind of ['payload', 'extraction'] as const) {
    it(`waits for a reader that holds the lock of a shipped runtime ${kind === 'payload' ? 'directory' : 'extraction'} and keeps what the reader leased`, async () => {
      const path = payloads()[kind];
      write(join(path, 'node_modules/marker'));
      const release = await holdLock(join(cache, 'runtimes', `${sha}.lock`));

      const pruning = pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });
      const finishedWhileLocked = await settledWithin(pruning, 300);
      write(join(path, '.leases', `${process.pid}-reader`));
      release();
      const pruned = await pruning;

      expect({ finishedWhileLocked, pruned: pruned.map(entry => entry.path), kept: existsSync(path) }).toEqual({ finishedWhileLocked: false, pruned: [], kept: true });
    });
  }

  it('waits for the install lock of an environment and keeps one a render leased and refreshed meanwhile', async () => {
    const path = environment(identity('b'), { schema: environmentSchema, usedDaysAgo: 90 });
    const release = await holdLock(join(cache, 'environments', `${identity('b')}.lock`));

    const pruning = pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });
    const finishedWhileLocked = await settledWithin(pruning, 300);
    write(join(path, '.leases', `${process.pid}-reader`));
    release();
    const pruned = await pruning;

    expect({ finishedWhileLocked, pruned: pruned.map(entry => entry.path), kept: existsSync(path) }).toEqual({ finishedWhileLocked: false, pruned: [], kept: true });
  });

  it('removes an environment whose installer died without releasing its lock', async () => {
    const path = environment(`${identity('c')}.tmp-1`, { usedDaysAgo: 90 });
    write(join(cache, 'environments', `${identity('c')}.lock`), String(spawnSync(process.execPath, ['-e', '']).pid));

    await pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });

    expect(existsSync(path)).toBe(false);
  });
});

describe('pruneRuntimeCache leases', () => {
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid!;
  const lease = (directory: string, pid: number) => write(join(directory, '.leases', `${pid}-0`));

  it('keeps shipped runtimes and extraction directories another CLI still reads, and removes the ones whose reader exited', async () => {
    const payloads = {
      current: join(cache, 'runtimes', 'current'),
      held: join(cache, 'runtimes', 'held'),
      released: join(cache, 'runtimes', 'released'),
      extracting: join(cache, 'runtimes', `${identity('e')}.tmp-6f1b1c5e-0000-4000-8000-000000000001`),
      abandoned: join(cache, 'runtimes', `${identity('f')}.tmp-6f1b1c5e-0000-4000-8000-000000000002`),
    };
    for (const path of Object.values(payloads)) write(join(path, 'node_modules/marker'));
    lease(payloads.held, process.pid);
    lease(payloads.released, deadPid);
    lease(payloads.extracting, process.pid);
    lease(payloads.abandoned, deadPid);

    const pruned = await pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });

    expect({
      pruned: pruned.map(({ kind, path }) => `${kind} ${path}`).sort(),
      kept: Object.fromEntries(Object.entries(payloads).map(([key, path]) => [key, existsSync(path)])),
    }).toEqual({
      pruned: [`shipped runtime ${payloads.released}`, `shipped runtime ${payloads.abandoned}`].sort(),
      kept: { current: true, held: true, released: false, extracting: true, abandoned: false },
    });
  });

  it('does not read a graph directory its loader is still staging', async () => {
    const staging = join(cache, 'graphs', '.abc123-XyZ');
    write(join(staging, 'graph.json'), '{"roots":');
    const dead = join(cache, 'graphs', 'dead');
    write(join(dead, 'graph.json'), JSON.stringify({ roots: [{ root: join(cache, 'runtimes', 'gone') }] }));

    const pruned = await pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });

    expect({ pruned: pruned.map(({ kind, path }) => `${kind} ${path}`), staging: existsSync(staging), dead: existsSync(dead) })
      .toEqual({ pruned: [`graph ${dead}`], staging: true, dead: false });
  });

  it('keeps an environment a render still reads however long ago it was last used, and removes it once the reader exits', async () => {
    const read = environment(identity('a'), { schema: environmentSchema, usedDaysAgo: 90 });
    const released = environment(identity('b'), { schema: environmentSchema, usedDaysAgo: 90 });
    lease(read, process.pid);
    lease(released, deadPid);

    await pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });

    expect({ read: existsSync(read), released: existsSync(released) }).toEqual({ read: true, released: false });
  });
});
