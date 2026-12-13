import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer, { type Browser, type BrowserContext } from 'puppeteer-core';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { hasAbandonedLeases, hasLiveLeases, processAlive, takeLease, withFileLock } from '../utils/file-lease.js';
import type { Logger } from '../utils/logger.js';
import { applySpawnedProcessPriority } from '../utils/subprocess-priority.js';
import { buildBrowserLaunchOptions, launchBrowser, requireChromePath, type HeldBrowser } from './chrome.js';

/** Pooled instances older than this take no new leases and are closed once their last lease is released. */
export const browserMaxAgeMs = 3_600_000;
const launchTimeoutMs = 30_000;
const defaultCloseTimeoutMs = 10_000;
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

const vanished = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** Scans run without the pool lock, so an instance another process closes mid-scan is skipped; any other read error propagates. */
function readInstance(root: string): BrowserInstance | undefined {
  let manifest: string;
  try { manifest = readFileSync(join(root, 'instance.json'), 'utf8'); }
  catch (error) { if (vanished(error)) return undefined; throw error; }
  const instance = JSON.parse(manifest) as BrowserInstance;
  return instance.schema === 1 ? instance : undefined;
}

function countLeases(directory: string): number {
  try { return readdirSync(directory).length; }
  catch (error) { if (vanished(error)) return 0; throw error; }
}

function listInstances(pool: string, now: number): PooledInstance[] {
  const directory = join(pool, 'instances');
  return readdirSync(directory).flatMap(id => {
    const root = join(directory, id);
    const instance = readInstance(root);
    if (!instance) return [];
    return [{ ...instance, root, leases: countLeases(join(root, 'leases')), ageMs: now - Date.parse(instance.startedAt) }];
  });
}

/** The command line of a live process; undefined when it exited. Not called where the platform cannot report one. */
function processCommand(pid: number): string | undefined {
  if (process.platform === 'linux') {
    try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' '); }
    catch (error) { if (vanished(error) || (error as NodeJS.ErrnoException).code === 'ESRCH') return undefined; throw error; }
  }
  try { return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (error) { if ((error as { status?: number }).status === 1) return undefined; throw error; }
}

/**
 * Whether `instance.pid` is still the Chrome launched with this instance's profile or an unrelated process
 * that reused the pid. `unknown` where the platform cannot report a command line: that is not evidence of a stranger.
 */
function pidIdentity(instance: PooledInstance): 'chrome' | 'other' | 'unknown' {
  if (process.platform === 'win32') return 'unknown';
  return processCommand(instance.pid)?.includes(`--user-data-dir=${resolve(instance.root, 'profile')}`) ? 'chrome' : 'other';
}

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(pid, signal); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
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
 * Connects to Chrome and closes it, all within `timeoutMs`: puppeteer's own protocol timeout (180s) is longer
 * than the pool lock's wait. A connection that completes after the deadline is dropped.
 */
