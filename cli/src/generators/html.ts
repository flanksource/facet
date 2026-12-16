import { mkdir, writeFile } from 'fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'path';
import type { GenerateOptions } from '../types.js';
import { Logger } from '../utils/logger.js';
import { DataLoader } from '../utils/data-loader.js';
import { DataValidator } from '../utils/validator.js';
import { buildTemplate } from '../bundler/vite-builder.js';
import { buildDocumentBundle } from '../bundler/vite-server.js';
import { selectLiveRenderer } from './live-renderer-select.js';
import { withLiveRenderers, type LiveRenderers } from './live-renderers.js';
import { snapshotHTML } from '../bundler/live-snapshot.js';
import { combineHTMLAndCSS } from '../bundler/renderer.js';
import { cascadeOrder } from '@flanksource/page-runtime/styles';
import { scopeHTML } from '../utils/css-scoper.js';
import { fontScaleCss, injectFontScale } from '../utils/font-size.js';
import { showSlideNotes } from '../utils/slide-notes.js';
import { resolveTemplateSource } from '../utils/template-source.js';
import { runTailwindCached } from '../utils/tailwind.js';
import { shouldPostProcessTemplateCSS, shouldUseLiveRendering } from '../utils/live-template.js';
import { RenderTimings } from '../utils/performance.js';
import { renderBrowserHTML } from '../utils/browser-html.js';
import type { BrowserLayout } from '../utils/render-layout.js';
import { pageSizeLayout } from '../utils/page-size-layout.js';
import { bundledDocumentRuntime, documentRuntimeUrl, liveHTMLArtifact, parseDocumentRuntimeOrigin } from './html-artifact.js';
import { runtimeSelection } from '../runtime/chain.js';
import { readHTMLSource } from './html-source.js';
import { resolveHTMLRuntime } from './html-runtime.js';
import { renderCachedLiveHTML } from './html-cache.js';
import { assetPath } from '../utils/assets.js';
import { VERSION } from '../version-generated.js';

