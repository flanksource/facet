import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { applyRuntimeExports, composeFragments, guardedBarrels, mergeBarrels } from '@flanksource/page-runtime/composition';
import { clicky, facet, readRuntimeLayers, type RuntimeLayers } from './layers.js';
import { readBrowserFragment } from './named-browser.js';
import { Logger } from '../utils/logger.js';

/** Base library first: composition requires clicky-ui to define the shared base set before facet inherits it. */
const runtimeLibraries = [clicky, facet] as const;

/** One runtime directory in a render chain, lowest (base) first. */
export interface RuntimeRoot {
  directory: string;
  layers?: RuntimeLayers;
  /** Libraries this runtime contributes; defaults to every library its layers declare. */
  libraries?: readonly string[];
}

export interface GraphRoot {
  root: string;
  libraries: string[];
}

interface OpenRoot extends GraphRoot {
  layers: RuntimeLayers;
}

function containedPath(root: string, path: string): string {
  const file = realpathSync(resolve(root, path));
  const local = relative(root, file);
  if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) {
    throw new Error(`Runtime path ${path} escapes ${root}`);
  }
  return file;
}

function openRoots(roots: RuntimeRoot[]): OpenRoot[] {
  if (!roots.length) throw new Error('A runtime chain needs at least one runtime directory');
  const owners = new Map<string, string>();
  const opened = roots.map(({ directory, layers = readRuntimeLayers(directory), libraries }) => {
    if (!layers) throw new Error(`Missing browser runtime layers at ${directory}; rebuild or reinstall the runtime`);
    const root = realpathSync(directory);
    const provided = runtimeLibraries.filter(name => (libraries ?? Object.keys(layers.versions)).includes(name));
    for (const name of libraries ?? []) {
      if (!Object.hasOwn(layers.versions, name)) throw new Error(`Runtime ${root} does not provide ${name}`);
    }
    for (const name of provided) {
      const other = owners.get(name);
      if (other) throw new Error(`${name} is provided by both ${other} and ${root}; a runtime chain takes each library from one runtime`);
      owners.set(name, root);
    }
    return { root, layers, libraries: provided };
  });
  for (const name of runtimeLibraries) {
    if (!owners.has(name)) throw new Error(`No runtime in the chain provides ${name}; runtimes: ${opened.map(({ root }) => root).join(', ')}`);
  }
  return opened;
}

function libraryOwner(roots: OpenRoot[], name: string): OpenRoot {
  return roots.find(({ libraries }) => libraries.includes(name))!;
}

function publishedBarrels(roots: OpenRoot[]) {
  return mergeBarrels(runtimeLibraries.map(name => {
    const { root, layers } = libraryOwner(roots, name);
    const directory = join(root, 'node_modules', name);
    const { version, sideEffects } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    if (version !== layers.versions[name]) throw new Error(`Runtime ${name} declares ${version}, expected ${layers.versions[name]}`);
    const index = JSON.parse(readFileSync(join(directory, 'dist/runtime/barrels.json'), 'utf8'));
    return guardedBarrels({ name, version, sideEffects, index });
  }));
}

/**
 * Compose the map the browser uses from an ordered chain of runtime directories (base first)
 * and locate each verified file on disk. Each library comes from the one runtime that provides
 * it; for any other package the highest runtime wins.
 */
export function readPublishedGraph(roots: RuntimeRoot[]) {
  const opened = openRoots(roots);
  const priority = [...opened].reverse();
  const sources = new Map<string, OpenRoot>();
  const fragments = runtimeLibraries.map(name => {
    const owner = libraryOwner(opened, name);
    const fragment = readBrowserFragment(owner.root, name);
    for (const path of Object.keys(fragment.integrity)) sources.set(path, owner);
    return fragment;
  });
  const composed = composeFragments({ fragments });
  const versions: Record<string, string> = Object.create(null);
  for (const name of runtimeLibraries) versions[name] = libraryOwner(opened, name).layers.versions[name]!;
  for (const { layers } of priority) {
    for (const [name, version] of Object.entries(layers.versions)) versions[name] ??= version;
  }
  const catalog: RuntimeLayers['browserCatalog'] = { versions: {}, imports: {}, scopes: {}, remaps: {}, integrity: {} };
  const conflicts = new Set<string>();
  for (const runtime of priority) {
    const { layers } = runtime;
    const { imports, scopes, remaps, integrity, versions: exported } = layers.browserCatalog;
    const own: Record<string, string> = Object.create(null);
    for (const [path, digest] of Object.entries(integrity)) {
      const selected = composed.integrity[path];
      if (selected === undefined) sources.set(path, runtime);
      // Only competing builds can disagree. Each build must be internally consistent.
      if (selected !== undefined && selected !== digest && sources.get(path) !== runtime) {
        conflicts.add(path);
        own[path] = selected;
      } else own[path] = digest;
    }
    applyRuntimeExports({ ...layers.browserCatalog, integrity: own }, composed, { ...versions });
    for (const [name, target] of Object.entries(imports)) catalog.imports[name] ??= target;
    for (const [scope, table] of Object.entries(scopes)) for (const [name, target] of Object.entries(table)) (catalog.scopes[scope] ??= {})[name] ??= target;
    for (const [path, target] of Object.entries(remaps)) catalog.remaps[path] ??= target;
    Object.assign(catalog.integrity, own);
    for (const [name, version] of Object.entries(exported)) catalog.versions[name] ??= version;
  }
  const barrels = publishedBarrels(opened);
  const files: Record<string, string> = Object.create(null);
  for (const [url, source] of sources) files[`/npm/${url}`] = publishedFile([source, ...priority.filter(runtime => runtime !== source)], url);
  if (conflicts.size) {
    const [first] = conflicts;
    const more = conflicts.size > 1 ? ` and ${conflicts.size - 1} other files` : '';
    new Logger().warn(`Conflicting runtime export integrity for ${first}${more}. Using ${files[`/npm/${first}`]}.`);
  }
  const targets = [...Object.values(composed.map.imports), ...Object.values(composed.map.scopes).flatMap(Object.values)];
  for (const target of targets) {
    if (Object.hasOwn(files, target)) continue;
    if (target.endsWith('/') && Object.keys(files).some(file => file.startsWith(target))) continue;
    throw new Error(`Runtime import target ${target} is missing from ${opened.map(({ root }) => root).join(', ')}`);
  }
  for (const entry of ['react', 'react-dom/server']) {
    if (!composed.map.imports[entry]) throw new Error(`Runtime chain ${opened.map(({ root }) => root).join(', ')} has no ${entry} export`);
  }
  return {
    map: composed.map, files, versions, catalog,
    integrity: composed.integrity,
    roots: opened.map(({ root, libraries }): GraphRoot => ({ root, libraries })),
    identity: createHash('sha256').update(JSON.stringify({ ...composed, barrels, versions })).digest('hex'),
  };
}

