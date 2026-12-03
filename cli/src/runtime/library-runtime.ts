import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readBuildGit } from './build-git.js';
import { checkoutLibrary, checkoutRuntimeStore, runtimeLibraryPackages, setDefaultRuntime } from './default.js';
import { layersFile, readRuntimeLayers, type RuntimeLayers } from './layers.js';
import { publishNamedRuntime, pruneSupersededBuilds, type NamedRuntime } from './named.js';
import { readPackageFragment } from './named-browser.js';
import { validateRuntimeFiles } from './published-graph.js';

const licenseFile = /^(?:licen[sc]e|notice|copying)(?:\.|$)/i;
const packageId = /^((?:@[^/@]+\/)?[^/@]+)@([^/]+)\/(.+)$/;

function versionAt(directory: string): string | undefined {
  const manifest = join(directory, 'package.json');
  return existsSync(manifest) ? (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version : undefined;
}

/** Node's lookup of a dependency from a package's real directory. */
function resolveFrom(directory: string, name: string): string | undefined {
  for (let current = directory; ; current = dirname(current)) {
    if (basename(current) !== 'node_modules') {
      const candidate = join(current, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    }
    if (dirname(current) === current) return undefined;
  }
}

/**
 * Finds the installed directory of each wanted name@version by walking the checkout's dependency graph
 * the way Node resolves it, so a package manager's layout (pnpm's global virtual store included) need
 * not be known.
 */
function installedPackages(checkout: string, wanted: Set<string>): Map<string, string> {
  const found = new Map<string, string>();
  const root = realpathSync(checkout);
  const seen = new Set<string>([root]);
  const queue = [root];
  while (queue.length && found.size < wanted.size) {
    const directory = queue.shift()!;
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const names = new Set(['dependencies', 'optionalDependencies', 'peerDependencies', ...(directory === root ? ['devDependencies'] : [])]
      .flatMap(field => Object.keys(manifest[field] ?? {})));
    for (const name of names) {
      const dependency = resolveFrom(directory, name);
      if (!dependency || seen.has(dependency)) continue;
      seen.add(dependency);
      queue.push(dependency);
      const id = `${name}@${versionAt(dependency)}`;
      if (wanted.has(id) && !found.has(id)) found.set(id, dependency);
    }
  }
  return found;
}

function copyLicenses(from: string, to: string): void {
  for (const file of readdirSync(from).filter(name => licenseFile.test(name))) cpSync(join(from, file), join(to, file));
}

/**
 * Builds a runtime that provides one library, Facet or Clicky UI, from its built checkout: the library's
 * own package (whole top-level directories its import map refers to, so stylesheets and presets resolve
 * by path too) and exactly the files of each third-party package that the import map lists, taken from the
 * checkout's installed dependencies. Its export catalog is empty: template exports come from the runtime
 * shipped with the CLI, which every render chain includes.
 */
export async function buildLibraryRuntime(options: { checkout: string; out: string }): Promise<{ library: keyof typeof runtimeLibraryPackages; version: string }> {
  const checkout = resolve(options.checkout);
  const { out } = options;
  const library = checkoutLibrary(checkout);
  if (!library) throw new Error(`${checkout} is not a Facet or Clicky UI checkout`);
  const name = runtimeLibraryPackages[library];
  const version = versionAt(checkout)!;
  const fragment = readPackageFragment(checkout, name);
  const ownId = `${name}@${version}`;
  const own = join('node_modules', name);
  mkdirSync(join(out, own), { recursive: true });
  cpSync(join(checkout, 'package.json'), join(out, own, 'package.json'));
  copyLicenses(checkout, join(out, own));
  const files = new Map<string, Set<string>>();
  for (const url of Object.keys(fragment.integrity)) {
    const match = packageId.exec(url);
    if (!match) throw new Error(`Invalid browser runtime path ${url} in ${name}'s import map`);
    const id = `${match[1]}@${match[2]}`;
    if (!files.has(id)) files.set(id, new Set());
    files.get(id)!.add(match[3]!);
  }
  const ownDirectories = new Set(['dist', ...[...(files.get(ownId) ?? [])].map(file => file.split('/')[0]!)]);
  for (const directory of ownDirectories) cpSync(join(checkout, directory), join(out, own, directory), { recursive: true });
  const browserPackages: RuntimeLayers['browserPackages'] = { [ownId]: { name, version, path: own, direct: true } };
  const installed = installedPackages(checkout, new Set([...files.keys()].filter(id => id !== ownId)));
  for (const [id, paths] of files) {
    if (id === ownId) continue;
    const [, dependency, dependencyVersion] = /^((?:@[^/@]+\/)?[^/@]+)@(.+)$/.exec(id)!;
    const source = installed.get(id);
    if (!source) throw new Error(`${id} is in ${name}'s import map but not installed in ${checkout}; run pnpm install there`);
    const path = `browser-packages/${id.replace('/', '+')}`;
    for (const file of ['package.json', ...paths]) {
      mkdirSync(dirname(join(out, path, file)), { recursive: true });
      cpSync(join(source, file), join(out, path, file));
    }
    copyLicenses(source, join(out, path));
    browserPackages[id] = { name: dependency!, version: dependencyVersion!, path };
  }
  const layers: RuntimeLayers = { versions: { [name]: version }, browserPackages, browserCatalog: { versions: {}, imports: {}, scopes: {}, remaps: {}, integrity: {} } };
  writeFileSync(join(out, layersFile), JSON.stringify(layers, null, 2));
  validateRuntimeFiles(out);
  return { library, version };
}

/**
 * Publishes the checkout's current build as a new runtime in `<checkout>/.tmp/facet-runtime`, removes the
 * builds it supersedes that nothing is reading, and with `setDefault` makes it the cache default:
 * `link` follows every later publication, `install` copies this one into the shared store.
 */
export async function publishLibraryRuntime(options: { checkout: string; cache?: string; setDefault?: 'link' | 'install' }): Promise<NamedRuntime> {
  const checkout = resolve(options.checkout);
  const library = checkoutLibrary(checkout);
  if (!library) throw new Error(`${checkout} is not a Facet or Clicky UI checkout`);
  const store = join(checkout, checkoutRuntimeStore);
  const runtime = await publishNamedRuntime({
    cache: store, name: library, version: versionAt(checkout)!, git: await readBuildGit(checkout),
    prepare: async root => {
      await buildLibraryRuntime({ checkout, out: root });
      return readRuntimeLayers(root)!.browserPackages;
    },
  });
  await pruneSupersededBuilds(store, library);
  if (options.setDefault) await setDefaultRuntime({ source: checkout, link: options.setDefault === 'link', cache: options.cache });
  return runtime;
}