async function closeGracefully(wsEndpoint: string, timeoutMs: number): Promise<void> {
  const connecting = puppeteer.connect({ browserWSEndpoint: wsEndpoint });
  const closing = connecting.then(browser => browser.close());
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs / 1000}s`)), timeoutMs); });
  try { await Promise.race([closing, expired]); }
  catch (error) {
    // A connect failure is already reported through `closing`; only a connection that completes late needs dropping.
    void connecting.then(browser => browser.disconnect(), () => undefined);
    throw error;
  } finally { clearTimeout(timer); }
}

/**
 * Closes an instance through CDP so Chrome shuts down cleanly (on macOS this removes its code-sign clone),
 * then deletes its profile. Only a Chrome that ignores the close for `closeTimeoutMs` is killed, and only
 * after its command line confirms the pid is still that Chrome rather than a process that reused it.
 */
async function closeInstance(instance: PooledInstance, options: { logger?: Logger; closeTimeoutMs?: number } = {}): Promise<void> {
  const { logger, closeTimeoutMs = defaultCloseTimeoutMs } = options;
  if (processAlive(instance.pid)) {
    try { await closeGracefully(instance.wsEndpoint, closeTimeoutMs); }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const identity = pidIdentity(instance);
      if (identity === 'unknown') throw new Error(`Pooled Chrome ${instance.pid} did not accept a close (${reason}) and this platform cannot verify that pid ${instance.pid} is still that Chrome; not signalling it and keeping ${instance.root}. Stop the process yourself, then remove that directory`);
      if (identity === 'other') {
        logger?.warn(`Pooled Chrome ${instance.pid} did not accept a close (${reason}) and pid ${instance.pid} is not that Chrome; leaving the process alone and dropping its record`);
        rmSync(instance.root, { recursive: true, force: true });
        return;
      }
      logger?.warn(`Pooled Chrome ${instance.pid} did not accept a close (${reason}); terminating it`);
      signalProcess(instance.pid, 'SIGTERM');
    }
    if (!await waitForExit(instance.pid, closeTimeoutMs)) {
      logger?.warn(`Pooled Chrome ${instance.pid} did not exit within ${closeTimeoutMs / 1000}s; killing it`);
      signalProcess(instance.pid, 'SIGKILL');
      await waitForExit(instance.pid, closeTimeoutMs);
    }
  }
  rmSync(instance.root, { recursive: true, force: true });
}

const retiredMarker = (instance: Pick<PooledInstance, 'root'>) => join(instance.root, 'retired');

/** Takes no new leases and is closed once its last lease is released: for an instance whose browser contexts may be left open in Chrome. */
function retireInstance(instance: Pick<PooledInstance, 'root'>, reason: string): void {
  if (existsSync(instance.root)) writeFileSync(retiredMarker(instance), reason);
}

/**
 * Under the pool lock: drops instances that died or never finished launching, and closes retired idle ones.
 * Returns the instances that can take a new lease. An instance is retired when it is too old, was marked
 * retired by a render that could not close its contexts, or holds a lease of a process that exited (a
 * crashed render never closed its contexts, and Chrome keeps them until it exits).
 */
async function reap(pool: string, options: { now: number; maxAgeMs: number; logger?: Logger }): Promise<PooledInstance[]> {
  const directory = join(pool, 'instances');
  for (const id of readdirSync(directory)) {
    const root = join(directory, id);
    const instance = readInstance(root);
    if (!instance || !processAlive(instance.pid)) rmSync(root, { recursive: true, force: true });
  }
  const reusable: PooledInstance[] = [];
  for (const instance of listInstances(pool, options.now)) {
    const leases = join(instance.root, 'leases');
    const abandoned = hasAbandonedLeases(leases);
    if (instance.ageMs <= options.maxAgeMs && !abandoned && !existsSync(retiredMarker(instance))) reusable.push(instance);
    else if (!hasLiveLeases(leases)) {
      if (abandoned) options.logger?.warn(`A render of pooled Chrome ${instance.pid} exited without releasing it; restarting Chrome to drop the browser contexts it left open`);
      await closeInstance(instance, { logger: options.logger });
    }
  }
  return reusable;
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
  // Without a listener a spawn failure (for example EACCES on a non-executable CHROME_PATH) crashes the process.
  const spawned: { error?: Error } = {};
  const spawnFailed = new Promise<Error>(resolve => child.once('error', error => { spawned.error = error; resolve(error); }));
  const failure = (reason: string) => {
    if (child.pid !== undefined && processAlive(child.pid)) process.kill(child.pid, 'SIGKILL');
    const output = existsSync(join(root, 'chrome.log')) ? readFileSync(join(root, 'chrome.log'), 'utf8').trim().split('\n').slice(-20).join('\n') : '';
    rmSync(root, { recursive: true, force: true });
    return new Error(`Chrome ${options.chromePath} ${reason}${output ? `:\n${output}` : ''}`);
  };
  if (child.pid === undefined) throw failure(`could not be started: ${(await spawnFailed).message}`);
  applySpawnedProcessPriority({ pid: child.pid, kill: () => child.kill() });
  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + launchTimeoutMs;
  while (!existsSync(portFile) || readFileSync(portFile, 'utf8').split('\n').length < 2) {
    if (spawned.error) throw failure(`failed: ${spawned.error.message}`);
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
        await closeInstance(instance, { logger: options.logger });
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
  const chromePath = requireChromePath();
  if (process.env.FACET_BROWSER_POOL === 'off') {
    const browser = await launchBrowser({ sandbox });
    logger?.info(`Browser: ${await browser.version()} (${chromePath}), started a private instance because FACET_BROWSER_POOL=off`);
    return privateBrowser(browser);
  }
  const cache = options.cache ?? sharedRuntimeCacheRoot();
  const pool = await poolRoot(cache, chromePath, sandbox);
  await closeOtherIdlePools({ cache, current: pool, logger });
  const lock = join(pool, '.lock');
  for (let attempt = 0; ; attempt++) {
    const { instance, release, started } = await withFileLock(lock, async () => {
      const reusable = (await reap(pool, { now: now(), maxAgeMs, logger })).sort((a, b) => a.ageMs - b.ageMs)[0];
      const instance = reusable ?? await launchInstance(pool, { chromePath, sandbox, now: now(), logger });
      return { instance, release: takeLease(join(instance.root, 'leases')), started: !reusable };
    }, { timeoutMs: lockTimeoutMs });
    let browser: Browser;
    try { browser = await puppeteer.connect({ browserWSEndpoint: instance.wsEndpoint }); }
    catch (error) {
      release();
      if (attempt > 0) throw new Error(`Could not connect to pooled Chrome ${instance.pid} at ${instance.wsEndpoint}`, { cause: error });
      const replaced = await withFileLock(lock, async () => {
        if (hasLiveLeases(join(instance.root, 'leases'))) return false;
        logger?.warn(`Pooled Chrome ${instance.pid} is not answering at ${instance.wsEndpoint}; replacing it`);
        await closeInstance(instance, { logger });
        return true;
      }, { timeoutMs: lockTimeoutMs });
      if (!replaced) throw new Error(`Could not connect to pooled Chrome ${instance.pid} at ${instance.wsEndpoint}; not replacing it because another render holds it`, { cause: error });
      continue;
    }
    if (logger) {
      const how = started ? 'started' : `reused, up ${Math.round(instance.ageMs / 60_000)}m`;
      logger.info(`Browser: ${await browser.version()} (${chromePath}), pooled pid ${instance.pid}, ${how}`);
    }
    return leasedBrowser({ browser, instance, release, lock, maxAgeMs, now, logger });
  }
}

async function leasedBrowser(options: {
  browser: Browser; instance: PooledInstance; release: () => void; lock: string;
  maxAgeMs: number; now: () => number; logger?: Logger;
}): Promise<HeldBrowser> {
  const { browser, instance, release, lock, maxAgeMs, now, logger } = options;
  let context: BrowserContext;
  try { context = await browser.createBrowserContext(); }
  catch (error) {
    try { await browser.disconnect(); } finally { release(); }
    throw error;
  }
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
      // Renders close the contexts they create themselves; release closes whatever they left open. A context
      // that stays open in Chrome would accumulate in a reused instance, so the instance is retired instead.
      const open = contexts.filter(created => !created.closed).reverse();
      const failures: unknown[] = [];
      // A marker that cannot be written must not keep the connection open or the lease held: it is reported with the other failures.
      const retire = (reason: string) => {
        try { retireInstance(instance, reason); } catch (error) { failures.push(error); }
      };
      if (open.length && !browser.connected) {
        logger?.warn(`Lost the connection to pooled Chrome ${instance.pid} with ${open.length} browser context(s) still open; retiring it`);
        retire('connection lost with browser contexts open');
      } else {
        for (const created of open) {
          try { await created.close(); } catch (error) { failures.push(error); }
        }
        if (failures.length) retire('a browser context failed to close');
      }
      try { await browser.disconnect(); } finally { release(); }
      if (now() - Date.parse(instance.startedAt) > maxAgeMs || existsSync(retiredMarker(instance))) {
        await withFileLock(lock, async () => {
          if (!hasLiveLeases(join(instance.root, 'leases')) && existsSync(instance.root)) await closeInstance(instance, { logger });
        }, { timeoutMs: lockTimeoutMs });
      }
      if (failures.length) throw failures.length === 1 ? failures[0] : new AggregateError(failures, `${failures.length} errors while closing the browser contexts and retiring the instance`);
    })(),
  };
}

export interface BrowserInstanceHealth {
  instance: PooledInstance;
  /** The `Browser` field of the DevTools socket's `/json/version`, when it answered. */
  version?: string;
  /** Open page targets, when the socket answered. */
  pages?: number;
  /** Due for recycling: older than the pool's maximum age. */
  expired: boolean;
  /** What is wrong with the instance; empty when it is healthy. */
  problems: string[];
}

async function devtools<T>(instance: PooledInstance, path: string, timeoutMs: number): Promise<T> {
  const { host } = new URL(instance.wsEndpoint);
  const response = await fetch(`http://${host}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json() as T;
}

