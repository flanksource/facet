import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    installing: (() => { write(join(cache, 'environments', `${identity('d')}.lock`)); return environment(`${identity('d')}.tmp-1`, { usedDaysAgo: 90 }); })(),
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

  it('removes what it lists and keeps the current runtime, live graph, recent and in-progress environments', async () => {
    const paths = await layout();

    await pruneRuntimeCache({ cache, currentPayload: 'current', unusedFor: 30 * day, now });

    expect(Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, existsSync(path)]))).toEqual({
      superseded: false, current: true, payload: true, otherPayload: false, liveGraph: true, deadGraph: false,
      recent: true, unused: false, earlierLayout: false, installing: true,
    });
  });
});
