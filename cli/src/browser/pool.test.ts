import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import puppeteer, { type Browser } from 'puppeteer-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processAlive } from '../utils/file-lease.js';
import { Logger } from '../utils/logger.js';
import { requireChromePath } from './chrome.js';
import { acquireBrowser, browsersRoot, inspectBrowserInstances, listBrowserInstances, stopBrowserInstances, type BrowserInstance } from './pool.js';

// Pass-through wrappers so a test can make one scan read fail the way a concurrent removal would.
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync), readdirSync: vi.fn(actual.readdirSync), writeFileSync: vi.fn(actual.writeFileSync) };
});
const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs');

let cache: string;
const children: ChildProcess[] = [];
const servers: Server[] = [];
const sockets: Socket[] = [];
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  cache = realpathSync(mkdtempSync(resolve('../.tmp/browser-pool-')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(readFileSync).mockReset();
  vi.mocked(readdirSync).mockReset();
  vi.mocked(writeFileSync).mockReset();
  vi.unstubAllEnvs();
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) server.close();
  await stopBrowserInstances({ cache, all: true, waitMs: 5_000 });
  rmSync(cache, { recursive: true, force: true });
});

const hour = 3_600_000;
const pids = () => listBrowserInstances(cache).map(instance => instance.pid);
const gone = () => Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });

/** A pid that belonged to a process that has exited. */
function deadPid(): number {
  const { pid } = spawnSync(process.execPath, ['-e', '0']);
  expect(processAlive(pid)).toBe(false);
  return pid;
}

/** An idle process that is not Chrome, or one whose command line names `profile` the way a pooled Chrome's does. */
async function startProcess(profile?: string): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', ...profile ? ['--', `--user-data-dir=${profile}`] : []], { stdio: 'ignore' });
  children.push(child);
  await vi.waitFor(() => expect(child.pid).toBeDefined());
  return child.pid!;
}

/** A TCP endpoint that accepts connections and never answers, like a Chrome that stopped responding. */
async function startSilentEndpoint(): Promise<string> {
  const server = createServer(socket => { sockets.push(socket); });
  servers.push(server);
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening));
  return `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/browser/silent`;
}

const refusedEndpoint = 'ws://127.0.0.1:1/devtools/browser/refused';

/** A local port nothing listens on; fetch rejects port 1 as unsafe before connecting, so health probes need a real one. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  await new Promise(closed => server.close(closed));
  return port;
}

/** The directory of a pooled instance that a previous facet process left behind, with its profile. */
function plantInstanceDirectory(pool = join(browsersRoot(cache), 'planted')): string {
  const root = join(pool, 'instances', `planted-${Math.random().toString(16).slice(2)}`);
  mkdirSync(join(root, 'profile'), { recursive: true });
  return root;
}

function recordInstance(root: string, record: { pid: number; wsEndpoint: string }): void {
  const instance: BrowserInstance = { schema: 1, id: root, ...record, chromePath: '/opt/chrome', sandbox: false, startedAt: new Date().toISOString() };
  writeFileSync(join(root, 'instance.json'), JSON.stringify(instance));
}

function plantInstance(options: { pool?: string; pid: number; wsEndpoint: string }): string {
  const root = plantInstanceDirectory(options.pool);
  recordInstance(root, options);
  return root;
}

