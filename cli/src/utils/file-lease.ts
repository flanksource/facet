import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

/** Whether a process with this pid exists (a process owned by another user counts as alive). */
export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/**
 * Whether any process still holds a lease in `<root>/.leases` (or `directory` itself when given). A lease
 * is a file named `<pid>-<id>`; one without a positive pid is treated as held, since its owner is unknown.
 */
export function hasLiveLeases(directory: string): boolean {
  if (!existsSync(directory)) return false;
  return readdirSync(directory).some(lease => {
    const match = /^(\d+)-/.exec(lease);
    return !match || Number(match[1]) <= 0 || processAlive(Number(match[1]));
  });
}

/** Writes a lease for this process in `directory` and returns its release. */
export function takeLease(directory: string): () => void {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${process.pid}-${randomUUID()}`);
  writeFileSync(path, '', { flag: 'wx' });
  return () => rmSync(path, { force: true });
}

/**
 * Runs `run` holding the lock file at `path`, created exclusively. A lock whose recorded owner has exited
 * is stale and taken over; a live owner is waited for until `timeoutMs`, then the call fails.
 */
export async function withFileLock<T>(path: string, run: () => T | Promise<T>, options: { timeoutMs?: number } = {}): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  for (;;) {
    let fd: number;
    try { fd = openSync(path, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const owner = Number(readFileSync(path, 'utf8').trim());
      if (Number.isInteger(owner) && owner > 0 && !processAlive(owner)) { rmSync(path, { force: true }); continue; }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${path}${owner > 0 ? ` held by pid ${owner}` : ''}`);
      await setTimeout(25);
      continue;
    }
    try {
      writeFileSync(fd, String(process.pid));
      return await run();
    } finally { closeSync(fd); rmSync(path, { force: true }); }
  }
}
