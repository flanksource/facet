import type { RenderBrowser } from '../browser/chrome.js';
import { acquireBrowser } from '../browser/pool.js';
import { renderMermaidInPage } from './browser-readiness.js';
import { applyBrowserLayout, type BrowserLayout } from './render-layout.js';
import type { Logger } from './logger.js';

export function hasMermaidCodeBlocks(html: string): boolean {
  return /<code\b[^>]*\bclass=["'][^"']*\blanguage-mermaid\b/.test(html);
}

/** Materialize browser-backed Markdown extensions into self-contained HTML. */
export async function renderBrowserHTML(options: { html: string; browser?: RenderBrowser; layout?: BrowserLayout; logger?: Logger }): Promise<string> {
  const { html } = options;
  if (!hasMermaidCodeBlocks(html) && !options.layout) return html;

  const held = options.browser ? undefined : await acquireBrowser({ logger: options.logger });
  const browser = options.browser ?? held!;
  try {
    const page = await browser.newPage();
    try {
      if (options.layout) await page.setViewport({ ...options.layout.viewport, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      if (options.layout) await page.evaluate(applyBrowserLayout, options.layout);
      await renderMermaidInPage(page);
      return await page.content();
    } finally {
      await page.close();
    }
  } finally {
    await held?.close();
  }
}
