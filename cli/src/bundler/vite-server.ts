/**
 * Vite Dev Server (live render path)
 *
 * Scaffolds .facet/ exactly like the SSR builder, then re-execs the CLI as a
 * dev-server loader subprocess (FACET_LOADER=dev, cwd .facet/) so Vite runs from
 * .facet/node_modules. Returns the served URL so a browser can render the
 * template with a live DOM — required for diagram components (react-xarrows).
 */

import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { Logger } from '../utils/logger.js';
import { FacetDirectory, liveEntryFiles } from '../builders/facet-directory.js';
import { compilationWorkspace } from '../runtime/workspace.js';
import { prepareModules } from './vite-builder.js';
import { selfExecBase } from '../utils/self-exec.js';
import { readRemarkFrontmatter } from '../utils/frontmatter.js';
import type { RedactPolicy } from '../builders/remark-config.js';
import { RenderTimings } from '../utils/performance.js';
import { LowPriorityProcessError, runLowPriority, spawnLowPriority } from '../utils/subprocess-priority.js';
import { runtimeSelectionKey } from '../runtime/chain.js';
import { readFile } from 'node:fs/promises';

export interface ViteServerOptions {
  theme?: string;
  themeOverrides?: { header?: boolean; footer?: boolean };
  templatePath: string;
  data: Record<string, unknown>;
  consumerRoot?: string;
  logger: Logger;
  timings?: RenderTimings;
  redact?: RedactPolicy;
  skipModules?: boolean;
  signal?: AbortSignal;
  clearCache?: boolean;
  sandbox?: string | boolean;
}

export interface PreparedViteServer {
  start: () => Promise<string>;
  configDigest: () => string;
}

const HANDSHAKE_PREFIX = 'FACET_DEV_URL=';
const STARTUP_TIMEOUT_MS = 60_000;

async function prepareClientWorkspace(options: ViteServerOptions, mode: 'preview' | 'export') {
  options.signal?.throwIfAborted();
  const { templatePath, data, consumerRoot = process.cwd(), logger } = options;
  const timings = options.timings ?? new RenderTimings();
  const runtime = runtimeSelectionKey();
  const buildRoot = join(compilationWorkspace({ consumerRoot, templatePath, skipModules: options.skipModules, redact: options.redact, invalidate: options.clearCache, runtime }), 'live', randomUUID());

  try {
    const facetDir = new FacetDirectory({
      consumerRoot,
      buildRoot,
      templateFile: templatePath,
      logger,
      remarkConfig: readRemarkFrontmatter(resolve(consumerRoot, templatePath)),
      theme: options.theme,
      themeOverrides: options.themeOverrides,
      redact: options.redact,
      skipModules: options.skipModules || !!runtime,
    });
    facetDir.create();
    if (!runtime) await facetDir.generatePackageJson();
    facetDir.symlinkConsumerFiles();
    if (!runtime) facetDir.copyStylesCss();

    facetDir.generateTsConfig();
    facetDir.generateClientScaffold(data, mode);

    if (runtime) await prepareModules(facetDir, logger, { linkSources: mode === 'export' });
    else await timings.measure('dependency-install', () => prepareModules(facetDir, logger, options));
    facetDir.copyStylesCss();
    facetDir.generateEntryWrapper();
    options.signal?.throwIfAborted();

    return { facetRoot: realpathSync(facetDir.getFacetRoot()), buildRoot, facetDir, pinned: !!runtime };
  } catch (error) { rmSync(buildRoot, { recursive: true, force: true }); throw error; }
}

/** Live workspaces and their Vite dev servers, shared by the templates of one command. */
export interface ViteServerBatch {
  /** Render one template against the batch's workspace for its directory and settings, preparing it on first use. */
  withServer<T>(options: ViteServerOptions, render: (server: PreparedViteServer) => Promise<T>): Promise<T>;
  /** Stop every dev server and remove every workspace the batch prepared. */
  close(): Promise<void>;
}

interface LiveWorkspace {
  facetRoot: string;
  buildRoot: string;
  facetDir: FacetDirectory;
  pinned: boolean;
  entries: number;
  proc?: ChildProcess;
  url?: Promise<string>;
}

/**
 * Templates share a workspace, and so one dev server and its compiled modules, only when everything the
 * generated workspace derives from the template is the same: its project, its directory (dependencies,
 * Tailwind sources, local remark plugins), its remark frontmatter and the render settings.
 */
export function viteBatchKey(options: Pick<ViteServerOptions, 'templatePath' | 'consumerRoot' | 'theme' | 'themeOverrides' | 'redact' | 'skipModules' | 'clearCache' | 'sandbox'>): string {
  const consumerRoot = resolve(options.consumerRoot ?? process.cwd());
  return JSON.stringify({
    consumerRoot,
    directory: dirname(resolve(consumerRoot, options.templatePath)),
    remark: readRemarkFrontmatter(resolve(consumerRoot, options.templatePath)) ?? null,
    theme: options.theme ?? null, themeOverrides: options.themeOverrides ?? null, redact: options.redact ?? null,
    skipModules: !!options.skipModules, clearCache: !!options.clearCache, sandbox: options.sandbox ?? null,
    runtime: runtimeSelectionKey() ?? null,
  });
}

