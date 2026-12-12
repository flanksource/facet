import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processAlive } from '../utils/file-lease.js';
import { acquireBrowser, browsersRoot, listBrowserInstances, stopBrowserInstances } from './pool.js';

let cache: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  cache = realpathSync(mkdtempSync(resolve('../.tmp/browser-pool-')));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await stopBrowserInstances({ cache, all: true, waitMs: 5_000 });
  rmSync(cache, { recursive: true, force: true });
});

const hour = 3_600_000;
const pids = () => listBrowserInstances(cache).map(instance => instance.pid);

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

  it('stop closes idle instances and removes their profiles', async () => {
    await (await acquireBrowser({ cache })).close();
    const [instance] = listBrowserInstances(cache);

    const stopped = await stopBrowserInstances({ cache });

    expect({ stopped: stopped.map(entry => entry.pid), alive: processAlive(instance!.pid), profile: existsSync(join(instance!.root, 'profile')) })
      .toEqual({ stopped: [instance!.pid], alive: false, profile: false });
  });
});
