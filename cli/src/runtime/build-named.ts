import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Range, validRange } from 'semver';
import { snapshotPackageManifest } from '../builders/consumer-dependencies.js';
import { assetPath } from '../utils/assets.js';
import type { RuntimeBuildProgress } from './build-progress.js';
import { installModules } from './install.js';
import { installProjectPackage, packDirectory } from './project-package.js';
import { createDefaultModulePackageJson, defaultModuleNpmrc, type EmbeddedFacetPackage } from './manifest.js';
import { publishNamedRuntime, type NamedRuntime, type RuntimeRequirements } from './named.js';
import { toolPath } from './tools.js';
import { sharedRuntimeCacheRoot } from './workspace.js';
import { buildProjectLayer, buildRuntimeBase, installRuntimePeers } from './build-layers.js';
import { clicky, facet, readRuntimeLayers, unpackLayerManifest, type RuntimeCompiler, type RuntimeLayers } from './layers.js';
import { installedRuntimePayload } from './installed.js';
import { readBuildGit } from './build-git.js';
import { upstreamRegistry } from './browser-packages.js';
import { checkRequirements, extendRuntimeChain, loadRuntimeChain, resolveRuntimeChain } from './chain.js';
import { readPublishedGraph } from './published-graph.js';

const compiler = '@flanksource/page-runtime-build';

interface ProjectPackage extends EmbeddedFacetPackage {
  name?: string;
  peerDependencies?: Record<string, string>;
  pnpm?: { overrides?: Record<string, unknown> };
  overrides?: Record<string, unknown>;
  resolutions?: Record<string, unknown>;
}

async function snapshotLocalSpecs(options: { root: string; manifest: Record<string, unknown>; progress: RuntimeBuildProgress }): Promise<void> {
  const { root, manifest, progress } = options;
  const snapshots = new Map<string, string>();
  async function snapshot(value: unknown): Promise<unknown> {
    if (typeof value === 'string') {
      const local = /^(?:file|link|portal):(.+)$/.exec(value);
      if (!local) return value;
      const source = realpathSync(local[1]!);
      const existing = snapshots.get(source);
      if (existing) return existing;
      const archive = `package-snapshots/${snapshots.size}.tgz`;
      const target = join(root, archive);
      mkdirSync(dirname(target), { recursive: true });
      if (statSync(source).isDirectory()) {
        progress.detail(`Packing local package from ${source}`);
        await packDirectory(source, target);
      } else {
        progress.detail(`Copying local package archive ${source}`);
        copyFileSync(source, target);
      }
      const spec = `file:./${archive}`;
      snapshots.set(source, spec);
      return spec;
    }
    if (!value || typeof value !== 'object') return value;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) result[key] = await snapshot(entry);
    return result;
  }
  for (const field of ['dependencies', 'pnpm', 'overrides', 'resolutions']) {
    if (manifest[field]) manifest[field] = await snapshot(manifest[field]);
  }
}

function embeddedFacet() {
  const base = JSON.parse(readFileSync(assetPath('package.json'), 'utf8')) as ProjectPackage;
  return { base, manifest: createDefaultModulePackageJson({ facetVersion: base.version!, facetPackage: base }) };
}

/** Writes the install's `.npmrc` for the duration of `run`: the project's own settings, then Facet's install defaults. */
async function withNpmrc<T>(options: { root: string; project?: string; extra?: string; run: (npmrc: string) => Promise<T> }): Promise<T> {
  const projectRc = options.project && join(options.project, '.npmrc');
  const npmrc = (projectRc && existsSync(projectRc) ? readFileSync(projectRc, 'utf8') + '\n' : '') + defaultModuleNpmrc() + (options.extra ?? '');
  const config = join(options.root, '.npmrc');
  writeFileSync(config, npmrc, { mode: 0o600 });
  try { return await options.run(npmrc); }
  finally { rmSync(config); }
}

/**
 * Builds `facet@<version>` or `clicky-ui@<version>` from npm releases: `managed` names the exact Facet and
 * Clicky UI versions, so both libraries and their browser graph are installed rather than inherited.
 */
