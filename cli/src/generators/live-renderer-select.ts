import type { HTMLExportMode } from '../types.js';

export const LIVE_RENDERERS = ['page-runtime', 'vite'] as const;
export type LiveRenderer = typeof LIVE_RENDERERS[number];

export function parseLiveRenderer(value: string): LiveRenderer {
  if ((LIVE_RENDERERS as readonly string[]).includes(value)) return value as LiveRenderer;
  throw new Error(`Unknown live renderer ${value}; choose ${LIVE_RENDERERS.join(' or ')}`);
}

/**
 * Which renderer snapshots a live template, decided from the render's options before anything renders.
 *
 * Inline HTML renders in the page runtime: one warm browser session compiles each template in the browser,
 * with no workspace install or dev server. PDF, PNG and Office output keep the Vite renderer, whose
 * snapshot their own pipelines post-process. A non-facet theme is installed into the Vite workspace from
 * the template project, which the page runtime does not do, so themed renders use Vite.
 */
export function selectLiveRenderer(options: { htmlMode?: HTMLExportMode; requested?: LiveRenderer; theme?: string }): { renderer: LiveRenderer; reason: string } {
  const themed = !!options.theme && options.theme !== 'facet';
  if (options.htmlMode !== 'inline') {
    if (options.requested === 'page-runtime') throw new Error('--live-renderer page-runtime renders inline HTML only; add --inline');
    return { renderer: 'vite', reason: 'only inline HTML renders in the page runtime' };
  }
  if (options.requested === 'page-runtime' && themed) throw new Error(`The page runtime renders the facet theme only, not ${options.theme}; use --live-renderer vite`);
  if (options.requested) return { renderer: options.requested, reason: `--live-renderer ${options.requested}` };
  if (themed) return { renderer: 'vite', reason: `theme ${options.theme} is installed into a Vite workspace` };
  return { renderer: 'page-runtime', reason: 'inline HTML' };
}
