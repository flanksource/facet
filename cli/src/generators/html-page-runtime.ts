import { statSync } from 'node:fs';
import type { JsonValue } from '@flanksource/page-runtime/schema';
import { acquireBrowser } from '../browser/pool.js';
import { resolveChromePath, type HeldBrowser } from '../browser/chrome.js';
import type { RedactPolicy } from '../builders/remark-config.js';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { RenderError } from '../server/errors.js';
import { computeCacheKey, RenderCache } from '../server/render-cache.js';
import { publishRenderSource, readTemplateProject } from '../server/page-runtime-source.js';
import { startPageRuntimeHost, type PageRuntimeWorker } from '../server/page-runtime-worker.js';
import type { Logger } from '../utils/logger.js';
import type { RenderTimings } from '../utils/performance.js';
import { DEFAULT_PNG_VIEWPORT } from '../utils/png-generator.js';
import type { BrowserLayout } from '../utils/render-layout.js';
import { BUILD_DATE, GIT_COMMIT, VERSION } from '../version-generated.js';

/** The source size a CLI render reads into the page runtime, matching the server's default upload limit. */
const MAX_SOURCE_BYTES = 52_428_800;

// Text nodes omit generated content, attributes and form values that need font subsets.
const HTML_SNAPSHOT = { rootId: 'facet-root', pruneUnusedFonts: false } as const;

export interface PageRuntimeHTMLRender {
  consumerRoot: string;
  templatePath: string;
  data: Record<string, unknown>;
  /** Untrusted templates (remote sources, --sandbox) render in a fresh browser context instead of the warm session. */
  trusted: boolean;
  layout?: BrowserLayout;
  redact?: RedactPolicy;
  skipModules?: boolean;
  postProcessCss: boolean;
  fontSize?: number;
  clearCache?: boolean;
  logger: Logger;
  timings: RenderTimings;
}

/** One page-runtime host, browser and warm session, booted on first use and shared by every render. */
export interface PageRuntimeHTMLRenderer {
  /** The settled `#facet-root` snapshot of one template, from the snapshot cache when nothing it depends on changed. */
  render(options: PageRuntimeHTMLRender): Promise<string>;
  close(): Promise<void>;
}

interface Started { browser: HeldBrowser; close: () => Promise<void>; worker: PageRuntimeWorker }

export function createPageRuntimeHTMLRenderer(options: { logger: Logger; sandbox: boolean }): PageRuntimeHTMLRenderer {
  const { logger, sandbox } = options;
  const signal = new AbortController().signal;
  let started: Promise<Started> | undefined;

  const start = (timings: RenderTimings) => started ??= timings.measure('runtime-boot', async () => {
    logger.info(`Starting the page runtime${sandbox ? ' in a sandboxed browser' : ''}...`);
    const browser = await acquireBrowser({ logger, sandbox });
    try {
      const host = await startPageRuntimeHost();
      try {
        return { browser, close: host.close, worker: await host.initialize(browser) };
      } catch (error) {
        await host.close();
        throw error;
      }
    } catch (error) {
      await browser.close();
      throw error;
    }
  });

  return {
    async render(render) {
      const { logger, timings } = render;
      const template = await readTemplateProject({
        consumerRoot: render.consumerRoot, entryFile: render.templatePath,
        viewport: render.layout?.viewport ?? DEFAULT_PNG_VIEWPORT, pageLayout: render.layout,
        redact: render.redact, postProcessCss: render.postProcessCss, fontSize: render.fontSize, markdownArticle: true,
        skipModules: !!render.skipModules, maxBytes: MAX_SOURCE_BYTES, referencedOnly: true, signal,
      });
      const { worker } = await start(timings);
      const session = await worker.acquire({ trusted: render.trusted, timings, signal });
      const published = publishRenderSource(session.origin, template);
      let healthy = false;
      try {
        const { lock, runtimeVersion } = await timings.measure('runtime-resolve', () => session.session.prepare(published.open, timings, signal));
        const data = JSON.parse(JSON.stringify(render.data)) as JsonValue;
        const key = pageRuntimeHTMLCacheKey({ snapshot: HTML_SNAPSHOT, runtimeVersion, lock: { ...lock, packageOrigin: new URL(lock.packageOrigin).pathname }, fingerprint: template.fingerprint, data });
        const cache = new RenderCache(sharedRuntimeCacheRoot());
        const cached = render.clearCache ? undefined : cache.get(key);
        if (cached) {
          healthy = true;
          logger.info('Reusing cached HTML snapshot');
          return cached.data.toString('utf8');
        }
        logger.info('Rendering template in the page runtime...');
        const html = await timings.measure('live-render', () => session.session.render({ data, viewport: template.viewport, snapshot: HTML_SNAPSHOT, signal, timings }));
        healthy = true;
        try {
          cache.set(key, 'text/html', Buffer.from(html));
        } catch (error) {
          logger.warn(`Could not cache HTML snapshot: ${String(error)}`);
        }
        return html;
      } catch (error) {
        if (error instanceof RenderError && error.code === 'BROWSER_UNSUPPORTED') {
          throw new Error(`${error.message}\nThe page runtime cannot render ${render.templatePath}; render it with --live-renderer vite`, { cause: error });
        }
        throw error;
      } finally {
        published.dispose();
        await session.release(healthy);
      }
    },
    async close() {
      if (!started) return;
      let running: Started;
      try { running = await started; } catch { return; /* the failed start already released what it acquired */ }
      try { await running.browser.close(); } finally { await running.close(); }
    },
  };
}

/** Everything a page-runtime snapshot depends on: the CLI build, the runtime and its dependency lock, the template's files and the data. */
export function pageRuntimeHTMLCacheKey(inputs: { snapshot: typeof HTML_SNAPSHOT; runtimeVersion: string; lock: unknown; fingerprint: string; data: unknown }): string {
  const chromePath = resolveChromePath();
  const chrome = chromePath ? statSync(chromePath) : undefined;
  return `cli-html-runtime-${computeCacheKey({
    renderer: 'page-runtime-html', facet: `${VERSION}:${GIT_COMMIT}:${BUILD_DATE}`, ...inputs,
    chrome: chrome && [chromePath, chrome.size, chrome.mtimeMs],
    locale: Intl.DateTimeFormat().resolvedOptions(),
  })}`;
}
