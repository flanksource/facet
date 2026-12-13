// Verifies the API server accepts connections on non-loopback interfaces,
// which Kubernetes probes and pod-network traffic require.
import { describe, it, expect, afterEach } from 'vitest';
import { networkInterfaces, tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type ServerHandle } from './preview.js';
import { socketFetch } from '../utils/socket-http.js';

function externalIPv4(): string | undefined {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) return addr.address;
    }
  }
  return undefined;
}

const ip = externalIPv4();

describe('server binding', () => {
  let handle: ServerHandle | undefined;
  let dir: string | undefined;

  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it.skipIf(!ip)('accepts connections on non-loopback interfaces', async () => {
    dir = mkdtempSync(join(tmpdir(), 'facet-serve-test-'));
    handle = await createServer({
      port: 0,
      templatesDir: dir,
      workers: 0,
      renderTimeout: 1000,
      maxUploadSize: 1024,
      verbose: false,
      cacheMaxSize: 1048576,
      cacheDir: dir,
    });

    const res = await fetch(`http://${ip}:${handle.port}/healthz`);
    expect(res.status).toBe(200);
  });

  it('serves the playground island from disk and refuses traversal out of it', async () => {
    dir = mkdtempSync(join(tmpdir(), 'facet-serve-test-'));
    handle = await createServer({ port: 0, templatesDir: dir, workers: 0, renderTimeout: 1000, maxUploadSize: 1024, verbose: false, cacheMaxSize: 1048576, cacheDir: dir });
    const base = `http://127.0.0.1:${handle.port}`;
    const page = await (await fetch(`${base}/`)).text();
    expect(page).toContain('<script type="module" src="/playground-form/playground-form.js"></script>');
    const entry = await fetch(`${base}/playground-form/playground-form.js`);
    expect({ status: entry.status, type: entry.headers.get('content-type') }).toEqual({ status: 200, type: 'text/javascript; charset=utf-8' });
    expect((await fetch(`${base}/playground-form/playground-form.css`)).headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect((await fetch(`${base}/playground-form/..%2f..%2fpage-runtime%2fsw.js`)).status).toBe(404);
    expect((await fetch(`${base}/playground-form/playground-form.js`, { method: 'POST' })).status).not.toBe(200);
  });
});

describe('socket mode', () => {
  let handle: ServerHandle | undefined;
  let dir: string | undefined;
  const base = (directory: string) => ({ templatesDir: directory, workers: 0, renderTimeout: 1000, maxUploadSize: 1024, verbose: false, cacheMaxSize: 1048576, cacheDir: directory });
  const render = (body: Record<string, unknown>) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('serves only the render API on an owner-only socket and records itself beside it', async () => {
    dir = mkdtempSync(join(tmpdir(), 'facet-sock-'));
    const socket = join(dir, 'api.sock');
    handle = await createServer({ ...base(dir), port: 0, socket });

    expect(statSync(socket).mode & 0o777).toBe(0o600);
    expect((await socketFetch(socket, '/healthz')).status).toBe(200);
    expect(await Promise.all(['/', '/types', '/openapi.yaml', '/templates', '/themes'].map(async path => [path, (await socketFetch(socket, path)).status]))).toEqual(
      [['/', 404], ['/types', 404], ['/openapi.yaml', 404], ['/templates', 404], ['/themes', 404]],
    );
    expect(JSON.parse(readFileSync(join(dir, 'server.json'), 'utf8'))).toMatchObject({ pid: process.pid, socket });
  });

  it('accepts a project path source over the socket but not over TCP', async () => {
    dir = mkdtempSync(join(tmpdir(), 'facet-sock-'));
    const socket = join(dir, 'api.sock');
    const source = { path: { root: join(dir, 'missing'), entryFile: 'Report.tsx' }, format: 'pdf' };
    // The Node renderer resolves the runtime chain before the template.
    handle = await createServer({ ...base(dir), renderTimeout: 60_000, port: 0, socket });
    const overSocket = await socketFetch(socket, '/render', render(source));
    expect({ status: overSocket.status, code: (await overSocket.json()).error.code }).toEqual({ status: 404, code: 'TEMPLATE_NOT_FOUND' });
    await handle.stop();

    handle = await createServer({ ...base(dir), port: 0 });
    const overTcp = await fetch(`http://127.0.0.1:${handle.port}/render`, render(source));
    expect({ status: overTcp.status, message: (await overTcp.json()).error.message }).toEqual({ status: 400, message: 'Project path sources are accepted only on a local socket server' });
  });

  it('stops and removes its socket and record once idle past its timeout', async () => {
    dir = mkdtempSync(join(tmpdir(), 'facet-sock-'));
    const socket = join(dir, 'api.sock');
    const idleTimeoutMs = 300;
    handle = await createServer({ ...base(dir), port: 0, socket, idleTimeoutMs });
    expect((await socketFetch(socket, '/healthz')).status).toBe(200);

    await handle.stopped;
    handle = undefined;
    expect({ socket: existsSync(socket), record: existsSync(join(dir, 'server.json')) }).toEqual({ socket: false, record: false });
  });
});
