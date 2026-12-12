import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { takeLease, withFileLock } from '../utils/file-lease.js';

const held = new Map<string, () => void>();

/** A reader waits this long for a prune or an extraction that holds the entry's lock; extracting or removing a runtime takes seconds. */
export const entryLockTimeoutMs = 300_000;

function releaseAll(): void {
  for (const release of held.values()) release();
  held.clear();
}

/**
 * Runs `run` holding the lock of the cache entry `root`, the lock that serializes a reader taking its lease
 * with `facet runtime prune` checking for leases and deleting it. The lock file sits beside the entry,
 * which prune deletes; an extraction's staging directory `<root>.tmp-<id>` is guarded by `root`'s lock.
 */
export async function withEntryLock<T>(root: string, run: () => T | Promise<T>): Promise<T> {
  mkdirSync(dirname(root), { recursive: true });
  return withFileLock(`${root}.lock`, run, { timeoutMs: entryLockTimeoutMs });
}

/**
 * Holds a reader lease on a runtime payload, build or dependency environment for the rest of this process,
 * so `facet runtime prune` in another CLI keeps it while files in it are in use. Repeated calls are no-ops.
 * The caller holds the entry's lock (`withEntryLock`, or the environment's identity lock) from before it
 * verifies the entry until the lease exists, so a prune cannot delete the entry in between.
 */
export function retainLease(root: string): void {
  if (held.has(root)) return;
  if (!held.size) process.once('exit', releaseAll);
  held.set(root, takeLease(join(root, '.leases')));
}
