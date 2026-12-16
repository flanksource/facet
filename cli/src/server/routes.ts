import { markdownVersion } from '../markdown/policy.js';
import { discoverThemes, themeFingerprint } from '../builders/themes.js';
import type { WorkspaceThemes } from './workspace-themes.js';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';

import { injectFontScale } from '../utils/font-size.js';
import { injectCustomCss } from '../utils/custom-css.js';
import { showSlideNotes } from '../utils/slide-notes.js';
import { officeLayout } from '../office/layout.js';
import { pageSizeLayout, pdfSnapshotLayout } from '../utils/page-size-layout.js';
import { PDF_LAYOUT_VERSION, renderBinary } from './render-binary.js';
import { renderPageRuntimePDF } from './page-runtime-pdf.js';
import { buildLiveHTML } from '../generators/html.js';
import { hasMermaidCodeBlocks, renderBrowserHTML } from '../utils/browser-html.js';
import { Logger } from '../utils/logger.js';
import { RenderTimings } from '../utils/performance.js';
import { waitForAbortable } from '../utils/abort-lock.js';
import type { ServerConfig } from './config.js';
import { RenderError, errorResponse } from './errors.js';
import {
  cleanupTempDir,
  injectHeaderFooter,
  renderHTML,
  renderHTMLStreamed,
  resolveTemplateSource,
  respondWithOutput,
  type ResolvedSource,
} from './render-pipeline.js';
import { computeCacheKey, RenderCache } from './render-cache.js';
import { RenderProgress } from './render-stream.js';
import { parseRenderRequest, validateRequestModuleMode, type ParsedRenderRequest } from './request.js';
import { VERSION } from '../version-generated.js';
import { activeRuntimeIdentity, withRuntimeChain } from '../runtime/chain.js';
import type { S3Uploader } from './s3.js';
import type { TemplateInfo } from './templates.js';
import type { WorkerPool } from './worker-pool.js';
import {
  renderContentTypeMetadata,
  renderFormatMetadata,
  type RenderFormatMetadata,
} from './render-format.js';

export function handleResultsRoute(id: string, cache: RenderCache, request?: Request): Response {
  const cached = cache.lookup(id);
  if (!cached) {
    return Response.json(
      { error: { code: 'NOT_FOUND', message: 'Result not found or expired' } },
      { status: 404 },
    );
  }
  // The id already identifies the render inputs, so it doubles as the validator.
  const etag = `"${id}"`;
  // Deliberately revalidate rather than `immutable`: an entry can be evicted and
  // re-rendered under floating dependency ranges, producing different bytes at
  // the same id. The ETag keeps repeat loads cheap without pinning stale output.
  const cacheHeaders = {
    etag,
    'cache-control': 'private, no-cache',
    'server-timing': 'cache;desc="hit"',
  };
  if (request?.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: cacheHeaders });
  }
  const metadata = renderContentTypeMetadata(cached.contentType);
  const stream = Readable.toWeb(createReadStream(cached.file)) as ReadableStream<Uint8Array>;
  return new Response(stream, {
    headers: {
      ...cacheHeaders,
      'content-type': cached.contentType,
      'content-length': String(cached.size),
      'content-disposition': `inline; filename="render.${metadata.extension}"`,
    },
  });
}

export function handleHealthz(pool: WorkerPool, extra?: Record<string, unknown>): Response {
  const memory = process.memoryUsage();
  return Response.json({
    status: 'ok',
    ...extra,
    workers: pool.stats(),
    memory: {
      rssMb: Number((memory.rss / 1024 / 1024).toFixed(1)),
      heapUsedMb: Number((memory.heapUsed / 1024 / 1024).toFixed(1)),
      externalMb: Number((memory.external / 1024 / 1024).toFixed(1)),
      arrayBuffersMb: Number((memory.arrayBuffers / 1024 / 1024).toFixed(1)),
    },
  });
}

export function handleTemplates(templates: TemplateInfo[]): Response {
  return Response.json(
    templates.map((template) => ({
      name: template.name,
      entryFile: template.entryFile,
      description: template.description,
      hasSchema: !!template.schema,
    })),
  );
}

