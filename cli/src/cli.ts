#!/usr/bin/env node

import { Command, InvalidArgumentError } from 'commander';
import chalk from 'chalk';
import { Logger } from './utils/logger.js';
import { preflight, PreflightError } from './commands/doctor.js';
import { resolveOutput } from './utils/resolve-output.js';
import { VERSION, BUILD_DATE, GIT_COMMIT } from './version-generated.js';
import { formatVersion } from './version.js';
import type { PDFMargins } from './utils/pdf-generator.js';
import type { PDFEncryptionOptions, PDFSignatureOptions } from './utils/pdf-security.js';
import { parseFontSize } from './utils/font-size.js';
import { parseRedactAllow } from './builders/remark-config.js';
import type { GenerateOptions, PNGViewport, RenderFormat } from './types.js';
import { parsePNGViewport } from './utils/png-generator.js';
import { renderWithServer, resolveFacetURL } from './utils/server-render.js';
import { registerDocumentCommands } from './commands/office.js';
import { addEmbedOptions } from './commands/embed-options.js';
import { resolveEmbed } from './utils/embed.js';
import { registerInspectCommand } from './commands/inspect.js';
import { dispatchLoader } from './loaders/dispatch.js';
import { expandRenderSizes, renderSizes } from './utils/render-sizes.js';
import { runtimeSelection, selectRuntimes } from './runtime/chain.js';
import { parsePDFRenderer, renderPDF } from './utils/pdf-renderer.js';
import { registerRuntimeCommands } from './commands/runtime.js';
import { registerBrowserCommands } from './commands/browsers.js';
import { registerServerCommands } from './commands/server.js';
import { parseLiveRenderer, type LiveRenderer } from './generators/live-renderer-select.js';

function numericOption(minimum: number): (value: string) => number {
  return (value: string): number => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < minimum) {
      throw new InvalidArgumentError(`Expected an integer greater than or equal to ${minimum}`);
    }
    return parsed;
  };
}

/** Point sizes are legitimately fractional, so this is not `numericOption`. */
function fontSizeOption(value: string): number {
  try {
    return parseFontSize(value)!;
  } catch (error) {
    throw new InvalidArgumentError(error instanceof Error ? error.message : String(error));
  }
}

function viewportOption(value: string): PNGViewport {
  try {
    return parsePNGViewport(value, '--viewport');
  } catch (error) {
    throw new InvalidArgumentError(error instanceof Error ? error.message : String(error));
  }
}

function liveRendererOption(value: string): LiveRenderer {
  try {
    return parseLiveRenderer(value);
  } catch (error) {
    throw new InvalidArgumentError(error instanceof Error ? error.message : String(error));
  }
}

function booleanOption(value: string): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new InvalidArgumentError('Expected true or false');
}

const LINT_OPTION_HELP = 'Lint the templates first and print the report; warnings do not stop the render, lint errors do';

async function lintTemplatesBeforeRender(templates: string[], logger: Logger, verbose: boolean): Promise<void> {
  const { lintBeforeRender } = await import('./lint/render-gate.js');
  await lintBeforeRender({ templates, verbose, logger });
}

function parseDataLoaderArgs(): string[] {
  const dashIndex = process.argv.indexOf('--');
  return dashIndex !== -1 ? process.argv.slice(dashIndex + 1) : [];
}

// Installed runtimes need tar; only a new custom dependency environment needs pnpm.
// TypeScript data loaders need Oxc in either mode.
function renderRequirements(command: RenderFormat, options: any): string[] {
  if (options.facetURL) {
    const ids = ['tar'];
    if (typeof options.dataLoader === 'string' && options.dataLoader.endsWith('.ts')) ids.push('oxc-node');
    return ids;
  }
  const ids = ['tar'];
  if (command === 'pdf' || command === 'png' || command === 'docx' || command === 'pptx' || command === 'gfm' || command === 'gfm-azure-devops' || options.live) ids.push('chromium');
  if (options.autocrop) ids.push('sharp');
  if (typeof options.dataLoader === 'string' && options.dataLoader.endsWith('.ts')) ids.push('oxc-node');
  return ids;
}

