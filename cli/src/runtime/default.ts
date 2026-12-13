import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { registerRuntimeFolder } from './install-named.js';
import { clicky, facet, readRuntimeLayers } from './layers.js';
import { listNamedRuntimes, openNamedRuntime, type NamedRuntime } from './named.js';
import { sharedRuntimeCacheRoot } from './workspace.js';

/** The libraries a cache default can stand in for, by the short name runtimes are registered under. */
export const runtimeLibraryPackages = { facet, 'clicky-ui': clicky } as const;
export type RuntimeLibraryName = keyof typeof runtimeLibraryPackages;

/** Where a checkout's build publishes its runtime, relative to the checkout. */
export const checkoutRuntimeStore = '.tmp/facet-runtime';

interface PointerBase { schema: 1; name: RuntimeLibraryName; setAt: string }
/** `install` pins one immutable build in the shared store; `link` follows the newest build in a checkout's store. */
export type DefaultPointer =
  | PointerBase & { mode: 'install'; version: string; id: string }
  | PointerBase & { mode: 'link'; cache: string };

const isLibraryName = (name: unknown): name is RuntimeLibraryName => typeof name === 'string' && Object.hasOwn(runtimeLibraryPackages, name);
const pointerPath = (name: RuntimeLibraryName, cache: string) => join(cache, 'defaults', `${name}.json`);

export function readDefaultRuntime(name: RuntimeLibraryName, cache = sharedRuntimeCacheRoot()): DefaultPointer | undefined {
  const path = pointerPath(name, cache);
  if (!existsSync(path)) return undefined;
  const invalid = (reason: string) => new Error(`Invalid Facet runtime default at ${path}${reason}; remove it with facet runtime default --clear ${name}`);
  let pointer: DefaultPointer;
  try { pointer = JSON.parse(readFileSync(path, 'utf8')) as DefaultPointer; }
  catch (error) { throw invalid(` (${error instanceof Error ? error.message : String(error)})`); }
  const valid = pointer?.schema === 1 && pointer.name === name && typeof pointer.setAt === 'string' && (
    pointer.mode === 'install' ? typeof pointer.version === 'string' && typeof pointer.id === 'string'
      : pointer.mode === 'link' && typeof pointer.cache === 'string' && pointer.cache.startsWith('/'));
  if (!valid) throw invalid('');
  return pointer;
}

function writeDefaultRuntime(pointer: DefaultPointer, cache: string): void {
  const path = pointerPath(pointer.name, cache);
  mkdirSync(join(cache, 'defaults'), { recursive: true });
  const pending = `${path}.tmp-${randomUUID()}`;
  try {
    writeFileSync(pending, JSON.stringify(pointer, null, 2));
    renameSync(pending, path);
  } finally { rmSync(pending, { force: true }); }
}

export function clearDefaultRuntime(name: RuntimeLibraryName, cache = sharedRuntimeCacheRoot()): boolean {
  const path = pointerPath(name, cache);
  if (!existsSync(path)) return false;
  rmSync(path);
  return true;
}

/** Opens the build a pointer names, holding a lease on it until `close`. */
export async function openDefaultRuntime(pointer: DefaultPointer, cache = sharedRuntimeCacheRoot()): Promise<NamedRuntime & { close(): void }> {
  if (pointer.mode === 'link') return openNamedRuntime({ cache: pointer.cache, selector: pointer.name });
  return openNamedRuntime({ cache, selector: join(realpathSync(join(cache, 'named-runtimes')), pointer.name, pointer.version, pointer.id) });
}

export type DefaultRuntimeReport =
  | { library: RuntimeLibraryName; mode: DefaultPointer['mode']; selector: string; root: string; /** The checkout store a linked default follows. */ cache?: string }
  | { library: RuntimeLibraryName; error: string };

