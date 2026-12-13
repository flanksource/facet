import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Logger } from '../utils/logger.js';
import { processAlive } from '../utils/file-lease.js';
import { ensureLocalServer, inspectLocalServers, listLocalServers, localServerEnvironment, stopLocalServers } from './local-server.js';

const fixture = resolve(import.meta.dirname, '../../test/fixtures/fake-socket-server.mjs');
const fake = (mode: 'ok' | 'fail') => (socket: string) => [process.execPath, fixture, socket, mode];
const logger = new Logger(false);
const key = 'test-server';
let cache: string | undefined;
const started: number[] = [];

afterEach(() => {
  for (const pid of started.splice(0)) if (processAlive(pid)) process.kill(pid, 'SIGTERM');
  if (cache) rmSync(cache, { recursive: true, force: true });
  cache = undefined;
});

describe('localServerEnvironment', () => {
  it('leaves out settings a socket server refuses, which belong to remote servers, and keeps the rest', () => {
    const environment = localServerEnvironment({
      PATH: '/usr/bin', FACET_CACHE_DIR: '/cache', FACET_LOADER: 'tsx', FACET_API_KEY: 'remote-key',
      FACET_S3_ENDPOINT: 'https://s3.example.com', FACET_S3_BUCKET: 'reports', FACET_S3_REGION: 'eu-west-1', FACET_S3_PREFIX: 'pdf/',
    });
    expect(environment).toEqual({ PATH: '/usr/bin', FACET_CACHE_DIR: '/cache' });
  });
});

describe('ensureLocalServer', () => {
  it('starts one server and hands it to every later caller, concurrent ones included', async () => {
    cache = mkdtempSync(join(tmpdir(), 'facet-ls-'));
    // Wait for every caller before asserting, so afterEach stops any server started even when one caller fails.
    const results = await Promise.allSettled([1, 2, 3].map(() => ensureLocalServer({ logger, cache, key, command: fake('ok') })));
    const callers = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    started.push(...callers.map(server => server.pid));
    expect(results.map(result => result.status === 'rejected' ? String(result.reason) : 'fulfilled')).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);

    expect(new Set(callers.map(server => server.pid)).size).toBe(1);
    expect(callers.filter(server => server.started)).toHaveLength(1);
    const again = await ensureLocalServer({ logger, cache, key, command: fake('ok') });
    expect({ pid: again.pid, started: again.started }).toEqual({ pid: callers[0].pid, started: false });
    expect(listLocalServers(cache).map(record => record.pid)).toEqual([callers[0].pid]);
  });

  it('replaces a server whose process is gone', async () => {
    cache = mkdtempSync(join(tmpdir(), 'facet-ls-'));
    const first = await ensureLocalServer({ logger, cache, key, command: fake('ok') });
    process.kill(first.pid, 'SIGKILL');
    while (processAlive(first.pid)) await new Promise(done => setTimeout(done, 20));

    const second = await ensureLocalServer({ logger, cache, key, command: fake('ok') });
    started.push(second.pid);
    expect({ started: second.started, replaced: second.pid !== first.pid }).toEqual({ started: true, replaced: true });
  });

  it('refuses a live server that does not answer on its socket', async () => {
    cache = mkdtempSync(join(tmpdir(), 'facet-ls-'));
    const socket = join(cache, 'local-servers', key, 'api.sock');
    const first = await ensureLocalServer({ logger, cache, key, command: fake('ok') });
    started.push(first.pid);
    rmSync(socket);
    writeFileSync(join(cache, 'local-servers', key, 'server.json'), JSON.stringify({ schema: 1, pid: first.pid, version: 'test', socket, startedAt: 0, cwd: cache }));

    await expect(ensureLocalServer({ logger, cache, key, command: fake('ok') })).rejects.toThrow(`Facet server pid ${first.pid} on ${socket} is not answering`);
  });

  it('reports health and stops answering servers, leaving a live pid without its socket alone', async () => {
    cache = mkdtempSync(join(tmpdir(), 'facet-ls-'));
    const healthy = await ensureLocalServer({ logger, cache, key, command: fake('ok') });
    started.push(healthy.pid);
    const wedged = await ensureLocalServer({ logger, cache, key: 'wedged', command: fake('ok') });
    started.push(wedged.pid);
    rmSync(wedged.socket);

    const health = await inspectLocalServers({ cache });
    expect(health.map(({ record, problems }) => ({ pid: record.pid, problems })).sort((a, b) => a.pid - b.pid)).toEqual([
      { pid: healthy.pid, problems: [] },
      { pid: wedged.pid, problems: ['socket is not answering (ENOENT)'] },
    ].sort((a, b) => a.pid - b.pid));

    const { stopped, skipped } = await stopLocalServers({ cache, waitMs: 5_000 });
    expect({ stopped, skipped: skipped.map(item => item.record.pid), healthyAlive: processAlive(healthy.pid), wedgedAlive: processAlive(wedged.pid) })
      .toEqual({ stopped: [healthy.pid], skipped: [wedged.pid], healthyAlive: false, wedgedAlive: true });
  });

  it('reports the output of a server that fails to start', async () => {
    cache = mkdtempSync(join(tmpdir(), 'facet-ls-'));
    await expect(ensureLocalServer({ logger, cache, key, command: fake('fail') })).rejects.toThrow(
      /stopped while starting \(exit 3\)[\s\S]*No usable sandbox: Chromium needs a user namespace/,
    );
  });
});