async function resolveRenderTheme(parsed: ParsedRenderRequest, config: ServerConfig, workspace?: WorkspaceThemes): Promise<void> {
  parsed.theme ??= config.theme;
  const id = parsed.theme;
  if (!id || id === 'facet') return;
  const pageRuntime = config.pdfRenderer === 'page-runtime' && parsed.format === 'pdf';
  const local = workspace?.list().find(theme => theme.id === id);
  if (workspace && local) {
    const built = await workspace.published(local);
    if (!built) throw new RenderError('INVALID_REQUEST', `Build the workspace theme ${id} in Theme editor first`, 409);
    if (parsed.htmlMode === 'linked' || parsed.htmlMode === 'bundle') {
      throw new RenderError('INVALID_REQUEST', 'Install or publish the built theme for linked or bundled HTML exports', 400);
    }
    parsed.workspaceTheme = built;
  }
  if (parsed.source.kind === 'inline' && !pageRuntime) {
    const selected = parsed.workspaceTheme ?? discoverThemes(process.cwd()).find(theme => theme.id === id);
    if (selected) parsed.dependencies = { ...parsed.dependencies, [selected.package]: 'file:' + selected.root };
  }
}

export async function handleRender(
  request: Request,
  config: ServerConfig,
  pool: WorkerPool,
  templates: TemplateInfo[],
  cache: RenderCache,
  s3?: S3Uploader,
  workspace?: WorkspaceThemes,
): Promise<Response> {
  const logger = new Logger(config.verbose);
  const timings = new RenderTimings();
  let parsed: ParsedRenderRequest;
  try {
    parsed = await parseRenderRequest(request, config.maxUploadSize, { projectPaths: !!config.socket });
    await resolveRenderTheme(parsed, config, workspace);
    validateRequestModuleMode(parsed, config.skipModules);
  } catch (error) {
    return errorResponse(error);
  }

  const renderTimeout = parsed.timeoutMs ?? config.renderTimeout;
  const timeout = new AbortController();
  const signal = AbortSignal.any([request.signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(new RenderError('RENDER_TIMEOUT', `Render timed out after ${renderTimeout}ms`, 504)), renderTimeout);

  try {
    signal.throwIfAborted();
    const render = withRuntimeChain(() => doRender({ parsed, config, pool, templates, cache, s3, logger, timings, signal }));
    return addServerTiming(await waitForAbortable(render, signal), timings);
  } catch (error) {
    return addServerTiming(errorResponse(error), timings);
  } finally {
    clearTimeout(timer);
  }
}

function addServerTiming(response: Response, timings: RenderTimings): Response {
  const header = timings.toServerTiming();
  if (header) response.headers.set('server-timing', header);
  return response;
}

export function handleRenderStream(
  request: Request,
  config: ServerConfig,
  pool: WorkerPool,
  templates: TemplateInfo[],
  cache: RenderCache,
  s3?: S3Uploader,
  workspace?: WorkspaceThemes,
): Response {
  const { progress, stream } = RenderProgress.create();
  const timings = new RenderTimings();

  (async () => {
    const logger = new Logger(config.verbose);
    let parsed: ParsedRenderRequest;
    try {
      progress.emit('parsing', 'Parsing request...');
      parsed = await parseRenderRequest(request, config.maxUploadSize, { projectPaths: !!config.socket });
      if (parsed.htmlMode === 'bundle') throw new RenderError('INVALID_REQUEST', 'Bundled HTML is available on /render', 400);
      await resolveRenderTheme(parsed, config, workspace);
      validateRequestModuleMode(parsed, config.skipModules);
    } catch (error) {
      progress.emitError(error instanceof RenderError ? error.message : String(error));
      progress.close();
      return;
    }

    const renderTimeout = parsed.timeoutMs ?? config.renderTimeout;
    const deadline = new AbortController();
    const signal = AbortSignal.any([deadline.signal, request.signal]);
    const timeout = setTimeout(() => {
      deadline.abort(new RenderError('RENDER_TIMEOUT', `Render timed out after ${renderTimeout}ms`, 504));
      progress.emitError(`Render timed out after ${renderTimeout}ms`);
      progress.close();
    }, renderTimeout);

    try {
      await withRuntimeChain(async () => {
        signal.throwIfAborted();
        if (parsed.output === 's3') {
          progress.emit('building', 'Rendering for S3...');
          const response = await doRender({ parsed, config, pool, templates, cache, s3, logger, timings, signal });
          const result = await response.json() as { presignedUrl: string };
          signal.throwIfAborted();
          progress.emitResult(renderFormatMetadata(parsed.format).contentType, '', result.presignedUrl, timings.entries());
          progress.emit('done', 'Upload complete');
          return;
        }
        const pageRuntime = config.pdfRenderer === 'page-runtime' && parsed.format === 'pdf';
        const cacheKey = cacheKeyForRequest(parsed, config, await activeRuntimeIdentity());
        const cacheable = isCacheable(parsed, pageRuntime);
        const lookupStartedAt = performance.now();
        const cached = cacheable && !pageRuntime ? cache.get(cacheKey) : undefined;
        if (cached) {
          timings.record('cache-hit', performance.now() - lookupStartedAt);
          progress.emit('done', 'Cache hit');
          const metadata = renderContentTypeMetadata(cached.contentType);
          progress.emitResult(
            cached.contentType,
            metadata.binary ? '' : cached.data.toString('utf-8'),
            `/results/${cacheKey}`,
            timings.entries(),
          );
          return;
        }

        if (pageRuntime) {
          const result = await renderPageRuntimePDF({ parsed, config, pool, templates, cache, logger, progress, timings, signal, resultKey: key => cacheable ? key : freshResultKey() });
          signal.throwIfAborted();
          progress.emitResult('application/pdf', '', `/results/${result.key}`, timings.entries());
          progress.emit('done', 'Render complete');
          return;
        }
        const result = await doRenderStreamed({ parsed, config, pool, templates, s3, logger, progress, timings, signal });
        signal.throwIfAborted();
        const data = typeof result.content === 'string'
          ? Buffer.from(result.content)
          : Buffer.from(result.content);
        const storageKey = parsed.htmlMode === 'linked' ? undefined : cacheable ? cacheKey : freshResultKey();
        if (storageKey) cache.set(storageKey, result.metadata.contentType, data);
        progress.emitResult(
          result.metadata.contentType,
          result.metadata.binary ? '' : data.toString('utf-8'),
          storageKey ? `/results/${storageKey}` : '',
          timings.entries(),
        );
        progress.emit('done', 'Render complete');
      });
    } catch (error) {
      if (signal.aborted) return;
      clearTimeout(timeout);
      const message = error instanceof RenderError
        ? error.message
        : error instanceof Error ? error.message : String(error);
      progress.emitError(message);
    } finally {
      clearTimeout(timeout);
      progress.close();
    }
  })();

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'connection': 'keep-alive',
      'access-control-allow-origin': '*',
    },
  });
}