/** What each library's cache default resolves to now; a default that cannot be read or opened is reported with its error, not skipped. */
export async function inspectDefaultRuntimes(cache = sharedRuntimeCacheRoot()): Promise<DefaultRuntimeReport[]> {
  const reports: DefaultRuntimeReport[] = [];
  for (const library of Object.keys(runtimeLibraryPackages) as RuntimeLibraryName[]) {
    try {
      const pointer = readDefaultRuntime(library, cache);
      if (!pointer) continue;
      const runtime = await openDefaultRuntime(pointer, cache).catch((error: unknown) => {
        throw new Error(`Cache default ${library} cannot be opened: ${error instanceof Error ? error.message : String(error)}; run facet runtime default --clear ${library}`);
      });
      try { reports.push({ library, mode: pointer.mode, selector: `${runtime.name}@${runtime.version}`, root: runtime.root, ...pointer.mode === 'link' && { cache: pointer.cache } }); }
      finally { runtime.close(); }
    } catch (error) { reports.push({ library, error: error instanceof Error ? error.message : String(error) }); }
  }
  return reports;
}

function assertProvides(runtime: NamedRuntime, name: RuntimeLibraryName): void {
  if (!readRuntimeLayers(runtime.root)?.versions[runtimeLibraryPackages[name]]) {
    throw new Error(`Runtime ${runtime.name}@${runtime.version} does not provide ${runtimeLibraryPackages[name]}`);
  }
}

/** The library a Facet or Clicky UI checkout builds, from its package.json; undefined for any other directory. */
export function checkoutLibrary(directory: string): RuntimeLibraryName | undefined {
  const manifest = join(directory, 'package.json');
  if (!existsSync(manifest)) return undefined;
  const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string };
  return (Object.keys(runtimeLibraryPackages) as RuntimeLibraryName[]).find(key => runtimeLibraryPackages[key] === name);
}

/**
 * Makes a runtime the cache default for the library it provides. `source` is a Facet or Clicky UI
 * checkout whose build published a runtime into `.tmp/facet-runtime`, or `name[@version]` of a runtime
 * already in the shared store. `link` (checkouts only) follows each later build of the checkout.
 */
export async function setDefaultRuntime(options: { source: string; link?: boolean; cache?: string }): Promise<DefaultPointer> {
  const { source, link = false, cache = sharedRuntimeCacheRoot() } = options;
  const directory = resolve(source);
  const library = existsSync(directory) ? checkoutLibrary(directory) : undefined;
  if (existsSync(directory) && !library) throw new Error(`${directory} is not a Facet or Clicky UI checkout`);
  const setAt = new Date().toISOString();
  if (library) {
    const store = join(directory, checkoutRuntimeStore);
    if (!listNamedRuntimes(store).some(build => build.name === library)) throw new Error(`${directory} has not published a Facet runtime; run pnpm run build there first`);
    const latest = await openNamedRuntime({ cache: store, selector: library });
    try {
      assertProvides(latest, library);
      if (link) {
        const pointer: DefaultPointer = { schema: 1, mode: 'link', name: library, cache: realpathSync(store), setAt };
        writeDefaultRuntime(pointer, cache);
        return pointer;
      }
      const installed = await registerRuntimeFolder({ folder: latest.root, cache });
      return pinDefault({ runtime: installed, name: library, cache, setAt });
    } finally { latest.close(); }
  }
  if (link) throw new Error(`--link needs a Facet or Clicky UI checkout, not ${source}`);
  const name = source.split('@')[0];
  if (!isLibraryName(name)) throw new Error(`A cache default must be a facet or clicky-ui runtime, not ${source}`);
  const runtime = await openNamedRuntime({ cache, selector: source });
  try { return pinDefault({ runtime, name, cache, setAt }); }
  finally { runtime.close(); }
}

function pinDefault(options: { runtime: NamedRuntime; name: RuntimeLibraryName; cache: string; setAt: string }): DefaultPointer {
  const { runtime, name, cache, setAt } = options;
  assertProvides(runtime, name);
  const pointer: DefaultPointer = { schema: 1, mode: 'install', name, version: runtime.version, id: runtime.id, setAt };
  writeDefaultRuntime(pointer, cache);
  return pointer;
}
