import { readFileSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readBuildGit, type RuntimeBuildGit } from '../runtime/build-git.js';
import { installedRuntime, installedRuntimePayload } from '../runtime/installed.js';
import { listNamedRuntimes, readNamedRuntimeManifest, runtimeArtifactBuiltAt, type RuntimeLink } from '../runtime/named.js';
import { runtimePlatformName } from '../runtime/platform.js';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { toolPath } from '../runtime/tools.js';
import { resolveRuntimeChain } from '../runtime/chain.js';
import { RUNTIME_CONTRACT } from '../runtime/contract.js';
import { runtimeLibraryPackages } from '../runtime/default.js';
import { devRuntime, type DevRuntime } from '../runtime/dev.js';
import { assetPath } from '../utils/assets.js';
import type { Logger } from '../utils/logger.js';
import type { CheckResult } from './doctor.js';

interface RuntimeInspectionLink extends RuntimeLink {
  git?: RuntimeBuildGit | undefined;
}

export interface RuntimeInspection {
  selector: string;
  path: string;
  type: 'dist-git' | 'dist-local' | 'src-local';
  git?: RuntimeBuildGit | undefined;
  sizeBytes?: number | undefined;
  sizeBasis: 'archive' | 'runtime-directory' | 'dev-artifacts';
  builtAt?: string | undefined;
  builtAtSource?: 'artifact-mtime';
  links?: RuntimeInspectionLink[];
}

function distType(git: RuntimeBuildGit | undefined): 'dist-git' | 'dist-local' {
  return git?.tag && !git.dirty ? 'dist-git' : 'dist-local';
}

function artifactTree(path: string): { sizeBytes: number; mtimeMs: number } {
  let sizeBytes = 0;
  let mtimeMs = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === '.leases' || (!entry.isFile() && !entry.isDirectory())) continue;
    const child = join(path, entry.name);
    const stat = lstatSync(child);
    if (!stat.isFile() && !stat.isDirectory()) continue;
    const artifact = stat.isDirectory() ? artifactTree(child) : { sizeBytes: stat.size, mtimeMs: stat.mtimeMs };
    sizeBytes += artifact.sizeBytes;
    mtimeMs = Math.max(mtimeMs, artifact.mtimeMs);
  }
  return { sizeBytes, mtimeMs };
}

function runtimeWarning(warnings: string[], context: string, error: unknown): void {
  warnings.push(`${context}: ${error instanceof Error ? error.message : String(error)}`);
}

async function inspectLink(link: RuntimeLink, warnings: string[]): Promise<RuntimeInspectionLink> {
  const build = join(link.checkout, link.build);
  try {
    if (!statSync(build).isFile()) throw new Error(`Expected a file at ${build}`);
  } catch (error) { runtimeWarning(warnings, `Runtime artifact for ${link.id}`, error); }
  try { return { ...link, git: await readBuildGit(link.checkout) }; }
  catch (error) {
    runtimeWarning(warnings, `Git state for ${link.checkout}`, error);
    return link;
  }
}

function inspectBundledRuntime(warnings: string[]): RuntimeInspection | undefined {
  try {
    const payload = installedRuntimePayload();
    const row: RuntimeInspection = {
      selector: `facet@${payload.facetVersion} (bundled)`, path: join(sharedRuntimeCacheRoot(), 'runtimes', payload.sha256),
      type: distType(payload.git), git: payload.git, builtAt: payload.builtAt, sizeBasis: 'archive',
    };
    try { row.sizeBytes = payload.archiveBytes ?? statSync(assetPath('default-runtime.tgz')).size; }
    catch (error) { runtimeWarning(warnings, 'Bundled runtime size', error); }
    return row;
  } catch (error) {
    runtimeWarning(warnings, 'Bundled runtime', error);
    return undefined;
  }
}

