import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { isRuntimeBuildGit, type RuntimeBuildGit } from './build-git.js';
import { RUNTIME_CONTRACT } from './contract.js';
import { runtimePlatformName } from './platform.js';
import { sharedRuntimeCacheRoot } from './workspace.js';

const namePattern = /^[a-z0-9][a-z0-9._-]*$/;
const versionPattern = /^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/;
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const libraryPattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const linkKeys = ['id', 'library', 'checkout', 'build'];
const manifestFile = 'facet-runtime.json';

export interface RuntimeLink {
  id: string;
  library: string;
  checkout: string;
  build: string;
}

export interface RuntimeBuild {
  id: string;
  version: string;
  builtAt: string;
  artifactBuiltAt?: string | null;
  git?: RuntimeBuildGit;
  links?: RuntimeLink[];
  npm?: true | undefined;
}

interface RuntimeManifest extends RuntimeBuild {
  schema: 1;
  name: string;
  platform: string;
  abi: string;
  /** Absent in runtimes built before contracts existed; those are incompatible with every CLI. */
  contract?: number;
  browserPackages: Record<string, { name: string; version: string; path: string; direct?: boolean }>;
}

export interface NamedRuntime extends RuntimeManifest { root: string }

export function runtimeArtifactBuiltAt(runtime: RuntimeBuild): string | null {
  return runtime.artifactBuiltAt === undefined ? runtime.builtAt : runtime.artifactBuiltAt;
}

let selected: NamedRuntime | undefined;

export function selectedRuntime(): NamedRuntime | undefined { return selected; }

export async function selectRuntime(selector: string): Promise<void> {
  const runtime = await openNamedRuntime({ selector });
  selected = runtime;
  process.once('exit', runtime.close);
}

function parseName(selector: string): { name: string; version?: string } {
  const [name, version, extra] = selector.split('@');
  if (!name || !namePattern.test(name) || (version !== undefined && !versionPattern.test(version)) || extra !== undefined) {
    throw new Error(`Invalid runtime name or name@version: ${selector}`);
  }
  return { name, version };
}

function pathSelector(selector: string): boolean {
  return selector === '.' || selector === '..' || /[/\\]/.test(selector) || isAbsolute(selector);
}

function nameRoot(store: string, name: string): string {
  const root = join(store, name);
  if (existsSync(root) && realpathSync(root) !== root) throw new Error(`Invalid runtime registry directory: ${root}`);
  return root;
}

