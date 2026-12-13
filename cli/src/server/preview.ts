import { discoverThemes } from '../builders/themes.js';
import { serverCacheDirectory } from '../runtime/workspace.js';
import { resolve } from 'path';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { Logger } from '../utils/logger.js';
import { loadConfig, type ServerCLIFlags, type ServerConfig } from './config.js';
import { checkAuth } from './auth.js';
import { errorResponse } from './errors.js';
import { WorkerPool } from './worker-pool.js';
import { shutdownPersistentSsrLoaders, withPersistentSsrLoaderOwner } from '../bundler/ssr-pool.js';
import { discoverTemplates, type TemplateInfo } from './templates.js';
import { S3Uploader } from './s3.js';
import { handleHealthz, handleTemplates, handleRender, handleRenderStream, handleResultsRoute } from './routes.js';
import {
  handleFillPdf,
  handleFillSamples,
  handleFillSampleSchema,
  handleFillSampleData,
  handlePlaygroundForm,
  PLAYGROUND_FORM_PREFIX,
} from './routes-fill.js';
import { playgroundHtml } from './playground-html.js';
import { RenderCache } from './render-cache.js';
import { facetTypes } from './facet-types.js';
import { readFileSync } from 'fs';
import { assetPath } from '../utils/assets.js';
import { installedRuntime } from '../runtime/installed.js';
import { requestAbortSignal } from './request-abort.js';
import { startBrowserOrigin, type BrowserOrigin } from '../runtime/browser-origin.js';
import { startPageRuntimeHost } from './page-runtime-worker.js';
import { documentRuntime } from '../generators/html-artifact.js';
import { WorkspaceThemes } from './workspace-themes.js';
import { handleWorkspaceThemes } from './workspace-theme-routes.js';
import { idleTracker, isSocketApiRoute, listenOnSocket, prepareSocket, publishSocket, unpublishSocket } from './socket-listener.js';

const facetVersion: string = JSON.parse(readFileSync(assetPath('package.json'), 'utf-8')).version;
const openapiSpec: string = readFileSync(assetPath('openapi.yaml'), 'utf-8');

export interface ServerHandle {
  /** 0 for a socket server. */
  port: number;
  url: string;
  stop: () => Promise<void>;
  /** Settles once the server has stopped, whether by stop() or by its idle timeout. */
  stopped: Promise<void>;
}