/** A library's files come from the runtime that provides it; any other package from the first candidate that has the file. */
function publishedFile(candidates: OpenRoot[], url: string): string {
  const packageId = /^(?:@[^/@]+\/)?[^/@]+@[^/]+/.exec(url)?.[0];
  if (!packageId) throw new Error(`Runtime asset ${url} has no package`);
  const name = packageId.slice(0, packageId.lastIndexOf('@'));
  const library = (runtimeLibraries as readonly string[]).includes(name);
  const roots = library ? candidates.filter(({ libraries }) => libraries.includes(name)) : candidates;
  if (!roots.length) throw new Error(`Runtime asset ${url} belongs to ${name}, which no runtime in ${candidates.map(({ root }) => root).join(', ')} provides`);
  for (const { root, layers } of roots) {
    const entry = Object.hasOwn(layers.browserPackages, packageId) && layers.browserPackages[packageId];
    if (!entry) continue;
    if (roots.length > 1 && !existsSync(resolve(root, entry.path, url.slice(packageId.length + 1)))) continue;
    const file = containedPath(containedPath(root, entry.path), url.slice(packageId.length + 1));
    if (!statSync(file).isFile()) throw new Error(`Runtime asset ${url} at ${file} is not a file`);
    return file;
  }
  throw new Error(`Runtime asset ${url} has no package in ${roots.map(({ root }) => root).join(', ')}`);
}

function verifyIntegrity(integrity: Record<string, string>, locate: (url: string) => string): void {
  for (const [url, digest] of Object.entries(integrity)) {
    const actual = createHash('sha384').update(readFileSync(locate(url))).digest('base64');
    if (`sha384-${actual}` !== digest) throw new Error(`Runtime asset ${url} failed integrity verification`);
  }
}

export function validatePublishedGraph(roots: RuntimeRoot[]): void {
  const graph = readPublishedGraph(roots);
  verifyIntegrity(graph.integrity, url => graph.files[`/npm/${url}`]!);
}

/**
 * Verifies one runtime directory on its own. A runtime that carries both libraries is composed in full;
 * one that carries a single library (or none, as a project runtime) is composed only at render time, so
 * here every file its own fragments and catalog list is checked against its digest.
 */
export function validateRuntimeFiles(directory: string): void {
  const layers = readRuntimeLayers(directory);
  if (!layers) throw new Error(`Missing browser runtime layers at ${directory}; rebuild or reinstall the runtime`);
  const libraries = runtimeLibraries.filter(name => Object.hasOwn(layers.versions, name));
  if (libraries.length === runtimeLibraries.length) return validatePublishedGraph([{ directory, layers }]);
  const root: OpenRoot = { root: realpathSync(directory), layers, libraries };
  const integrity = { ...layers.browserCatalog.integrity };
  for (const name of libraries) Object.assign(integrity, readBrowserFragment(root.root, name).integrity);
  verifyIntegrity(integrity, url => publishedFile([root], url));
}

function packageNames(modules: string): string[] {
  if (!existsSync(modules)) return [];
  return readdirSync(modules).filter(name => !name.startsWith('.')).flatMap(name => name.startsWith('@')
    ? readdirSync(join(modules, name)).filter(child => !child.startsWith('.')).map(child => `${name}/${child}`)
    : [name]);
}

/**
 * Build one node_modules directory for a chain: each library links to the runtime that provides it,
 * and every other package to the `tools` runtime when it has it, else to the highest runtime that has it.
 */
export function linkRuntimeModules(options: { roots: GraphRoot[]; out: string; tools?: string }): void {
  const { roots, out, tools } = options;
  if (existsSync(out)) throw new Error(`Runtime module directory ${out} already exists`);
  const linked = new Map<string, string>();
  for (const { root, libraries } of roots) {
    for (const name of libraries) linked.set(name, join(root, 'node_modules', name));
  }
  const toolRoot = tools && realpathSync(tools);
  for (const root of [...(toolRoot ? [toolRoot] : []), ...roots.map(({ root }) => root).reverse()]) {
    for (const name of packageNames(join(root, 'node_modules'))) {
      if (!linked.has(name) && !(runtimeLibraries as readonly string[]).includes(name)) linked.set(name, join(root, 'node_modules', name));
    }
  }
  mkdirSync(out, { recursive: true });
  for (const [name, target] of linked) {
    if (name.includes('/')) mkdirSync(join(out, name.split('/')[0]!), { recursive: true });
    symlinkSync(target, join(out, name), 'junction');
  }
}
