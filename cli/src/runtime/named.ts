import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { hasLiveLeases, takeLease, withFileLock } from '../utils/file-lease.js';
import { isRuntimeBuildGit, type RuntimeBuildGit } from './build-git.js';
import { RUNTIME_CONTRACT } from './contract.js';
import { runtimePlatformName } from './platform.js';
import { sharedRuntimeCacheRoot } from './workspace.js';

const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
/** A runtime's directory in the store: its name with a scope's `/` written as `+`. */
const directoryPattern = /^(?:@[a-z0-9][a-z0-9._-]*\+)?[a-z0-9][a-z0-9._-]*$/;
const versionPattern = /^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/;
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const libraryPattern = namePattern;
/** `name@latest` selects the newest build, as a bare name does. */
export const latestVersion = 'latest';

const nameDirectory = (name: string) => name.replace('/', '+');
const directoryName = (directory: string) => directory.replace('+', '/');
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

/** Facet and Clicky UI ranges a project runtime was built against; the render chain must satisfy them. */
export type RuntimeRequirements = Record<string, string>;

interface RuntimeManifest extends RuntimeBuild {
  schema: 1;
  name: string;
  platform: string;
  abi: string;
  /** Absent in runtimes built before contracts existed; those are incompatible with every CLI. */
  contract?: number;
  requires?: RuntimeRequirements;
  browserPackages: Record<string, { name: string; version: string; path: string; direct?: boolean }>;
}

export interface NamedRuntime extends RuntimeManifest { root: string }

export function runtimeArtifactBuiltAt(runtime: RuntimeBuild): string | null {
  return runtime.artifactBuiltAt === undefined ? runtime.builtAt : runtime.artifactBuiltAt;
}

export function parseRuntimeSelector(selector: string): { name: string; version?: string } {
  const scoped = selector.startsWith('@');
  const [name, version, extra] = (scoped ? selector.slice(1) : selector).split('@');
  const full = scoped ? `@${name}` : name;
  if (!name || !namePattern.test(full!) || (version !== undefined && !versionPattern.test(version)) || extra !== undefined) {
    throw new Error(`Invalid runtime name or name@version: ${selector}`);
  }
  return { name: full!, version: version === latestVersion ? undefined : version };
}

function pathSelector(selector: string): boolean {
  return selector === '.' || selector === '..' || (/[/\\]/.test(selector) && !namePattern.test(selector.replace(/@[^@/]*$/, ''))) || isAbsolute(selector);
}

function nameRoot(store: string, name: string): string {
  const root = join(store, nameDirectory(name));
  if (existsSync(root) && realpathSync(root) !== root) throw new Error(`Invalid runtime registry directory: ${root}`);
  return root;
}