/** `runtime` identifies the runtimes the render uses (see `activeRuntimeIdentity`). */
export function cacheKeyForRequest(parsed: ParsedRenderRequest, config: ServerConfig, runtime: string): string {
  return computeCacheKey({
    facetVersion: VERSION,
    runtime,
    moduleMode: config.skipModules ? 'skip' : 'project',
    source: parsed.source,
    data: parsed.data,
    dependencies: parsed.dependencies,
    headerCode: parsed.headerCode,
    footerCode: parsed.footerCode,
    css: parsed.css,
    theme: parsed.theme ?? config.theme,
    themeFingerprint: parsed.workspaceTheme?.build ?? themeFingerprint(process.cwd(), parsed.theme ?? config.theme),
    format: parsed.format,
    pdfLayoutVersion: parsed.format === 'pdf' ? PDF_LAYOUT_VERSION : undefined,
    pdfOptions: parsed.pdfOptions,
    encryption: parsed.encryption,
    signature: parsed.signature,
    pngOptions: parsed.pngOptions,
    live: parsed.live,
    postProcessCss: parsed.postProcessCss,
    // Without this, two audiences of the same document share a cache entry and
    // serve each other's bytes — a classification leak, not a stale render.
    redact: parsed.redact,
    // Reaches html and png as well as pdf (injectFontScale), so it must key the
    // render even when it did not arrive via pdfOptions.
    fontSize: parsed.fontSize,
    embedFormat: parsed.embedFormat,
    embedSize: parsed.embedSize,
    markdownVersion: parsed.format === 'gfm' || parsed.format === 'gfm-azure-devops' ? markdownVersion : undefined,
    markdownStyle: parsed.markdownStyle,
    pageSizeOverride: parsed.pageSizeOverride,
    htmlMode: parsed.htmlMode,
    htmlRuntimeOrigin: parsed.htmlRuntimeOrigin,
    htmlCssScope: parsed.htmlCssScope,
  });
}