describe('acquireBrowser', () => {
  it('keeps Chrome running after a render releases it and reuses it for the next render', async () => {
    const first = await acquireBrowser({ cache });
    const [pid] = pids();
    await first.close();
    const afterRelease = { alive: processAlive(pid!), leases: listBrowserInstances(cache)[0]?.leases };

    const second = await acquireBrowser({ cache });
    const reused = pids();
    await second.close();

    expect({ afterRelease, reused }).toEqual({ afterRelease: { alive: true, leases: 0 }, reused: [pid] });
  });

  it('logs the Chrome version and binary, and whether the pooled instance was started or reused', async () => {
    const lines: string[] = [];
    const logger = new Logger();
    vi.spyOn(logger, 'info').mockImplementation(message => { lines.push(message); });

    await (await acquireBrowser({ cache, logger })).close();
    await (await acquireBrowser({ cache, logger })).close();

    const [pid] = pids();
    const browser = /^Browser: (?:Headless)?Chrome\/[\d.]+ \((.+)\), pooled pid (\d+), (started|reused, up \d+m)$/;
    expect(lines.map(line => browser.exec(line)?.slice(1) ?? line)).toEqual([
      [requireChromePath(), String(pid), 'started'],
      [requireChromePath(), String(pid), 'reused, up 0m'],
    ]);
  });

  it('releases a render that closed the browser contexts it created itself', async () => {
    const browser = await acquireBrowser({ cache });
    const context = await browser.createBrowserContext();
    await (await context.newPage()).close();
    await context.close();

    await expect(browser.close()).resolves.toBeUndefined();
    expect(listBrowserInstances(cache)[0]?.leases).toBe(0);
  });

  it('isolates concurrent renders in separate browser contexts', async () => {
    const [a, b] = await Promise.all([acquireBrowser({ cache }), acquireBrowser({ cache })]);
    try {
      const url = 'https://facet.invalid/';
      const pageA = await a.newPage();
      const pageB = await b.newPage();
      await pageA.setCookie({ name: 'render', value: 'a', url });

      expect({ instances: pids().length, a: (await pageA.cookies(url)).map(cookie => cookie.value), b: await pageB.cookies(url) })
        .toEqual({ instances: 1, a: ['a'], b: [] });
    } finally { await Promise.all([a.close(), b.close()]); }
  });

  it('starts a new instance after an hour and closes the old one once its last render is released', async () => {
    let clock = Date.now();
    const now = () => clock;
    const held = await acquireBrowser({ cache, now });
    const [old] = pids();

    clock += hour + 60_000;
    const later = await acquireBrowser({ cache, now });
    const both = pids().length;
    await later.close();
    const whileHeld = processAlive(old!);
    await held.close();

    expect({ both, whileHeld, oldAlive: processAlive(old!), left: pids().filter(pid => pid !== old).length })
      .toEqual({ both: 2, whileHeld: true, oldAlive: false, left: 1 });
  });

  it('closes idle instances of another pool once renders use a different Chrome', async () => {
    await (await acquireBrowser({ cache })).close();
    const [other] = pids();

    await (await acquireBrowser({ cache, sandbox: true })).close();

    expect({ otherAlive: processAlive(other!), instances: pids().length }).toEqual({ otherAlive: false, instances: 1 });
  });

  it('replaces an instance whose Chrome was killed', async () => {
    await (await acquireBrowser({ cache })).close();
    const [killed] = pids();
    process.kill(killed!, 'SIGKILL');
    await vi.waitFor(() => expect(processAlive(killed!)).toBe(false));

    await (await acquireBrowser({ cache })).close();

    const [replacement] = pids();
    expect({ instances: pids().length, replaced: replacement !== killed, alive: processAlive(replacement!) })
      .toEqual({ instances: 1, replaced: true, alive: true });
  });

  it('launches and closes a private Chrome with FACET_BROWSER_POOL=off', async () => {
    vi.stubEnv('FACET_BROWSER_POOL', 'off');

    const browser = await acquireBrowser({ cache });
    await (await browser.newPage()).close();
    await browser.close();

    expect(existsSync(browsersRoot(cache))).toBe(false);
  });

  it('rejects with the spawn error, and leaves no instance behind, when Chrome cannot be executed', async () => {
    const chrome = join(cache, 'not-executable-chrome');
    writeFileSync(chrome, '#!/bin/sh\n');
    chmodSync(chrome, 0o644);
    vi.stubEnv('PUPPETEER_EXECUTABLE_PATH', '');
    vi.stubEnv('CHROME_PATH', chrome);
    vi.stubEnv('FACET_LOW_PRIORITY', '0');

    await expect(acquireBrowser({ cache })).rejects.toThrow(/EACCES/);

    expect(readdirSync(join(browsersRoot(cache), readdirSync(browsersRoot(cache))[0]!, 'instances'))).toEqual([]);
  });

  it('does not close a Chrome another render holds when a second connection to it fails', async () => {
    const held = await acquireBrowser({ cache });
    const [pid] = pids();
    vi.spyOn(puppeteer, 'connect').mockRejectedValueOnce(new Error('socket hang up'));

    await expect(acquireBrowser({ cache })).rejects.toThrow(/another render/);

    const page = await held.newPage();
    await page.close();
    expect({ alive: processAlive(pid!), instances: pids(), leases: listBrowserInstances(cache)[0]?.leases }).toEqual({ alive: true, instances: [pid], leases: 1 });
    await held.close();
  });

  it('disconnects and releases the lease when the render context cannot be created, then rethrows', async () => {
    const connect = puppeteer.connect.bind(puppeteer);
    let connected: Browser | undefined;
    vi.spyOn(puppeteer, 'connect').mockImplementationOnce(async options => {
      connected = await connect(options);
      vi.spyOn(connected, 'createBrowserContext').mockRejectedValueOnce(new Error('Target closed'));
      return connected;
    });

    await expect(acquireBrowser({ cache })).rejects.toThrow('Target closed');

    expect({ leases: listBrowserInstances(cache)[0]?.leases, connected: connected!.connected }).toEqual({ leases: 0, connected: false });
  });

  it('retires an instance whose lease was left by a crashed render, since that render\'s browser contexts may still be open', async () => {
    const crashed = await acquireBrowser({ cache });
    await crashed.createBrowserContext();
    const [old] = listBrowserInstances(cache);
    const leases = join(old!.root, 'leases');
    renameSync(join(leases, readdirSync(leases)[0]!), join(leases, `${deadPid()}-crashed`));

    const next = await acquireBrowser({ cache });
    const replaced = pids();
    await next.close();

    expect({ replaced: replaced.includes(old!.pid), oldAlive: processAlive(old!.pid), instances: replaced.length }).toEqual({ replaced: false, oldAlive: false, instances: 1 });
  });

  it('closes every context the render left open even when one fails to close, and retires the instance', async () => {
    const browser = await acquireBrowser({ cache });
    const [instance] = listBrowserInstances(cache);
    const first = await browser.createBrowserContext();
    const second = await browser.createBrowserContext();
    vi.spyOn(second, 'close').mockRejectedValueOnce(new Error('context gone'));

    await expect(browser.close()).rejects.toThrow('context gone');

    expect({ firstClosed: first.closed, alive: processAlive(instance!.pid), instances: pids().length }).toEqual({ firstClosed: true, alive: false, instances: 0 });
  });

  it('retires the instance when the connection dropped before the render could close its contexts', async () => {
    const connect = puppeteer.connect.bind(puppeteer);
    let connected: Browser | undefined;
    vi.spyOn(puppeteer, 'connect').mockImplementationOnce(async options => (connected = await connect(options)));
    const browser = await acquireBrowser({ cache });
    const [instance] = listBrowserInstances(cache);
    await browser.createBrowserContext();
    await connected!.disconnect();

    await browser.close();

    expect({ alive: processAlive(instance!.pid), instances: pids().length }).toEqual({ alive: false, instances: 0 });
  });

  it('disconnects and releases the lease when the retirement marker cannot be written after a context failed to close, and reports both failures', async () => {
    const connect = puppeteer.connect.bind(puppeteer);
    let connected: Browser | undefined;
    vi.spyOn(puppeteer, 'connect').mockImplementationOnce(async options => (connected = await connect(options)));
    const browser = await acquireBrowser({ cache });
    const stuck = await browser.createBrowserContext();
    vi.spyOn(stuck, 'close').mockRejectedValueOnce(new Error('context gone'));
    vi.mocked(writeFileSync).mockImplementationOnce(() => { throw new Error('EROFS: read-only file system'); });

    const failure = await browser.close().then(() => undefined, (error: unknown) => error);

    expect({ failures: (failure as AggregateError).errors.map((error: Error) => error.message), leases: listBrowserInstances(cache)[0]?.leases, connected: connected!.connected })
      .toEqual({ failures: ['context gone', 'EROFS: read-only file system'], leases: 0, connected: false });
  });

  it('disconnects and releases the lease when the retirement marker cannot be written after the connection dropped, and reports that failure', async () => {
    const connect = puppeteer.connect.bind(puppeteer);
    let connected: Browser | undefined;
    vi.spyOn(puppeteer, 'connect').mockImplementationOnce(async options => (connected = await connect(options)));
    const browser = await acquireBrowser({ cache });
    await browser.createBrowserContext();
    await connected!.disconnect();
    vi.mocked(writeFileSync).mockImplementationOnce(() => { throw new Error('EROFS: read-only file system'); });

    await expect(browser.close()).rejects.toThrow('EROFS: read-only file system');

    expect({ leases: listBrowserInstances(cache)[0]?.leases, connected: connected!.connected }).toEqual({ leases: 0, connected: false });
  });

  it('replaces an unresponsive instance without signalling a process that is not that Chrome', async () => {
    await (await acquireBrowser({ cache })).close();
    const pool = join(listBrowserInstances(cache)[0]!.root, '..', '..');
    await stopBrowserInstances({ cache });
    const stranger = await startProcess();
    const planted = plantInstance({ pool, pid: stranger, wsEndpoint: refusedEndpoint });

    const replacement = await acquireBrowser({ cache });
    await (await replacement.newPage()).close();
    await replacement.close();

    expect({ strangerAlive: processAlive(stranger), plantedLeft: existsSync(planted), instances: pids().length }).toEqual({ strangerAlive: true, plantedLeft: false, instances: 1 });
  });
});

