import { statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { computeTemplateBuildIdentity } from '../bundler/build-cache.js';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { computeCacheKey, RenderCache } from '../server/render-cache.js';
import type { PNGOptions } from '../types.js';
import type { Logger } from '../utils/logger.js';
import { resolveChromePath } from '../utils/pdf-generator.js';
import type { BrowserLayout } from '../utils/render-layout.js';
import { BUILD_DATE, GIT_COMMIT, VERSION } from '../version-generated.js';

export async function renderCachedLiveHTML(options: {
  consumerRoot: string;
  templatePath: string;
  skipModules?: boolean;
  clearCache?: boolean;
  layout?: BrowserLayout;
  pngOptions?: PNGOptions;
  ignorePaths?: string[];
  configDigest: () => string;
  render: () => Promise<string>;
  logger: Logger;
}): Promise<string> {
  const { consumerRoot, layout, pngOptions, logger } = options;
  const templatePath = relative(consumerRoot, resolve(consumerRoot, options.templatePath));
  if (templatePath === '..' || templatePath.startsWith(`..${sep}`)) return options.render();

  const identityForRender = () => {
    const chromePath = resolveChromePath();
    const chrome = chromePath ? statSync(chromePath) : undefined;
    const source = computeTemplateBuildIdentity({
      consumerRoot, templatePath, includeAssets: true, skipModules: options.skipModules, ignorePaths: options.ignorePaths,
      facetVersion: `${VERSION}:${GIT_COMMIT}:${BUILD_DATE}`, extraDigest: options.configDigest(),
    });
    return {
      generation: source.generation,
      // Preview servers expose bare hexadecimal keys through /results.
      key: `cli-html-${computeCacheKey({
        consumerRoot,
        source: source.key,
        layout, pngOptions,
        chrome: chrome && [chromePath, chrome.size, chrome.mtimeMs],
        locale: Intl.DateTimeFormat().resolvedOptions(),
      })}`,
    };
  };
  let cache: RenderCache;
  let before: ReturnType<typeof identityForRender>;
  try {
    cache = new RenderCache(sharedRuntimeCacheRoot());
    before = identityForRender();
    const cached = options.clearCache ? undefined : cache.get(before.key);
    if (cached) {
      logger.info('Reusing cached HTML snapshot');
      return cached.data.toString('utf8');
    }
  } catch (error) {
    logger.warn(`Could not use the HTML snapshot cache, rendering without it: ${error instanceof Error ? error.message : String(error)}`);
    return options.render();
  }
  const html = await options.render();
  try {
    // The key is content-addressed, so an edit that is undone mid-render restores the
    // original key; the generation still changes and marks the capture as untrustworthy.
    const after = identityForRender();
    if (after.key === before.key && after.generation === before.generation) cache.set(before.key, 'text/html', Buffer.from(html));
  } catch (error) {
    logger.warn(`Could not store HTML snapshot in the render cache: ${error instanceof Error ? error.message : String(error)}`);
  }
  return html;
}
