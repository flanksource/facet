import { join } from 'node:path';
import { takeLease } from '../utils/file-lease.js';

const held = new Map<string, () => void>();

function releaseAll(): void {
  for (const release of held.values()) release();
  held.clear();
}

/**
 * Holds a reader lease on a runtime payload, build or dependency environment for the rest of this process,
 * so `facet runtime prune` in another CLI keeps it while files in it are in use. Repeated calls are no-ops.
 */
export function retainLease(root: string): void {
  if (held.has(root)) return;
  if (!held.size) process.once('exit', releaseAll);
  held.set(root, takeLease(join(root, '.leases')));
}