/**
 * Probes each pooled instance without taking a lease: its process, whether the pid is still that Chrome,
 * whether its DevTools socket answers as the same browser, and the leases and retirement marker it carries.
 */
export async function inspectBrowserInstances(options: { cache?: string; now?: number; maxAgeMs?: number; timeoutMs?: number } = {}): Promise<BrowserInstanceHealth[]> {
  const { cache = sharedRuntimeCacheRoot(), now = Date.now(), maxAgeMs = browserMaxAgeMs, timeoutMs = 2_000 } = options;
  return Promise.all(listBrowserInstances(cache, now).map(async (instance): Promise<BrowserInstanceHealth> => {
    const problems: string[] = [];
    const health: BrowserInstanceHealth = { instance, expired: instance.ageMs > maxAgeMs, problems };
    if (!processAlive(instance.pid)) problems.push('process has exited');
    else if (pidIdentity(instance) === 'other') problems.push('pid now belongs to another process');
    try {
      const { Browser, webSocketDebuggerUrl } = await devtools<{ Browser: string; webSocketDebuggerUrl: string }>(instance, '/json/version', timeoutMs);
      if (webSocketDebuggerUrl !== instance.wsEndpoint) problems.push(`DevTools socket ${new URL(instance.wsEndpoint).host} is answered by another browser (${webSocketDebuggerUrl})`);
      else {
        health.version = Browser;
        health.pages = (await devtools<Array<{ type: string }>>(instance, '/json/list', timeoutMs)).filter(target => target.type === 'page').length;
      }
    } catch (error) {
      const { cause, message } = error as Error & { cause?: { code?: string; message?: string } };
      problems.push(`DevTools socket ${new URL(instance.wsEndpoint).host} is not answering (${cause?.code ?? cause?.message ?? message})`);
    }
    const leases = join(instance.root, 'leases');
    if (hasAbandonedLeases(leases)) problems.push('holds a lease from a render that exited without releasing it');
    if (existsSync(retiredMarker(instance)) && !hasLiveLeases(leases)) problems.push('is retired but still running with no render holding it');
    return health;
  }));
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
export async function stopBrowserInstances(options: { cache?: string; all?: boolean; waitMs?: number; closeTimeoutMs?: number; logger?: Logger } = {}): Promise<PooledInstance[]> {
  const { cache = sharedRuntimeCacheRoot(), all = false, waitMs = 60_000, closeTimeoutMs, logger } = options;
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
          await closeInstance(instance, { logger, closeTimeoutMs });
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
