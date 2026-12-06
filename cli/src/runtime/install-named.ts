import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildNamedRuntime } from './build-named.js';
import { createRuntimeBuildProgress, type RuntimeBuildProgress } from './build-progress.js';
import { facetForClicky, parseRuntimeSpec, resolveRuntimeSpec, type RuntimeSpec, type RuntimeSpecVersion } from './npm-spec.js';
import { assetPath } from '../utils/assets.js';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readBuildGit } from './build-git.js';
import { resolveLinkedCheckout } from './linked-checkout.js';
import { installedRuntime, installedRuntimePayload } from './installed.js';
import { clicky, facet, readRuntimeLayers, snapshotTree } from './layers.js';
import { buildCheckoutLinks, loadLinkBuilder } from './link-build.js';
import { openNamedRuntime, publishNamedRuntime, runtimeArtifactBuiltAt, type NamedRuntime } from './named.js';
import { sharedRuntimeCacheRoot } from './workspace.js';
import { validateRuntimeFiles } from './published-graph.js';
import { facetStylesFile } from './compilation.js';

const localMetadata = ['facet-runtime.json', '.leases', '.npmrc', '.runtime-ready.json'];

async function installLinkedRuntime(options: { source: string; report?: ((line: string) => void) | undefined }): Promise<NamedRuntime> {
  const runtime = resolveLinkedCheckout(resolve(options.source));
  const { name, version } = JSON.parse(readFileSync(join(runtime.facetRoot, 'package.json'), 'utf8')) as { name: string; version: string };
  const shipped = await installedRuntime();
  const layers = readRuntimeLayers(shipped.root);
  if (!layers?.browserPackages) throw new Error('The shipped runtime is missing browser package metadata; reinstall Facet');
  const links = await buildCheckoutLinks({ runtime, build: await loadLinkBuilder(runtime.facetRoot), report: options.report });
  return publishNamedRuntime({
    cache: sharedRuntimeCacheRoot(), name: `${name.replace(/^@[^/]+\//, '')}-link`, version, git: await readBuildGit(runtime.facetRoot), links,
    prepare: async root => {
      snapshotTree(shipped.root, root, { exclude: localMetadata });
      copyFileSync(join(runtime.facetRoot, 'dist/styles.css'), join(root, facetStylesFile));
      return layers.browserPackages;
    },
  });
}

/**
 * Builds and registers `clicky-ui@<version>` or `facet@<version>` from npm.
 * Facet takes the Clicky UI its peer range selects; Clicky UI pairs with this
 * CLI's Facet, whose peer range must accept it.
 */
async function installSpecRuntime(options: { spec: RuntimeSpec; progress: RuntimeBuildProgress }): Promise<NamedRuntime> {
  const { spec, progress } = options;
  progress.stage('prepare', `Resolving ${spec.package}@${spec.range}`);
  const { version, peerDependencies } = await resolveRuntimeSpec(spec);
  const managed: Record<string, string> = { [spec.package]: version };
  if (spec.name === 'facet') {
    const range = peerDependencies?.[clicky];
    if (!range) throw new Error(`${spec.package}@${version} declares no ${clicky} peer; install a Facet release that does`);
    managed[clicky] = (await resolveRuntimeSpec({ name: 'clicky-ui', package: clicky, range })).version;
  } else {
    const current = JSON.parse(readFileSync(assetPath('package.json'), 'utf8')) as RuntimeSpecVersion;
    const facetVersion = await facetForClicky({ clickyVersion: version, current });
    if (facetVersion !== current.version) {
      progress.detail(`Building Clicky UI ${version} with published Facet ${facetVersion}`);
    }
    managed[facet] = facetVersion;
  }
  const scratch = join(sharedRuntimeCacheRoot(), '.spec-projects');
  mkdirSync(scratch, { recursive: true });
  const project = mkdtempSync(join(scratch, `${spec.name}-`));
  try {
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: `${spec.name}-runtime`, version, private: true }));
    return await buildNamedRuntime({ name: spec.name, project, version, managed, progress });
  } finally { rmSync(project, { recursive: true, force: true }); }
}

export async function installNamedRuntime(options: { source: string; link: boolean; report?: ((line: string) => void) | undefined; progress?: RuntimeBuildProgress }): Promise<NamedRuntime> {
  const { source, link } = options;
  const cache = sharedRuntimeCacheRoot();
  const spec = parseRuntimeSpec(source);
  if (spec) {
    if (link) throw new Error(`--link requires a Facet checkout path, not the npm spec ${source}`);
    return installSpecRuntime({ spec, progress: options.progress ?? createRuntimeBuildProgress(process.stderr) });
  }
  if (link) {
    if (source === 'facet' || source === 'clicky-ui') throw new Error(`--link requires a Facet checkout path; the shipped ${source} runtime cannot be linked`);
    return installLinkedRuntime(options);
  }
  if (source === 'facet' || source === 'clicky-ui') {
    const payload = installedRuntimePayload();
    const shipped = await installedRuntime();
    const layers = readRuntimeLayers(shipped.root);
    const version = layers?.versions[source === 'facet' ? facet : clicky];
    if (!layers?.browserPackages || !version) {
      throw new Error(`The shipped runtime is missing ${source} build metadata; reinstall Facet`);
    }
    return publishNamedRuntime({ cache, name: source, version, artifactBuiltAt: payload.builtAt ?? null, git: payload.git, npm: payload.npm, prepare: async root => {
      snapshotTree(shipped.root, root, { exclude: localMetadata });
      return layers.browserPackages;
    } });
  }

  return registerRuntimeFolder({ folder: source, cache });
}

/** Copies a built runtime folder into a cache's store as a new, immutable build. */
export async function registerRuntimeFolder(options: { folder: string; cache: string }): Promise<NamedRuntime> {
  const { cache } = options;
  const local = await openNamedRuntime({ cache, selector: resolve(options.folder) });
  try {
    if (local.links) throw new Error(`${local.root} is a linked runtime that references its Facet checkouts; install it with --link, or install a Facet checkout path to get an independent copy`);
    return await publishNamedRuntime({ cache, name: local.name, version: local.version, artifactBuiltAt: runtimeArtifactBuiltAt(local), git: local.git, prepare: async root => {
      const location = relative(local.root, root);
      if (!isAbsolute(location) && location.split(sep)[0] !== '..') {
        throw new Error(`The Facet cache must be outside the local runtime folder ${local.root}`);
      }
      snapshotTree(local.root, root, { exclude: localMetadata, copyFile: copyFileSync });
      validateRuntimeFiles(root);
      return local.browserPackages;
    } });
  } finally { local.close(); }
}