/**
 * A signed PDF embeds the signing time (and, with a TSA, a fresh timestamp
 * token), so its bytes are not a function of its inputs. Caching one replays
 * the original timestamp on every later render, so these bypass the cache.
 * Only the PDF path applies the signature.
 */
/** `contentKeyed`: the renderer keys results by the template's content (page runtime), not by the request's source field. */
function isCacheable(parsed: ParsedRenderRequest, contentKeyed: boolean): boolean {
  // A project path names files that change on disk between requests.
  if (parsed.source.kind === 'path' && !contentKeyed) return false;
  return !(parsed.signature && parsed.format === 'pdf') && parsed.htmlMode !== 'linked' && parsed.htmlMode !== 'bundle';
}

/**
 * Result id for a render that must not be reused. It still lands in the cache
 * so /results can serve and eventually evict it, but no later request can
 * derive this id, and its ETag differs from the previous render's.
 * Matches the 16-hex shape the /results route accepts.
 */
function freshResultKey(): string {
  return randomBytes(8).toString('hex');
}

interface RenderOptions {
  parsed: ParsedRenderRequest;
  config: ServerConfig;
  pool: WorkerPool;
  templates: TemplateInfo[];
  s3?: S3Uploader;
  logger: Logger;
  timings: RenderTimings;
  signal?: AbortSignal;
}

function snapshotLayout(parsed: ParsedRenderRequest) {
  if (parsed.format === 'docx' || parsed.format === 'pptx') return officeLayout(parsed.format, parsed.fontSize);
  if (parsed.format === 'pdf') return pdfSnapshotLayout({ override: parsed.pageSizeOverride, defaultSize: parsed.pdfOptions?.defaultPageSize, landscape: parsed.pdfOptions?.landscape });
  return pageSizeLayout(parsed.pageSizeOverride);
}

interface DirectRenderOptions extends RenderOptions {
  cache: RenderCache;
}

async function liveExport(options: RenderOptions, resolved: ResolvedSource) {
  const { parsed, config, logger, timings, signal } = options;
  if (parsed.redact) {
    throw new RenderError('INVALID_REQUEST', 'Use inline HTML for redacted exports. Live HTML embeds the template and all input data.', 400);
  }
  if (parsed.headerCode || parsed.footerCode) throw new RenderError('INVALID_REQUEST', 'Use inline HTML for request-level header and footer code', 400);
  return buildLiveHTML({
    templatePath: resolved.entryFile, consumerRoot: resolved.consumerRoot, data: parsed.data,
    outputName: parsed.filename?.replace(/\.html$/i, '') ?? resolved.templateName,
    htmlMode: parsed.htmlMode, htmlRuntimeOrigin: parsed.htmlRuntimeOrigin, cssScope: parsed.htmlCssScope,
    logger, timings, signal, showSlideNotes: true, fontSize: parsed.fontSize, css: parsed.css,
    dependencies: parsed.dependencies, maxBytes: config.maxUploadSize, postProcessCss: parsed.postProcessCss,
    pageSizeOverride: parsed.pageSizeOverride, theme: parsed.theme ?? config.theme, sandbox: config.sandbox, skipModules: config.skipModules,
  });
}

