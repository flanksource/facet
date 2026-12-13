import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { browsersRoot } from '../browser/pool.js';
import { runDoctor, preflight, PreflightError, checkBrowserPool, checkLocalServers } from './doctor.js';
import { localServersRoot } from '../server/local-server.js';
import { VERSION } from '../version-generated.js';

let consumerRoot: string;
let savedStdoutWrite: typeof process.stdout.write;
let captured: string;

beforeEach(() => {
  consumerRoot = mkdtempSync(join(tmpdir(), 'facet-doctor-test-'));
  captured = '';
  savedStdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: any) => {
    captured += typeof chunk === 'string' ? chunk : chunk.toString();
    return true;
  }) as typeof process.stdout.write;
});

afterEach(() => {
  process.stdout.write = savedStdoutWrite;
  rmSync(consumerRoot, { recursive: true, force: true });
});

describe('runDoctor JSON contract', () => {
  it('emits a results array containing every documented check id', async () => {
    await runDoctor({ consumerRoot, verbose: false, json: true });
    const parsed = JSON.parse(captured);
    expect(Array.isArray(parsed.results)).toBe(true);
    expect(Array.isArray(parsed.runtimes)).toBe(true);

    const ids = parsed.results.map((r: any) => r.id);
    const expected = [
      'node-version',
      'architecture',
      'pnpm',
      'native-bindings',
      'chromium',
      'browser-pool',
      'local-server',
      'git',
      'tar',
      'oxc-node',
      'tailwindcss',
      'sharp',
      'facet-version',
      'npmrc-leakage',
      'global-modules',
    ];
    expect(ids).toEqual(expected);

    for (const r of parsed.results) {
      expect(typeof r.id).toBe('string');
      expect(typeof r.name).toBe('string');
      expect(['pass', 'warn', 'fail']).toContain(r.status);
      expect(typeof r.message).toBe('string');
      if (r.hint !== undefined) expect(typeof r.hint).toBe('string');
    }
  });

  it('returns exit code 0 when no checks fail and 1 when any check fails', async () => {
    // Synthetic FAIL: an auth token in .facet/.npmrc that .gitignore does not cover
    mkdirSync(join(consumerRoot, '.facet'), { recursive: true });
    writeFileSync(join(consumerRoot, '.facet', '.npmrc'), '_authToken=secret\n');
    const exit = await runDoctor({ consumerRoot, verbose: false, json: true });
    expect(exit).toBe(1);
  });
});

describe('runDoctor --fix', () => {
  it('appends .facet/ to .gitignore for npmrc leakage and re-checks to pass', async () => {
    mkdirSync(join(consumerRoot, '.facet'), { recursive: true });
    writeFileSync(join(consumerRoot, '.facet', '.npmrc'), '_authToken=secret\n');
    writeFileSync(join(consumerRoot, '.gitignore'), '# baseline\n');

    await runDoctor({ consumerRoot, verbose: false, json: true, fix: true });
    const parsed = JSON.parse(captured);
    const leakage = parsed.results.find((r: any) => r.id === 'npmrc-leakage');
    expect(leakage.status).toBe('pass');

    const { readFileSync } = await import('fs');
    const gi = readFileSync(join(consumerRoot, '.gitignore'), 'utf-8');
    expect(gi).toMatch(/^\.facet\/$/m);
  });

  it('is idempotent for npmrc leakage', async () => {
    mkdirSync(join(consumerRoot, '.facet'), { recursive: true });
    writeFileSync(join(consumerRoot, '.facet', '.npmrc'), '_authToken=secret\n');
    writeFileSync(join(consumerRoot, '.gitignore'), '# baseline\n.facet/\n');

    await runDoctor({ consumerRoot, verbose: false, json: true, fix: true });
    const { readFileSync } = await import('fs');
    const gi = readFileSync(join(consumerRoot, '.gitignore'), 'utf-8');
    const matches = gi.split('\n').filter(l => l.trim() === '.facet/');
    expect(matches.length).toBe(1);
  });
});

