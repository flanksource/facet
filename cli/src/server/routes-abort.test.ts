import { describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from './config.js';
import type { RenderCache } from './render-cache.js';
import { WorkerPool } from './worker-pool.js';

const mocks = vi.hoisted(() => ({ renderHTML: vi.fn(async () => '<html><body>report</body></html>') }));

vi.mock('./render-pipeline.js', () => ({
  cleanupTempDir: vi.fn(),
  injectHeaderFooter: async ({ html }: { html: string }) => html,
  renderHTML: mocks.renderHTML,
  renderHTMLStreamed: mocks.renderHTML,
  resolveTemplateSource: async () => ({ consumerRoot: '/example', entryFile: 'Report.tsx', templateName: 'report' }),
  respondWithOutput: async () => Response.json({ url: 's3://example/report.md', presignedUrl: 'https://example.org/report.md' }),
}));

import { handleRender, handleRenderStream } from './routes.js';

describe('render cancellation', () => {
  it('returns the timeout while a template build is still running', async () => {
    let release!: (html: string) => void;
    mocks.renderHTML.mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve; }));
    const request = new Request('http://facet.test/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'export default null', format: 'pdf' }),
    });
    const config = { verbose: false, maxUploadSize: 1024 * 1024, renderTimeout: 20 } as ServerConfig;
    const cache = { lookup: () => undefined } as unknown as RenderCache;
    const result = handleRender(request, config, new WorkerPool(1, false), [], cache);
    const response = await Promise.race([result, new Promise<undefined>((resolve) => setTimeout(resolve, 500))]);
    expect(response?.status).toBe(504);
    release('<html><body>report</body></html>');
  });

  it('delivers an S3 result even when the cache contains a local result', async () => {
    const request = new Request('http://facet.test/render/stream', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'export default null', format: 'gfm', output: 's3' }),
    });
    const config = { verbose: false, maxUploadSize: 1024 * 1024, renderTimeout: 10_000 } as ServerConfig;
    const data = Buffer.from('report');
    const cache = { get: () => ({contentType:'text/markdown', data}), lookup: () => ({contentType:'text/markdown', size:data.length}) } as unknown as RenderCache;
    const result = await handleRenderStream(request, config, new WorkerPool(1, false), [], cache).text();
    expect(result).toContain('https://example.org/report.md');
    expect(result).not.toContain('/results/');
  });

  it.each(['stream', 'direct'])('removes a disconnected %s request from the browser queue', async mode => {
    const pool = new WorkerPool(1, false, { acquireTimeoutMs: 5_000 });
    const controller = new AbortController();
    const request = new Request('http://facet.test/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'export default null', format: mode === 'stream' ? 'gfm' : 'pdf' }), signal: controller.signal,
    });
    const config = { verbose: false, maxUploadSize: 1024 * 1024, renderTimeout: 10_000 } as ServerConfig;
    const cache = { lookup: () => undefined, get: () => undefined } as unknown as RenderCache;
    const result = mode === 'stream'
      ? handleRenderStream(request, config, pool, [], cache).text()
      : handleRender(request, config, pool, [], cache);
    await vi.waitFor(() => expect(pool.stats().waiting).toBe(1));
    controller.abort(new DOMException('Client disconnected', 'AbortError'));
    const settled = await Promise.race([result.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500))]);
    expect(settled).toBe(true);
    expect(pool.stats().waiting).toBe(0);
  });
});