describe('stopBrowserInstances', () => {
  it('stop closes idle instances and removes their profiles', async () => {
    await (await acquireBrowser({ cache })).close();
    const [instance] = listBrowserInstances(cache);

    const stopped = await stopBrowserInstances({ cache });

    expect({ stopped: stopped.map(entry => entry.pid), alive: processAlive(instance!.pid), profile: existsSync(join(instance!.root, 'profile')) })
      .toEqual({ stopped: [instance!.pid], alive: false, profile: false });
  });

  it('terminates a Chrome that accepts the connection but never answers the close, once the close timeout passes', async () => {
    const wsEndpoint = await startSilentEndpoint();
    const root = plantInstanceDirectory();
    const pid = await startProcess(join(root, 'profile'));
    recordInstance(root, { pid, wsEndpoint });
    const started = Date.now();

    const stopped = await stopBrowserInstances({ cache, closeTimeoutMs: 300 });

    expect({ stopped: stopped.length, alive: processAlive(pid), withinTimeout: Date.now() - started < 5_000, root: existsSync(root) })
      .toEqual({ stopped: 1, alive: false, withinTimeout: true, root: false });
  }, 20_000);

  it('removes the record of a pid that another process now uses without signalling it', async () => {
    const stranger = await startProcess();
    const root = plantInstance({ pid: stranger, wsEndpoint: refusedEndpoint });

    const stopped = await stopBrowserInstances({ cache, closeTimeoutMs: 300 });

    expect({ stopped: stopped.length, strangerAlive: processAlive(stranger), root: existsSync(root) }).toEqual({ stopped: 1, strangerAlive: true, root: false });
  });

  it('keeps the record, and fails, when a pid that ignored the close cannot be identified on this platform', async () => {
    const pid = await startProcess();
    const root = plantInstance({ pid, wsEndpoint: refusedEndpoint });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });

    try { await expect(stopBrowserInstances({ cache, closeTimeoutMs: 300 })).rejects.toThrow(new RegExp(`cannot verify.*pid ${pid}`, 's')); }
    finally { Object.defineProperty(process, 'platform', platform); }

    expect({ alive: processAlive(pid), root: existsSync(root) }).toEqual({ alive: true, root: true });
  });
});