export async function createServer(config: ServerConfig): Promise<ServerHandle> {
  const logger = new Logger(config.verbose);
  const ssrLoaderOwner = {};
  const browserOrigins = new Map<string, Promise<BrowserOrigin>>();
  const workspaceOrigins = new Map<string, { build: string; runtime: Promise<BrowserOrigin> }>();
  const themeWorkspace = config.themesDir ? new WorkspaceThemes(resolve(config.themesDir)) : undefined;
  if (themeWorkspace && config.skipModules) throw new Error('--themes-dir requires project modules; omit --skip-modules');
  let htmlRuntime: Awaited<ReturnType<typeof documentRuntime>> | undefined;

  if (config.skipModules) {
    await installedRuntime();
  }

  const templatesDir = resolve(process.cwd(), config.templatesDir);
  logger.info(`Templates directory: ${templatesDir}`);

  const templates = await discoverTemplates(templatesDir);
  logger.info(`Discovered ${templates.length} templates: ${templates.map((t: TemplateInfo) => t.name).join(', ') || '(none)'}`);

  if (config.pdfRenderer === 'page-runtime' && config.workers < 1) throw new Error('The page-runtime PDF renderer requires at least one worker');
  if (config.pdfRenderer === 'page-runtime' && config.sandbox) throw new Error('--sandbox configures the Node renderer; page-runtime PDF uses the Chromium sandbox');
  const runtimeHost = config.pdfRenderer === 'page-runtime' ? await startPageRuntimeHost() : undefined;
  const pool = new WorkerPool(config.workers, config.verbose, {
    ...(runtimeHost ? { initializePageRuntime: runtimeHost.initialize } : {}),
    maxRendersPerWorker: config.maxRendersPerWorker,
    maxQueueDepth: config.maxQueueDepth,
    maxWorkerAgeMs: config.maxWorkerAgeMs,
    maxWorkerRssMb: config.maxWorkerRssMb,
    acquireTimeoutMs: config.workerAcquireTimeoutMs,
  });
  try { await pool.start(); }
  catch (error) {
    await pool.shutdown();
    await runtimeHost?.close();
    throw error;
  }

  const s3 = config.s3 ? new S3Uploader(config.s3) : undefined;
  if (s3) logger.info(`S3 upload enabled: ${config.s3!.bucket}`);

  const cacheDir = serverCacheDirectory(config);
  const cache = new RenderCache(cacheDir, config.cacheMaxSize);
  logger.info(`Render cache: ${cacheDir}/render-cache (max ${(config.cacheMaxSize / 1048576).toFixed(0)}MB)`);

  async function handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (config.socket && !isSocketApiRoute(request.method, url.pathname)) {
      return Response.json({ error: { code: 'NOT_FOUND', message: 'A socket server serves only the render API' } }, { status: 404 });
    }
    const address = httpServer.address();
    const serverPort = typeof address === 'object' && address ? address.port : config.port;
    if (themeWorkspace && (!['localhost', '127.0.0.1'].includes(url.hostname) || (url.port || '80') !== String(serverPort))) {
      return new Response('Use the local Facet server address', { status: 403 });
    }

    if (url.pathname === '/' && request.method === 'GET') {
      return new Response(playgroundHtml(facetVersion, !!themeWorkspace), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/types' && request.method === 'GET') {
      return new Response(facetTypes, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }

    if (url.pathname === '/openapi.yaml' && request.method === 'GET') {
      return new Response(openapiSpec, { headers: { 'content-type': 'text/yaml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }

    if (url.pathname === '/healthz' && request.method === 'GET') {
      return handleHealthz(pool, config.socket ? { requests: idle.stats() } : undefined);
    }

    if (/^\/runtime-assets\/[a-f0-9]{64}\/page-runtime\.js$/.test(url.pathname) && ['GET', 'HEAD'].includes(request.method)) {
      htmlRuntime ??= await documentRuntime();
      if (htmlRuntime.path !== url.pathname) return new Response('Facet HTML runtime build not found', { status: 404 });
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(htmlRuntime.bytes), {
        headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*' },
      });
    }

    if (url.pathname.startsWith('/runtime-assets/browser/')) {
      const path = url.pathname.slice('/runtime-assets/browser'.length);
      if (!/^\/(?:profile\.json|runtime-exports\.json|_packages\/.+|_generations\/.+)$/.test(path)) return new Response('Runtime package route not found', { status: 404 });
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD', 'access-control-allow-private-network': 'true' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: cors });
      const key = 'document-runtime';
      let runtime = browserOrigins.get(key);
      if (!runtime) {
        runtime = startBrowserOrigin({ hostOrigin: 'http://127.0.0.1', themeRoots: discoverThemes(process.cwd()).map(theme => theme.root) });
        browserOrigins.set(key, runtime);
        void runtime.catch(() => { browserOrigins.delete(key); });
      }
      const resource = await fetch((await runtime).origin + path + url.search, { method: request.method, signal: request.signal, redirect: 'error' });
      const headers = new Headers(Object.entries(cors));
      for (const name of ['content-type', 'cache-control']) {
        const value = resource.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(resource.body, { status: resource.status, headers });
    }

    // Fill-PDF playground assets + samples are public, like the playground HTML.
    if (url.pathname.startsWith(PLAYGROUND_FORM_PREFIX) && ['GET', 'HEAD'].includes(request.method)) {
      return handlePlaygroundForm(request);
    }
    if (url.pathname === '/fill-pdf/samples' && request.method === 'GET') {
      return handleFillSamples();
    }
    const sampleMatch = url.pathname.match(/^\/fill-pdf\/samples\/([a-zA-Z0-9_-]+)\/(schema|data)$/);
    if (sampleMatch && request.method === 'GET') {
      return sampleMatch[2] === 'schema'
        ? handleFillSampleSchema(sampleMatch[1])
        : handleFillSampleData(sampleMatch[1]);
    }

    const authErr = checkAuth(request, config.apiKey);
    if (authErr) return errorResponse(authErr);

    if (themeWorkspace && /^\/workspace\/themes(?:\/|$)/.test(url.pathname)) return handleWorkspaceThemes(request, themeWorkspace, serverPort);
    if (url.pathname === '/themes' && request.method === 'GET') {
      const local = themeWorkspace?.list() ?? [];
      const installed = discoverThemes(process.cwd()).filter(theme => !local.some(other => other.id === theme.id));
      const built = await Promise.all(local.map(theme => themeWorkspace!.published(theme)));
      const themes = [{ id: 'facet', module: '@flanksource/facet/Theme' }, ...installed.map(({ id, module, package: name, version }) => ({ id, module, package: name, version })),
        ...built.flatMap(theme => theme ? [{ id: theme.id, module: theme.module, package: theme.package, version: theme.version, build: theme.build }] : [])];
      return Response.json({ default: config.theme ?? 'facet', themes }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/playground/runtime' && request.method === 'GET') {
      try {
        const theme = url.searchParams.get('theme') ?? 'facet';
        const key = url.origin + '/' + theme;
        const local = themeWorkspace?.list().find(item => item.id === theme);
        if (themeWorkspace && local) {
          const built = await themeWorkspace.published(local);
          if (!built) throw new Error(`Build the workspace theme ${theme} in Theme editor first`);
          let entry = workspaceOrigins.get(key);
          if (!entry || entry.build !== built.build) {
            const previous = entry;
            const runtime = startBrowserOrigin({ hostOrigin: url.origin, publishedThemes: [built] });
            entry = { build: built.build, runtime };
            workspaceOrigins.set(key, entry);
            void runtime.then(() => {
              void previous?.runtime.then(value => value.close()).catch(error => logger.warn(String(error)));
            }, () => {
              if (workspaceOrigins.get(key)?.runtime === runtime) {
                if (previous) workspaceOrigins.set(key, previous);
                else workspaceOrigins.delete(key);
              }
            });
          }
          return Response.json({ runtimeOrigin: (await entry.runtime).origin }, { headers: { 'cache-control': 'no-store' } });
        }
        const selected = discoverThemes(process.cwd()).find(item => item.id === theme);
        if (theme !== 'facet' && !selected) throw new Error('Unknown theme: ' + theme);
        let runtime = browserOrigins.get(key);
        if (!runtime) { runtime = startBrowserOrigin({ hostOrigin: url.origin, themeRoots: selected ? [selected.root] : [] }); browserOrigins.set(key, runtime); }
        return Response.json({ runtimeOrigin: (await runtime).origin });
      } catch (error) {
        browserOrigins.delete(url.origin + '/' + (url.searchParams.get('theme') ?? 'facet'));
        return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
      }
    }

    if (url.pathname === '/fill-pdf' && request.method === 'POST') {
      return handleFillPdf(request);
    }

    if (url.pathname === '/templates' && request.method === 'GET') {
      return handleTemplates(templates);
    }

    const resultsMatch = url.pathname.match(/^\/results\/([a-f0-9]{16})$/);
    if (resultsMatch && request.method === 'GET') {
      return handleResultsRoute(resultsMatch[1], cache, request);
    }

    if (url.pathname === '/render/stream' && request.method === 'POST') {
      return handleRenderStream(request, config, pool, templates, cache, s3, themeWorkspace);
    }

    if (url.pathname === '/render' && request.method === 'POST') {
      return handleRender(request, config, pool, templates, cache, s3, themeWorkspace);
    }

    return Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 });
  }

  let stopping: Promise<void> | undefined;
  let markStopped!: () => void;
  const stopped = new Promise<void>(resolveStopped => { markStopped = resolveStopped; });
  const stop = () => stopping ??= (async () => {
    idle.stop();
    await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
    if (config.socket) unpublishSocket(config.socket);
    await Promise.all([
      ...Array.from(browserOrigins.values(), async runtime => (await runtime).close()),
      ...Array.from(workspaceOrigins.values(), ({ runtime }) => runtime.then(value => value.close())),
      pool.shutdown(),
      runtimeHost?.close(),
      shutdownPersistentSsrLoaders(ssrLoaderOwner),
    ]);
    markStopped();
  })();
  const idle = idleTracker(config.socket ? config.idleTimeoutMs ?? 0 : 0, () => {
    logger.info(`Stopping after ${config.idleTimeoutMs}ms without a render request`);
    void stop().catch(error => logger.error(`Failed to stop idle server: ${error instanceof Error ? error.message : String(error)}`));
  });

  const httpServer = createHttpServer((req, res) => {
    const signal = requestAbortSignal(req, res);
    // Health probes (clients, `facet doctor`) must not keep an idle server alive.
    if (req.url !== '/healthz') {
      idle.begin();
      res.once('close', idle.end);
    }
    Promise.resolve()
      .then(() => nodeToWebRequest(req, signal))
      .then((request) => withPersistentSsrLoaderOwner(ssrLoaderOwner, () => handleRequest(request)))
      .then((response) => writeWebResponse(res, response))
      .catch((err) => {
        logger.error(`Request handler error: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal server error' } }));
      });
  });
  httpServer.requestTimeout = 120_000;

  // stop() may run while startup is still probing or binding; a listener bound after it must be closed here, since stop() already closed (or skipped) the server.
  const abortIfStopping = async () => {
    if (!stopping) return;
    if (httpServer.listening) await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
    throw new Error('Server was stopped during startup');
  };

  let port = 0;
  try {
    if (config.socket) {
      await prepareSocket(config.socket);
      await abortIfStopping();
      await listenOnSocket(httpServer, config.socket);
      await abortIfStopping();
      publishSocket(config.socket);
      idle.start();
    } else {
      port = await new Promise<number>((resolveListen, rejectListen) => {
        httpServer.once('error', rejectListen);
        // Bind all interfaces: Kubernetes probes and pod-network traffic reach the
        // server via the pod IP, not loopback.
        httpServer.listen(config.port, themeWorkspace ? '127.0.0.1' : undefined, () => {
          const addr = httpServer.address();
          resolveListen(typeof addr === 'object' && addr ? addr.port : config.port);
        });
      });
      await abortIfStopping();
    }
  } catch (error) {
    await stop();
    throw error;
  }

  const origin = config.socket ? `unix:${config.socket}` : `http://${themeWorkspace ? '127.0.0.1' : 'localhost'}:${port}`;
  logger.success(`Server listening on ${origin}`);

  return { port, url: origin, stop, stopped };
}

/** Adapt a node:http request into a Web Fetch Request the route handlers expect. */
function nodeToWebRequest(req: IncomingMessage, signal: AbortSignal): Request {
  const host = req.headers.host ?? 'localhost';
  const url = `http://${host}${req.url ?? '/'}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else headers.set(key, value);
  }

  const method = req.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';

  return new Request(url, {
    method,
    headers,
    signal,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
    // Required by undici when a streaming body is provided.
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit);
}

/** Write a Web Fetch Response (including a streaming body) to a node:http response. */
async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);

  if (!response.body) {
    res.end();
    return;
  }

  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    if (!res.write(chunk)) {
      await new Promise<void>(resolve => res.once('drain', resolve));
    }
  }
  res.end();
}

export async function startServer(flags: ServerCLIFlags): Promise<void> {
  const config = loadConfig(flags);
  const handle = await createServer(config);

  process.on('SIGTERM', () => void handle.stop());
  process.on('SIGINT', () => void handle.stop());
  await handle.stopped;
  process.exit(0);
}