async function inspectNamedRuntime(build: ReturnType<typeof listNamedRuntimes>[number], warnings: string[]): Promise<RuntimeInspection> {
  const row: RuntimeInspection = {
    selector: `${build.name}@${build.version}`, path: build.root, type: build.links ? 'src-local' : distType(build.git),
    git: build.git, builtAt: runtimeArtifactBuiltAt(build) ?? undefined, sizeBasis: 'runtime-directory',
  };
  try {
    if (realpathSync(row.path) !== row.path) throw new Error(`Invalid runtime build directory ${row.path}`);
    const manifest = readNamedRuntimeManifest(row.path);
    if (manifest.id !== build.id || manifest.name !== build.name || manifest.version !== build.version) {
      throw new Error(`Runtime manifest at ${row.path} does not match its registry entry`);
    }
    row.sizeBytes = artifactTree(row.path).sizeBytes;
  } catch (error) { runtimeWarning(warnings, row.selector, error); }
  if (build.links) row.links = await Promise.all(build.links.map(link => inspectLink(link, warnings)));
  return row;
}

async function inspectDevRuntime(dev: DevRuntime, warnings: string[]): Promise<RuntimeInspection> {
  const compilerRoot = realpathSync(join(dev.facetRoot, 'node_modules/@flanksource/page-runtime'));
  const links = await Promise.all([
    { id: 'facet', library: '@flanksource/facet', checkout: dev.facetRoot, build: 'dist/runtime/importmap.json' },
    { id: 'clicky-ui', library: '@flanksource/clicky-ui', checkout: dev.clickyUiRoot, build: 'dist/runtime/importmap.json' },
    { id: 'page-runtime', library: '@flanksource/page-runtime', checkout: compilerRoot, build: relative(compilerRoot, dev.compiler) },
  ].map(link => inspectLink(link, warnings)));
  const row: RuntimeInspection = {
    selector: '--dev', path: dev.facetRoot, type: 'dist-local', git: links[0]?.git, links, sizeBasis: 'dev-artifacts',
  };
  try {
    const facet = artifactTree(join(dev.facetRoot, 'dist/runtime'));
    const clicky = artifactTree(join(dev.clickyUiRoot, 'dist/runtime'));
    const compiler = statSync(dev.compiler);
    row.sizeBytes = facet.sizeBytes + clicky.sizeBytes + compiler.size;
    row.builtAt = new Date(Math.max(facet.mtimeMs, clicky.mtimeMs, compiler.mtimeMs)).toISOString();
    row.builtAtSource = 'artifact-mtime';
  } catch (error) { runtimeWarning(warnings, 'Local runtime artifacts', error); }
  return row;
}

export async function inspectRuntimes(): Promise<{ runtimes: RuntimeInspection[]; warnings: string[] }> {
  const runtimes: RuntimeInspection[] = [];
  const warnings: string[] = [];
  const bundled = inspectBundledRuntime(warnings);
  if (bundled) runtimes.push(bundled);
  try {
    const dev = devRuntime();
    if (dev) runtimes.push(await inspectDevRuntime(dev, warnings));
  } catch (error) { runtimeWarning(warnings, 'Local runtime', error); }
  try {
    const builds = listNamedRuntimes(sharedRuntimeCacheRoot(), error => runtimeWarning(warnings, 'Runtime registry', error));
    for (const build of builds) runtimes.push(await inspectNamedRuntime(build, warnings));
  } catch (error) { runtimeWarning(warnings, 'Runtime registry', error); }
  return { runtimes, warnings };
}

function gitLabel(git: RuntimeBuildGit | undefined): string {
  if (!git) return 'unknown';
  return `${git.tag ?? git.commit?.slice(0, 12) ?? 'no commits'}${git.dirty ? '-dirty' : ''}`;
}

function sizeLabel(sizeBytes: number | undefined): string {
  if (sizeBytes === undefined) return 'unknown size';
  if (sizeBytes >= 1024 ** 3) return `${(sizeBytes / 1024 ** 3).toFixed(1)} GiB`;
  if (sizeBytes >= 1024 ** 2) return `${(sizeBytes / 1024 ** 2).toFixed(1)} MiB`;
  if (sizeBytes >= 1024) return `${(sizeBytes / 1024).toFixed(1)} KiB`;
  return `${sizeBytes} B`;
}

