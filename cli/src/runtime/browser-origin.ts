import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { extname, join } from 'node:path';
import { createPackageHandler } from '@flanksource/page-runtime/dev';
import { publishPackage } from '@flanksource/page-runtime/publication';
import { playgroundAssets, readStaticFile } from '../server/playground-assets.js';
import { sharedRuntimeCacheRoot } from './workspace.js';
import { resolveRuntimeChain } from './chain.js';
import { packagedBrowserPackages, upstreamOrigin, upstreamRegistry } from './browser-packages.js';

export interface BrowserOrigin {
  origin: string;
  mountSources(files: ReadonlyMap<string, Buffer>): { url: string; dispose: () => void };
  close(): Promise<void>;
}

const SOURCE_TYPES: Record<string, string> = {
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.apng': 'image/apng', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

export async function startBrowserOrigin(options: {
  hostOrigin: string;
  themeRoots?: string[];
  publishedThemes?: Array<{ sourceRoot: string; package: string; build: string }>;
  renderJobs?: true;
}): Promise<BrowserOrigin> {
  const host = new URL(options.hostOrigin);
  if (host.origin !== options.hostOrigin || !['http:', 'https:'].includes(host.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(host.hostname)) throw new Error('Automatic browser runtime requires an exact loopback origin; configure a hosted runtime origin for remote playgrounds');
  const { runtimeDir } = await playgroundAssets();
  const installed = await packagedBrowserPackages((await resolveRuntimeChain()).roots);
  for (const root of options.themeRoots ?? []) await publishPackage({ libraryDir: root });
  const roots = [...new Set([
    ...(options.themeRoots ?? []),
    ...(options.publishedThemes ?? []).map(theme => theme.sourceRoot),
  ])];
  const packages = roots.length ? await createPackageHandler({ packages: roots, upstreamRegistry, upstreamOrigin, stateDir: join(sharedRuntimeCacheRoot(), 'browser-packages') }) : undefined;
  const publication = packages?.current();
  for (const theme of options.publishedThemes ?? []) {
    if (publication?.packages[theme.package]?.build !== theme.build) {
      packages?.close();
      throw new Error(`Theme ${theme.package} was rebuilt while opening the browser runtime. Open the preview again.`);
    }
  }
  const managed = { ...installed?.managed, ...Object.fromEntries(Object.entries(publication?.packages ?? {}).map(([name, entry]) => [name, entry.version])) };
  const generation = `/_generations/${publication?.revision}`;
  const sources = new Map<string, ReadonlyMap<string, Buffer>>();
  let origin: string;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405).end(); return; }
    const source = /^\/_render-source\/([a-f0-9-]+)\/(.+)$/.exec(path);
    if (source) {
      let name: string;
      try { name = decodeURIComponent(source[2]!); }
      catch { response.writeHead(400).end(); return; }
      const bytes = sources.get(source[1]!)?.get(name);
      if (!bytes) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'content-type': SOURCE_TYPES[extname(name)] ?? 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : bytes);
      return;
    }
    if (path === '/profile.json') {
      const packageOrigin = `${origin}${installed ? '/_packages' : generation}`;
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ runtimeDomain: '127.0.0.1', embedders: [host.origin], packageOrigin, registry: packageOrigin, managed, ...(installed ? { runtimeExports: true } : {}), ...(options.renderJobs ? { renderJobs: true } : {}), policy: { dependencies: 'any' }, minReleaseAgeDays: 0, network: { allow: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*'] }, csp: { add: { 'style-src': ['https://fonts.googleapis.com'], 'font-src': ["'self'", 'data:', 'https://fonts.gstatic.com'] } }, links: 'deny', sources: ['host'], readinessTimeoutMs: 30000 }));
      return;
    }
    if (installed && path === '/runtime-exports.json') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=31536000, immutable' });
      response.end(request.method === 'HEAD' ? undefined : JSON.stringify(installed.catalog));
      return;
    }
    if (installed && path.startsWith('/_packages/')) {
      const suffix = path.slice('/_packages'.length);
      let file: string;
      try { file = decodeURIComponent(suffix); }
      catch { response.writeHead(400).end('Invalid browser package encoding'); return; }
      const external = packages && (() => {
        request.url = `${generation}${suffix}${url.search}`;
        return packages.handle(request, response);
      });
      void installed.serve(request, response, { path: file, query: url.search, external });
      return;
    }
    if (packages && path.startsWith('/_generations/')) { void packages.handle(request, response); return; }
    let file: string;
    try { file = path.startsWith('/frame/') ? 'bootstrap.html' : decodeURIComponent(path.slice(1)); }
    catch { response.writeHead(400).end('Invalid browser runtime asset encoding'); return; }
    void readStaticFile(runtimeDir, file).then(asset => {
      if (!asset) { response.writeHead(404).end('Browser runtime asset not found'); return; }
      response.writeHead(200, { 'content-type': asset.contentType, 'cache-control': 'no-cache', ...(file === 'sw.js' ? { 'service-worker-allowed': '/frame/' } : {}) });
      response.end(request.method === 'HEAD' ? undefined : asset.bytes);
    }, error => { response.writeHead(500).end(String(error)); });
  });
  try { await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); }); }
  catch (error) { packages?.close(); throw error; }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Browser runtime did not bind a TCP port');
  origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    mountSources(files) {
      if (!options.renderJobs) throw new Error('Server render source access is disabled');
      const key = randomUUID();
      sources.set(key, files);
      return { url: `${origin}/_render-source/${key}`, dispose: () => { sources.delete(key); } };
    },
    close: async () => { sources.clear(); packages?.close(); server.closeAllConnections(); await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done())); },
  };
}