describe('preflight', () => {
  const result = (id: string, status: string, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, status, message: `${id} message`, ...extra });

  const runnerFor = (results: Record<string, any>) =>
    async (id: string) => results[id];

  it('resolves when every required check passes', async () => {
    const run = runnerFor({ bun: result('bun', 'pass'), pnpm: result('pnpm', 'pass') });
    await expect(preflight(['bun', 'pnpm'], '/tmp', run)).resolves.toBeUndefined();
  });

  it('aggregates all non-passing checks with hints and points at doctor', async () => {
    const run = runnerFor({
      bun: result('bun', 'warn', { name: 'bun', message: 'not on PATH', hint: 'Install: https://bun.sh' }),
      pnpm: result('pnpm', 'pass'),
      chromium: result('chromium', 'fail', { name: 'Chromium', message: 'no chrome', hint: 'set PUPPETEER_EXECUTABLE_PATH' }),
    });

    let error: unknown;
    try {
      await preflight(['bun', 'pnpm', 'chromium'], '/tmp', run);
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(PreflightError);
    const message = (error as Error).message;
    expect(message).toContain('bun');
    expect(message).toContain('Chromium');
    expect(message).toContain('https://bun.sh');
    expect(message).toContain('set PUPPETEER_EXECUTABLE_PATH');
    expect(message).toContain('facet doctor');
    // A passing check must not appear in the failure list.
    expect(message).not.toContain('pnpm message');
  });
});

describe('checkBrowserPool', () => {
  const plant = (cache: string, pid: number, port: number) => {
    const root = join(browsersRoot(cache), 'planted', 'instances', 'a');
    mkdirSync(join(root, 'profile'), { recursive: true });
    writeFileSync(join(root, 'instance.json'), JSON.stringify({ schema: 1, id: 'a', pid, wsEndpoint: `ws://127.0.0.1:${port}/devtools/browser/a`, chromePath: '/opt/chrome', sandbox: false, startedAt: new Date().toISOString() }));
  };
  const closedPort = async () => {
    const server = createServer();
    await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening));
    const { port } = server.address() as AddressInfo;
    await new Promise(closed => server.close(closed));
    return port;
  };
  const exited = () => spawnSync(process.execPath, ['-e', '0']).pid;

  it('passes when no pooled Chrome is running', async () => {
    expect(await checkBrowserPool({ cache: consumerRoot })).toMatchObject({ status: 'pass', message: 'none running; the next render starts one' });
  });

  it('warns about an unhealthy instance, naming its pid, its problems and how to close it', async () => {
    const pid = exited();
    const port = await closedPort();
    plant(consumerRoot, pid, port);

    const result = await checkBrowserPool({ cache: consumerRoot });

    expect({ status: result.status, first: result.message.split('\n')[0], instance: result.message.split('\n')[1]?.trim(), hint: result.hint }).toEqual({
      status: 'warn',
      first: '1 instance(s), 1 unhealthy',
      instance: `pid ${pid} ✗ process has exited; DevTools socket 127.0.0.1:${port} is not answering (ECONNREFUSED) — version unknown, up 0m, 0 lease(s), DevTools 127.0.0.1:${port}`,
      hint: 'Run `facet browsers stop --all` to close them; the next render starts a fresh Chrome.',
    });
  });
});

describe('checkLocalServers', () => {
  it('passes when no local render server is running', async () => {
    expect(await checkLocalServers({ cache: consumerRoot })).toMatchObject({ status: 'pass', message: 'none running; the next `facet pdf` starts one' });
  });

  it('warns about a server that exited without removing its socket', async () => {
    const pid = spawnSync(process.execPath, ['-e', '0']).pid;
    const socket = join(localServersRoot(consumerRoot), 'abc', 'api.sock');
    const startedAt = Date.now() - 5 * 60_000;
    mkdirSync(join(localServersRoot(consumerRoot), 'abc'), { recursive: true });
    writeFileSync(join(localServersRoot(consumerRoot), 'abc', 'server.json'), JSON.stringify({ schema: 1, pid, version: VERSION, socket, startedAt, cwd: consumerRoot }));

    const result = await checkLocalServers({ cache: consumerRoot, now: startedAt + 5 * 60_000 });

    expect({ status: result.status, lines: result.message.split('\n').map(line => line.trim()), hint: result.hint }).toEqual({
      status: 'warn',
      lines: ['1 server(s), 1 unhealthy', `pid ${pid} ✗ process has exited without removing its socket — Facet ${VERSION}, up 5m, ${socket}`],
      hint: 'Run `facet server stop`; it clears servers that exited and lists any that still hold a pid.',
    });
  });
});
