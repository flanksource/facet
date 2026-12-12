/**
 * Vite Builder for Dynamic Template Compilation
 *
 * Re-execs the CLI as an SSR loader subprocess (FACET_LOADER=ssr) with cwd set
 * to .facet/, so Vite resolves from .facet/node_modules and is never embedded
 * in the CLI bundle. Errors point to original .tsx files with full source maps.
 */

import { selfExecBase } from '../utils/self-exec.js';
import { join, resolve } from 'path';
import { copyFileSync, writeFileSync, readFileSync, mkdtempSync, rmSync, symlinkSync, lstatSync, readlinkSync } from 'fs';
import { Logger } from '../utils/logger.js';
import { FacetDirectory } from '../builders/facet-directory.js';
import { readRemarkFrontmatter } from '../utils/frontmatter.js';
import type { RedactPolicy } from '../builders/remark-config.js';
import { RenderProfiler, RenderTimings } from '../utils/performance.js';
import { computeTemplateBuildKey, pruneBuildCache } from './build-cache.js';
import { VERSION } from '../version-generated.js';
import { runPersistentSsrLoader } from './ssr-pool.js';
import { installModules } from '../runtime/install.js';
import { ensureEnvironment } from '../runtime/environment.js';
import { installedRuntimePayload } from '../runtime/installed.js';
import { compilationWorkspace, sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { spawnLowPriority } from '../utils/subprocess-priority.js';
import { AbortLock } from '../utils/abort-lock.js';
import { assetPath } from '../utils/assets.js';
import { readRuntimeSourceLinks } from '../runtime/link-build.js';
import { checkEnvironmentPeers } from '../runtime/build-layers.js';
import { unpackLayerManifest, type RuntimeLayers } from '../runtime/layers.js';
import { extendRuntimeChain, loadRuntimeChain, registeredProjectRuntimes, resolveRuntimeChain, runtimeSelection, runtimeSelectionKey, type RuntimeChain } from '../runtime/chain.js';

const warned = new Set<string>();
function warnOnce(logger: Logger, notice: string): void {
  if (warned.has(notice)) return;
  warned.add(notice);
  logger.warn(notice);
}

export interface BuildResult {
  html: string;
  css: string;
  buildCacheKey: string;
  facetRoot: string;
  cleanup: () => Promise<void>;
}

export interface BuildOptions {
  theme?: string;
  themeOverrides?: { header?: boolean; footer?: boolean };
  templatePath: string;
  data: Record<string, unknown>;
  consumerRoot?: string;
  logger: Logger;
  sandbox?: string | boolean;
  persistentLoader?: boolean;
  timings?: RenderTimings;
  timingPhase?: 'vite' | 'header-generation';
  redact?: RedactPolicy;
  skipModules?: boolean;
  signal?: AbortSignal;
  clearCache?: boolean;
}

interface LoaderResult {
  html: string;
  css: string;
}

/**
 * Build template using Vite SSR mode (via external script)
 * Errors will point to original source files with full stack traces
 */
export async function prepareModules(
  facetDir: FacetDirectory,
  logger: Logger,
  { skipModules = false, clearCache = false, linkSources = false } = {},
): Promise<void> {
  const facetRoot = facetDir.getFacetRoot();
  try {
    // One path: the published runtime chain (`--runtime` selections, cache defaults, else the bundled runtime),
    // with the project runtimes and dependency environment a template needs composed on top. Local Facet and
    // Clicky UI sources reach it as linked runtimes (`facet runtime default <checkout> --link`).
    const selection = runtimeSelection();
    const pinned = !!selection || skipModules;
    if (selection) writeFileSync(join(facetRoot, 'package.json'), JSON.stringify({ name: 'facet-render', private: true, type: 'module', dependencies: {} }));
    const manifest = JSON.parse(readFileSync(join(facetRoot, 'package.json'), 'utf8')) as Record<string, unknown>;
    const inherited = (chain: RuntimeChain) => ({ ...installedRuntimePayload().versions, ...loadRuntimeChain(chain).graph.versions });
    let chain = await resolveRuntimeChain();
    if (!pinned) {
      const requested = unpackLayerManifest(manifest, inherited(chain)).dependencies as Record<string, string>;
      const projects = registeredProjectRuntimes(requested);
      if (projects.length) chain = await resolveRuntimeChain({ projects });
    }
    for (const notice of chain.notices) warnOnce(logger, notice);
    logger.debug(`Rendering with ${chain.label}`);
    const extra = unpackLayerManifest(manifest, inherited(chain), line => logger.debug(line));
    const dependencies = extra.dependencies as Record<string, string>;
    if (!pinned && Object.keys(dependencies).length) {
      const environment = await ensureEnvironment({
        cacheRoot: sharedRuntimeCacheRoot(), manifest: extra, npmrc: readFileSync(join(facetRoot, '.npmrc'), 'utf8'), logger, invalidate: clearCache,
        install: root => installModules(root, { logger, autoInstallPeers: false }),
        checkPeers: root => checkEnvironmentPeers({ root, names: Object.keys(dependencies), inherited: inherited(chain), chainModules: loadRuntimeChain(chain).nodeModules }),
      });
      chain = extendRuntimeChain(chain, [{ directory: environment.root, layers: emptyLayers, libraries: [] }]);
    }
    const base = loadRuntimeChain(chain);
    const links = linkSources ? chain.links.flatMap(link => link.runtime?.links ?? []) : [];
    linkRuntime(facetRoot, {
      ...base, pinned: selection ? selectedRuntimeNames(chain) : skipModules ? chain.label : undefined, compiledCache: join(sharedRuntimeCacheRoot(), 'compiled'),
      sourceLinks: links.length ? readRuntimeSourceLinks(links) : undefined,
    });
  } finally { rmSync(join(facetRoot, '.npmrc'), { force: true }); }
}

/** The `--runtime` builds a chain uses, as `name@version`, each once even when it provides both libraries. */
function selectedRuntimeNames(chain: RuntimeChain): string {
  const selected = chain.links.flatMap(link => link.source === 'selected' && link.runtime ? [link.runtime] : []);
  return [...new Set([...selected, ...chain.projects.map(project => project.runtime)].map(runtime => `${runtime.name}@${runtime.version}`))].join(' + ');
}

/** A dependency environment adds packages for the bundler only; it publishes nothing to the browser graph. */
const emptyLayers: RuntimeLayers = { versions: {}, browserPackages: {}, browserCatalog: { versions: {}, imports: {}, scopes: {}, remaps: {}, integrity: {} } };

function linkRuntime(facetRoot: string, runtime: ReturnType<typeof loadRuntimeChain> & { pinned?: string; sourceLinks?: ReturnType<typeof readRuntimeSourceLinks> }): void {
  writeFileSync(join(facetRoot, 'runtime.json'), JSON.stringify(runtime));
  copyFileSync(assetPath('facet-runtime.mjs'), join(facetRoot, 'facet-runtime.mjs'));
  const modules = join(facetRoot, 'node_modules');
  try {
    if (!lstatSync(modules).isSymbolicLink()) throw new Error(`Expected a runtime dependency link at ${modules}`);
    if (readlinkSync(modules) === runtime.nodeModules) return;
    rmSync(modules);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  symlinkSync(runtime.nodeModules, modules, 'junction');
}

// Patterns that indicate the loader failed because a *package* (not a relative
// path) couldn't be resolved — i.e. node_modules looks broken. Relative-path
// resolve failures (`./foo.css`) are template bugs and would not be fixed by
// reinstalling, so isMissingDepError() filters those out.
const RUNTIME_REINSTALL_PATTERNS = [
  /Cannot find module ['"][^.\/][^'"]*['"]/i,
  /ERR_MODULE_NOT_FOUND/,
  /Failed to resolve import ['"][^.\/][^'"]*['"]/i,
  /Failed to resolve entry/i,
  /Could not resolve ['"][^.\/][^'"]*['"] from/i,
  /Rollup failed to resolve(?: import)? ['"][^.\/][^'"]*['"]/i,
];

export function isMissingDepError(stderr: string): boolean {
  return RUNTIME_REINSTALL_PATTERNS.some(rx => rx.test(stderr));
}

interface LoaderArgs {
  facetRoot: string;
  dataFilePath: string;
  resultFilePath: string;
  cacheKey: string;
  sandbox?: string | boolean;
}

// One-shot loaders orphaned by a dying parent keep burning CPU/memory for the
// rest of their build. Reap them on parent exit and on TERM/INT.
const liveLoaders = new Set<import('node:child_process').ChildProcess>();
let loaderReaperInstalled = false;

function installLoaderReaper(): void {
  if (loaderReaperInstalled) return;
  loaderReaperInstalled = true;
  const reap = (): void => {
    for (const child of liveLoaders) child.kill('SIGKILL');
    liveLoaders.clear();
  };
  process.on('exit', reap);
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      reap();
      process.exit(signal === 'SIGTERM' ? 143 : 130);
    });
  }
}

