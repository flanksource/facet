import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer, { type Browser, type BrowserContext } from 'puppeteer-core';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { hasLiveLeases, processAlive, takeLease, withFileLock } from '../utils/file-lease.js';
import type { Logger } from '../utils/logger.js';
import { applySpawnedProcessPriority } from '../utils/subprocess-priority.js';
import { buildBrowserLaunchOptions, launchBrowser, requireChromePath, type HeldBrowser } from './chrome.js';

/** Pooled instances older than this take no new leases and are closed once their last lease is released. */
export const browserMaxAgeMs = 3_600_000;
const launchTimeoutMs = 30_000;
const closeTimeoutMs = 10_000;
const lockTimeoutMs = 120_000;

export interface BrowserInstance {
  schema: 1;
  id: string;
  pid: number;
  wsEndpoint: string;
  chromePath: string;
  sandbox: boolean;
  startedAt: string;
}

export interface PooledInstance extends BrowserInstance {
  /** The instance directory: `instance.json`, `profile/`, `leases/`, `chrome.log`. */
  root: string;
  leases: number;
  ageMs: number;
}

interface PoolOptions {
  cache?: string;
  sandbox?: boolean;
  logger?: Logger;
  maxAgeMs?: number;
  now?: () => number;
}

export const browsersRoot = (cache = sharedRuntimeCacheRoot()) => join(cache, 'browsers');

/** One pool per Chrome build and sandbox mode: an updated Chrome starts a new pool rather than reusing the old binary's. */
async function poolRoot(cache: string, chromePath: string, sandbox: boolean): Promise<string> {
  const { size, mtimeMs } = statSync(chromePath);
  const { args } = await buildBrowserLaunchOptions({ chromePath, sandbox });
  const key = createHash('sha256').update(JSON.stringify({ chromePath, size, mtimeMs, sandbox, args })).digest('hex').slice(0, 16);
  const root = join(browsersRoot(cache), key);
  mkdirSync(join(root, 'instances'), { recursive: true });
  return root;
}

function readInstance(root: string): BrowserInstance | undefined {
  const path = join(root, 'instance.json');
  if (!existsSync(path)) return undefined;
  const instance = JSON.parse(readFileSync(path, 'utf8')) as BrowserInstance;
  return instance.schema === 1 ? instance : undefined;
}