export function renderRuntimeInventory(runtimes: RuntimeInspection[], logger: Logger): void {
  if (!runtimes.length) return;
  logger.log('\nRuntimes');
  for (const row of runtimes) {
    const time = row.builtAt ? `${row.builtAtSource === 'artifact-mtime' ? 'modified' : 'built'} ${new Date(row.builtAt).toISOString()}` : 'unknown build time';
    const sizeKind = { archive: 'archive', 'runtime-directory': 'directory', 'dev-artifacts': 'artifacts' }[row.sizeBasis];
    logger.log(`  ${row.selector}  ${row.type} · ${gitLabel(row.git)} · ${sizeLabel(row.sizeBytes)} (${sizeKind}) · ${time}`);
    logger.log(`    ${row.path}`);
    for (const link of row.links ?? []) logger.log(`    ${link.id}  ${gitLabel(link.git)}  ${link.checkout}`);
  }
}

function failure(id: string, name: string, error: unknown): CheckResult {
  return { id, name, status: 'fail', message: error instanceof Error ? error.message : String(error), hint: 'Reinstall Facet with optional dependencies enabled, or run make build in the source checkout.' };
}

/** Which runtime provides each library for the next render, and why a cache default was passed over. */
export async function checkActiveRuntime(): Promise<CheckResult> {
  const name = 'Active page runtime';
  try {
    const dev = devRuntime();
    if (dev) return { id: 'global-modules', name: 'Local page runtime', status: 'pass', message: `${dev.facetRoot}; Clicky UI: ${dev.clickyUiRoot}; compiler: ${dev.compiler}` };
    const payload = installedRuntimePayload();
    if (runtimePlatformName(payload.target) !== runtimePlatformName()) throw new Error(`Runtime targets ${runtimePlatformName(payload.target)}; expected ${runtimePlatformName()}`);
    const { links, notices } = await resolveRuntimeChain();
    const sources = links.map(link => `${runtimeLibraryPackages[link.library]}@${link.version} (${link.source === 'default' ? `cache default, ${link.mode === 'link' ? 'linked' : 'installed'}` : link.source === 'store' ? 'cache' : 'bundled'}) ${link.root}`);
    const message = `${sources.join('; ')}; runtime contract ${RUNTIME_CONTRACT}, ${runtimePlatformName()}, Node ABI ${process.versions.modules}`;
    return notices.length ? { id: 'global-modules', name, status: 'warn', message, hint: notices.join('\n') } : { id: 'global-modules', name, status: 'pass', message };
  } catch (error) { return failure('global-modules', name, error); }
}

export async function fixGlobalModuleStore(): Promise<CheckResult> {
  try { if (!process.env.FACET_DEV_ROOT) await installedRuntime(); return checkActiveRuntime(); }
  catch (error) { return failure('global-modules', 'Active page runtime', error); }
}

export async function checkNativeBindings(): Promise<CheckResult> {
  try {
    await import(pathToFileURL(await toolPath('lightningcss')).href);
    return { id: 'native-bindings', name: 'Native bindings', status: 'pass', message: `${runtimePlatformName()} installed toolchain loads successfully` };
  } catch (error) { return failure('native-bindings', 'Native bindings', error); }
}

export async function checkOxcNode(): Promise<CheckResult> {
  try {
    const manifest = JSON.parse(readFileSync(await toolPath('@oxc-node/core/package.json'), 'utf8'));
    return { id: 'oxc-node', name: 'oxc-node', status: 'pass', message: manifest.version };
  } catch (error) { return failure('oxc-node', 'oxc-node', error); }
}

export async function checkTailwindBin(): Promise<CheckResult> {
  try {
    const manifest = JSON.parse(readFileSync(await toolPath('tailwindcss/package.json'), 'utf8'));
    if (Number(manifest.version.split('.')[0]) !== 4) throw new Error(`Facet requires Tailwind v4; found ${manifest.version}`);
    await toolPath('@tailwindcss/vite');
    return { id: 'tailwindcss', name: 'Tailwind CSS toolchain', status: 'pass', message: manifest.version };
  } catch (error) { return failure('tailwindcss', 'Tailwind CSS toolchain', error); }
}
