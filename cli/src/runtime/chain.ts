import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compare, satisfies, valid } from 'semver';
import { RUNTIME_CONTRACT } from './contract.js';
import { openDefaultRuntime, readDefaultRuntime, runtimeLibraryPackages, type RuntimeLibraryName } from './default.js';
import { installedRuntime } from './installed.js';
import { clicky, facet, readRuntimeLayers } from './layers.js';
import { listNamedRuntimes, openNamedRuntime, selectedRuntime, type NamedRuntime } from './named.js';
import { linkRuntimeModules, readPublishedGraph, type RuntimeRoot } from './published-graph.js';
import { sharedRuntimeCacheRoot } from './workspace.js';
import { runtimeStylesPath } from './compilation.js';

export interface ChainLink {
  library: RuntimeLibraryName;
  version: string;
  root: string;
  source: 'default' | 'store' | 'bundled';
  mode?: 'install' | 'link';
  /** The named runtime, absent for the bundled one. */
  runtime?: NamedRuntime;
}

export interface RuntimeChain {
  /** Changes whenever any runtime in the chain is replaced, including each new build of a linked checkout. */
  id: string;
  /** Facet first, then Clicky UI. */
  links: [ChainLink, ChainLink];
  /** Base first, as `readPublishedGraph` composes them; the bundled runtime always takes part, for tools. */
  roots: RuntimeRoot[];
  /** The runtime the CLI resolves its tools from: always the bundled one. */
  tools: string;
  /** Cache defaults that were set but could not be used, one line each. */
  notices: string[];
  label: string;
}

const renderChain = new AsyncLocalStorage<RuntimeChain>();

