import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compare, lt, satisfies, valid } from 'semver';
import { RUNTIME_CONTRACT } from './contract.js';
import { openDefaultRuntime, readDefaultRuntime, runtimeLibraryPackages, type DefaultPointer, type RuntimeLibraryName } from './default.js';
import { installedRuntime } from './installed.js';
import { clicky, facet, readRuntimeLayers } from './layers.js';
import { listNamedRuntimes, openNamedRuntime, type NamedRuntime } from './named.js';
import { linkRuntimeModules, readPublishedGraph, type RuntimeRoot } from './published-graph.js';
import { sharedRuntimeCacheRoot } from './workspace.js';
import { runtimeStylesPath } from './compilation.js';

export interface ChainLink {
  library: RuntimeLibraryName;
  version: string;
  root: string;
  source: 'selected' | 'default' | 'store' | 'bundled';
  mode?: 'install' | 'link';
  /** The named runtime, absent for the bundled one. */
  runtime?: NamedRuntime;
}

/** A project runtime composed on top of the libraries: it provides only packages the chain does not. */
export interface ProjectLink {
  name: string;
  version: string;
  root: string;
  runtime: NamedRuntime;
}

/** What `--runtime` chose: the build that provides each pinned library, and the project runtimes to add. */
export interface RuntimeSelection {
  libraries: Partial<Record<RuntimeLibraryName, string>>;
  projects: string[];
  /** The selectors as given, for messages. */
  selectors: string[];
}