function runLoaderOnce(args: LoaderArgs, logger: Logger): Promise<{ stderr?: Buffer | string; }> {
  const loaderArgs = [
    `--facet-root=${args.facetRoot}`,
    `--data-file=${args.dataFilePath}`,
    `--output-file=${args.resultFilePath}`,
    `--cache-key=${args.cacheKey}`,
    `--verbosity=${logger.verbosity()}`,
  ];
  const settings = typeof args.sandbox === 'string' ? args.sandbox : '/etc/facet/srt-settings.json';
  const parts = args.sandbox
    ? ['srt', '--settings', settings, ...selfExecBase(), ...loaderArgs]
    : [...selfExecBase(), ...loaderArgs];
  const [cmd, ...argv] = parts;

  return new Promise((resolve, reject) => {
    installLoaderReaper();
    const child = spawnLowPriority({
      command: cmd,
      args: argv,
      options: {
        cwd: args.facetRoot,
        env: { ...process.env, FACET_LOADER: 'ssr' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    });
    liveLoaders.add(child);
    // A slow loader with buffered-only output is indistinguishable from a hang:
    // tee everything live (stderr also stays captured for missing-dep retry
    // detection and error messages), and heartbeat in case Vite prints nothing.
    const startedAt = performance.now();
    const heartbeat = setInterval(() => {
      logger.info(`Vite SSR build still running (${Math.round((performance.now() - startedAt) / 1000)}s)...`);
    }, 15_000);
    heartbeat.unref();
    const stderrChunks: Buffer[] = [];
    child.stdout?.on('data', (c: Buffer) => process.stderr.write(c));
    child.stderr?.on('data', (c: Buffer) => {
      stderrChunks.push(c);
      process.stderr.write(c);
    });
    child.on('error', (error) => {
      clearInterval(heartbeat);
      liveLoaders.delete(child);
      reject(error);
    });
    child.on('close', (code) => {
      clearInterval(heartbeat);
      liveLoaders.delete(child);
      const stderr = Buffer.concat(stderrChunks);
      if (code !== 0) {
        const err = new Error(`SSR loader exited with code ${code}`) as Error & { stderr: Buffer };
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stderr });
    });
  });
}

async function loadTemplate(
  args: LoaderArgs,
  logger: Logger,
  skipModules: boolean,
): Promise<LoaderResult> {
  try {
    await runLoaderOnce(args, logger);
    return JSON.parse(readFileSync(args.resultFilePath, 'utf-8'));
  } catch (firstErr: any) {
    const stderr = firstErr?.stderr?.toString?.() || '';
    if (!isMissingDepError(stderr)) {
      const raw = stderr || (firstErr instanceof Error ? firstErr.message : String(firstErr));
      throw new Error(`Vite SSR build failed:\n${deduplicateOutput(raw)}`);
    }
    if (skipModules) {
      const raw = stderr || (firstErr instanceof Error ? firstErr.message : String(firstErr));
      throw new Error(
        `Vite could not resolve a module while --skip-modules is active. ` +
        `This mode only provides Facet's default packages; rerun without --skip-modules for consumer dependencies.\n${deduplicateOutput(raw)}`,
      );
    }
    throw new Error(`Vite SSR build failed:\n${deduplicateOutput(stderr || String(firstErr))}`);
  }
}

const buildLocks = new AbortLock();

export function buildTemplate(options: BuildOptions): Promise<BuildResult> {
  const consumerRoot = options.consumerRoot ?? process.cwd();
  return buildLocks.run(join(consumerRoot, '.facet'), options.signal, () => buildTemplateUnlocked(options));
}

async function buildTemplateUnlocked(options: BuildOptions): Promise<BuildResult> {
  const { templatePath, data, consumerRoot = process.cwd(), logger } = options;
  const profiler = new RenderProfiler('template-build', logger);
  const timings = options.timings ?? new RenderTimings();
  const runtime = runtimeSelectionKey();

  logger.debug(`Building template: ${templatePath}`);

  // Setup .facet/ directory
  const facetDir = new FacetDirectory({
    consumerRoot,
    buildRoot: compilationWorkspace({ consumerRoot, templatePath, skipModules: options.skipModules, redact: options.redact, invalidate: options.clearCache, runtime }),
    templateFile: templatePath,
    logger,
    remarkConfig: readRemarkFrontmatter(resolve(consumerRoot, templatePath)),
    theme: options.theme,
      themeOverrides: options.themeOverrides,
    redact: options.redact,
    skipModules: options.skipModules || !!runtime,
  });

  await profiler.measure('scaffold', async () => {
    facetDir.create();
    if (!runtime) await facetDir.generatePackageJson();
    facetDir.symlinkConsumerFiles();
    if (!runtime) facetDir.copyStylesCss();

    facetDir.generateTsConfig();
    facetDir.generateViteConfig();
    facetDir.generatePostCSSConfig();
  });

  if (runtime) await prepareModules(facetDir, logger);
  else await timings.measure('dependency-install', () =>
    profiler.measure('dependencies', () => prepareModules(facetDir, logger, options)));
  facetDir.copyStylesCss();
  facetDir.generateEntryWrapper();

  // Keyed after scaffolding so the generated config participates: a config
  // change at an unchanged facet version must not reuse stale SSR bundles.
  const buildCacheKey = await profiler.measure('build-cache-key', async () => computeTemplateBuildKey({
    consumerRoot,
    facetVersion: VERSION,
    templatePath,
    skipModules: options.skipModules,
    extraDigest: facetDir.generatedConfigDigest({ pinned: !!runtime }),
    onStats: (stats) => logger.debug(
      `Build key digest: ${stats.fileCount} files walked in ${stats.walkMs}ms, `
      + (stats.contentReused ? 'content digest reused' : `${stats.contentBytes} bytes hashed`)
      + `, total ${stats.totalMs}ms`,
    ),
  }));

  const facetRoot = facetDir.getFacetRoot();

  // Re-exec the CLI against the selected cached runtime.
  logger.info('Loading template with Vite SSR...');
  const tmpDir = mkdtempSync(join(facetRoot, 'request-'));
  const dataFilePath = join(tmpDir, 'data.json');
  const resultFilePath = join(tmpDir, 'result.json');
  writeFileSync(dataFilePath, JSON.stringify(data));
  try {
    const loaderResult = await timings.measure(options.timingPhase ?? 'vite', () =>
      profiler.measure('vite-ssr-and-react-render', async () => {
        if (options.persistentLoader && !options.sandbox) {
          try {
            return await runPersistentSsrLoader({ facetRoot, cacheKey: buildCacheKey, data }, logger);
          } catch (error) {
            logger.warn(`Persistent SSR loader failed; falling back to one-shot loader: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        return loadTemplate(
          { facetRoot, dataFilePath, resultFilePath, cacheKey: buildCacheKey, sandbox: options.sandbox },
          logger,
          options.skipModules ?? false,
        );
      }));
    pruneBuildCache(join(facetRoot, 'build-cache'));
    logger.debug(`Rendered HTML: ${loaderResult.html.length} bytes, CSS: ${loaderResult.css.length} bytes`);
    return {
      html: loaderResult.html,
      css: loaderResult.css,
      buildCacheKey,
      facetRoot,
      cleanup: async () => {
        logger.debug('Cleanup complete');
      },
    };
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    profiler.finish();
  }
}

function deduplicateOutput(text: string): string {
  // Bun shell errors sometimes contain stderr twice back-to-back.
  // Check if the output is two identical halves and return just one.
  const trimmed = text.trim();
  const len = trimmed.length;
  if (len < 40) return trimmed;
  const mid = Math.ceil(len / 2);
  // Try splitting at a newline near the midpoint
  for (let i = mid - 5; i <= mid + 5 && i < len; i++) {
    if (trimmed[i] === '\n') {
      const first = trimmed.substring(0, i).trim();
      const second = trimmed.substring(i + 1).trim();
      if (first === second) return first;
    }
  }
  return trimmed;
}
