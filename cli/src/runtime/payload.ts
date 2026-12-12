import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isRuntimeBuildGit, type RuntimeBuildGit } from './build-git.js';
import { takeLease } from '../utils/file-lease.js';
import type { RuntimeEnvironment } from './environment.js';
import { runtimePlatformName, type RuntimePlatform } from './platform.js';
import { retainLease, withEntryLock } from './retained-lease.js';

export interface RuntimePayload {
  schema: 1;
  facetVersion: string;
  target: RuntimePlatform;
  sha256: string;
  versions: Record<string, string>;
  builtAt?: string;
  archiveBytes?: number;
  git?: RuntimeBuildGit;
  npm?: true;
}

export function readRuntimePayload(path: string): RuntimePayload {
  const payload = JSON.parse(readFileSync(path, 'utf8')) as RuntimePayload;
  if (payload.schema !== 1 || !payload.facetVersion || !payload.target?.platform || !payload.target.arch || !/^[a-f0-9]{64}$/.test(payload.sha256) || !payload.versions || Object.values(payload.versions).some(version => typeof version !== 'string')) throw new Error(`Invalid installed runtime manifest at ${path}`);
  const { builtAt, archiveBytes, git, npm } = payload;
  if (builtAt !== undefined && (typeof builtAt !== 'string' || !Number.isFinite(Date.parse(builtAt)))) throw new Error(`Invalid runtime build time in ${path}`);
  if (archiveBytes !== undefined && (!Number.isSafeInteger(archiveBytes) || archiveBytes <= 0)) throw new Error(`Invalid runtime archive size in ${path}`);
  if (git !== undefined && !isRuntimeBuildGit(git)) throw new Error(`Invalid runtime Git state in ${path}`);
  if (npm !== undefined && npm !== true) throw new Error(`Invalid runtime npm provenance in ${path}`);
  return payload;
}


const run = promisify(execFile);
const pending = new Map<string, Promise<void>>();

export async function materializeRuntime(options: { payload: RuntimePayload; archive: string | (() => string); cacheRoot: string; facetVersion: string }): Promise<RuntimeEnvironment> {
  if (options.payload.facetVersion !== options.facetVersion) throw new Error(`Installed runtime ${options.payload.facetVersion} does not match Facet ${options.facetVersion}`);
  if (runtimePlatformName(options.payload.target) !== runtimePlatformName()) throw new Error(`Installed runtime targets ${runtimePlatformName(options.payload.target)}; this machine needs ${runtimePlatformName()}`);
  const { payload } = options;
  const root = join(options.cacheRoot, 'runtimes', payload.sha256);
  // Extraction and the lease share the payload's lock, so a prune cannot delete the runtime after it is verified and before it is leased.
  await withEntryLock(root, async () => {
    await extractVerifiedArchive({ archive: options.archive, sha256: payload.sha256, root, label: 'Installed runtime', verify: directory => verifyRuntime(directory, payload) });
    retainLease(root);
  });
  return { root, nodeModules: join(root, 'node_modules'), identity: payload.sha256 };
}

/**
 * Unpacks a tarball into `root` exactly once: the bytes must hash to `sha256`,
 * every entry path must stay inside the archive, and `verify` must accept the
 * staged tree before it is renamed into place. Concurrent callers share one
 * extraction; later callers find the ready marker and only re-run `verify`.
 */
export async function extractVerifiedArchive(options: { archive: string | (() => string); sha256: string; root: string; label: string; verify: (directory: string) => void }): Promise<void> {
  const { root } = options;
  const active = pending.get(root);
  if (active) return active;
  const task = extractArchive(options);
  pending.set(root, task);
  try { await task; } finally { pending.delete(root); }
}

async function extractArchive(options: { archive: string | (() => string); sha256: string; root: string; label: string; verify: (directory: string) => void }): Promise<void> {
  const { root, sha256, label, verify } = options;
  if (!existsSync(join(root, '.runtime-ready.json'))) {
    const archive = typeof options.archive === 'function' ? options.archive() : options.archive;
    const bytes = readFileSync(archive);
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`${label} archive failed integrity verification: ${archive}`);
    const { stdout } = await run('tar', ['-tzf', archive], { maxBuffer: 32 * 1024 * 1024 });
    if (stdout.split('\n').some(path => path.startsWith('/') || path.includes('\\') || path.split('/').includes('..'))) throw new Error(`${label} archive contains an invalid path`);
    const staging = `${root}.tmp-${randomUUID()}`;
    mkdirSync(staging, { recursive: true });
    // Names this process as the extraction's owner so a prune elsewhere keeps it; once the directory is renamed to `root` the lease stays with it and lapses when this process exits.
    takeLease(join(staging, '.leases'));
    try {
      await run('tar', ['-xzf', archive, '-C', staging]);
      verify(staging);
      writeFileSync(join(staging, '.runtime-ready.json'), JSON.stringify({ sha256 }));
      try { renameSync(staging, root); }
      catch (error) { if (!existsSync(join(root, '.runtime-ready.json'))) throw error; }
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }
  verify(root);
}

function verifyRuntime(root: string, payload: RuntimePayload): void {
  for (const [name, version] of Object.entries(payload.versions)) {
    const manifest = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8'));
    if (manifest.version !== version) throw new Error(`Installed runtime package ${name} has version ${manifest.version}; expected ${version}`);
  }
}