export interface RuntimeChain {
  /** Changes whenever any runtime in the chain is replaced, including each new build of a linked checkout. */
  id: string;
  /** Facet first, then Clicky UI. */
  links: [ChainLink, ChainLink];
  /** Project runtimes, in the order they were added. */
  projects: ProjectLink[];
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

/** A default is honoured even when older than the bundled runtime, since a checkout may deliberately be behind; the render says so. */
function olderDefaultNotice(options: { library: RuntimeLibraryName; version: string; bundledVersion: string; pointer: DefaultPointer }): string {
  const { library, version, bundledVersion, pointer } = options;
  const name = runtimeLibraryPackages[library];
  const fix = pointer.mode === 'link' ? 'rebuild the checkout so it publishes a newer one into that store' : 'install a newer one with facet runtime default <checkout|facet@version>';
  return `Cache default ${name}@${version} (${pointer.mode === 'link' ? `linked, ${pointer.cache}` : 'installed'}) is older than the bundled ${name}@${bundledVersion}; run facet runtime default --clear ${library} to use the bundled runtime, or ${fix}`;
}

/**
 * Picks the runtime for one library: its cache default when that is compatible and satisfies the
 * requirement; otherwise the highest version among the shared store's compatible builds and the bundled
 * runtime (the bundled one winning a tie).
 */
async function pickLibrary(options: { library: RuntimeLibraryName; requirement?: Requirement; cache: string; bundled: string; notices: string[]; selected?: string }): Promise<ChainLink> {
  const { library, requirement, cache, bundled, notices, selected } = options;
  if (selected) {
    const runtime = retain(await openNamedRuntime({ cache, selector: selected }));
    const version = providedVersion(runtime, library);
    const problem = unmet(library, version, requirement);
    if (problem) throw new Error(`Selected runtime ${runtime.name}@${runtime.version}: ${problem}`);
    return { library, version, root: runtime.root, source: 'selected', runtime };
  }
  const bundledVersion = providedVersion({ root: bundled }, library);
  const pointer = readDefaultRuntime(library, cache);
  if (pointer) {
    try {
      const runtime = retain(await openDefaultRuntime(pointer, cache));
      const version = providedVersion(runtime, library);
      const problem = unmet(library, version, requirement);
      if (problem) throw new Error(problem);
      if (lt(version, bundledVersion)) notices.push(olderDefaultNotice({ library, version, bundledVersion, pointer }));
      return { library, version, root: runtime.root, source: 'default', mode: pointer.mode, runtime };
    } catch (error) {
      notices.push(`Cache default ${library} skipped: ${message(error)}; run facet runtime default --clear ${library} to stop using it`);
    }
  }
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

let selection: RuntimeSelection | undefined;

/** The `--runtime` selection of this process, if any; a selected render uses only the runtimes' packages. */
export function runtimeSelection(): RuntimeSelection | undefined { return selection; }

/**
 * Records `--runtime` selectors. A runtime that provides Facet or Clicky UI pins each library it provides;
 * any other runtime is a project runtime added on top of the chain.
 */
export async function selectRuntimes(selectors: string[], cache = sharedRuntimeCacheRoot()): Promise<RuntimeSelection> {
  const chosen: RuntimeSelection = { libraries: {}, projects: [], selectors };
  for (const selector of selectors) {
    const runtime = retain(await openNamedRuntime({ cache, selector }));
    const versions = readRuntimeLayers(runtime.root)?.versions;
    if (!versions) throw new Error(`Runtime ${selector} at ${runtime.root} has no runtime-layers.json; rebuild it`);
    const provided = (Object.keys(runtimeLibraryPackages) as RuntimeLibraryName[]).filter(library => Object.hasOwn(versions, runtimeLibraryPackages[library]));
    for (const library of provided) {
      if (chosen.libraries[library]) throw new Error(`--runtime ${selector} and an earlier --runtime both provide ${runtimeLibraryPackages[library]}; select one`);
      chosen.libraries[library] = runtime.root;
    }
    if (!provided.length) chosen.projects.push(runtime.root);
  }
  selection = selectors.length ? chosen : undefined;
  return chosen;
}

/** Identifies the `--runtime` selection by the builds it resolved to, for keying compilation workspaces. */
export function runtimeSelectionKey(): string | undefined {
  return selection && JSON.stringify({ libraries: selection.libraries, projects: selection.projects });
}

/** Fails when the chain's Facet or Clicky UI is outside a project runtime's declared ranges. */
export function checkRequirements(project: Pick<NamedRuntime, 'name' | 'version' | 'requires'>, links: ChainLink[]): void {
  for (const [name, range] of Object.entries(project.requires ?? {})) {
    const link = links.find(candidate => runtimeLibraryPackages[candidate.library] === name);
    if (!link) throw new Error(`Runtime ${project.name}@${project.version} requires ${name}@${range}, which no runtime in the chain provides`);
    if (!satisfies(link.version, range, { includePrerelease: true })) {
      throw new Error(`Runtime ${project.name}@${project.version} requires ${name}@${range}; the chain provides ${name}@${link.version} (${link.root}). Select a compatible runtime with --runtime or rebuild ${project.name}`);
    }
  }
}

async function openProject(selector: string, cache: string, links: ChainLink[]): Promise<ProjectLink> {
  const runtime = retain(await openNamedRuntime({ cache, selector }));
  const versions = readRuntimeLayers(runtime.root)?.versions ?? {};
  const library = Object.values(runtimeLibraryPackages).find(name => Object.hasOwn(versions, name));
  if (library) throw new Error(`Runtime ${runtime.name}@${runtime.version} provides ${library}; it cannot be added as a project runtime`);
  checkRequirements(runtime, links);
  return { name: runtime.name, version: runtime.version, root: runtime.root, runtime };
}

/**
 * Resolves which runtime provides Facet and which provides Clicky UI for this render, and composes the
 * project runtimes (the `--runtime` selection's and `projects`) on top of them.
 */
export async function resolveRuntimeChain(options?: { cache?: string; bundled?: string; projects?: string[] }): Promise<RuntimeChain> {
  const pinned = renderChain.getStore();
  if (pinned && !options) return pinned;
  const cache = options?.cache ?? sharedRuntimeCacheRoot();
  const bundled = realpathSync(options?.bundled ?? (await installedRuntime()).root);
  const notices: string[] = [];
  const facetLink = await pickLibrary({ library: 'facet', cache, bundled, notices, selected: selection?.libraries.facet });
  const clickyLink = await pickLibrary({ library: 'clicky-ui', requirement: clickyRequirement(facetLink), cache, bundled, notices, selected: selection?.libraries['clicky-ui'] });
  const links: RuntimeChain['links'] = [facetLink, clickyLink];
  const roots: RuntimeRoot[] = [];
  for (const link of [clickyLink, facetLink]) {
    const existing = roots.find(root => root.directory === link.root);
    if (existing) existing.libraries = [...existing.libraries!, runtimeLibraryPackages[link.library]];
    else roots.push({ directory: link.root, libraries: [runtimeLibraryPackages[link.library]] });
  }
  const projects: ProjectLink[] = [];
  for (const selector of [...selection?.projects ?? [], ...options?.projects ?? []]) {
    const project = await openProject(selector, cache, links);
    if (!projects.some(existing => existing.root === project.root)) projects.push(project);
  }
  roots.push(...projects.map(project => ({ directory: project.root, libraries: [] })));
  if (!roots.some(root => root.directory === bundled)) roots.push({ directory: bundled, libraries: [] });
  const id = createHash('sha256').update(JSON.stringify({ contract: RUNTIME_CONTRACT, roots, tools: bundled })).digest('hex');
  const label = [
    ...links.map(link => `${link.library}@${link.version} (${link.source === 'default' ? `cache default, ${link.mode === 'link' ? 'linked' : 'installed'}` : link.source === 'store' ? 'cache' : link.source})`),
    ...projects.map(project => `${project.name}@${project.version}`),
  ].join(' + ');
  return { id, links, projects, roots, tools: bundled, notices, label };
}

/**
 * Registered project runtimes that a template's dependencies name: for each dependency, the newest build
 * of a runtime with that package name whose version satisfies the requested range.
 */
export function registeredProjectRuntimes(dependencies: Record<string, string>, cache = sharedRuntimeCacheRoot()): string[] {
  const builds = listNamedRuntimes(cache, () => undefined);
  return Object.entries(dependencies).flatMap(([name, range]) => {
    const match = builds.filter(build => build.name === name && valid(build.version) && satisfies(build.version, range))
      .sort((a, b) => compare(b.version, a.version))[0];
    return match ? [match.root] : [];
  });
}

/**
 * The chain with `extra` layers composed above its libraries and projects, below the tools-only bundled
 * runtime; the id changes with them, so the composed graph is cached per combination.
 */
export function extendRuntimeChain(chain: RuntimeChain, extra: RuntimeRoot[]): RuntimeChain {
  const tools = chain.roots.findIndex(root => root.directory === chain.tools && !root.libraries?.length);
  const at = tools === -1 ? chain.roots.length : tools;
  const roots = [...chain.roots.slice(0, at), ...extra, ...chain.roots.slice(at)];
  const id = createHash('sha256').update(JSON.stringify({ contract: RUNTIME_CONTRACT, roots: roots.map(({ directory, libraries }) => ({ directory, libraries })), tools: chain.tools })).digest('hex');
  return { ...chain, id, roots };
}

/** Identifies the runtimes a render uses. */
export async function activeRuntimeIdentity(): Promise<string> {
  return (await resolveRuntimeChain()).id;
}

export async function withRuntimeChain<T>(render: () => Promise<T>): Promise<T> {
  if (renderChain.getStore()) return render();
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