describe('listBrowserInstances', () => {
  it('skips an instance whose manifest disappears during the scan', () => {
    plantInstance({ pid: process.pid, wsEndpoint: refusedEndpoint });
    vi.mocked(readFileSync).mockImplementationOnce(() => { throw gone(); });

    expect(listBrowserInstances(cache)).toEqual([]);
  });

  it('counts no leases for an instance whose lease directory disappears during the scan', () => {
    const root = plantInstance({ pid: process.pid, wsEndpoint: refusedEndpoint });
    mkdirSync(join(root, 'leases'));
    vi.mocked(readdirSync).mockImplementationOnce(actualFs.readdirSync as never).mockImplementationOnce(actualFs.readdirSync as never).mockImplementationOnce(() => { throw gone(); });

    expect(listBrowserInstances(cache).map(instance => instance.leases)).toEqual([0]);
  });

  it('still fails on read errors other than a disappearing entry', () => {
    plantInstance({ pid: process.pid, wsEndpoint: refusedEndpoint });
    vi.mocked(readFileSync).mockImplementationOnce(() => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); });

    expect(() => listBrowserInstances(cache)).toThrow(/EACCES/);
  });
});

describe('inspectBrowserInstances', () => {
  it('reports a released instance as healthy, with its browser version and open pages', async () => {
    await (await acquireBrowser({ cache })).close();
    const [pid] = pids();

    const [health] = await inspectBrowserInstances({ cache });

    expect({ pid: health?.instance.pid, leases: health?.instance.leases, version: health?.version, pages: typeof health?.pages, expired: health?.expired, problems: health?.problems })
      .toEqual({ pid, leases: 0, version: expect.stringMatching(/^(?:Headless)?Chrome\/\d/), pages: 'number', expired: false, problems: [] });
  });

  it('reports an exited Chrome whose DevTools socket refuses connections', async () => {
    const port = await closedPort();
    plantInstance({ pid: deadPid(), wsEndpoint: `ws://127.0.0.1:${port}/devtools/browser/gone` });

    const [health] = await inspectBrowserInstances({ cache });

    expect(health?.problems).toEqual(['process has exited', `DevTools socket 127.0.0.1:${port} is not answering (ECONNREFUSED)`]);
  });

  it('reports a pid reused by another process and a DevTools socket that never answers', async () => {
    const wsEndpoint = await startSilentEndpoint();
    plantInstance({ pid: await startProcess(), wsEndpoint });

    const [health] = await inspectBrowserInstances({ cache, timeoutMs: 300 });

    expect(health?.problems).toEqual(['pid now belongs to another process', expect.stringMatching(new RegExp(`^DevTools socket ${new URL(wsEndpoint).host} is not answering \\(.*timeout`))]);
  });

  it('marks an instance older than the maximum age as due for recycling', async () => {
    await (await acquireBrowser({ cache })).close();

    const [health] = await inspectBrowserInstances({ cache, now: Date.now() + 2 * hour });

    expect({ expired: health?.expired, problems: health?.problems }).toEqual({ expired: true, problems: [] });
  });
});
