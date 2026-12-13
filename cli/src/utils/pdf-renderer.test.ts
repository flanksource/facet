import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateOptions } from '../types.js';
import { Logger } from './logger.js';
import { parsePDFRenderer, renderPDF, type PDFRendererChoice } from './pdf-renderer.js';
import { FacetServerError } from './server-render.js';

class RecordingLogger extends Logger {
  warnings: string[] = [];
  override warn(message: string): void { this.warnings.push(message); }
}

const variant: GenerateOptions = { template: 'Report.tsx', outputDir: 'out' };
const socket = '/cache/local-servers/key/api.sock';
const unsupported = new FacetServerError(400, 'BROWSER_UNSUPPORTED', 'Facet server returned 400: Browser templates use the pinned runtime and do not accept package overrides');
const templateBug = new FacetServerError(422, 'RENDER_FAILED', 'Facet server returned 422: Report.tsx: render: title is undefined');

/** Runs renderPDF with renderers that record which path served the render. */
async function run(options: { renderer: PDFRendererChoice; variant?: GenerateOptions; runtimeSelected?: boolean; startError?: Error; serverError?: Error }) {
  const logger = new RecordingLogger();
  const calls: string[] = [];
  const outcome = await renderPDF({
    variant: options.variant ?? variant, renderer: options.renderer, runtimeSelected: options.runtimeSelected ?? false, logger,
    renderers: {
      loadData: async () => { calls.push('load'); return loaded; },
      ensureServer: async () => { calls.push('start'); if (options.startError) throw options.startError; return { socket }; },
      renderServer: async request => {
        calls.push(`server:${'socket' in request.server ? request.server.socket : ''}`);
        rendered.push(request.options);
        if (options.serverError) throw options.serverError;
      },
      renderLocal: async local => { calls.push('local'); rendered.push(local); },
    },
  }).then(() => 'ok', (error: Error) => error.message);
  return { outcome, calls: calls.filter(call => call !== 'load'), loads: calls.filter(call => call === 'load').length, rendered, warnings: logger.warnings };
}

const loaded = { data: { title: 'Quarterly report' }, outputName: 'quarterly' };
const rendered: GenerateOptions[] = [];
beforeEach(() => { rendered.length = 0; });
afterEach(() => { vi.unstubAllEnvs(); });

describe('renderPDF', () => {
  it('renders through the local server by default', async () => {
    const { outcome, calls, warnings } = await run({ renderer: 'auto' });
    expect({ outcome, calls, warnings }).toEqual({ outcome: 'ok', calls: ['start', `server:${socket}`], warnings: [] });
  });

  it('falls back to the local renderer with a warning when the server cannot run the template', async () => {
    const { outcome, calls, warnings } = await run({ renderer: 'auto', serverError: unsupported });
    expect({ outcome, calls, warnings }).toEqual({
      outcome: 'ok', calls: ['start', `server:${socket}`, 'local'], warnings: [`Rendering locally: ${unsupported.message}`],
    });
  });

  it('loads the data once and hands the same data to the server and to the local fallback', async () => {
    const result = await run({ renderer: 'auto', serverError: unsupported });
    expect({ loads: result.loads, data: result.rendered.map(options => options.loadedData) }).toEqual({ loads: 1, data: [loaded, loaded] });
  });

  it('falls back to the local renderer with a warning when the server does not start', async () => {
    const { outcome, calls, warnings } = await run({ renderer: 'auto', startError: new Error('No usable sandbox') });
    expect({ outcome, calls, warnings }).toEqual({
      outcome: 'ok', calls: ['start', 'local'], warnings: ['Rendering locally: the local render server did not start: No usable sandbox'],
    });
  });

  it('reports a template error from the server instead of rendering twice, naming --renderer local', async () => {
    const result = await run({ renderer: 'auto', serverError: templateBug });
    expect({ calls: result.calls, outcome: result.outcome }).toEqual({
      calls: ['start', `server:${socket}`],
      outcome: `${templateBug.message}\nThe local page-runtime server rendered this template; pass --renderer local to render it with the Vite live renderer instead`,
    });
  });

  it('never falls back when page-runtime is chosen', async () => {
    expect((await run({ renderer: 'page-runtime', serverError: unsupported })).outcome).toBe(unsupported.message);
    expect((await run({ renderer: 'page-runtime', startError: new Error('No usable sandbox') })).outcome).toBe('No usable sandbox');
  });

  it('renders locally without starting the server for local, and for options only the local renderer has', async () => {
    expect((await run({ renderer: 'local' })).calls).toEqual(['local']);
    expect((await run({ renderer: 'auto', variant: { ...variant, debug: true } })).calls).toEqual(['local']);
    expect((await run({ renderer: 'auto', runtimeSelected: true })).calls).toEqual(['local']);
    expect((await run({ renderer: 'auto', variant: { ...variant, clearCache: true } })).calls).toEqual(['local']);
    expect((await run({ renderer: 'page-runtime', variant: { ...variant, skipModules: true } })).outcome).toBe('--renderer page-runtime cannot be combined with --skip-modules');
  });
});

describe('parsePDFRenderer', () => {
  it('defaults to auto when FACET_RENDERER is unset, and rejects unknown renderers', () => {
    vi.stubEnv('FACET_RENDERER', undefined);
    expect(parsePDFRenderer()).toBe('auto');
    expect(parsePDFRenderer('local')).toBe('local');
    expect(() => parsePDFRenderer('chrome')).toThrow('Unknown renderer chrome; choose auto, page-runtime or local');
  });

  it('takes the renderer from FACET_RENDERER when no flag is given', () => {
    vi.stubEnv('FACET_RENDERER', 'page-runtime');
    expect(parsePDFRenderer()).toBe('page-runtime');
  });
});
