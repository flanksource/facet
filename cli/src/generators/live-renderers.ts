import { createViteServerBatch, type ViteServerBatch } from '../bundler/vite-server.js';
import type { Logger } from '../utils/logger.js';
import { createPageRuntimeHTMLRenderer, type PageRuntimeHTMLRenderer } from './html-page-runtime.js';

/** The live renderers of one command: every template it renders shares the page runtime and the Vite servers. */
export interface LiveRenderers {
  pageRuntime: PageRuntimeHTMLRenderer;
  vite: ViteServerBatch;
  close(): Promise<void>;
}

export function createLiveRenderers(options: { logger: Logger; sandbox: boolean }): LiveRenderers {
  const pageRuntime = createPageRuntimeHTMLRenderer(options);
  const vite = createViteServerBatch();
  return {
    pageRuntime, vite,
    async close() {
      const results = await Promise.allSettled([pageRuntime.close(), vite.close()]);
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Failed to stop the live renderers');
    },
  };
}

export async function withLiveRenderers<T>(options: { logger: Logger; sandbox: boolean }, use: (renderers: LiveRenderers) => Promise<T>): Promise<T> {
  const renderers = createLiveRenderers(options);
  try {
    return await use(renderers);
  } finally {
    await renderers.close();
  }
}