export async function renderTemplateHTML({ options, layout, liveLayout, cacheLiveSnapshot }: {
  options: GenerateOptions; layout?: BrowserLayout; liveLayout?: BrowserLayout; cacheLiveSnapshot?: boolean;
}): Promise<{ html: string; outputName: string; consumerRoot?: string; templatePath: string }> {
  layout ??= pageSizeLayout(options.pageSizeOverride, options.landscape);
  const logger = new Logger(options.verbose);
  const timings = options.timings ?? new RenderTimings();
  const ownsTimings = options.timings == null;

  logger.debug('Starting HTML generation');

  const source = await resolveTemplateSource(options.template, {
    refresh: options.refresh,
    verbose: Boolean(options.verbose),
  });
  const { consumerRoot, templatePath } = source;
  if (source.resolvedSha) logger.info(`Resolved to ${source.resolvedSha}`);
  if (consumerRoot) logger.debug(`Using project root: ${consumerRoot}`);


  // Load data
  const dataLoader = new DataLoader(logger);
  const { data, outputName } = await dataLoader.load(options);

  // Validate data if schema provided
  if (options.validate && options.schema) {
    const validator = new DataValidator(logger);
    await validator.validate(data, options.schema);
  }

  // Live render path: render in a real browser and snapshot the settled DOM. Required for DOM-measuring
  // components (diagrams).
  if (shouldUseLiveRendering(options.live, resolve(consumerRoot ?? process.cwd(), templatePath))) {
    const snapshotLayout = liveLayout ?? layout;
    const { renderer, reason } = selectLiveRenderer({ htmlMode: options.htmlMode, requested: options.liveRenderer, theme: options.theme });
    logger.info(`Live renderer: ${renderer} (${reason})`);
    const render = (renderers: LiveRenderers) => renderer === 'page-runtime'
      ? renderers.pageRuntime.render({
        consumerRoot: consumerRoot ?? process.cwd(), templatePath, data,
        trusted: !source.resolvedSha && !options.sandbox, layout: snapshotLayout,
        redact: options.redact, skipModules: options.skipModules, fontSize: options.fontSize, clearCache: options.clearCache,
        postProcessCss: shouldPostProcessTemplateCSS(options.postProcessCss, resolve(consumerRoot ?? process.cwd(), templatePath)),
        logger, timings,
      })
      : renderers.vite.withServer({
        templatePath,
        data,
        consumerRoot,
        logger,
        timings,
        redact: options.redact,
        theme: options.theme,
        skipModules: options.skipModules,
        clearCache: options.clearCache,
      }, async server => {
        const render = async () => {
          logger.info('Live rendering template in browser...');
          const url = await server.start();
          return timings.measure('live-render', () => snapshotHTML(url, logger, { png: options.pngOptions, layout: snapshotLayout }));
        };
        const outputDir = resolve(process.cwd(), options.outputDir);
        return cacheLiveSnapshot ? renderCachedLiveHTML({
          consumerRoot: consumerRoot ?? process.cwd(), templatePath, layout: snapshotLayout, pngOptions: options.pngOptions,
          ignorePaths: [join(outputDir, `${outputName}.html`), join(outputDir, `${outputName}.js`)],
          skipModules: options.skipModules, clearCache: options.clearCache, configDigest: server.configDigest, render, logger,
        }) : render();
      });
    const snapshot = options.liveRenderers
      ? await render(options.liveRenderers)
      : await withLiveRenderers({ logger, sandbox: !!options.sandbox }, render);
    const scoped = options.cssScope ? scopeHTML(snapshot, { scopeClass: options.cssScope }) : snapshot;
    // The file is standalone, so the scale has to be in the emitted bytes.
    const html = injectFontScale(scoped, options.fontSize);
    if (options.cssScope) logger.info(`CSS scoped with class: ${options.cssScope}`);
    if (ownsTimings) timings.log(logger);
    return { html, outputName, consumerRoot, templatePath };
  }

  // Build template with Vite (includes rendering)
  logger.info('Compiling and rendering template...');
  const buildResult = await buildTemplate({
    templatePath,
    data,
    consumerRoot,
    logger,
    sandbox: options.sandbox,
    timings,
    redact: options.redact,
      theme: options.theme,
    skipModules: options.skipModules,
    clearCache: options.clearCache,
  });

  logger.debug(`Using output filename: ${outputName}`);

  try {
    const htmlWithoutCSS = buildResult.html;
    logger.info('Post-processing CSS with Vite...');

    const postProcessCss = shouldPostProcessTemplateCSS(
      options.postProcessCss,
      resolve(consumerRoot ?? process.cwd(), templatePath),
    );
    const generatedCSS = await timings.measure('tailwind', () => runTailwindCached({
      facetRoot: buildResult.facetRoot,
      html: postProcessCss ? htmlWithoutCSS : '',
      buildCacheKey: buildResult.buildCacheKey,
      logger,
    }));
    logger.debug(postProcessCss
      ? 'CSS generated from source and rendered class names'
      : 'CSS generated from source; rendered-HTML post-processing disabled');

    // Combine generated CSS with the static HTML.

    const combinedHTML = await renderBrowserHTML({
      html: combineHTMLAndCSS(htmlWithoutCSS, cascadeOrder(['components', 'facet', ...(options.theme && options.theme !== 'facet' ? [options.theme] : [])]) + '\n' + generatedCSS + '\n' + buildResult.css),
      layout,
      logger,
    });
    const scopedHTML = options.cssScope
      ? scopeHTML(combinedHTML, { scopeClass: options.cssScope })
      : combinedHTML;
    const finalHTML = injectFontScale(scopedHTML, options.fontSize);
    if (options.cssScope) logger.info(`CSS scoped with class: ${options.cssScope}`);

    if (ownsTimings) timings.log(logger);
    return { html: finalHTML, outputName, consumerRoot, templatePath };
  } finally {
    // Cleanup Vite server
    await buildResult.cleanup();
  }
}

export async function generateHTML(options: GenerateOptions): Promise<string> {
  const [outputName] = await generateHTMLBatch([options]);
  return outputName!;
}

/**
 * Generate HTML for every template of one command. The templates share one set of live renderers: one page
 * runtime session, and one Vite workspace and dev server per directory and settings, instead of one each.
 */
export async function generateHTMLBatch(batch: GenerateOptions[]): Promise<string[]> {
  const first = batch[0];
  if (!first) throw new Error('No templates to generate HTML from');
  if (batch.some(options => !!options.sandbox !== !!first.sandbox)) throw new Error('Templates of one HTML batch must share the --sandbox setting');
  const logger = new Logger(first.verbose);
  return withLiveRenderers({ logger, sandbox: !!first.sandbox }, async liveRenderers => {
    const outputNames: string[] = [];
    for (const options of batch) {
      logger.info(`Generating HTML from template: ${options.template}`);
      outputNames.push(await writeHTML({ ...options, liveRenderers: options.liveRenderers ?? liveRenderers }));
    }
    return outputNames;
  });
}

