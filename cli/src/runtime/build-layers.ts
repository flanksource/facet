import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { satisfies } from 'semver';
import { installModules } from './install.js';
import { prepareBrowserPackages, runtimeLibraryPeers } from './named-browser.js';
import { buildLayer, clicky, facet, layersFile, checkProjectPeers, type BrowserExports, type RuntimeCompiler, type RuntimeLayers } from './layers.js';
import type { RuntimeBuildProgress } from './build-progress.js';
import { readPublishedGraph } from './published-graph.js';

type BuildOptions = { root: string; api: RuntimeCompiler; npmrc: string; progress: RuntimeBuildProgress };

function mergeMappings(base: Record<string, string>, additional: Record<string, string>): void {
  for (const [key, value] of Object.entries(additional)) {
    if (Object.hasOwn(base, key) && base[key] !== value) {
      throw new Error(`Runtime export conflict for ${key}: ${base[key]} versus ${value}`);
    }
    base[key] = value;
  }
}

function mergeCatalog(layers: BrowserExports[]): RuntimeLayers['browserCatalog'] {
  const catalog: RuntimeLayers['browserCatalog'] = { imports: {}, scopes: {}, remaps: {}, integrity: {}, versions: {} };
  for (const { fragment, versions } of layers) {
    for (const field of ['imports', 'remaps', 'integrity'] as const) mergeMappings(catalog[field], fragment[field]);
    for (const [scope, entries] of Object.entries(fragment.scopes)) {
      mergeMappings(catalog.scopes[scope] ??= {}, entries);
    }
    mergeMappings(catalog.versions, versions);
  }
  return catalog;
}

export async function installRuntimePeers(root: string, manifest: Record<string, unknown>, progress: RuntimeBuildProgress): Promise<void> {
  const peers = runtimeLibraryPeers(root);
  if (!Object.keys(peers).length) return;
  progress.detail(`Installing ${Object.keys(peers).length} browser runtime peers`);
  rmSync(join(root, 'node_modules'), { recursive: true });
  rmSync(join(root, 'pnpm-lock.yaml'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ ...manifest, dependencies: { ...peers, ...manifest.dependencies as Record<string, string> } }));
  await installModules(root, { progress: progress.output });
}

async function installRuntimePins(options: BuildOptions & { name: string; pins: Record<string, string>; overrides: Record<string, string> }): Promise<string | undefined> {
  const { root, name, pins, overrides, npmrc, progress } = options;
  if (!Object.keys(pins).length) return undefined;
  const directory = join(root, '.runtime-pins', name);
  mkdirSync(directory, { recursive: true });
  const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const react = JSON.parse(readFileSync(join(root, 'node_modules/react/package.json'), 'utf8')).version;
  const reactDOM = JSON.parse(readFileSync(join(root, 'node_modules/react-dom/package.json'), 'utf8')).version;
  // `parent@version>child` overrides hold every import below the pins to the fragment's version: a pinned `language` must import the pinned `view`, not the newest one.
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ private: true, packageManager, dependencies: { react, 'react-dom': reactDOM, ...pins }, pnpm: { overrides } }));
  const config = join(directory, '.npmrc');
  writeFileSync(config, npmrc, { mode: 0o600 });
  try {
    progress.detail(`Installing ${Object.keys(pins).length} exact browser dependency versions for ${name}`);
    await installModules(directory, { progress: progress.output, nodeLinker: 'isolated' });
  } finally { rmSync(config); }
  return directory;
}

export async function buildRuntimeBase(options: BuildOptions & { extras?: string[] }): Promise<RuntimeLayers> {
  const { root, api, progress } = options;
  const read = (name: string) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8'));
  const facetPackage = read(facet);
  const clickyPackage = read(clicky);
  const range = facetPackage.dependencies?.[clicky] ?? facetPackage.peerDependencies?.[clicky];
  if (!range || !satisfies(clickyPackage.version, range)) throw new Error(`Facet ${facetPackage.version} requires Clicky UI ${range ?? '(missing peer declaration)'}, but the runtime has ${clickyPackage.version}`);
  const versions: Record<string, string> = {};
  progress.stage('browser', 'Assembling Clicky UI and Facet runtime exports');
  const supplemental = [];
  for (const [library, name] of [[clicky, 'clicky-ui'], [facet, 'facet']] as const) {
    progress.detail(`Discovering ${library} exports`);
    const { pins, overrides } = api.runtimeExportPins({ root, library, inherited: versions });
    const pinnedRoot = await installRuntimePins({ ...options, name, pins, overrides });
    const discovered = api.discoverRuntimeExports({ root, library, pins, ...(pinnedRoot ? { pinnedRoot } : {}) });
    supplemental.push(await buildLayer({ root, api, name, discovered, versions, progress }));
  }
  const extras = (options.extras ?? []).filter(name => !Object.hasOwn(versions, name));
  if (extras.length) {
    checkProjectPeers(root, extras, versions);
    supplemental.push(await buildLayer({ root, api, name: 'project', discovered: api.discoverRuntimeExports({ root, packages: extras }), versions, progress }));
  }
  return saveRuntimeLayers({ ...options, versions, supplemental, extras });
}