export function createViteServerBatch(): ViteServerBatch {
  const workspaces = new Map<string, Promise<LiveWorkspace>>();
  const loggers = new Map<string, Logger>();

  function startServer(workspace: LiveWorkspace, options: ViteServerOptions, timings: RenderTimings): Promise<string> {
    return workspace.url ??= (async () => {
      options.signal?.throwIfAborted();
      options.logger.info('Starting Vite dev server for live render...');
      const url = await timings.measure('vite', () => {
        const [cmd, ...baseArgs] = selfExecBase();
        workspace.proc = spawnLowPriority({
          command: cmd,
          args: [...baseArgs, `--facet-root=${workspace.facetRoot}`],
          options: { cwd: workspace.facetRoot, env: { ...process.env, FACET_LOADER: 'dev' }, stdio: ['ignore', 'pipe', 'inherit'] },
        });
        return readHandshake(workspace.proc, options.signal);
      });
      options.logger.debug(`Vite dev server ready at ${url}`);
      return url;
    })();
  }

  return {
    async withServer(options, render) {
      const timings = options.timings ?? new RenderTimings();
      const key = viteBatchKey(options);
      const existing = workspaces.get(key);
      if (!existing) {
        const prepared = prepareClientWorkspace({ ...options, timings }, 'preview').then(workspace => ({ ...workspace, entries: 0 }));
        workspaces.set(key, prepared);
        loggers.set(key, options.logger);
      }
      const workspace = await workspaces.get(key)!;
      const live = existing ? workspace.facetDir.addLiveEntry({ name: `t${++workspace.entries}`, templateFile: options.templatePath, data: options.data }) : liveEntryFiles();
      if (existing) options.logger.info(`Reusing the live Vite workspace for ${options.templatePath}`);
      return render({
        configDigest: () => workspace.facetDir.generatedConfigDigest({ pinned: workspace.pinned, live }),
        start: async () => {
          const url = await startServer(workspace, options, timings);
          return live.html === 'index.html' ? url : new URL(live.html, url).href;
        },
      });
    },
    async close() {
      const failures: unknown[] = [];
      for (const [key, pending] of workspaces) {
        const logger = loggers.get(key)!;
        let workspace: LiveWorkspace;
        try { workspace = await pending; } catch { continue; /* preparation failed and removed its own workspace */ }
        const { proc } = workspace;
        try {
          if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
            const exited = once(proc, 'exit');
            proc.kill();
            await Promise.race([exited, new Promise<void>(done => setTimeout(done, 5_000).unref())]);
            if (proc.exitCode === null && proc.signalCode === null) {
              if (proc.kill('SIGKILL')) await exited;
            }
          }
        } catch (error) {
          logger.warn(`Failed to stop Vite dev server: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) {
            try { rmSync(workspace.buildRoot, { recursive: true, force: true }); } catch (error) { failures.push(error); }
          }
        }
      }
      workspaces.clear();
      if (failures.length) throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Failed to remove live Vite workspaces');
    },
  };
}

export async function withViteServer<T>(options: ViteServerOptions, render: (server: PreparedViteServer) => Promise<T>): Promise<T> {
  const batch = createViteServerBatch();
  try {
    return await batch.withServer(options, render);
  } finally {
    await batch.close();
  }
}

export async function buildDocumentBundle(options: ViteServerOptions): Promise<{ program: string; css: string }> {
  const timings = options.timings ?? new RenderTimings();
  const { facetRoot, buildRoot } = await prepareClientWorkspace({ ...options, timings }, 'export');
  try {
    const [command, ...args] = selfExecBase();
    const sandboxSettings = typeof options.sandbox === 'string' ? options.sandbox : '/etc/facet/srt-settings.json';
    await timings.measure('vite', () => runLowPriority({
      command: options.sandbox ? 'srt' : command,
      args: options.sandbox ? ['--settings', sandboxSettings, command, ...args] : args,
      options: { cwd: facetRoot, env: { ...process.env, FACET_LOADER: 'html-export' }, signal: options.signal },
    }));
    const [program, css] = await Promise.all([
      readFile(join(facetRoot, 'document-program.js'), 'utf8'),
      readFile(join(facetRoot, 'document-styles.css'), 'utf8'),
    ]);
    return { program, css };
  } catch (error) {
    if (error instanceof LowPriorityProcessError && error.stderr.length) throw new Error(error.stderr.toString().trim(), { cause: error });
    throw error;
  } finally {
    rmSync(buildRoot, { recursive: true, force: true });
  }
}

/** Read the dev server's stdout until the FACET_DEV_URL handshake line appears. */
function readHandshake(proc: ChildProcess, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      fn();
    };

    const abort = () => {
      try {
        if (!proc.kill('SIGKILL')) finish(() => reject(new Error('Could not stop Vite dev server on cancellation')));
      } catch (error) {
        finish(() => reject(error));
      }
    };

    const timer = setTimeout(() => {
      finish(() => {
        try { proc.kill(); } catch { /* best effort */ }
        reject(new Error('Vite dev server failed to start within timeout (no FACET_DEV_URL handshake)'));
      });
    }, STARTUP_TIMEOUT_MS);

    proc.stdout?.setEncoding('utf-8');
    proc.stdout?.on('data', (chunk: string) => {
      buffer += chunk;
      const line = buffer.split('\n').find((l) => l.startsWith(HANDSHAKE_PREFIX));
      if (line) finish(() => resolve(line.slice(HANDSHAKE_PREFIX.length).trim()));
    });
    proc.once('exit', () => {
      finish(() => reject(signal?.aborted ? signal.reason : new Error('Vite dev server exited before emitting FACET_DEV_URL handshake')));
    });
    proc.once('error', (err) => finish(() => reject(err)));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
