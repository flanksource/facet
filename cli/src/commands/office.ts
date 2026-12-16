import { type Command, Option } from 'commander';
import { parseRedactAllow } from '../builders/remark-config.js';
import { generateDOCX, generatePPTX, generateGFM, generateGFMAzureDevOps } from '../generators/office.js';
import type { GenerateOptions, RenderFormat } from '../types.js';
import { Logger } from '../utils/logger.js';
import { resolveOutput } from '../utils/resolve-output.js';
import { renderWithServer, resolveFacetURL } from '../utils/server-render.js';
import { resolveEmbed, type EmbedFormat, type EmbedSize } from '../utils/embed.js';
import { addEmbedOptions } from './embed-options.js';

interface DocumentFlags {
  theme?: string;
  data?: string;
  dataLoader?: string;
  output: string;
  outputNameField: string;
  schema?: string;
  validate: boolean;
  verbose: number;
  refresh?: boolean;
  clearCache?: boolean;
  skipModules?: boolean;
  allow: string[];
  live?: boolean;
  postProcessCss?: boolean;
  fontSize?: number;
  embedFormat?: EmbedFormat;
  embedSize?: EmbedSize;
  inline?: boolean;
  markdownStyle?: GenerateOptions['markdownStyle'];
  sandbox?: string | boolean;
  facetUrl?: string;
}

export function registerDocumentCommands(options: {
  program: Command;
  addSharedOptions: (command: Command) => Command;
  ensureRenderReady: (format: RenderFormat, flags: Record<string, unknown>, logger: Logger) => Promise<void>;
  parseDataLoaderArgs: () => string[];
}): void {
  const generators = { docx: generateDOCX, pptx: generatePPTX, gfm: generateGFM, 'gfm-azure-devops': generateGFMAzureDevOps };
  const descriptions = {
    docx: 'Generate editable Word documents',
    pptx: 'Generate editable PowerPoint slides with automatic pagination',
    gfm: 'Generate GitHub Flavored Markdown with linked images',
    'gfm-azure-devops': 'Generate Azure DevOps PR comment Markdown with linked images',
  };
  for (const format of Object.keys(generators) as (keyof typeof generators)[]) {
    const command = options.addSharedOptions(options.program.command(`${format} <templates...>`)
      .description(descriptions[format])
      .option('-s, --schema <file>', 'Path to JSON Schema file for data validation')
      .option('--no-validate', 'Skip data validation'));
    if (format === 'docx' || format === 'pptx') {
      addEmbedOptions(command, format === 'docx' ? 'pdf' : 'png')
      .addHelpText('after', format === 'docx'
        ? '\nWord exports use Page/Header/Footer template props. With --embed-format pdf (default), headers, footers, figures and diagrams are captured as PDF and PNG, then embedded as EMF pictures containing both representations; --embed-format png inserts figures and diagrams as plain PNG pictures. --embed-size sets the PNG resolution. Page numbers stay native. PDF export rendering depends on the viewer. Ordinary images and logos remain images.\n'
        : '\nOffice exports use Page/Header/Footer template props. Select powerpoint-wide (16:9) or powerpoint-standard (4:3) with pageSize. A deck must use one PowerPoint size. Other templates reflow to 16:9. Complex visuals are embedded as PNG pictures (default) or, with --embed-format pdf, figures and diagrams as EMF pictures holding a PDF and a PNG fallback; --embed-size sets the PNG resolution. Default body size is 18pt.\n');
    } else {
      command.addOption(new Option('--markdown-style <style>', 'Platform formatting or the subset shared by both platforms').choices(['auto', 'portable']));
      command.option('--inline', 'Embed Base64 images instead of writing <name>.images/ beside the Markdown file');
    }
    command.action(async (templates: string[], _flags: DocumentFlags, command: Command) => {
        const flags = command.optsWithGlobals<DocumentFlags>();
        const logger = new Logger(flags.verbose);
        try {
          if (format === 'docx' || format === 'pptx') resolveEmbed({ target: format, format: flags.embedFormat, size: flags.embedSize });
          const facetURL = resolveFacetURL(flags.facetUrl);
          await options.ensureRenderReady(format, { ...flags, facetURL }, logger);
          for (const template of templates) {
            const { outputDir, outputName } = resolveOutput(flags.output);
            const generateOptions: GenerateOptions = {
              template, data: flags.data, dataLoader: flags.dataLoader, dataLoaderArgs: options.parseDataLoaderArgs(),
              outputDir, outputName: templates.length === 1 ? outputName : undefined,
              outputNameField: flags.outputNameField, schema: flags.schema, validate: flags.validate, verbose: flags.verbose,
              refresh: flags.refresh, clearCache: flags.clearCache, skipModules: flags.skipModules,
              redact: parseRedactAllow(flags.allow), live: flags.live, postProcessCss: flags.postProcessCss,
              theme: flags.theme, fontSize: flags.fontSize, embedFormat: flags.embedFormat, embedSize: flags.embedSize, inlineImages: flags.inline, markdownStyle: flags.markdownStyle, sandbox: flags.sandbox,
            };
            if (facetURL) await renderWithServer({ server: { url: facetURL }, format, options: generateOptions });
            else await generators[format](generateOptions);
          }
        } catch (error) {
          logger.error(`${format.toUpperCase()} generation failed: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 1;
        }
      });
  }
}