async function writeHTML(options: GenerateOptions): Promise<string> {
  const { html, outputName, script } = options.htmlMode === 'inline'
    ? await renderInlineArtifact(options)
    : await renderLiveArtifact(options);
  const outputDir = resolve(process.cwd(), options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const outputPath = join(outputDir, `${outputName}.html`);
  if (script !== undefined) await writeFile(join(outputDir, `${outputName}.js`), script, 'utf-8');
  await writeFile(outputPath, html, 'utf-8');
  new Logger(options.verbose).success(`HTML generated: ${outputPath}`);
  return outputName;
}

async function renderInlineArtifact(options: GenerateOptions) {
  const { html, outputName } = await renderTemplateHTML({ options, cacheLiveSnapshot: true });
  return { html: options.showSlideNotes ? showSlideNotes(html) : html, outputName, script: undefined };
}

async function renderLiveArtifact(options: GenerateOptions) {
  if (options.redact) throw new Error('Use --inline for redacted HTML exports. Live HTML embeds the template and all input data.');
  const logger = new Logger(options.verbose);
  const timings = options.timings ?? new RenderTimings();
  const source = await resolveTemplateSource(options.template, { refresh: options.refresh, verbose: Boolean(options.verbose) });
  const managed = options.htmlMode === 'bundle' ? undefined : await resolveHTMLRuntime({ ...source, skipModules: options.skipModules });
  if (options.htmlRuntimeOrigin && !managed) throw new Error('--runtime-origin requires a clean npm runtime. This runtime requires bundled HTML.');
  const { data, outputName } = await new DataLoader(logger).load(options);
  if (options.validate && options.schema) await new DataValidator(logger).validate(data, options.schema);
  const artifact = await buildLiveHTML({
    ...options, ...source, data, outputName, logger, timings, managed, htmlMode: managed ? 'linked' : 'bundle',
  });
  if (!options.timings) timings.log(logger);
  return { ...artifact, outputName };
}

export async function buildLiveHTML(options: {
  templatePath: string; consumerRoot?: string; outputName: string; data: Record<string, unknown>;
  htmlMode?: 'linked' | 'inline' | 'bundle'; htmlRuntimeOrigin?: string;
  managed?: Record<string, string>;
  logger: Logger; timings: RenderTimings; cssScope?: string; showSlideNotes?: boolean;
  fontSize?: number; pageSizeOverride?: string; landscape?: boolean; css?: string;
  theme?: string; sandbox?: string | boolean; skipModules?: boolean; clearCache?: boolean; signal?: AbortSignal;
  dependencies?: Record<string, string>; maxBytes?: number; postProcessCss?: boolean;
}): Promise<{ html: string; script?: string }> {
  const layout = pageSizeLayout(options.pageSizeOverride, options.landscape);
  const settings = options.fontSize == null ? [] : [fontScaleCss(options.fontSize)];
  const css = [layout?.css, ...settings, options.css].filter(Boolean).join('\n');
  if (options.htmlMode === 'bundle') {
    const bundle = await buildDocumentBundle(options);
    return liveHTMLArtifact({ ...options, program: bundle.program, css: `${bundle.css}\n${css}`, runtimeScript: await bundledDocumentRuntime() });
  }
  const local = !options.managed && !!runtimeSelection();
  const origin = options.htmlRuntimeOrigin ?? (local ? `http://localhost:${process.env.FACET_PORT ?? '3010'}` : undefined);
  const source = await readHTMLSource({ ...options, skipModules: options.skipModules || !!runtimeSelection(), dynamicStyles: options.postProcessCss });
  const managed = options.managed ?? cliManagedHTMLVersions();
  const profileUrl = origin ? new URL('/runtime-assets/browser/profile.json', parseDocumentRuntimeOrigin(origin)).href : undefined;
  return liveHTMLArtifact({ ...options, css, source: { ...source, managed, profileUrl }, runtimeUrl: await documentRuntimeUrl(origin, managed['@flanksource/facet']) });
}

function cliManagedHTMLVersions(): Record<string, string> {
  const { devDependencies } = JSON.parse(readFileSync(assetPath('package.json'), 'utf8')) as { devDependencies: Record<string, string> };
  return { '@flanksource/facet': VERSION, '@flanksource/clicky-ui': devDependencies['@flanksource/clicky-ui']! };
}
