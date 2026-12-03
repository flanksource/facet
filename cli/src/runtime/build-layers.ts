import { join } from 'node:path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { satisfies } from 'semver';
import { installModules } from './install.js';
import { prepareBrowserPackages, runtimeLibraryPeers } from './named-browser.js';
import { buildLayer, clicky, facet, inheritModules, layersFile, snapshotTree, checkProjectPeers, type BrowserExports, type RuntimeCompiler, type RuntimeLayers } from './layers.js';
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

function mergeCatalog(layers: BrowserExports[], inherited?: RuntimeLayers): RuntimeLayers['browserCatalog'] {
  const catalog: RuntimeLayers['browserCatalog'] = structuredClone(inherited?.browserCatalog ?? { imports: {}, scopes: {}, remaps: {}, integrity: {}, versions: {} });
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

async function installRuntimePins(options: BuildOptions & { name: string; pins: Record<string, string> }): Promise<string | undefined> {
  const { root, name, pins, npmrc, progress } = options;
  if (!Object.keys(pins).length) return undefined;
  const directory = join(root, '.runtime-pins', name);
  mkdirSync(directory, { recursive: true });
  const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const react = JSON.parse(readFileSync(join(root, 'node_modules/react/package.json'), 'utf8')).version;
  const reactDOM = JSON.parse(readFileSync(join(root, 'node_modules/react-dom/package.json'), 'utf8')).version;
  // WORKAROUND(unreleased-page-runtime): the published @flanksource/page-runtime (<=0.1.10) returns only the pins map from runtimeExportPins.
  // Correct fix: once page-runtime releases `{ pins, overrides }`, bump it and write `pnpm: { overrides }` (`parent@version>child`) so a pinned `language` imports the pinned `view`.
  // Ref: clicky-ui branch feat/otel-profile-editor, commit 863f0f7db.
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ private: true, packageManager, dependencies: { react, 'react-dom': reactDOM, ...pins } }));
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
    const pins = api.runtimeExportPins({ root, library, inherited: versions });
    const pinnedRoot = await installRuntimePins({ ...options, name, pins });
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

export async function extendRuntimeBase(options: BuildOptions & { baseRoot: string; base: RuntimeLayers; extras: string[] }): Promise<RuntimeLayers> {
  const { root, api, progress, baseRoot, base, extras } = options;
  snapshotTree(join(baseRoot, 'browser-packages'), join(root, 'browser-packages'));
  inheritModules(baseRoot, root);
  checkProjectPeers(root, extras, base.versions);
  const versions = { ...base.versions };
  progress.stage('browser', 'Assembling project dependency exports');
  const supplemental = extras.length ? [await buildLayer({ root, api, name: 'project', discovered: api.discoverRuntimeExports({ root, packages: extras }), versions, progress })] : [];
  return saveRuntimeLayers({ ...options, versions, supplemental, inherited: base });
}

async function saveRuntimeLayers(options: BuildOptions & { versions: Record<string, string>; supplemental: BrowserExports[]; extras: string[]; inherited?: RuntimeLayers }): Promise<RuntimeLayers> {
  const { root, versions, supplemental, inherited } = options;
  const browserCatalog = mergeCatalog(supplemental, inherited);
  options.progress.stage('browser', 'Finalizing the browser import catalog');
  const browserPackages = await prepareBrowserPackages({ ...options, inherited: inherited?.browserPackages, extras: options.extras.filter(name => Object.hasOwn(browserCatalog.versions, name)) });
  const layers = { versions, browserCatalog, browserPackages };
  readPublishedGraph([{ directory: root, layers }]);
  writeFileSync(join(root, layersFile), JSON.stringify(layers, null, 2));
  return layers;
}
