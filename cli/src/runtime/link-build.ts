import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { DevRuntime } from './dev.js';
import { clicky, facet } from './layers.js';
import type { RuntimeLink } from './named.js';

const run = promisify(execFile);
const linkFile = 'dist/runtime/link.json';
const sourceExtensions = ['.ts', '.tsx', '.jsx', '.js', '.mjs'];

/** Structural mirror of buildLinkRuntime in @flanksource/page-runtime/link/build; that source is loaded at runtime, never compiled with the CLI. */
export interface LinkBuildOptions { libraryDir: string; outDir: string; entries: Record<string, string>; defines: LinkDefines; base?: object }
export type LinkBuilder = (options: LinkBuildOptions) => Promise<unknown>;
export type LinkDefines = Record<string, string | boolean | number>;
export interface LinkEntries { library: string; entries: Record<string, string>; builtOnly: string[] }

export function readRuntimeSourceLinks(links: RuntimeLink[]) {
  const entries: Record<string, string> = {};
  const define: Record<string, string> = {};
  for (const { library, checkout, build } of links) {
    const path = join(checkout, build);
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { link: number; library: string; entries: Record<string, string>; defines: LinkDefines };
    if (manifest.link !== 2 || manifest.library !== library || !manifest.entries || !manifest.defines) throw new Error(`Invalid source link ${path}; reinstall the linked runtime`);
    for (const [specifier, file] of Object.entries(manifest.entries)) {
      if ((specifier !== library && !specifier.startsWith(`${library}/`)) || isAbsolute(file) || file.split(/[\\/]/).some(part => part === '..')) {
        throw new Error(`Invalid source entry ${specifier} in ${path}`);
      }
      entries[specifier] = resolve(checkout, file);
    }
    for (const [name, value] of Object.entries(manifest.defines)) define[name] = JSON.stringify(value);
  }
  return { entries, define, checkouts: links.map(link => link.checkout) };
}

const buildCommand = (checkout: string) => `pnpm --dir ${checkout} run build:artifacts`;

function importTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const conditions = value as Record<string, unknown>;
  return importTarget(conditions.import ?? conditions.default);
}

