import type { GenerateOptions, LoadedData } from '../types.js';
import type { Logger } from './logger.js';
import { FacetServerError, type ServerRenderOptions } from './server-render.js';

export type PDFRendererChoice = 'auto' | 'page-runtime' | 'local';

export function parsePDFRenderer(value: string | undefined = process.env['FACET_RENDERER']): PDFRendererChoice {
  const choice = value ?? 'auto';
  if (choice !== 'auto' && choice !== 'page-runtime' && choice !== 'local') throw new Error(`Unknown renderer ${choice}; choose auto, page-runtime or local`);
  return choice;
}

/** Options the local server cannot honour, which keep a render on the in-process Vite renderer. */
export function localOnlyOptions(options: GenerateOptions, runtimeSelected: boolean): string[] {
  return [
    options.clearCache && '--clear-cache',
    options.skipModules && '--skip-modules',
    options.sandbox && '--sandbox',
    options.debug && '--debug',
    runtimeSelected && '--runtime',
  ].filter((option): option is string => typeof option === 'string');
}

export interface PDFRenderers {
  /** Loads the template data once, so the server attempt and a local fallback render the same data. */
  loadData: (options: GenerateOptions) => Promise<LoadedData>;
  ensureServer: () => Promise<{ socket: string }>;
  renderServer: (request: ServerRenderOptions) => Promise<void>;
  renderLocal: (options: GenerateOptions) => Promise<void>;
}

/**
 * Renders through the local page-runtime server, which keeps Facet loaded in a warm browser frame.
 * `auto` falls back to the in-process Vite renderer when the server cannot start or cannot run the
 * template; `page-runtime` never falls back; `local` never starts the server.
 */
export async function renderPDF(options: { variant: GenerateOptions; renderer: PDFRendererChoice; runtimeSelected: boolean; logger: Logger; renderers: PDFRenderers }): Promise<void> {
  const { renderer, logger, renderers } = options;
  if (renderer === 'local') return renderers.renderLocal(options.variant);
  const localOnly = localOnlyOptions(options.variant, options.runtimeSelected);
  if (localOnly.length) {
    if (renderer === 'page-runtime') throw new Error(`--renderer page-runtime cannot be combined with ${localOnly.join(', ')}`);
    logger.debug(`Rendering locally because of ${localOnly.join(', ')}`);
    return renderers.renderLocal(options.variant);
  }
  const variant = { ...options.variant, loadedData: options.variant.loadedData ?? await renderers.loadData(options.variant) };

  let server: { socket: string };
  try {
    server = await renderers.ensureServer();
  } catch (error) {
    if (renderer === 'page-runtime') throw error;
    logger.warn(`Rendering locally: the local render server did not start: ${error instanceof Error ? error.message : String(error)}`);
    return renderers.renderLocal(variant);
  }

  try {
    await renderers.renderServer({ server, format: 'pdf', options: variant });
  } catch (error) {
    if (!(error instanceof FacetServerError) || renderer === 'page-runtime') throw error;
    if (error.code === 'BROWSER_UNSUPPORTED') {
      logger.warn(`Rendering locally: ${error.message}`);
      return renderers.renderLocal(variant);
    }
    throw new Error(`${error.message}\nThe local page-runtime server rendered this template; pass --renderer local to render it with the Vite live renderer instead`, { cause: error });
  }
}
