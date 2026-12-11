import { statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { computeTemplateBuildKey } from '../bundler/build-cache.js';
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
  configDigest: () => string;
  render: () => Promise<string>;
  logger: Logger;
}): Promise<string> {
  const { consumerRoot, layout, pngOptions, logger } = options;
  const templatePath = relative(consumerRoot, resolve(consumerRoot, options.templatePath));
  if (templatePath === '..' || templatePath.startsWith(`..${sep}`)) return options.render();

  const cache = new RenderCache(sharedRuntimeCacheRoot());
  const keyForRender = () => {
    const chromePath = resolveChromePath();
    const chrome = chromePath ? statSync(chromePath) : undefined;
    // Preview servers expose bare hexadecimal keys through /results.
    return `cli-html-${computeCacheKey({
      consumerRoot,
      source: computeTemplateBuildKey({
        consumerRoot, templatePath, includeAssets: true, skipModules: options.skipModules,
        facetVersion: `${VERSION}:${GIT_COMMIT}:${BUILD_DATE}`, extraDigest: options.configDigest(),
      }),
      layout, pngOptions,
      chrome: chrome && [chromePath, chrome.size, chrome.mtimeMs],
      locale: Intl.DateTimeFormat().resolvedOptions(),
    })}`;
  };
  const key = keyForRender();
  const cached = options.clearCache ? undefined : cache.get(key);
  if (cached) {
    logger.info('Reusing cached HTML snapshot');
    return cached.data.toString('utf8');
  }
  const html = await options.render();
  if (key === keyForRender()) cache.set(key, 'text/html', Buffer.from(html));
  return html;
}