function listInstances(pool: string, now: number): PooledInstance[] {
  const directory = join(pool, 'instances');
  return readdirSync(directory).flatMap(id => {
    const root = join(directory, id);
    const instance = readInstance(root);
    if (!instance) return [];
    const leases = existsSync(join(root, 'leases')) ? readdirSync(join(root, 'leases')).length : 0;
    return [{ ...instance, root, leases, ageMs: now - Date.parse(instance.startedAt) }];
  });
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (processAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
  return true;
}

/**
 * Closes an instance through CDP so Chrome shuts down cleanly (on macOS this removes its code-sign clone),
 * then deletes its profile. Only a Chrome that ignores the close for `closeTimeoutMs` is killed.
 */
async function closeInstance(instance: PooledInstance, logger?: Logger): Promise<void> {
  if (processAlive(instance.pid)) {
    try {
      const browser = await puppeteer.connect({ browserWSEndpoint: instance.wsEndpoint });
      await browser.close();
    } catch (error) {
      logger?.warn(`Pooled Chrome ${instance.pid} did not accept a close (${error instanceof Error ? error.message : String(error)}); terminating it`);
      process.kill(instance.pid, 'SIGTERM');
    }
    if (!await waitForExit(instance.pid, closeTimeoutMs)) {
      logger?.warn(`Pooled Chrome ${instance.pid} did not exit within ${closeTimeoutMs / 1000}s; killing it`);
      process.kill(instance.pid, 'SIGKILL');
      await waitForExit(instance.pid, closeTimeoutMs);
    }
  }
  rmSync(instance.root, { recursive: true, force: true });
}

/** Under the pool lock: drops instances that died or never finished launching, and closes retired idle ones. */
async function reap(pool: string, options: { now: number; maxAgeMs: number; logger?: Logger }): Promise<PooledInstance[]> {
  const directory = join(pool, 'instances');
  for (const id of readdirSync(directory)) {
    const root = join(directory, id);
    const instance = readInstance(root);
    if (!instance || !processAlive(instance.pid)) rmSync(root, { recursive: true, force: true });
  }
  const live: PooledInstance[] = [];
  for (const instance of listInstances(pool, options.now)) {
    if (instance.ageMs > options.maxAgeMs && !hasLiveLeases(join(instance.root, 'leases'))) await closeInstance(instance, options.logger);
    else live.push(instance);
  }
  return live;
}

async function launchInstance(pool: string, options: { chromePath: string; sandbox: boolean; now: number; logger?: Logger }): Promise<PooledInstance> {
  const id = randomUUID();
  const root = join(pool, 'instances', id);
  const profile = join(root, 'profile');
  mkdirSync(profile, { recursive: true });
  const launch = await buildBrowserLaunchOptions({ chromePath: options.chromePath, sandbox: options.sandbox, userDataDir: profile, extraArgs: ['--remote-debugging-port=0'] });
  const log = openSync(join(root, 'chrome.log'), 'a');
  const child = spawn(launch.executablePath, launch.args, { detached: true, stdio: ['ignore', 'ignore', log] });
  closeSync(log);
  child.unref();
  let exited = false;
  child.once('exit', () => { exited = true; });
  const failure = (reason: string) => {
    if (child.pid !== undefined && processAlive(child.pid)) process.kill(child.pid, 'SIGKILL');
    const output = existsSync(join(root, 'chrome.log')) ? readFileSync(join(root, 'chrome.log'), 'utf8').trim().split('\n').slice(-20).join('\n') : '';
    rmSync(root, { recursive: true, force: true });
    return new Error(`Chrome ${options.chromePath} ${reason}${output ? `:\n${output}` : ''}`);
  };
  if (child.pid === undefined) throw failure('did not start');
  applySpawnedProcessPriority({ pid: child.pid, kill: () => child.kill() });
  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + launchTimeoutMs;
  while (!existsSync(portFile) || readFileSync(portFile, 'utf8').split('\n').length < 2) {
    if (exited) throw failure('exited before opening its DevTools port');
    if (Date.now() >= deadline) throw failure(`did not open its DevTools port within ${launchTimeoutMs / 1000}s`);
    await sleep(50);
  }
  const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
  const instance: BrowserInstance = {
    schema: 1, id, pid: child.pid, wsEndpoint: `ws://127.0.0.1:${port}${path}`, chromePath: options.chromePath, sandbox: options.sandbox,
    startedAt: new Date(options.now).toISOString(),
  };
  const pending = join(root, `.instance-${randomUUID()}.json`);
  writeFileSync(pending, JSON.stringify(instance, null, 2));
  renameSync(pending, join(root, 'instance.json'));
  options.logger?.debug(`Started pooled Chrome ${instance.pid} at ${instance.wsEndpoint}`);
  return { ...instance, root, leases: 0, ageMs: 0 };
}

/**
 * Closes the idle instances of every other pool. A pool is keyed on one Chrome build, so after Chrome is
 * updated or another Chrome is preferred (`facet install chrome`), no render would reach them again.
 */
async function closeOtherIdlePools(options: { cache: string; current: string; logger?: Logger }): Promise<void> {
  const root = browsersRoot(options.cache);
  for (const key of readdirSync(root)) {
    const pool = join(root, key);
    if (pool === options.current || !existsSync(join(pool, 'instances')) || !listInstances(pool, Date.now()).length) continue;
    await withFileLock(join(pool, '.lock'), async () => {
      for (const instance of listInstances(pool, Date.now())) {
        if (hasLiveLeases(join(instance.root, 'leases'))) continue;
        options.logger?.debug(`Closing idle pooled Chrome ${instance.pid} (${instance.chromePath}): renders now use another Chrome`);
        await closeInstance(instance, options.logger);
      }
    }, { timeoutMs: lockTimeoutMs });
  }
}

function privateBrowser(browser: Browser): HeldBrowser {
  return {
    newPage: options => browser.newPage(options),
    createBrowserContext: options => browser.createBrowserContext(options),
    close: () => browser.close(),
  };
}

/**
 * A browser for one render, from the pool of headless Chrome instances shared by every facet process on
 * this machine. Chrome starts at most once per `maxAgeMs` instead of once per command, and every shutdown
 * is a clean CDP close. The render gets its own browser context; `close` closes it and releases the
 * lease, leaving Chrome running for the next command. `FACET_BROWSER_POOL=off` launches a private Chrome.
 */
export async function acquireBrowser(options: PoolOptions = {}): Promise<HeldBrowser> {
  const { sandbox = false, logger, maxAgeMs = browserMaxAgeMs, now = Date.now } = options;
  if (process.env.FACET_BROWSER_POOL === 'off') return privateBrowser(await launchBrowser({ sandbox }));
  const chromePath = requireChromePath();
  const cache = options.cache ?? sharedRuntimeCacheRoot();
  const pool = await poolRoot(cache, chromePath, sandbox);
  await closeOtherIdlePools({ cache, current: pool, logger });
  const lock = join(pool, '.lock');
  for (let attempt = 0; ; attempt++) {
    const { instance, release } = await withFileLock(lock, async () => {
      const live = await reap(pool, { now: now(), maxAgeMs, logger });
      const instance = live.filter(candidate => candidate.ageMs <= maxAgeMs).sort((a, b) => a.ageMs - b.ageMs)[0]
        ?? await launchInstance(pool, { chromePath, sandbox, now: now(), logger });
      return { instance, release: takeLease(join(instance.root, 'leases')) };
    }, { timeoutMs: lockTimeoutMs });
    let browser: Browser;
    try { browser = await puppeteer.connect({ browserWSEndpoint: instance.wsEndpoint }); }
    catch (error) {
      release();
      if (attempt > 0) throw new Error(`Could not connect to pooled Chrome ${instance.pid} at ${instance.wsEndpoint}`, { cause: error });
      logger?.warn(`Pooled Chrome ${instance.pid} is not answering at ${instance.wsEndpoint}; replacing it`);
      await withFileLock(lock, () => closeInstance(instance, logger), { timeoutMs: lockTimeoutMs });
      continue;
    }
    return leasedBrowser({ browser, instance, release, lock, maxAgeMs, now, logger });
  }
}

async function leasedBrowser(options: {
  browser: Browser; instance: PooledInstance; release: () => void; lock: string;
  maxAgeMs: number; now: () => number; logger?: Logger;
}): Promise<HeldBrowser> {
  const { browser, instance, release, lock, maxAgeMs, now, logger } = options;
  const context = await browser.createBrowserContext();
  const contexts: BrowserContext[] = [context];
  let closing: Promise<void> | undefined;
  return {
    newPage: () => context.newPage(),
    createBrowserContext: async contextOptions => {
      const created = await browser.createBrowserContext(contextOptions);
      contexts.push(created);
      return created;
    },
    close: () => closing ??= (async () => {
      try {
        // Renders close the contexts they create themselves; release closes whatever they left open.
        if (browser.connected) for (const created of contexts.reverse()) if (!created.closed) await created.close();
      } finally {
        await browser.disconnect();
        release();
      }
      if (now() - Date.parse(instance.startedAt) > maxAgeMs) {
        await withFileLock(lock, async () => {
          if (!hasLiveLeases(join(instance.root, 'leases')) && existsSync(instance.root)) await closeInstance(instance, logger);
        }, { timeoutMs: lockTimeoutMs });
      }
    })(),
  };
}

/** Every pooled instance under the cache, for `facet browsers list`. */
export function listBrowserInstances(cache = sharedRuntimeCacheRoot(), now = Date.now()): PooledInstance[] {
  const root = browsersRoot(cache);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter(key => existsSync(join(root, key, 'instances'))).flatMap(key => listInstances(join(root, key), now));
}

/**
 * Closes pooled instances cleanly: idle ones, or with `all` every one once its leases are released
 * (waiting up to `waitMs`). Returns the instances closed.
 */
export async function stopBrowserInstances(options: { cache?: string; all?: boolean; waitMs?: number; logger?: Logger } = {}): Promise<PooledInstance[]> {
  const { cache = sharedRuntimeCacheRoot(), all = false, waitMs = 60_000, logger } = options;
  const stopped: PooledInstance[] = [];
  const root = browsersRoot(cache);
  if (!existsSync(root)) return stopped;
  const deadline = Date.now() + waitMs;
  for (const key of readdirSync(root).filter(key => existsSync(join(root, key, 'instances')))) {
    const pool = join(root, key);
    for (;;) {
      const busy = await withFileLock(join(pool, '.lock'), async () => {
        const remaining: PooledInstance[] = [];
        for (const instance of listInstances(pool, Date.now())) {
          if (hasLiveLeases(join(instance.root, 'leases'))) { remaining.push(instance); continue; }
          await closeInstance(instance, logger);
          stopped.push(instance);
        }
        return remaining;
      }, { timeoutMs: lockTimeoutMs });
      if (!all || !busy.length) break;
      if (Date.now() >= deadline) throw new Error(`Pooled Chrome ${busy.map(instance => instance.pid).join(', ')} still serving renders after ${waitMs / 1000}s; retry when they finish`);
      await sleep(250);
    }
  }
  return stopped;
}