function withRuntimeLock<T>(root: string, run: () => T): Promise<T> {
  return withFileLock(join(root, '.lock'), run);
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
  if (manifest.requires !== undefined && (typeof manifest.requires !== 'object' || Object.values(manifest.requires).some(range => typeof range !== 'string'))) {
    throw new Error(`Invalid runtime requirements in ${path}`);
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
  return readdirSync(store, { withFileTypes: true }).filter(entry => entry.isDirectory() && directoryPattern.test(entry.name))
    .map(entry => directoryName(entry.name))
    .sort((a, b) => a.localeCompare(b)).flatMap(name => {
      try {
        const root = nameRoot(store, name);
        return readIndex(root).map(build => ({ ...build, name, root: join(root, build.version, build.id) }));
      } catch (error) {
        if (!onInvalid) throw error;
        const message = error instanceof Error ? error.message : String(error);
        onInvalid(new Error(`Could not read runtime ${name} at ${join(store, nameDirectory(name))}: ${message}`, { cause: error }));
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
  /** The ranges the render chain must satisfy; a function is called once `prepare` has finished, for ranges only the prepared runtime knows. */
  requires?: RuntimeRequirements | (() => RuntimeRequirements | undefined) | undefined;
  prepare: (root: string) => Promise<RuntimeManifest['browserPackages']>;
}): Promise<NamedRuntime> {
  const { cache, name, version, artifactBuiltAt, git, links, npm, prepare } = options;
  if (version === latestVersion) throw new Error(`${latestVersion} selects the newest build of a runtime and cannot be published as a version`);
  if (parseRuntimeSelector(`${name}@${version}`).name !== name) throw new Error(`Invalid runtime name ${name}`);
  const metadata = {
    ...(artifactBuiltAt !== undefined && { artifactBuiltAt }), ...(git && { git }), ...(links && { links }), ...(npm && { npm }),
  };
  validateBuildMetadata(metadata, `runtime ${name}@${version}`, { checkouts: true });
  mkdirSync(join(cache, 'named-runtimes'), { recursive: true });
  const root = nameRoot(canonicalStore(cache), name);
  mkdirSync(root, { recursive: true });
  const staging = mkdtempSync(join(root, '.build-'));
  // Held from before the lock is released until this call returns, so a publication that supersedes this build meanwhile cannot prune it.
  let releaseNewBuild = () => {};
  try {
    const browserPackages = await prepare(staging);
    const requires = typeof options.requires === 'function' ? options.requires() : options.requires;
    const published = await withRuntimeLock(root, () => {
      const build: RuntimeBuild = { id: randomUUID(), version, builtAt: new Date().toISOString(), ...metadata };
      const manifest: RuntimeManifest = { schema: 1, ...build, name, platform: runtimePlatformName(), abi: process.versions.modules, contract: RUNTIME_CONTRACT, ...(requires && { requires }), browserPackages };
      const versions = readIndex(root).filter(entry => entry.version !== version);
      const versionRoot = join(root, version);
      mkdirSync(versionRoot, { recursive: true });
      if (realpathSync(versionRoot) !== versionRoot) throw new Error(`Invalid runtime version directory: ${versionRoot}`);
      const destination = join(versionRoot, build.id);
      writeFileSync(join(staging, manifestFile), JSON.stringify(manifest, null, 2));
      renameSync(staging, destination);
      try {
        releaseNewBuild = takeLease(join(destination, '.leases'));
        writeIndex(root, [build, ...versions]);
      } catch (error) { releaseNewBuild(); rmSync(destination, { recursive: true }); throw error; }
      return { ...manifest, root: destination };
    });
    await pruneSupersededBuilds(cache, name);
    return published;
  } finally { releaseNewBuild(); rmSync(staging, { recursive: true, force: true }); }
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
  return { ...runtime, close: takeLease(join(root, '.leases')) };
}

export async function openNamedRuntime(options: { selector: string; cache?: string }): Promise<NamedRuntime & { close(): void }> {
  const { selector, cache = sharedRuntimeCacheRoot() } = options;
  const store = canonicalStore(cache);
  if (pathSelector(selector)) {
    const path = resolve(selector);
    const root = existsSync(path) ? realpathSync(path) : path;
    const [directory, version, id, extra] = relative(store, root).split(sep);
    const managed = !!directory && !!version && !!id && !extra && directoryPattern.test(directory) && versionPattern.test(version) && idPattern.test(id);
    return managed ? withRuntimeLock(nameRoot(store, directoryName(directory)), () => openBuild(root, true)) : Promise.resolve(openBuild(root, false));
  }
  const { name, version } = parseRuntimeSelector(selector);
  const root = nameRoot(store, name);
  if (!existsSync(root)) indexedBuild(root, selector, version);
  return withRuntimeLock(root, () => {
    const build = indexedBuild(root, selector, version);
    const path = join(root, build.version, build.id);
    if (existsSync(path) && realpathSync(path) !== path) throw new Error(`Invalid runtime build directory: ${path}`);
    return openBuild(path, true);
  });
}

const hasReaders = (root: string) => hasLiveLeases(join(root, '.leases'));

/**
 * Removes the builds of a runtime name that its index no longer lists and that no live process holds a
 * lease on. Publication only adds builds, so without this every rebuild of a linked checkout stays on disk.
 */
export async function pruneSupersededBuilds(cache: string, name: string, options: { dryRun?: boolean } = {}): Promise<string[]> {
  const root = nameRoot(canonicalStore(cache), name);
  if (!existsSync(root)) return [];
  return withRuntimeLock(root, () => {
    const current = new Set(readIndex(root).map(build => join(root, build.version, build.id)));
    const removed: string[] = [];
    for (const version of readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && versionPattern.test(entry.name))) {
      const versionRoot = join(root, version.name);
      for (const build of readdirSync(versionRoot, { withFileTypes: true }).filter(entry => entry.isDirectory() && idPattern.test(entry.name))) {
        const directory = join(versionRoot, build.name);
        if (current.has(directory) || hasReaders(directory)) continue;
        if (!options.dryRun) rmSync(directory, { recursive: true });
        removed.push(directory);
      }
      if (!options.dryRun && readdirSync(versionRoot).length === 0) rmSync(versionRoot, { recursive: true });
    }
    return removed;
  });
}

export async function deleteNamedRuntime(cache: string, selector: string): Promise<RuntimeBuild> {
  const { name, version } = parseRuntimeSelector(selector);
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