async function materializeBrowserHTML(html: string, pool: WorkerPool, logger: Logger, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (!hasMermaidCodeBlocks(html)) return html;

  const worker = await pool.acquire(signal);
  const abort = () => { void worker.browser.close().catch((error: unknown) => logger.warn(`Failed to stop browser: ${String(error)}`)); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  let healthy = true;
  try {
    const result = await renderBrowserHTML({ html, browser: worker.browser });
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    healthy = worker.browser.connected;
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    await pool.release(worker, healthy && !signal?.aborted);
  }
}

async function doRender(options: DirectRenderOptions): Promise<Response> {
  const { parsed, config, pool, templates, cache, s3, logger, timings, signal } = options;
  signal?.throwIfAborted();
  if (config.pdfRenderer === 'page-runtime' && parsed.format === 'pdf') {
    const result = await renderPageRuntimePDF({ parsed, config, pool, templates, cache, logger, timings, signal: signal ?? new AbortController().signal, resultKey: key => isCacheable(parsed, true) ? key : freshResultKey() });
    if (parsed.output === 's3') return respondWithOutput({ content: result.content, contentType: 'application/pdf', extension: 'pdf', templateName: result.templateName, parsed, s3, logger });
    return Response.json({ url: `/results/${result.key}` });
  }
  const cacheKey = cacheKeyForRequest(parsed, config, await activeRuntimeIdentity());
  const cacheable = isCacheable(parsed, false);
  if (cacheable && parsed.output === 's3') {
    const hit = cache.get(cacheKey);
    if (hit) {
      const { extension } = renderContentTypeMetadata(hit.contentType);
      const templateName = parsed.source.kind === 'local' ? parsed.source.name : 'render';
      return respondWithOutput({ content: hit.data, contentType: hit.contentType, extension, templateName, parsed, s3, logger });
    }
  }
  const cached = cacheable && parsed.output !== 's3' ? cache.lookup(cacheKey) : undefined;
  if (cached) {
    const metadata = renderContentTypeMetadata(cached.contentType);
    if (metadata.binary) {
      return Response.json({ url: `/results/${cacheKey}` });
    }
    const stream = Readable.toWeb(createReadStream(cached.file)) as ReadableStream<Uint8Array>;
    return new Response(stream, {
      headers: {
        'content-type': cached.contentType,
        'content-length': String(cached.size),
        'content-disposition': `inline; filename="render.${metadata.extension}"`,
      },
    });
  }

  let tempDir: string | undefined;
  let archiveCleanup: (() => void) | undefined;
  try {
    const resolved = await resolveTemplateSource(parsed, templates, config);
    tempDir = resolved.tempDir;
    archiveCleanup = resolved.archiveCleanup;
    signal?.throwIfAborted();

    if (parsed.htmlMode === 'linked' || parsed.htmlMode === 'bundle') {
      const artifact = await liveExport(options, resolved);
      if (artifact.script !== undefined) return Response.json(artifact);
      return respondWithOutput({ content: artifact.html, contentType: 'text/html', extension: 'html', templateName: resolved.templateName, parsed, s3, logger });
    }

    let html = await renderHTML({
      consumerRoot: resolved.consumerRoot,
      entryFile: resolved.entryFile,
      data: parsed.data,
      theme: parsed.theme ?? config.theme,
      themeOverrides: { header: !!parsed.headerCode, footer: !!parsed.footerCode },
      logger,
      sandbox: config.sandbox,
      persistentLoader: config.persistentSsr,
      timings,
      live: parsed.live,
      postProcessCss: parsed.postProcessCss,
      skipModules: config.skipModules,
      signal,
      redact: parsed.redact,
      pngOptions: parsed.pngOptions,
      layout: snapshotLayout(parsed),
    });
    signal?.throwIfAborted();
    html = await injectHeaderFooter({
      html,
      parsed,
      consumerRoot: resolved.consumerRoot,
      logger,
      persistentLoader: config.persistentSsr,
      timings,
      skipModules: config.skipModules,
      signal,
    });
    signal?.throwIfAborted();
    // Once, ahead of the format branch, so html, png and pdf all carry it.
    html = injectCustomCss(injectFontScale(html, parsed.fontSize), parsed.css);

    if (parsed.format === 'html') {
      html = showSlideNotes(await materializeBrowserHTML(html, pool, logger, signal));
      cache.set(cacheKey, 'text/html', Buffer.from(html));
      return respondWithOutput({
        content: html,
        contentType: 'text/html',
        extension: 'html',
        templateName: resolved.templateName,
        parsed,
        s3,
        logger,
      });
    }

    const metadata = renderFormatMetadata(parsed.format);
    const worker = await pool.acquire(signal);
    const abort = () => { void worker.browser.close().catch((error: unknown) => logger.warn(`Failed to stop browser: ${String(error)}`)); };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    let workerHealthy = true;
    try {
      signal?.throwIfAborted();
      const output = await renderBinary({ browser: worker.browser, html, parsed, timings, logger, entryFile: resolved.entryFile, consumerRoot: resolved.consumerRoot });
      signal?.throwIfAborted();
      const storageKey = cacheable ? cacheKey : freshResultKey();
      cache.set(storageKey, metadata.contentType, output);
      if (parsed.output === 's3') {
        return respondWithOutput({
          content: output,
          contentType: metadata.contentType,
          extension: metadata.extension,
          templateName: resolved.templateName,
          parsed,
          s3,
          logger,
        });
      }
      return Response.json({ url: `/results/${storageKey}` });
    } catch (error) {
      workerHealthy = worker.browser.connected;
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      await pool.release(worker, workerHealthy && !signal?.aborted);
    }
  } finally {
    archiveCleanup?.();
    if (tempDir) cleanupTempDir(tempDir);
  }
}

interface StreamRenderOptions extends RenderOptions {
  progress: RenderProgress;
}

interface RenderArtifact {
  content: string | Buffer;
  metadata: RenderFormatMetadata;
}

async function doRenderStreamed(options: StreamRenderOptions): Promise<RenderArtifact> {
  const { parsed, config, pool, templates, signal, logger, progress, timings } = options;
  let tempDir: string | undefined;
  let archiveCleanup: (() => void) | undefined;
  try {
    progress.emit('resolving', `Resolving template (${parsed.source.kind})...`);
    const resolved = await resolveTemplateSource(parsed, templates, config);
    tempDir = resolved.tempDir;
    archiveCleanup = resolved.archiveCleanup;

    if (parsed.htmlMode === 'linked') {
      progress.emit('building', 'Building the live HTML document...');
      const { html } = await liveExport(options, resolved);
      return { content: html, metadata: renderFormatMetadata('html') };
    }

    progress.emit('building', 'Building template with Vite SSR...');
    let html = await renderHTMLStreamed({
      consumerRoot: resolved.consumerRoot,
      entryFile: resolved.entryFile,
      data: parsed.data,
      theme: parsed.theme ?? config.theme,
      themeOverrides: { header: !!parsed.headerCode, footer: !!parsed.footerCode },
      logger,
      progress,
      persistentLoader: config.persistentSsr,
      timings,
      live: parsed.live,
      postProcessCss: parsed.postProcessCss,
      skipModules: config.skipModules,
      redact: parsed.redact,
      pngOptions: parsed.pngOptions,
      layout: snapshotLayout(parsed),
    });
    html = await injectHeaderFooter({
      html,
      parsed,
      consumerRoot: resolved.consumerRoot,
      logger,
      progress,
      persistentLoader: config.persistentSsr,
      timings,
      skipModules: config.skipModules,
    });
    // Once, ahead of the format branch, so html, png and pdf all carry it.
    html = injectCustomCss(injectFontScale(html, parsed.fontSize), parsed.css);
    if (parsed.format === 'html') {
      html = showSlideNotes(await materializeBrowserHTML(html, pool, logger, signal));
      progress.emit('done', 'HTML render complete');
      return {
        content: html,
        metadata: renderFormatMetadata('html'),
      };
    }

    const metadata = renderFormatMetadata(parsed.format);
    const stage = `rendering-${parsed.format}` as const;
    progress.emit(stage, 'Acquiring browser worker...');
    const worker = await pool.acquire(signal);
    const abort = () => { void worker.browser.close().catch((error: unknown) => logger.warn(`Failed to stop browser: ${String(error)}`)); };
    signal?.addEventListener('abort', abort, { once: true });
    let workerHealthy = true;
    try {
      signal?.throwIfAborted();
      const output = await renderBinary({ browser: worker.browser, html, parsed, timings, logger, entryFile: resolved.entryFile, progress, consumerRoot: resolved.consumerRoot });
      signal?.throwIfAborted();
      return { content: output, metadata };
    } catch (error) {
      workerHealthy = worker.browser.connected;
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      await pool.release(worker, workerHealthy && !signal?.aborted);
    }
  } finally {
    archiveCleanup?.();
    if (tempDir) cleanupTempDir(tempDir);
  }
}