export async function buildManagedRuntime(options: { name: string; version: string; managed: Record<string, string>; progress: RuntimeBuildProgress }): Promise<NamedRuntime> {
  const { name, version, managed, progress } = options;
  const start = performance.now();
  progress.stage('prepare', `Preparing Facet runtime ${name}@${version}`);
  const { base, manifest } = embeddedFacet();
  const clickyVersion = base.devDependencies?.[clicky];
  const oxcVersion = base.devDependencies?.['@oxc-node/core'];
  if (!clickyVersion || !oxcVersion) throw new Error('Embedded Facet package must declare Clicky UI and Oxc versions');
  progress.detail('Loading the Facet compiler');
  const compilerPath = await toolPath('@flanksource/page-runtime-build/dependencies');
  const dependencies = { ...manifest.dependencies as Record<string, string>, [clicky]: clickyVersion, ...managed, [compiler]: `file:${dirname(compilerPath)}`, '@oxc-node/core': oxcVersion };
  const runtime = await publishNamedRuntime({ cache: sharedRuntimeCacheRoot(), name, version, npm: true, prepare: async root => {
    const install = { ...manifest, dependencies };
    writeFileSync(join(root, 'package.json'), JSON.stringify(install));
    return withNpmrc({ root, extra: `@flanksource:registry=${upstreamRegistry}\n`, run: async npmrc => {
      progress.stage('install', 'Installing Facet and Clicky UI dependencies');
      await installModules(root, { progress: progress.output });
      await installRuntimePeers(root, install, progress);
      const api = await import(pathToFileURL(createRequire(join(root, 'package.json')).resolve(`${compiler}/dependencies`)).href) as RuntimeCompiler;
      if (typeof api.discoverRuntimeExports !== 'function') throw new Error('The installed Facet compiler lacks layered runtime support; reinstall Facet');
      const built = await buildRuntimeBase({ root, api, progress, npmrc });
      rmSync(join(root, '.runtime-pins'), { recursive: true, force: true });
      progress.stage('publish', `Publishing ${name}@${version}`);
      return built.browserPackages;
    } });
  } });
  progress.done(`Built ${name}@${version} in ${((performance.now() - start) / 1000).toFixed(1)}s`);
  return runtime;
}

/** One alternative of a range as its sorted, distinct comparators (`>=1.0.0`, `<2.0.0-0`), the unit a conjunction joins. */
type Conjunction = string[];

const distinct = (conjunctions: Conjunction[]) => [...new Map(conjunctions.map(conjunction => [conjunction.join(' '), conjunction])).values()];

/** The comparator sets of a range, parsed as `checkRequirements` matches it, so hyphen, caret and tilde ranges keep their meaning once joined. */
function alternativesOf(library: string, range: string): Conjunction[] {
  if (!validRange(range)) throw new Error(`Invalid ${library} range "${range}"`);
  return distinct(new Range(range, { includePrerelease: true }).set.map(comparators => [...new Set(comparators.map(comparator => comparator.value).filter(Boolean))].sort()));
}

/**
 * A range every one of `ranges` accepts. A semver range has no parentheses, so each range's `||`
 * alternatives are distributed over the others: `(a || b)` and `c` become `a c || b c`. Repeated ranges
 * and repeated intermediate conjunctions are dropped, so the expansion is bounded by the distinct ones.
 */
function intersectRanges(library: string, ranges: string[]): string {
  const distinctRanges = new Map(ranges.map(range => {
    const alternatives = alternativesOf(library, range);
    return [alternatives.map(conjunction => conjunction.join(' ')).sort().join(' || '), alternatives] as const;
  }));
  if (distinctRanges.size === 1) return ranges[0]!;
  const combinations = [...distinctRanges.values()].reduce<Conjunction[]>(
    (all, choices) => distinct(all.flatMap(prefix => choices.map(choice => [...new Set([...prefix, ...choice])].sort()))),
    [[]],
  );
  return combinations.map(conjunction => conjunction.join(' ') || '*').join(' || ');
}

/**
 * The Facet and Clicky UI ranges a project declares, as peers or dependencies, plus the peer ranges its
 * installed `dependencies` declare: the chain a render composes it with must satisfy all of them.
 */
