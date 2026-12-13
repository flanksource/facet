import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hasAbandonedLeases, processAlive, readLockObservation, reclaimStaleLock, withFileLock } from './file-lease.js';

let directory: string;
let lock: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  directory = realpathSync(mkdtempSync(resolve('../.tmp/file-lease-')));
  lock = join(directory, '.lock');
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

/** A pid that belonged to a process that has exited. */
function deadPid(): number {
  const { pid } = spawnSync(process.execPath, ['-e', '0']);
  expect(processAlive(pid)).toBe(false);
  return pid;
}

const ageLock = (path: string, ms: number) => utimesSync(path, new Date(Date.now() - ms), new Date(Date.now() - ms));

describe('hasAbandonedLeases', () => {
  const lease = (pid: number) => writeFileSync(join(directory, `${pid}-abc`), '');

  it.each([
    ['a lease whose process exited', () => lease(deadPid()), true],
    ['only leases of live processes', () => lease(process.pid), false],
    ['a lease without a positive pid, whose owner is unknown', () => writeFileSync(join(directory, 'orphan'), ''), false],
    ['no leases', () => undefined, false],
  ])('reports %s', (_, arrange, expected) => {
    arrange();

    expect(hasAbandonedLeases(directory)).toBe(expected);
  });

  it('reports a lease directory that does not exist as having none', () => {
    expect(hasAbandonedLeases(join(directory, 'missing'))).toBe(false);
  });
});

describe('withFileLock', () => {
  it('publishes the owner pid with the lock and leaves nothing but the lock while held, nothing after', async () => {
    const held = await withFileLock(lock, () => ({ content: readFileSync(lock, 'utf8'), entries: readdirSync(directory) }));

    expect({ held, after: readdirSync(directory) }).toEqual({ held: { content: String(process.pid), entries: ['.lock'] }, after: [] });
  });

  it('runs critical sections one at a time', async () => {
    let active = 0;
    let peak = 0;
    await Promise.all(Array.from({ length: 8 }, () => withFileLock(lock, async () => {
      peak = Math.max(peak, ++active);
      await new Promise(done => setTimeout(done, 10));
      active--;
    })));

    expect(peak).toBe(1);
  });

  it('takes over a lock whose owner exited', async () => {
    writeFileSync(lock, String(deadPid()));

    expect(await withFileLock(lock, () => 'ran')).toBe('ran');
  });

  it('takes over an empty lock left by a creator that died before writing its pid, once it is older than the grace period', async () => {
    writeFileSync(lock, '');
    ageLock(lock, 60_000);

    expect(await withFileLock(lock, () => 'ran', { timeoutMs: 500 })).toBe('ran');
  });

  it('waits for a fresh empty lock, whose creator may still be initializing it', async () => {
    writeFileSync(lock, '');

    await expect(withFileLock(lock, () => 'ran', { timeoutMs: 200 })).rejects.toThrow(`Timed out waiting for lock ${lock}`);
    expect(existsSync(lock)).toBe(true);
  });

  describe('a lock written by a release that recorded its owner as {"pid":N}', () => {
    const legacy = (pid: number) => { writeFileSync(lock, JSON.stringify({ pid })); ageLock(lock, 60_000); };

    it('waits for its live owner even after the unowned-lock grace period', async () => {
      legacy(process.pid);

      await expect(withFileLock(lock, () => 'ran', { timeoutMs: 200 })).rejects.toThrow(`held by pid ${process.pid}`);
      expect(existsSync(lock)).toBe(true);
    });

    it('takes it over once its owner exited', async () => {
      legacy(deadPid());

      expect(await withFileLock(lock, () => 'ran', { timeoutMs: 500 })).toBe('ran');
    });
  });

  it('waits for a live owner until the timeout', async () => {
    writeFileSync(lock, String(process.pid));

    await expect(withFileLock(lock, () => 'ran', { timeoutMs: 200 })).rejects.toThrow(`held by pid ${process.pid}`);
  });

  it('propagates read errors other than the lock disappearing', async () => {
    mkdirSync(lock);

    await expect(withFileLock(lock, () => 'ran', { timeoutMs: 200 })).rejects.toThrow(/EISDIR/);
  });
});

describe('readLockObservation', () => {
  it('reports a lock that disappeared as absent rather than failing', () => {
    expect(readLockObservation(lock)).toBeUndefined();
  });

  it('reports the trimmed content and modification time of a lock', () => {
    writeFileSync(lock, '1234\n');
    const { mtimeMs } = statSync(lock);

    expect(readLockObservation(lock)).toEqual({ content: '1234', mtimeMs });
  });
});

describe('reclaimStaleLock', () => {
  it('removes the lock it observed as stale', () => {
    writeFileSync(lock, String(deadPid()));

    const reclaimed = reclaimStaleLock(lock, readLockObservation(lock)!);

    expect({ reclaimed, left: readdirSync(directory) }).toEqual({ reclaimed: true, left: [] });
  });

  it('leaves a replacement lock taken after the stale one was observed',() => {
    writeFileSync(lock, String(deadPid()));
    const observed = readLockObservation(lock)!;
    // Another taker already reclaimed the stale lock and holds its own.
    rmSync(lock);
    writeFileSync(lock, String(process.pid));
    const replacement = readLockObservation(lock);

    const reclaimed = reclaimStaleLock(lock, observed);

    expect({ reclaimed, lock: readLockObservation(lock), left: readdirSync(directory) }).toEqual({ reclaimed: false, lock: replacement, left: ['.lock'] });
  });

  it('treats a stale lock that already vanished as reclaimed', () => {
    writeFileSync(lock, String(deadPid()));
    const observed = readLockObservation(lock)!;
    rmSync(lock);

    expect(reclaimStaleLock(lock, observed)).toBe(true);
  });
});