function distFiles(checkout: string, directory: string, suffix: string): string[] {
  const base = join(checkout, directory);
  if (!existsSync(base)) throw new Error(`${checkout} is missing ${directory}; run \`${buildCommand(checkout)}\``);
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(suffix))
    .map(entry => relative(checkout, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

function sourceFor(checkout: string, distPath: string): string | undefined {
  const stem = distPath.slice('dist/'.length).replace(/\.m?js$/, '');
  const extension = sourceExtensions.find(candidate => existsSync(join(checkout, 'src', `${stem}${candidate}`)));
  return extension && `src/${stem}${extension}`;
}

/** Maps each browser JavaScript package export (dist/** target) to its src/** counterpart; exports without source are generated artifacts that stay on dist. */
export function deriveLinkEntries(checkout: string): LinkEntries {
  const manifest = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8')) as { name?: string; exports?: Record<string, unknown> };
  if (!manifest.name || typeof manifest.exports !== 'object' || manifest.exports === null) throw new Error(`${checkout}/package.json must declare a name and an exports map`);
  const { name } = manifest;
  const entries: Record<string, string> = {};
  const builtOnly: string[] = [];
  const register = (specifier: string, distPath: string) => {
    if (Object.hasOwn(entries, specifier) || builtOnly.includes(specifier)) return;
    if (!existsSync(join(checkout, distPath))) throw new Error(`${name}: ${specifier} targets missing ${distPath}; run \`${buildCommand(checkout)}\``);
    const source = sourceFor(checkout, distPath);
    if (source) entries[specifier] = source;
    else builtOnly.push(specifier);
  };
  const exported = Object.entries(manifest.exports)
    .map(([key, value]) => ({ key, specifier: key === '.' ? name : `${name}${key.slice(1)}`, target: importTarget(value) }))
    .filter((item): item is typeof item & { target: string } => !!item.target?.startsWith('./dist/') && !item.target.startsWith('./dist/runtime/') && /\.m?js$/.test(item.target))
    .sort((a, b) => Number(a.key.includes('*')) - Number(b.key.includes('*')));
  for (const { specifier, target } of exported) {
    if (!target.includes('*')) { register(specifier, target.slice(2)); continue; }
    const [prefix = '', suffix = ''] = target.slice(2).split('*');
    for (const file of distFiles(checkout, prefix.endsWith('/') ? prefix : prefix.slice(0, prefix.lastIndexOf('/') + 1), suffix)) {
      if (file.startsWith(prefix) && /\.m?js$/.test(file)) register(specifier.replaceAll('*', () => file.slice(prefix.length, file.length - suffix.length)), file);
    }
  }
  if (!Object.keys(entries).length && !builtOnly.length) throw new Error(`${name} exposes no browser exports under dist; run \`${buildCommand(checkout)}\``);
  return { library: name, entries, builtOnly };
}

async function gitOutput(checkout: string, ...args: string[]): Promise<string> {
  return (await run('git', args, { cwd: checkout })).stdout.trim();
}

/** The same constants clicky-ui's vite build injects (scripts/git-info.mjs), read from the checkout. */
export async function readClickyUiDefines(checkout: string): Promise<LinkDefines> {
  const tag = await gitOutput(checkout, 'describe', '--tags', '--abbrev=0').catch((cause: { stderr?: string }) => {
    if (/No (names|tags)/.test(cause.stderr ?? '')) return '';
    throw new Error(`Could not read the Git tag of ${checkout}`, { cause });
  });
  return {
    __CLICKY_COMMIT__: await gitOutput(checkout, 'rev-parse', '--short', 'HEAD'),
    __CLICKY_TAG__: tag,
    __CLICKY_DATE__: new Date().toISOString(),
    __CLICKY_DIRTY__: (await gitOutput(checkout, 'status', '--porcelain')).length > 0,
  };
}

export async function loadLinkBuilder(facetRoot: string): Promise<LinkBuilder> {
  const require = createRequire(join(facetRoot, 'package.json'));
  let importer: string;
  let source: string;
  try {
    importer = require.resolve('@oxc-node/core/importer');
    source = realpathSync(require.resolve('@flanksource/page-runtime/link/build'));
  } catch (cause) {
    throw new Error(`--link needs @oxc-node/core and the linked @flanksource/page-runtime/link/build resolvable from ${facetRoot}; run \`pnpm --dir ${facetRoot} install\``, { cause });
  }
  const { createImporter } = await import(pathToFileURL(importer).href) as typeof import('@oxc-node/core/importer');
  const module = await createImporter(pathToFileURL(source), { interopDefault: false }).import(pathToFileURL(source)) as { buildLinkRuntime?: LinkBuilder };
  if (typeof module.buildLinkRuntime !== 'function') throw new Error(`${source} does not export buildLinkRuntime`);
  return module.buildLinkRuntime;
}

async function buildLibraryLink(options: { build: LinkBuilder; checkout: string; expected: string; base?: object; defines: LinkDefines; report?: ((line: string) => void) | undefined }): Promise<RuntimeLink> {
  const { build, checkout, expected, base, defines, report } = options;
  const { library, entries, builtOnly } = deriveLinkEntries(checkout);
  if (library !== expected) throw new Error(`${checkout} is ${library}, expected ${expected}`);
  await build({ libraryDir: checkout, outDir: join(checkout, 'dist/runtime'), entries, defines, ...(base && { base }) });
  if (!existsSync(join(checkout, linkFile))) throw new Error(`${library}: the link build did not write ${join(checkout, linkFile)}`);
  report?.(`${library}: ${Object.keys(entries).length} source entries linked; ${builtOnly.length} built-only exports stay on dist${builtOnly.length ? `: ${builtOnly.join(', ')}` : ''}`);
  return { id: library === clicky ? 'clicky-ui' : 'facet', library, checkout, build: linkFile };
}

/** Builds the clicky-ui link first, then the facet link on top of clicky-ui's fragment; the result is ordered base first. */
export async function buildCheckoutLinks(options: { runtime: Pick<DevRuntime, 'facetRoot' | 'clickyUiRoot'>; build: LinkBuilder; report?: ((line: string) => void) | undefined }): Promise<RuntimeLink[]> {
  const { runtime, build, report } = options;
  const ui = await buildLibraryLink({ build, checkout: runtime.clickyUiRoot, expected: clicky, defines: await readClickyUiDefines(runtime.clickyUiRoot), report });
  const base = JSON.parse(readFileSync(join(runtime.clickyUiRoot, 'dist/runtime/importmap.json'), 'utf8')) as object;
  return [ui, await buildLibraryLink({ build, checkout: runtime.facetRoot, expected: facet, base, defines: {}, report })];
}