// Fail fast with one actionable message listing every missing tool, rather than
// crashing deep in the pipeline with a cryptic spawn/import error.
async function ensureRenderReady(command: RenderFormat, options: any, logger: Logger): Promise<void> {
  try {
    await preflight(renderRequirements(command, options), process.cwd());
  } catch (error) {
    if (error instanceof PreflightError) {
      logger.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

function buildMargins(options: any): PDFMargins | undefined {
  const m: PDFMargins = {};
  if (options.marginTop != null) m.top = options.marginTop;
  if (options.marginBottom != null) m.bottom = options.marginBottom;
  if (options.marginLeft != null) m.left = options.marginLeft;
  if (options.marginRight != null) m.right = options.marginRight;
  return Object.keys(m).length > 0 ? m : undefined;
}

function buildEncryption(options: any): PDFEncryptionOptions | undefined {
  if (!options.ownerPassword) return undefined;
  return {
    ownerPassword: options.ownerPassword,
    userPassword: options.userPassword,
    permissions: {
      print: options.print ?? true,
      copy: options.copy ?? true,
    },
  };
}

function buildSignature(options: any): PDFSignatureOptions | undefined {
  if (!options.signCert && !options.selfSigned && !options.timestampUrl) return undefined;
  return {
    certPath: options.signCert,
    certPassword: options.signPassword ?? '',
    selfSigned: options.selfSigned ?? false,
    reason: options.signReason,
    name: options.signName,
    timestampUrl: options.timestampUrl,
  };
}

function addSharedOptions(cmd: Command): Command {
  return cmd
    .option('--runtime <selector>', 'Render with a runtime by name, name@version, name@latest, or folder; facet and clicky-ui runtimes pin that library, any other adds a project runtime. Repeatable', (value: string, previous: string[] = []) => [...previous, value])
    .option('--theme <name>', 'Installed document theme (default: facet)')
    .option('-d, --data <file>', 'Path to JSON or YAML data file')
    .option('-l, --data-loader <file>', 'Path to data loader module (.ts or .js)')
    .option('-o, --output <path>', 'Output file path or directory', '.')
    .option('--output-name-field <field>', 'Data field to use for output filename', 'name')
    .option('-v, --verbose', 'Increase verbosity (-v Vite progress, -vv Vite debug, -vvv plugin debug + profile)', (_value, previous: number) => previous + 1, 0)
    .option('--refresh', 'Force re-fetch of remote template (bypass cache)')
    .option('--clear-cache', 'Refresh generated snapshots and rebuild the selected compilation and custom dependency environment')
    .option('--live', 'Render in a live browser (Vite dev server) instead of SSR; required for diagram components')
    .option('--post-process-css <boolean>', 'Rebuild CSS after rendering to include data-dependent classes', booleanOption)
    .option('--font-size <pt>', 'Base font size in pt; scales the whole type scale proportionally (default: 10)', fontSizeOption)
    .option(
      '--allow <attribute=values>',
      'Permit a classified region to survive, e.g. --allow tier=Public,Customer-Shared. '
      + 'Repeatable. A region declaring an attribute with no --allow fails the render.',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option('--sandbox [settings]', 'Enable sandbox via srt (optionally specify settings file path)');
}

const program = new Command();

const versionStr = formatVersion({
  version: VERSION,
  buildDate: BUILD_DATE,
  gitCommit: GIT_COMMIT,
  executablePath: process.argv[1],
});

program
  .name('facet')
  .description('Build HTML, Markdown, PDF, PNG, editable DOCX and widescreen PPTX output from React templates')
  .version(versionStr)
  .option('--skip-modules', 'Ignore package.json dependencies; use the runtime\'s packages only')
  .option('--facet-url <url>', 'Submit template renders to a Facet server (or FACET_URL)')
  .hook('preAction', async (_command, actionCommand) => {
    const runtimeAction = actionCommand.parent?.name() === 'runtime' ? actionCommand.name() : undefined;
    if (runtimeAction && ['list', 'install', 'default', 'publish', 'resolve', 'prune'].includes(runtimeAction)) return;
    if (actionCommand.parent?.name() === 'browsers') return;
    const flags = actionCommand.optsWithGlobals();
    if (flags.runtime !== undefined) {
      if (resolveFacetURL(flags.facetUrl)) throw new Error('--runtime requires local rendering; unset FACET_URL and omit --facet-url');
      await selectRuntimes(flags.runtime);
    }
    const jsonOutput = actionCommand.opts().json && (['lint', 'inspect', 'doctor'].includes(actionCommand.name()) || actionCommand.parent?.name() === 'server');
    if (runtimeAction === 'build' || jsonOutput) return;
    console.log(chalk.gray(`facet ${versionStr}`));
  });

registerDocumentCommands({ program, addSharedOptions, ensureRenderReady, parseDataLoaderArgs });
registerInspectCommand(program);
registerRuntimeCommands(program);
registerBrowserCommands(program);
registerServerCommands(program);

// html command
addSharedOptions(
  program
    .command('html <templates...>')
    .description('Generate HTML from one or more templates')
    .option('--inline', 'Export a rendered HTML snapshot with inline styles')
    .option('--bundle', 'Put the live template and runtime in a sibling JavaScript file (automatic for local or dirty runtimes)')
    .option('--runtime-origin <url>', 'Link the live document runtime from this Facet server using a clean npm runtime')
    .option('--live-renderer <renderer>', 'Renderer for --inline --live snapshots: page-runtime (default; one warm browser session for every template) or vite (a dev server per template directory; needed for installed themes and imports the page runtime cannot link)', liveRendererOption)
    .option('--css-scope <prefix>', 'CSS scope prefix for scoped HTML generation')
    .option('-s, --schema <file>', 'Path to JSON Schema file for data validation')
    .option('--no-validate', 'Skip data validation')
    .option('--lint', LINT_OPTION_HELP)
).action(async (templates: string[], options: any, command: Command) => {
  options = { ...options, ...command.optsWithGlobals() };
  const logger = new Logger(options.verbose);
  try {
    const facetURL = resolveFacetURL(options.facetUrl);
    if (options.inline && options.bundle) throw new Error('Choose either --inline or --bundle');
    if (options.runtimeOrigin && (options.inline || options.bundle)) throw new Error('--runtime-origin requires linked HTML');
    if (options.lint) await lintTemplatesBeforeRender(templates, logger, options.verbose);
    if (options.liveRenderer && !(options.inline && options.live)) throw new Error('--live-renderer applies to --inline --live renders');
    await ensureRenderReady('html', { ...options, live: options.inline && options.live, facetURL }, logger);
    const batch = templates.map((template): GenerateOptions => {
      const { outputDir, outputName } = resolveOutput(options.output);
      return {
        template,
        data: options.data,
        dataLoader: options.dataLoader,
        dataLoaderArgs: parseDataLoaderArgs(),
        outputDir,
        outputName: templates.length === 1 ? outputName : undefined,
        outputNameField: options.outputNameField,
        cssScope: options.cssScope,
        htmlMode: options.inline ? 'inline' : options.bundle ? 'bundle' : 'linked',
        htmlRuntimeOrigin: options.runtimeOrigin,
        schema: options.schema,
        validate: options.validate,
        verbose: options.verbose,
        refresh: options.refresh,
        clearCache: options.clearCache,
        skipModules: options.skipModules,
        redact: parseRedactAllow(options.allow ?? []),
        live: options.live,
        liveRenderer: options.liveRenderer,
        postProcessCss: options.postProcessCss,
        fontSize: options.fontSize,
        theme: options.theme,
        sandbox: options.sandbox,
        showSlideNotes: true,
      };
    });
    if (facetURL) {
      if (options.liveRenderer) throw new Error('--live-renderer requires local rendering; unset FACET_URL and omit --facet-url');
      for (const generateOptions of batch) {
        logger.info(`Generating HTML from template: ${generateOptions.template}`);
        await renderWithServer({ server: { url: facetURL }, format: 'html', options: generateOptions });
      }
    } else {
      const { generateHTMLBatch } = await import('./generators/html.js');
      await generateHTMLBatch(batch);
    }

    logger.success('HTML generated!');
    process.exit(0);
  } catch (error) {
    logger.error(`HTML generation failed: ${error instanceof Error ? error.message : String(error)}`);
    if (options.verbose && error instanceof Error && error.stack) {
      logger.debug(error.stack);
    }
    process.exit(1);
  }
});

// png command
addSharedOptions(
  program
    .command('png <templates...>')
    .description('Generate PNG from one or more templates')
    .option('--sizes <pattern>', 'Render each matching page size and append it to the filename; repeatable (quote globs)', (value: string, previous: string[]) => [...previous, value], [] as string[])
    .option('-s, --schema <file>', 'Path to JSON Schema file for data validation')
    .option('--no-validate', 'Skip data validation')
    .option('--width <pixels>', 'Scale the capture to this output width (default: natural size)', numericOption(1))
    .option('--height <pixels>', 'Scale the capture to this output height (default: natural size)', numericOption(1))
    .option('--selector <selector>', 'CSS selector for the PNG capture target', 'body')
    .option('--viewport <WxH>', 'Browser viewport the page is laid out against (default: 1280x800)', viewportOption)
    .option('--autocrop', 'Trim the uniform background border off the capture before scaling')
    .option('--autocrop-padding <pixels>', 'Background margin left around autocropped content (default: 0)', numericOption(0))
    .option('--lint', LINT_OPTION_HELP)
).action(async (templates: string[], options: any, command: Command) => {
  options = { ...options, ...command.optsWithGlobals() };
  const logger = new Logger(options.verbose);
  try {
    const facetURL = resolveFacetURL(options.facetUrl);
    const sizes = expandRenderSizes(options.sizes);
    if (sizes.length && options.viewport) throw new Error('--sizes cannot be combined with --viewport');
    if (options.lint) await lintTemplatesBeforeRender(templates, logger, options.verbose);
    await ensureRenderReady('png', { ...options, facetURL }, logger);
    const { withLiveRenderers } = await import('./generators/live-renderers.js');
    await withLiveRenderers({ logger, sandbox: !!options.sandbox }, async liveRenderers => { for (const template of templates) {
      logger.info(`Generating PNG from template: ${template}`);
      const { outputDir, outputName } = resolveOutput(options.output);
      const generateOptions: GenerateOptions = {
        template,
        data: options.data,
        dataLoader: options.dataLoader,
        dataLoaderArgs: parseDataLoaderArgs(),
        outputDir,
        outputName: templates.length === 1 ? outputName : undefined,
        outputNameField: options.outputNameField,
        schema: options.schema,
        validate: options.validate,
        verbose: options.verbose,
        refresh: options.refresh,
        clearCache: options.clearCache,
        skipModules: options.skipModules,
        redact: parseRedactAllow(options.allow ?? []),
        live: options.live,
        postProcessCss: options.postProcessCss,
        fontSize: options.fontSize,
        theme: options.theme,
        sandbox: options.sandbox,
        pngOptions: {
          width: options.width,
          height: options.height,
          selector: options.selector,
          viewport: options.viewport,
          autocrop: options.autocrop,
          autocropPadding: options.autocropPadding,
        },
      };
      await renderSizes({ sizes, options: generateOptions, render: async (variant) => {
        if (facetURL) {
          await renderWithServer({ server: { url: facetURL }, format: 'png', options: variant });
        } else {
          const { generatePNG } = await import('./generators/png.js');
          await generatePNG({ ...variant, liveRenderers });
        }
      } });
    } });

    logger.success('PNG generated!');
    process.exit(0);
  } catch (error) {
    logger.error(`PNG generation failed: ${error instanceof Error ? error.message : String(error)}`);
    if (options.verbose && error instanceof Error && error.stack) {
      logger.debug(error.stack);
    }
    process.exit(1);
  }
});

// pdf command
addSharedOptions(addEmbedOptions(
  program
    .command('pdf <templates...>')
    .description('Generate PDF from one or more templates'), 'pdf')
    .option('--sizes <pattern>', 'Render each matching page size and append it to the filename; repeatable (quote globs)', (value: string, previous: string[]) => [...previous, value], [] as string[])
    .option('-s, --schema <file>', 'Path to JSON Schema file for data validation')
    .option('--no-validate', 'Skip data validation')
    .option('--renderer <name>', 'auto: render through the background page-runtime server, falling back to the local Vite renderer for templates it cannot run; page-runtime: never fall back; local: always render in this process (default: auto, or FACET_RENDERER)')
    .option('--debug', 'Add layout guides and font, line-height, and block-spacing annotations')
    .option('--debug-typography', 'Append a font-size reference page to the PDF')
    .option('--page-size <size>', 'Page size override: paper/screen presets, powerpoint-wide/standard, facebook-*, linkedin-*, reddit-*, google-ads-* or WxH in mm (see docs/page-sizes.md); default: the sizes the template\'s <Document>/<Page> declare, else a4')
    .option('--landscape', 'Use landscape orientation')
    .option('--margin-top <mm>', 'Top margin in mm', parseFloat)
    .option('--margin-bottom <mm>', 'Bottom margin in mm', parseFloat)
    .option('--margin-left <mm>', 'Left margin in mm', parseFloat)
    .option('--margin-right <mm>', 'Right margin in mm', parseFloat)
    .option('--header <file>', 'Header template file (.tsx)')
    .option('--footer <file>', 'Footer template file (.tsx)')
    .option('--user-password <password>', 'PDF password required to open')
    .option('--owner-password <password>', 'PDF owner password (controls permissions)')
    .option('--no-print', 'Disable printing permission')
    .option('--no-copy', 'Disable copy permission')
    .option('--sign-cert <path>', 'Path to PKCS#12 (.p12/.pfx) certificate')
    .option('--sign-password <password>', 'Certificate password')
    .option('--self-signed', 'Auto-generate a self-signed certificate for signing')
    .option('--sign-reason <reason>', 'Signature reason text')
    .option('--sign-name <name>', 'Signer name')
    .option('--timestamp-url <url>', 'RFC 3161 Timestamp Authority URL')
    .option('--lint', LINT_OPTION_HELP)
).action(async (templates: string[], options: any, command: Command) => {
  options = { ...options, ...command.optsWithGlobals() };
  const logger = new Logger(options.verbose);
  try {
    const facetURL = resolveFacetURL(options.facetUrl);
    const renderer = parsePDFRenderer(options.renderer ?? process.env['FACET_RENDERER']);
    if (facetURL && renderer === 'page-runtime') throw new Error('--renderer page-runtime starts a local server; omit --facet-url and unset FACET_URL');
    const sizes = expandRenderSizes(options.sizes);
    if (sizes.length && command.getOptionValueSource('pageSize') === 'cli') throw new Error('--sizes cannot be combined with --page-size');
    resolveEmbed({ target: 'pdf', format: options.embedFormat, size: options.embedSize });
    if (options.lint) await lintTemplatesBeforeRender(templates, logger, options.verbose);
    await ensureRenderReady('pdf', { ...options, facetURL }, logger);
    const { withLiveRenderers } = await import('./generators/live-renderers.js');
    await withLiveRenderers({ logger, sandbox: !!options.sandbox }, async liveRenderers => { for (const template of templates) {
      logger.info(`Generating PDF from template: ${template}`);
      const { outputDir, outputName } = resolveOutput(options.output);
      const generateOptions: GenerateOptions = {
        template,
        data: options.data,
        dataLoader: options.dataLoader,
        dataLoaderArgs: parseDataLoaderArgs(),
        outputDir,
        outputName: templates.length === 1 ? outputName : undefined,
        outputNameField: options.outputNameField,
        schema: options.schema,
        validate: options.validate,
        verbose: options.verbose,
        refresh: options.refresh,
        clearCache: options.clearCache,
        skipModules: options.skipModules,
        redact: parseRedactAllow(options.allow ?? []),
        live: options.live,
        postProcessCss: options.postProcessCss,
        debug: options.debug,
        debugTypography: options.debugTypography,
        fontSize: options.fontSize,
        theme: options.theme,
        embedFormat: options.embedFormat,
        embedSize: options.embedSize,
        pageSize: sizes.length ? undefined : options.pageSize,
        landscape: options.landscape,
        margins: buildMargins(options),
        header: options.header,
        footer: options.footer,
        encryption: buildEncryption(options),
        signature: buildSignature(options),
      };
      await renderSizes({ sizes, options: generateOptions, render: async (variant) => {
        if (facetURL) {
          await renderWithServer({ server: { url: facetURL }, format: 'pdf', options: variant });
        } else {
          await renderPDF({
            variant, renderer, logger, runtimeSelected: !!runtimeSelection(),
            renderers: {
              loadData: async local => new (await import('./utils/data-loader.js')).DataLoader(logger).load(local),
              ensureServer: async () => (await import('./server/local-server.js')).ensureLocalServer({ logger }),
              renderServer: renderWithServer,
              renderLocal: async local => (await import('./generators/pdf.js')).generatePDF({ ...local, liveRenderers }),
            },
          });
        }
      } });
    } });

    logger.success('PDF generated!');
    process.exit(0);
  } catch (error) {
    logger.error(`PDF generation failed: ${error instanceof Error ? error.message : String(error)}`);
    if (options.verbose && error instanceof Error && error.stack) {
      logger.debug(error.stack);
    }
    process.exit(1);
  }
});

// fill-pdf command
program
  .command('fill-pdf <template>')
  .description('Fill AcroForm fields in a template PDF from JSON data using x-pdf-field schema annotations')
  .requiredOption('-s, --schema <file>', 'Path to JSON Schema file with x-pdf-field annotations')
  .option('-d, --data <file>', 'Path to JSON data file')
  .option('-o, --output <path>', 'Output file path or directory', '.')
  .option('-v, --verbose', 'Enable verbose logging')
  .action(async (template: string, options: any) => {
    const logger = new Logger(options.verbose);
    try {
      const { outputDir, outputName } = resolveOutput(options.output);
      const { generateFilledPdf } = await import('./generators/fill-pdf.js');
      await generateFilledPdf({
        template,
        data: options.data,
        schema: options.schema,
        outputDir,
        outputName,
        verbose: options.verbose,
      });
      process.exit(0);
    } catch (error) {
      logger.error(`Form filling failed: ${error instanceof Error ? error.message : String(error)}`);
      if (options.verbose && error instanceof Error && error.stack) {
        logger.debug(error.stack);
      }
      process.exit(1);
    }
  });

// serve command
program
  .command('serve')
  .option('--theme <name>', 'Default document theme (default: facet)')
  .option('--themes-dir <dir>', 'Local directory of editable theme packages (binds to loopback)')
  .option('--pdf-renderer <renderer>', 'Server PDF template renderer: node or page-runtime (default: node)')
  .description('Start API server for rendering templates')
  .option('-p, --port <number>', 'Server port', '3010')
  .option('--socket <path>', 'Serve only the render API on this owner-only Unix socket instead of a TCP port')
  .option('--idle-timeout <ms>', 'With --socket, stop after this long without a render request; 0 never stops (default: 900000)', numericOption(0))
  .option('--templates-dir <dir>', 'Directory containing templates', '.')
  .option('--workers <count>', 'Number of browser workers', '2')
  .option('--max-renders-per-worker <count>', 'Recycle Chromium after this many renders (default: 50)', numericOption(1))
  .option('--max-queue-depth <count>', 'Maximum requests waiting for a browser (default: 20)', numericOption(1))
  .option('--max-worker-age <ms>', 'Recycle Chromium after this age in milliseconds (default: 1800000)', numericOption(1))
  .option('--max-worker-rss <mb>', 'Recycle Chromium above this Linux process-tree RSS (default: 0/off)', numericOption(0))
  .option('--worker-acquire-timeout <ms>', 'Maximum time to wait for a browser worker (default: 30000)', numericOption(1))
  .option('--no-persistent-ssr', 'Disable persistent SSR loaders to reduce idle memory')
  .option('--timeout <ms>', 'Render timeout in milliseconds (default: 300000)')
  .option('--api-key <key>', 'API key for authentication')
  .option('--max-upload <bytes>', 'Max upload size in bytes', '52428800')
  .option('--cache-max-size <bytes>', 'Max render cache size in bytes', '104857600')
  .option('--cache-dir <dir>', 'Render cache directory (default: shared Facet cache)')
  .option('--s3-endpoint <url>', 'S3 endpoint URL')
  .option('--s3-bucket <name>', 'S3 bucket name')
  .option('--s3-region <region>', 'S3 region', 'us-east-1')
  .option('--s3-prefix <prefix>', 'S3 key prefix')
  .option('-v, --verbose', 'Enable verbose logging')
  .option('--sandbox [settings]', 'Enable sandbox via srt (optionally specify settings file path)')
  .action(async (options: any, command: Command) => {
    options = { ...options, ...command.optsWithGlobals() };
    const logger = new Logger(options.verbose);
    try {
      if (options.socket && command.getOptionValueSource('port') === 'cli') throw new Error('--socket replaces the TCP listener; remove --port');
      const { startServer } = await import('./server/preview.js');
      await startServer({
        socket: options.socket,
        idleTimeout: options.idleTimeout,
        port: options.port,
        theme: options.theme,
        themesDir: options.themesDir,
        pdfRenderer: options.pdfRenderer,
        templatesDir: options.templatesDir,
        workers: options.workers,
        maxRendersPerWorker: options.maxRendersPerWorker,
        maxQueueDepth: options.maxQueueDepth,
        maxWorkerAge: options.maxWorkerAge,
        maxWorkerRss: options.maxWorkerRss,
        workerAcquireTimeout: options.workerAcquireTimeout,
        persistentSsr: options.persistentSsr,
        timeout: options.timeout,
        apiKey: options.apiKey,
        maxUpload: options.maxUpload,
        cacheMaxSize: options.cacheMaxSize,
        cacheDir: options.cacheDir,
        verbose: options.verbose,
        s3Endpoint: options.s3Endpoint,
        s3Bucket: options.s3Bucket,
        s3Region: options.s3Region,
        s3Prefix: options.s3Prefix,
        sandbox: options.sandbox,
        skipModules: options.skipModules,
      });
    } catch (error) {
      logger.error(`Server failed: ${error instanceof Error ? error.message : String(error)}`);
      if (options.verbose && error instanceof Error && error.stack) {
        logger.debug(error.stack);
      }
      process.exit(1);
    }
  });

// lint command
program
  .command('lint [paths...]')
  .description('Scan TSX, MDX, and Markdown files with built-in and optional external checks')
  .option('-v, --verbose', 'Show detailed output including passing files')
  .option('--rule <name>', 'Run only a specific built-in rule')
  .option('--severity <level>', 'Minimum severity to report: info, warning or error', 'info')
  .option('--json', 'Emit ESLint-compatible JSON diagnostics')
  .option('--embedded-images', 'Include embedded document image diagnostics')
  .option('--vale', 'Run Vale prose checks for Markdown and MDX files')
  .option('--diagrams', 'Render standalone TSX/MDX diagrams and check exported connectors and border tokens')
  .option('--runtime <selector>', 'Select a local diagram runtime by name, version or folder (repeatable)', (value: string, previous: string[] = []) => [...previous, value])
  .option('--diagrams-ai', 'Review rendered diagram PNGs through Captain (requires --diagrams)')
  .option('--llm-model <captain-selector>', 'Captain selector such as agent:opus:medium (also FACET_LLM_MODEL)')
  .addHelpText('after', '\nUse a default-exported sample that renders without input data. Diagram discovery looks for direct Diagram, FlowDiagram or DiagreDiagram JSX.\n  facet lint --diagrams --diagrams-ai --llm-model agent:opus:medium Flow.sample.tsx\n')
  .action(async (paths: string[], options: any) => {
    const logger = new Logger(options.verbose);
    try {
      const { runLint } = await import('./lint/index.js');
      const exitCode = await runLint({
        paths: paths.length > 0 ? paths : ['.'],
        verbose: options.verbose,
        rule: options.rule,
        severity: options.severity,
        vale: !!options.vale,
        diagrams: !!options.diagrams,
        diagramsAi: !!options.diagramsAi,
        llmModel: options.llmModel,
        logger,
        json: options.json,
        embeddedImages: options.embeddedImages,
      });
      process.exitCode = exitCode;
    } catch (error) {
      logger.error(`Lint failed: ${error instanceof Error ? error.message : String(error)}`);
      if (options.verbose && error instanceof Error && error.stack) {
        process.stderr.write(error.stack + '\n');
      }
      process.exitCode = options.json ? 2 : 1;
    }
  });

// doctor command — environment preflight
program
  .command('doctor')
  .description('Check environment health and inspect bundled, registered, and local rendering runtimes')
  .option('--json', 'Emit machine-readable JSON instead of human output')
  .option('--fix', 'Attempt safe remediations for failed checks (corepack enable, puppeteer install, .gitignore append, native-bindings nuke)')
  .option('-v, --verbose', 'Enable verbose logging')
  .action(async (options: any, command: Command) => {
    options = { ...options, ...command.optsWithGlobals() };
    const logger = new Logger(options.verbose);
    try {
      const { runDoctor } = await import('./commands/doctor.js');
      const exitCode = await runDoctor({
        consumerRoot: process.cwd(),
        verbose: !!options.verbose,
        json: !!options.json,
        fix: !!options.fix,
        skipModules: !!options.skipModules,
      });
      process.exitCode = exitCode;
    } catch (error) {
      logger.error(`Doctor failed: ${error instanceof Error ? error.message : String(error)}`);
      if (options.verbose && error instanceof Error && error.stack) {
        logger.debug(error.stack);
      }
      process.exit(1);
    }
  });

program.on('command:*', () => {
  console.error('Invalid command. See --help for available commands.');
  process.exit(2);
});

async function run(): Promise<void> {
  if (await dispatchLoader()) return;
  // Runtime build has its own --version option. Other commands still accept global flags after their name.
  if (process.argv[2] === 'runtime') program.enablePositionalOptions();
  await program.parseAsync();
}

run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`facet: ${message}`);
  process.exitCode = 1;
});
