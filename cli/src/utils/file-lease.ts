import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

/** A lock that names no valid owner is reclaimed only once it is this old, so one still being written is left alone. */
const unownedLockGraceMs = 10_000;

const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code;

/** Whether a process with this pid exists (a process owned by another user counts as alive). */
export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return !hasCode(error, 'ESRCH'); }
}

/** The leases in `directory`, as `[name, owner pid]`; a lease without a positive pid has an unknown owner. A directory that disappears has none. */
function readLeases(directory: string): [name: string, pid: number | undefined][] {
  let leases: string[];
  try { leases = readdirSync(directory); }
  catch (error) { if (hasCode(error, 'ENOENT')) return []; throw error; }
  return leases.map(lease => {
    const pid = Number(/^(\d+)-/.exec(lease)?.[1]);
    return [lease, pid > 0 ? pid : undefined];
  });
}

/**
 * Whether any process still holds a lease in `directory`. A lease is a file named `<pid>-<id>`; one without
 * a positive pid is treated as held, since its owner is unknown. A directory that disappears during the
 * scan has no leases.
 */
export function hasLiveLeases(directory: string): boolean {
  return readLeases(directory).some(([, pid]) => pid === undefined || processAlive(pid));
}

/** Whether a process exited while holding a lease in `directory`, leaving behind whatever it had set up under that lease. */
export function hasAbandonedLeases(directory: string): boolean {
  return readLeases(directory).some(([, pid]) => pid !== undefined && !processAlive(pid));
}

/** Writes a lease for this process in `directory` and returns its release. */
export function takeLease(directory: string): () => void {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${process.pid}-${randomUUID()}`);
  writeFileSync(path, '', { flag: 'wx' });
  return () => rmSync(path, { force: true });
}

/** What one read of a lock file saw: its trimmed content and modification time, taken from the same open file. */
export interface LockObservation {
  content: string;
  mtimeMs: number;
}

/** Reads a lock file; a lock that does not exist (any more) is `undefined`, every other failure propagates. */
export function readLockObservation(path: string): LockObservation | undefined {
  let fd: number;
  try { fd = openSync(path, 'r'); }
  catch (error) { if (hasCode(error, 'ENOENT')) return undefined; throw error; }
  try { return { content: readFileSync(fd, 'utf8').trim(), mtimeMs: fstatSync(fd).mtimeMs }; }
  finally { closeSync(fd); }
}

/** The owner a lock names: a bare pid, or `{"pid":N}` as releases before the shared lock wrote it, whose installs may still be running. */
const lockOwner = (observation: LockObservation) => {
  const pid = Number(/^(\d+)$|^\{\s*"pid"\s*:\s*(\d+)\s*\}$/.exec(observation.content)?.slice(1).find(Boolean));
  return pid > 0 ? pid : undefined;
};

/** A lock is stale when its owner exited, or when it names no owner and is older than the grace period. */
function lockIsStale(observation: LockObservation): boolean {
  const owner = lockOwner(observation);
  return owner === undefined ? Date.now() - observation.mtimeMs > unownedLockGraceMs : !processAlive(owner);
}

/**
 * Creates the lock with its owner already written: the pid is written to a private file that is hard-linked
 * to `path`, which fails if a lock exists. Nobody can see the lock before it names its owner.
 */
function publishLock(path: string): boolean {
  const pending = `${path}.${process.pid}-${randomUUID()}.tmp`;
  writeFileSync(pending, String(process.pid), { flag: 'wx', mode: 0o600 });
  try { linkSync(pending, path); return true; }
  catch (error) { if (hasCode(error, 'EEXIST')) return false; throw error; }
  finally { rmSync(pending, { force: true }); }
}

/**
 * Removes the stale lock `observed`, but only while it is still that lock. The lock is renamed to a private
 * name first, so a replacement lock another taker has since created is recognised by its content and put
 * back instead of being deleted on the strength of an earlier read. Returns whether the stale lock is gone.
 */
export function reclaimStaleLock(path: string, observed: LockObservation): boolean {
  const claimed = `${path}.stale-${randomUUID()}`;
  try { renameSync(path, claimed); }
  catch (error) { if (hasCode(error, 'ENOENT')) return true; throw error; }
  const moved = readLockObservation(claimed);
  if (moved?.content === observed.content && moved.mtimeMs === observed.mtimeMs) {
    rmSync(claimed, { force: true });
    return true;
  }
  try { linkSync(claimed, path); }
  catch (error) {
    if (hasCode(error, 'EEXIST')) throw new Error(`Lock ${path} was replaced while a stale lock was being reclaimed and another lock has been taken since; mutual exclusion on it cannot be guaranteed`);
    throw error;
  }
  finally { rmSync(claimed, { force: true }); }
  return false;
}

/**
 * Runs `run` holding the lock file at `path`, published atomically with its owner's pid. A lock whose owner
 * has exited is stale and taken over; a live owner is waited for until `timeoutMs`, then the call fails.
 */
export async function withFileLock<T>(path: string, run: () => T | Promise<T>, options: { timeoutMs?: number } = {}): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  for (;;) {
    if (publishLock(path)) {
      try { return await run(); }
      finally { rmSync(path, { force: true }); }
    }
    const held = readLockObservation(path);
    if (!held) continue;
    if (lockIsStale(held)) { reclaimStaleLock(path, held); continue; }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${path}${lockOwner(held) ? ` held by pid ${lockOwner(held)}` : ''}`);
    await setTimeout(25);
  }
}
