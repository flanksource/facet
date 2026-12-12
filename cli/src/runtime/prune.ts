import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hasLiveLeases, withFileLock } from '../utils/file-lease.js';
import { environmentSchema } from './environment.js';
import { listNamedRuntimes, pruneSupersededBuilds } from './named.js';
import { entryLockTimeoutMs, withEntryLock } from './retained-lease.js';

export interface PruneOptions {
  cache: string;
  /** The extracted runtime the running CLI ships; every other one is re-extracted by its own CLI on demand. */
  currentPayload: string;
  /** Environments whose last use is older than this many milliseconds are removed. */
  unusedFor: number;
  dryRun?: boolean;
  now?: number;
}

export interface PrunedEntry {
  kind: 'named build' | 'shipped runtime' | 'graph' | 'environment' | 'obsolete';
  path: string;
  /** Apparent size; copy-on-write clones and hard links may free less. */
  bytes: number;
}

function apparentSize(path: string): number {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce((total, entry) => total + apparentSize(join(path, entry)), 0);
}

const entries = (directory: string) => existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : [];

function graphRoots(graph: string): string[] {
  const manifest = join(graph, 'graph.json');
  if (!existsSync(manifest)) return [];
  return (JSON.parse(readFileSync(manifest, 'utf8')) as { roots: Array<{ root: string }> }).roots.map(({ root }) => root);
}

/** Last use of an environment, or undefined for one built before environments recorded their schema. */
function environmentUse(directory: string): number | undefined {
  const ready = join(directory, '.ready.json');
  if (!existsSync(ready)) return undefined;
  return (JSON.parse(readFileSync(ready, 'utf8')) as { schema?: number }).schema === environmentSchema ? statSync(ready).mtimeMs : undefined;
}

/**
 * Lists, and unless `dryRun` removes, what no render can use again: builds a newer publication superseded
 * that no process holds, extracted runtimes of other CLI builds that no process holds, composed graphs whose
 * runtimes are gone, environments of an earlier schema or unused for `unusedFor` that no process holds, and
 * directories of removed features.
 */
export async function pruneRuntimeCache(options: PruneOptions): Promise<PrunedEntry[]> {
  const { cache, currentPayload, unusedFor, dryRun = false, now = Date.now() } = options;
  const pruned: PrunedEntry[] = [];
  const remove = (kind: PrunedEntry['kind'], path: string) => {
    pruned.push({ kind, path, bytes: apparentSize(path) });
    if (!dryRun) rmSync(path, { recursive: true, force: true });
  };
  for (const name of new Set(listNamedRuntimes(cache, () => undefined).map(build => build.name))) {
    const sizes = new Map((await pruneSupersededBuilds(cache, name, { dryRun: true })).map(path => [path, apparentSize(path)]));
    // The real prune re-checks leases under the runtime lock, so it may remove fewer than the dry run listed.
    const paths = dryRun ? [...sizes.keys()] : await pruneSupersededBuilds(cache, name);
    for (const path of paths) pruned.push({ kind: 'named build', path, bytes: sizes.get(path) ?? 0 });
  }
  const removed = new Set(pruned.map(entry => entry.path));
  // A payload or `<sha>.tmp-<uuid>` extraction another CLI is using holds a lease; one whose process exited does not.
  // A reader takes its lease under the payload's lock, so a lease cannot appear between this check and the removal.
  for (const entry of entries(join(cache, 'runtimes')).filter(entry => entry.isDirectory() && entry.name !== currentPayload)) {
    const path = join(cache, 'runtimes', entry.name);
    await withEntryLock(join(cache, 'runtimes', entry.name.split('.tmp-')[0]!), () => {
      if (!existsSync(path) || hasLiveLeases(join(path, '.leases'))) return;
      removed.add(path);
      remove('shipped runtime', path);
    });
  }
  // `graphs/.<id>-…` is a graph its loader is still composing.
  for (const entry of entries(join(cache, 'graphs')).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
    const path = join(cache, 'graphs', entry.name);
    if (graphRoots(path).some(root => removed.has(root) || !existsSync(root))) remove('graph', path);
  }
  for (const entry of entries(join(cache, 'environments')).filter(entry => entry.isDirectory())) {
    const path = join(cache, 'environments', entry.name);
    // The `<identity>.lock` is held while an environment is installed, looked up and leased, so waiting for it
    // leaves no install in progress, and the lease and last use read under it cannot change before the removal.
    await withFileLock(join(cache, 'environments', `${entry.name.slice(0, 64)}.lock`), () => {
      if (!existsSync(path) || hasLiveLeases(join(path, '.leases'))) return;
      const used = environmentUse(path);
      if (used === undefined || now - used > unusedFor) remove('environment', path);
    }, { timeoutMs: entryLockTimeoutMs });
  }
  for (const obsolete of ['dev', '.spec-projects']) {
    const path = join(cache, obsolete);
    if (existsSync(path)) remove('obsolete', path);
  }
  return pruned;
}