async function withRuntimeLock<T>(root: string, run: () => T): Promise<T> {
  const path = join(root, '.lock');
  const deadline = Date.now() + 10_000;
  for (;;) {
    let fd: number;
    try { fd = openSync(path, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for runtime lock ${path}`);
      await setTimeout(25);
      continue;
    }
    try { return run(); }
    finally { closeSync(fd); rmSync(path); }
  }
}

// checkouts: also require existing checkouts to be realpaths. Index reads skip it so a stale entry stays listable, deletable and replaceable; it applies where a runtime is published or opened.
function validateLinks(links: unknown, source: string, options: { checkouts: boolean }): RuntimeLink[] {
  const invalid = (reason: string) => new Error(`Invalid runtime links in ${source}: ${reason}`);
  if (!Array.isArray(links) || links.length === 0) throw invalid('expected a non-empty array');
  const ids = new Set<string>();
  const libraries = new Set<string>();
  for (const link of links as Array<Record<string, unknown> | null>) {
    if (typeof link !== 'object' || link === null) throw invalid('expected link objects');
    const extra = Object.keys(link).filter(key => !linkKeys.includes(key));
    if (extra.length) throw invalid(`unknown field ${extra.join(', ')}`);
    const { id, library, checkout, build } = link;
    if (typeof id !== 'string' || !namePattern.test(id)) throw invalid(`invalid id ${JSON.stringify(id)}`);
    if (typeof library !== 'string' || !libraryPattern.test(library)) throw invalid(`invalid library ${JSON.stringify(library)}`);
    if (typeof checkout !== 'string' || !isAbsolute(checkout) || resolve(checkout) !== checkout || (options.checkouts && existsSync(checkout) && realpathSync(checkout) !== checkout)) {
      throw invalid(`checkout for ${id} must be an absolute realpath, received ${JSON.stringify(checkout)}`);
    }
    if (typeof build !== 'string' || isAbsolute(build) || build.includes('\\') || build.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
      throw invalid(`build for ${id} must be a safe relative path, received ${JSON.stringify(build)}`);
    }
    if (ids.has(id)) throw invalid(`duplicate id ${id}`);
    if (libraries.has(library)) throw invalid(`duplicate library ${library}`);
    ids.add(id);
    libraries.add(library);
  }
  return links as RuntimeLink[];
}

function readIndex(root: string): RuntimeBuild[] {
  const path = join(root, 'index.json');
  if (!existsSync(path)) return [];
  const entries = JSON.parse(readFileSync(path, 'utf8')) as RuntimeBuild[];
  if (!Array.isArray(entries) || entries.some(entry => !idPattern.test(entry.id) || !versionPattern.test(entry.version) || !Number.isFinite(Date.parse(entry.builtAt)))) {
    throw new Error(`Invalid runtime index at ${path}`);
  }
  for (const entry of entries) validateBuildMetadata(entry, path, { checkouts: false });
  return entries;
}

function writeIndex(root: string, entries: RuntimeBuild[]): void {
  const pending = join(root, `.index-${randomUUID()}`);
  try {
    writeFileSync(pending, JSON.stringify(entries));
    renameSync(pending, join(root, 'index.json'));
  } finally { rmSync(pending, { force: true }); }
}

function validateBuildMetadata(build: Pick<RuntimeBuild, 'artifactBuiltAt' | 'git' | 'links' | 'npm'>, path: string, options: { checkouts: boolean }): void {
  const { artifactBuiltAt, git, links, npm } = build;
  if (artifactBuiltAt != null && (typeof artifactBuiltAt !== 'string' || !Number.isFinite(Date.parse(artifactBuiltAt)))) {
    throw new Error(`Invalid runtime artifact build time in ${path}`);
  }
  if (git !== undefined && !isRuntimeBuildGit(git)) throw new Error(`Invalid runtime Git state in ${path}`);
  if (links !== undefined) validateLinks(links, path, options);
  if (npm !== undefined && npm !== true) throw new Error(`Invalid runtime npm provenance in ${path}`);
}

export function readNamedRuntimeManifest(root: string): NamedRuntime {
  const path = join(root, manifestFile);
  if (!existsSync(path)) throw new Error(`Missing built Facet runtime at ${root}; run facet runtime build first`);
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as RuntimeManifest;
  if (manifest.schema !== 1 || !namePattern.test(manifest.name) || !versionPattern.test(manifest.version) || !idPattern.test(manifest.id) || !manifest.browserPackages) {
    throw new Error(`Invalid Facet runtime manifest at ${path}`);
  }
  validateBuildMetadata(manifest, path, { checkouts: true });
  return { ...manifest, root };
}

function indexedBuild(root: string, selector: string, version?: string): RuntimeBuild {
  const entries = readIndex(root);
  const build = version === undefined ? entries[0] : entries.find(entry => entry.version === version);
  if (!build) throw new Error(`Facet runtime ${selector} is not installed; run facet runtime install or facet runtime build`);
  return build;
}

function canonicalStore(cache: string): string {
  const store = join(cache, 'named-runtimes');
  return existsSync(store) ? realpathSync(store) : store;
}

export function listNamedRuntimes(cache = sharedRuntimeCacheRoot(), onInvalid?: (error: unknown) => void): Array<RuntimeBuild & { name: string; root: string }> {
  const store = canonicalStore(cache);
  if (!existsSync(store)) return [];
  return readdirSync(store, { withFileTypes: true }).filter(entry => entry.isDirectory() && namePattern.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name)).flatMap(({ name }) => {
      try {
        const root = nameRoot(store, name);
        return readIndex(root).map(build => ({ ...build, name, root: join(root, build.version, build.id) }));
      } catch (error) {
        if (!onInvalid) throw error;
        const message = error instanceof Error ? error.message : String(error);
        onInvalid(new Error(`Could not read runtime ${name} at ${join(store, name)}: ${message}`, { cause: error }));
        return [];
      }
    });
}

export async function publishNamedRuntime(options: {
  cache: string;
  name: string;
  version: string;
  artifactBuiltAt?: string | null;
  git?: RuntimeBuildGit | undefined;
  links?: RuntimeLink[] | undefined;
  npm?: true | undefined;
  prepare: (root: string) => Promise<RuntimeManifest['browserPackages']>;
}): Promise<NamedRuntime> {
  const { cache, name, version, artifactBuiltAt, git, links, npm, prepare } = options;
  if (parseName(`${name}@${version}`).name !== name) throw new Error(`Invalid runtime name ${name}`);
  const metadata = {
    ...(artifactBuiltAt !== undefined && { artifactBuiltAt }), ...(git && { git }), ...(links && { links }), ...(npm && { npm }),
  };
  validateBuildMetadata(metadata, `runtime ${name}@${version}`, { checkouts: true });
  mkdirSync(join(cache, 'named-runtimes'), { recursive: true });
  const root = nameRoot(canonicalStore(cache), name);
  mkdirSync(root, { recursive: true });
  const staging = mkdtempSync(join(root, '.build-'));
  try {
    const browserPackages = await prepare(staging);
    return await withRuntimeLock(root, () => {
      const build: RuntimeBuild = { id: randomUUID(), version, builtAt: new Date().toISOString(), ...metadata };
      const manifest: RuntimeManifest = { schema: 1, ...build, name, platform: runtimePlatformName(), abi: process.versions.modules, contract: RUNTIME_CONTRACT, browserPackages };
      const versions = readIndex(root).filter(entry => entry.version !== version);
      const versionRoot = join(root, version);
      mkdirSync(versionRoot, { recursive: true });
      if (realpathSync(versionRoot) !== versionRoot) throw new Error(`Invalid runtime version directory: ${versionRoot}`);
      const destination = join(versionRoot, build.id);
      writeFileSync(join(staging, manifestFile), JSON.stringify(manifest, null, 2));
      renameSync(staging, destination);
      try { writeIndex(root, [build, ...versions]); }
      catch (error) { rmSync(destination, { recursive: true }); throw error; }
      return { ...manifest, root: destination };
    });
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

function openBuild(root: string, managed: boolean): NamedRuntime & { close(): void } {
  const runtime = readNamedRuntimeManifest(root);
  if (runtime.platform !== runtimePlatformName() || runtime.abi !== process.versions.modules) {
    throw new Error(`Facet runtime ${runtime.name}@${runtime.version} targets ${runtime.platform} / Node ABI ${runtime.abi}; rebuild it for ${runtimePlatformName()} / ${process.versions.modules}`);
  }
  if (runtime.contract !== RUNTIME_CONTRACT) {
    throw new Error(`Facet runtime ${runtime.name}@${runtime.version} was built for runtime contract ${runtime.contract ?? 'none'}; rebuild it for runtime contract ${RUNTIME_CONTRACT}`);
  }
  if (!managed) return { ...runtime, npm: undefined, close() {} };
  const leases = join(root, '.leases');
  mkdirSync(leases, { recursive: true });
  const path = join(leases, `${process.pid}-${randomUUID()}`);
  writeFileSync(path, '', { flag: 'wx' });
  return { ...runtime, close: () => rmSync(path, { force: true }) };
}

export async function openNamedRuntime(options: { selector: string; cache?: string }): Promise<NamedRuntime & { close(): void }> {
  const { selector, cache = sharedRuntimeCacheRoot() } = options;
  const store = canonicalStore(cache);
  if (pathSelector(selector)) {
    const path = resolve(selector);
    const root = existsSync(path) ? realpathSync(path) : path;
    const [name, version, id, extra] = relative(store, root).split(sep);
    const managed = !!name && !!version && !!id && !extra && namePattern.test(name) && versionPattern.test(version) && idPattern.test(id);
    return managed ? withRuntimeLock(nameRoot(store, name), () => openBuild(root, true)) : Promise.resolve(openBuild(root, false));
  }
  const { name, version } = parseName(selector);
  const root = nameRoot(store, name);
  if (!existsSync(root)) indexedBuild(root, selector, version);
  return withRuntimeLock(root, () => {
    const build = indexedBuild(root, selector, version);
    const path = join(root, build.version, build.id);
    if (existsSync(path) && realpathSync(path) !== path) throw new Error(`Invalid runtime build directory: ${path}`);
    return openBuild(path, true);
  });
}

function hasReaders(root: string): boolean {
  const leases = join(root, '.leases');
  if (!existsSync(leases)) return false;
  return readdirSync(leases).some(lease => {
    const match = /^(\d+)-/.exec(lease);
    if (!match || Number(match[1]) <= 0) return true;
    try { process.kill(Number(match[1]), 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
  });
}

/**
 * Removes the builds of a runtime name that its index no longer lists and that no live process holds a
 * lease on. Publication only adds builds, so without this every rebuild of a linked checkout stays on disk.
 */
export async function pruneSupersededBuilds(cache: string, name: string): Promise<string[]> {
  const root = nameRoot(canonicalStore(cache), name);
  if (!existsSync(root)) return [];
  return withRuntimeLock(root, () => {
    const current = new Set(readIndex(root).map(build => join(root, build.version, build.id)));
    const removed: string[] = [];
    for (const version of readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && versionPattern.test(entry.name))) {
      for (const build of readdirSync(join(root, version.name), { withFileTypes: true }).filter(entry => entry.isDirectory() && idPattern.test(entry.name))) {
        const directory = join(root, version.name, build.name);
        if (current.has(directory) || hasReaders(directory)) continue;
        rmSync(directory, { recursive: true });
        removed.push(directory);
      }
    }
    return removed;
  });
}

export async function deleteNamedRuntime(cache: string, selector: string): Promise<RuntimeBuild> {
  const { name, version } = parseName(selector);
  const root = nameRoot(canonicalStore(cache), name);
  if (!existsSync(root)) indexedBuild(root, selector, version);
  return withRuntimeLock(root, () => {
    const build = indexedBuild(root, selector, version);
    const directory = join(root, build.version);
    if (realpathSync(directory) !== directory) throw new Error(`Invalid runtime version directory: ${directory}`);
    if (readdirSync(directory, { withFileTypes: true }).some(entry => entry.isDirectory() && hasReaders(join(directory, entry.name)))) {
      throw new Error(`Facet runtime ${name}@${build.version} is in use; close its renders or editor sessions before deleting it`);
    }
    writeIndex(root, readIndex(root).filter(entry => entry.version !== build.version));
    rmSync(directory, { recursive: true });
    return build;
  });
}