export function projectRequirements(pkg: ProjectPackage, dependencies: Array<Pick<ProjectPackage, 'peerDependencies'>> = []): RuntimeRequirements | undefined {
  const entries = [facet, clicky].flatMap(name => {
    const ranges = [pkg.peerDependencies?.[name] ?? pkg.dependencies?.[name], ...dependencies.map(dependency => dependency.peerDependencies?.[name])].filter(range => range !== undefined);
    return ranges.length ? [[name, intersectRanges(name, ranges)] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/**
 * Builds a project runtime from a package.json: named and versioned by that package.json, holding only the
 * dependencies the render chain (Facet, Clicky UI and the shipped runtime) does not provide. Renders compose
 * it with whichever Facet and Clicky UI runtimes they resolve, so it is never rebuilt for a new library build.
 */
export async function buildProjectRuntime(options: { project: string; version?: string; progress: RuntimeBuildProgress; cache?: string }): Promise<NamedRuntime> {
  const { progress, cache = sharedRuntimeCacheRoot() } = options;
  const start = performance.now();
  const project = resolve(options.project);
  const source = await snapshotPackageManifest(project);
  if (!source) throw new Error(`Missing ${join(project, 'package.json')}`);
  const pkg = JSON.parse(source) as ProjectPackage;
  if (!pkg.name) throw new Error(`Missing name in ${join(project, 'package.json')}; a project runtime is named after its package`);
  if (pkg.name === facet || pkg.name === clicky) throw new Error(`${project} is the ${pkg.name} checkout; publish its runtime with facet runtime publish ${project}`);
  const version = options.version ?? pkg.version;
  if (!version) throw new Error(`Missing version in ${join(project, 'package.json')}; pass --version`);
  const { name } = pkg;
  const selector = `${name}@${version}`;
  progress.stage('prepare', `Preparing Facet runtime ${selector}`);
  progress.detail(`Project ${project}`);
  const chain = await resolveRuntimeChain({ cache });
  progress.detail(`Building against ${chain.label}`);
  checkRequirements({ name: pkg.name, version, requires: projectRequirements(pkg) }, chain.links);
  const base = loadRuntimeChain(chain, cache);
  const chainPackages: RuntimeLayers['browserPackages'] = {};
  for (const { directory, layers = readRuntimeLayers(directory) } of chain.roots) {
    for (const [id, entry] of Object.entries(layers?.browserPackages ?? {})) chainPackages[id] ??= entry;
  }
  const inherited = { ...installedRuntimePayload().versions, ...base.graph.versions };
  const { manifest } = embeddedFacet();
  // The project's own ranges up front; once its dependencies are installed, their peer ranges join them.
  let requires = projectRequirements(pkg);
  const git = await readBuildGit(project);
  progress.detail('Loading the Facet compiler');
  const api = await import(pathToFileURL(await toolPath('@flanksource/page-runtime-build/dependencies')).href) as RuntimeCompiler;
  if (typeof api.discoverRuntimeExports !== 'function') throw new Error('The installed Facet compiler lacks layered runtime support; reinstall Facet');
  const runtime = await publishNamedRuntime({ cache, name: pkg.name, version, git, requires: () => requires, prepare: async root => {
    const requested = { name: pkg.name, version, private: true, type: 'module', packageManager: manifest.packageManager, dependencies: { ...pkg.dependencies }, pnpm: pkg.pnpm, overrides: pkg.overrides, resolutions: pkg.resolutions };
    const install = unpackLayerManifest(requested, inherited, progress.detail);
    const extras = Object.keys(install.dependencies as Record<string, string>);
    if (!extras.length) throw new Error(`${selector} declares no dependencies beyond what ${chain.label} provides; there is nothing to build`);
    await snapshotLocalSpecs({ root, manifest: install, progress });
    writeFileSync(join(root, 'package.json'), JSON.stringify(install));
    return withNpmrc({ root, project, run: async npmrc => {
      progress.stage('install', `Installing ${extras.length} project dependencies`);
      await installModules(root, { progress: progress.output, autoInstallPeers: false });
      rmSync(join(root, 'package-snapshots'), { recursive: true, force: true });
      requires = projectRequirements(pkg, extras.map(dependency => JSON.parse(readFileSync(join(root, 'node_modules', dependency, 'package.json'), 'utf8')) as ProjectPackage));
      checkRequirements({ name, version, requires }, chain.links);
      progress.detail(`Adding ${selector} itself`);
      await installProjectPackage({ source: project, root, name, version });
      const layers = await buildProjectLayer({ root, api, progress, npmrc, extras: [...extras, name], chainModules: base.nodeModules, inherited: { versions: inherited, browserPackages: chainPackages } });
      rmSync(join(root, '.runtime-pins'), { recursive: true, force: true });
      readPublishedGraph(extendRuntimeChain(chain, [{ directory: root, layers, libraries: [] }]).roots);
      progress.stage('publish', `Publishing ${selector}`);
      return layers.browserPackages;
    } });
  } });
  progress.done(`Built ${selector} in ${((performance.now() - start) / 1000).toFixed(1)}s`);
  return runtime;
}