// One lease per runtime build for the life of the process, however often a long-lived server resolves it.
const leases = new Map<string, () => void>();
function retain<T extends NamedRuntime & { close(): void }>(runtime: T): T {
  if (leases.has(runtime.root)) runtime.close();
  else {
    leases.set(runtime.root, runtime.close);
    process.once('exit', runtime.close);
  }
  return runtime;
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function providedVersion(runtime: { root: string }, library: RuntimeLibraryName): string {
  const version = readRuntimeLayers(runtime.root)?.versions[runtimeLibraryPackages[library]];
  if (!version) throw new Error(`${runtime.root} does not provide ${runtimeLibraryPackages[library]}`);
  return version;
}

interface Requirement { range: string; by: string }
const unmet = (library: RuntimeLibraryName, version: string, requirement?: Requirement) => requirement && !satisfies(version, requirement.range)
  ? `${runtimeLibraryPackages[library]}@${version} does not satisfy ${requirement.by}'s peer range ${requirement.range}`
  : undefined;

/**
 * Picks the runtime for one library: its cache default when that is compatible and satisfies the
 * requirement; otherwise the highest version among the shared store's compatible builds and the bundled
 * runtime (the bundled one winning a tie).
 */
async function pickLibrary(options: { library: RuntimeLibraryName; requirement?: Requirement; cache: string; bundled: string; notices: string[] }): Promise<ChainLink> {
  const { library, requirement, cache, bundled, notices } = options;
  const pointer = readDefaultRuntime(library, cache);
  if (pointer) {
    try {
      const runtime = retain(await openDefaultRuntime(pointer, cache));
      const version = providedVersion(runtime, library);
      const problem = unmet(library, version, requirement);
      if (problem) throw new Error(problem);
      return { library, version, root: runtime.root, source: 'default', mode: pointer.mode, runtime };
    } catch (error) {
      notices.push(`Cache default ${library} skipped: ${message(error)}; run facet runtime default --clear ${library} to stop using it`);
    }
  }
  const bundledVersion = providedVersion({ root: bundled }, library);
  const candidates = [
    { version: bundledVersion, bundled: true, selector: '' },
    ...listNamedRuntimes(cache, () => undefined).filter(build => build.name === library && valid(build.version)).map(build => ({ version: build.version, bundled: false, selector: build.root })),
  ].sort((a, b) => compare(b.version, a.version) || Number(b.bundled) - Number(a.bundled));
  const considered: string[] = [];
  for (const candidate of candidates) {
    if (candidate.bundled) {
      if (!unmet(library, bundledVersion, requirement)) return { library, version: bundledVersion, root: bundled, source: 'bundled' };
      considered.push(`${runtimeLibraryPackages[library]}@${bundledVersion} (bundled)`);
      continue;
    }
    try {
      const runtime = retain(await openNamedRuntime({ cache, selector: candidate.selector }));
      const version = providedVersion(runtime, library);
      if (!unmet(library, version, requirement)) return { library, version, root: runtime.root, source: 'store', runtime };
      considered.push(`${runtimeLibraryPackages[library]}@${version} (${runtime.root})`);
    } catch (error) {
      considered.push(`${library}@${candidate.version} (${message(error)})`);
    }
  }
  const range = requirement ? ` satisfying ${requirement.range} (required by ${requirement.by})` : '';
  throw new Error(`No Facet runtime provides ${runtimeLibraryPackages[library]}${range}; considered ${considered.join(', ')}`);
}

function clickyRequirement(link: ChainLink): Requirement | undefined {
  const manifest = JSON.parse(readFileSync(join(link.root, 'node_modules', facet, 'package.json'), 'utf8')) as { peerDependencies?: Record<string, string> };
  const range = manifest.peerDependencies?.[clicky];
  return range ? { range, by: `${facet} ${link.version}` } : undefined;
}

/** Resolves which runtime provides Facet and which provides Clicky UI for this render. */
export async function resolveRuntimeChain(options?: { cache?: string; bundled?: string }): Promise<RuntimeChain> {
  const pinned = renderChain.getStore();
  if (pinned && !options) return pinned;
  const cache = options?.cache ?? sharedRuntimeCacheRoot();
  const bundled = realpathSync(options?.bundled ?? (await installedRuntime()).root);
  const notices: string[] = [];
  const facetLink = await pickLibrary({ library: 'facet', cache, bundled, notices });
  const clickyLink = await pickLibrary({ library: 'clicky-ui', requirement: clickyRequirement(facetLink), cache, bundled, notices });
  const roots: RuntimeRoot[] = [];
  for (const link of [clickyLink, facetLink]) {
    const existing = roots.find(root => root.directory === link.root);
    if (existing) existing.libraries = [...existing.libraries!, runtimeLibraryPackages[link.library]];
    else roots.push({ directory: link.root, libraries: [runtimeLibraryPackages[link.library]] });
  }
  if (!roots.some(root => root.directory === bundled)) roots.push({ directory: bundled, libraries: [] });
  const links: RuntimeChain['links'] = [facetLink, clickyLink];
  const id = createHash('sha256').update(JSON.stringify({ contract: RUNTIME_CONTRACT, roots, tools: bundled })).digest('hex');
  const label = links.map(link => `${link.library}@${link.version} (${link.source === 'default' ? `cache default, ${link.mode === 'link' ? 'linked' : 'installed'}` : link.source === 'store' ? 'cache' : 'bundled'})`).join(' + ');
  return { id, links, roots, tools: bundled, notices, label };
}

/** Identifies the runtimes a render uses: the `--runtime` selection, or the resolved chain. */
export async function activeRuntimeIdentity(): Promise<string> {
  const selected = selectedRuntime();
  return selected ? selected.root : (await resolveRuntimeChain()).id;
}

export async function withRuntimeChain<T>(render: () => Promise<T>): Promise<T> {
  if (selectedRuntime() || renderChain.getStore()) return render();
  return renderChain.run(await resolveRuntimeChain(), render);
}

/**
 * The composed graph and node_modules for a chain, built once under `<cache>/graphs/<chain id>`.
 * Every runtime in a chain is an immutable build, so a cached graph never goes stale.
 */
export function loadRuntimeChain(chain: RuntimeChain, cache = sharedRuntimeCacheRoot()) {
  const parent = join(cache, 'graphs');
  const root = join(parent, chain.id);
  if (!existsSync(join(root, 'graph.json'))) {
    mkdirSync(parent, { recursive: true });
    const staging = mkdtempSync(join(parent, `.${chain.id}-`));
    try {
      const graph = readPublishedGraph(chain.roots);
      linkRuntimeModules({ roots: graph.roots, out: join(staging, 'node_modules'), tools: chain.tools });
      writeFileSync(join(staging, 'graph.json'), JSON.stringify(graph));
      try { renameSync(staging, root); }
      catch (error) { if (!existsSync(join(root, 'graph.json'))) throw error; }
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }
  const graph = JSON.parse(readFileSync(join(root, 'graph.json'), 'utf8')) as ReturnType<typeof readPublishedGraph>;
  const ssrPackages = [...new Set(graph.roots.flatMap(({ root: directory }) => {
    const manifest = join(directory, 'package.json');
    return existsSync(manifest) ? Object.keys((JSON.parse(readFileSync(manifest, 'utf8')) as { dependencies?: object }).dependencies ?? {}) : [];
  }))].filter(name => !Object.hasOwn(graph.versions, name));
  return { root, nodeModules: join(root, 'node_modules'), compiledCache: root, graph, ssrPackages, stylesPath: runtimeStylesPath(chain.links[0].root) };
}