/**
 * Links each package the chain provides into a project install for the duration of `run`, so the compiler
 * resolves the project's peers (React, Facet, Clicky UI) from the chain instead of a copy of its own.
 */
async function withChainPeers<T>(options: { root: string; chainModules: string; run: () => Promise<T> }): Promise<T> {
  const { root, chainModules, run } = options;
  const modules = join(root, 'node_modules');
  const linked: string[] = [];
  for (const scope of readdirSync(chainModules).filter(name => !name.startsWith('.'))) {
    for (const name of scope.startsWith('@') ? readdirSync(join(chainModules, scope)).map(child => `${scope}/${child}`) : [scope]) {
      const target = join(modules, name);
      if (existsSync(target)) continue;
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(realpathSync(join(chainModules, name)), target, 'junction');
      linked.push(target);
    }
  }
  try { return await run(); }
  finally { for (const link of linked) rmSync(link); }
}

/**
 * The install runs without auto-installing peers, so a mandatory peer of a project dependency is missing
 * unless the project depends on it too or the chain provides it. Fails naming the first one.
 */
export function checkMissingPeers(options: { root: string; names: string[]; chainModules: string }): void {
  const { root, names, chainModules } = options;
  for (const name of names) {
    const pkg = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')) as { peerDependencies?: Record<string, string>; peerDependenciesMeta?: Record<string, { optional?: boolean }> };
    for (const [peer, range] of Object.entries(pkg.peerDependencies ?? {})) {
      if (pkg.peerDependenciesMeta?.[peer]?.optional) continue;
      if (!existsSync(join(root, 'node_modules', peer, 'package.json')) && !existsSync(join(chainModules, peer, 'package.json'))) {
        throw new Error(`${name} requires peer ${peer}@${range}, which neither the project nor the Facet runtime provides; add ${peer} to the project dependencies`);
      }
    }
  }
}

/**
 * Validates packages installed without their peers against a render chain: a peer the chain provides must
 * be compatible, and a mandatory peer must be provided by the install or the chain, not left unresolved.
 */
export function checkEnvironmentPeers(options: { root: string; names: string[]; inherited: Record<string, string>; chainModules: string }): void {
  checkProjectPeers(options.root, options.names, options.inherited);
  checkMissingPeers(options);
}

/**
 * Builds the layer a project adds on top of a render chain: the browser exports and packages of the
 * `extras` installed in `root`, nothing the chain provides. They are the project's dependencies and the
 * project package itself, so a template that depends on the project imports it from the runtime.
 * `inherited` are the chain's versions and browser packages.
 */
export async function buildProjectLayer(options: BuildOptions & {
  extras: string[]; chainModules: string;
  inherited: { versions: Record<string, string>; browserPackages: RuntimeLayers['browserPackages'] };
}): Promise<RuntimeLayers> {
  const { root, api, progress, extras, inherited } = options;
  checkEnvironmentPeers({ root, names: extras, inherited: inherited.versions, chainModules: options.chainModules });
  const versions = { ...inherited.versions };
  progress.stage('browser', 'Assembling project dependency exports');
  return withChainPeers({ root, chainModules: options.chainModules, run: async () => {
    const layer = await buildLayer({ root, api, name: 'project', discovered: api.discoverRuntimeExports({ root, packages: extras }), versions, progress });
    const browserCatalog = mergeCatalog([layer]);
    const prepared = await prepareBrowserPackages({ ...options, supplemental: [layer], inherited: inherited.browserPackages, extras: extras.filter(name => Object.hasOwn(browserCatalog.versions, name)) });
    // An inherited package stays listed when the project wrote files under it, where the graph looks for them.
    const browserPackages = Object.fromEntries(Object.entries(prepared).filter(([id, entry]) => !Object.hasOwn(inherited.browserPackages, id) || existsSync(join(root, entry.path))));
    const own = Object.fromEntries(extras.map(name => [name, JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version as string]));
    for (const [name, version] of Object.entries(versions)) if (!Object.hasOwn(inherited.versions, name)) own[name] = version;
    const layers = { versions: own, browserCatalog, browserPackages };
    writeFileSync(join(root, layersFile), JSON.stringify(layers, null, 2));
    return layers;
  } });
}

async function saveRuntimeLayers(options: BuildOptions & { versions: Record<string, string>; supplemental: BrowserExports[]; extras: string[] }): Promise<RuntimeLayers> {
  const { root, versions, supplemental } = options;
  const browserCatalog = mergeCatalog(supplemental);
  options.progress.stage('browser', 'Finalizing the browser import catalog');
  const browserPackages = await prepareBrowserPackages({ ...options, extras: options.extras.filter(name => Object.hasOwn(browserCatalog.versions, name)) });
  const layers = { versions, browserCatalog, browserPackages };
  readPublishedGraph([{ directory: root, layers }]);
  writeFileSync(join(root, layersFile), JSON.stringify(layers, null, 2));
  return layers;
}
