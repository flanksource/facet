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
import { join, resolve } from 'node:path';
import { Logger } from '../utils/logger.js';
import { FacetDirectory } from '../builders/facet-directory.js';
import { compilationWorkspace } from '../runtime/workspace.js';
import { prepareModules } from './vite-builder.js';
import { selfExecBase } from '../utils/self-exec.js';
import { readRemarkFrontmatter } from '../utils/frontmatter.js';
import type { RedactPolicy } from '../builders/remark-config.js';
import { RenderTimings } from '../utils/performance.js';
import { LowPriorityProcessError, runLowPriority, spawnLowPriority } from '../utils/subprocess-priority.js';
import { selectedRuntime } from '../runtime/named.js';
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

export interface ViteServer {
  /** Base URL the template is served at, e.g. http://127.0.0.1:53124/ */
  url: string;
  /** Stop the dev server and release the port. */
  close: () => Promise<void>;
}

const HANDSHAKE_PREFIX = 'FACET_DEV_URL=';
const STARTUP_TIMEOUT_MS = 60_000;

async function prepareClientWorkspace(options: ViteServerOptions, mode: 'preview' | 'export') {
  options.signal?.throwIfAborted();
  const { templatePath, data, consumerRoot = process.cwd(), logger } = options;
  const timings = options.timings ?? new RenderTimings();
  const runtime = selectedRuntime();
  const buildRoot = join(compilationWorkspace({ consumerRoot, templatePath, skipModules: options.skipModules, redact: options.redact, invalidate: options.clearCache, runtime: runtime && `${runtime.id}:${runtime.root}` }), 'live', randomUUID());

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

    return { facetRoot: realpathSync(facetDir.getFacetRoot()), buildRoot };
  } catch (error) { rmSync(buildRoot, { recursive: true, force: true }); throw error; }
}

/** Start a Vite dev server serving the template. Caller MUST await `close()`. */
export async function startViteServer(options: ViteServerOptions): Promise<ViteServer> {
  const { logger } = options;
  const timings = options.timings ?? new RenderTimings();
  const { facetRoot, buildRoot } = await prepareClientWorkspace({ ...options, timings }, 'preview');
  try {
    logger.info('Starting Vite dev server for live render...');
    const { proc, url } = await timings.measure('vite', async () => {
      const [cmd, ...baseArgs] = selfExecBase();
      const proc = spawnLowPriority({
        command: cmd,
        args: [...baseArgs, `--facet-root=${facetRoot}`],
        options: {
          cwd: facetRoot,
          env: { ...process.env, FACET_LOADER: 'dev' },
          stdio: ['ignore', 'pipe', 'inherit'],
        },
      });
      return { proc, url: await readHandshake(proc, options.signal) };
    });
    logger.debug(`Vite dev server ready at ${url}`);

    return {
      url,
      close: async () => {
        try {
          if (proc.exitCode === null && proc.signalCode === null) {
            proc.kill();
            await Promise.race([
              once(proc, 'exit'),
              new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
            ]);
            if (proc.exitCode === null && proc.signalCode === null) {
              proc.kill('SIGKILL');
              await once(proc, 'exit');
            }
          }
        } catch (err) {
          logger.warn(`Failed to stop Vite dev server: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (proc.exitCode !== null || proc.signalCode !== null) rmSync(buildRoot, { recursive: true, force: true });
      },
    };
  } catch (error) { rmSync(buildRoot, { recursive: true, force: true }); throw error; }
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
