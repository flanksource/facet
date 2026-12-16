import { writeMarkdown } from '../markdown/files.js';
import { generateMarkdownBuffer, type MarkdownFormat } from '../markdown/index.js';
import { protectTemplate } from '../utils/resolve-output.js';
import { renderFormatMetadata } from '../server/render-format.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { GenerateOptions } from '../types.js';
import { acquireBrowser } from '../browser/pool.js';
import { Logger } from '../utils/logger.js';
import { RenderTimings } from '../utils/performance.js';
import { generateOfficeBuffer } from '../office/index.js';
import { officeLayout } from '../office/layout.js';
import { renderTemplateHTML } from './html.js';

async function generateDocument(options: GenerateOptions, format: 'docx' | 'pptx' | MarkdownFormat): Promise<void> {
  if (options.encryption || options.signature || options.pngOptions || options.pageSize || options.landscape || options.margins || options.header || options.footer) {
    throw new Error(`${format} does not support PDF/PNG options`);
  }
  const markdown = format === 'gfm' || format === 'gfm-azure-devops';
  if (markdown && (options.embedFormat || options.pageSizeOverride)) throw new Error('Markdown does not support embedFormat or pageSizeOverride');
  const logger = new Logger(options.verbose);
  const timings = options.timings ?? new RenderTimings();
  const { html, outputName, consumerRoot, templatePath } = await renderTemplateHTML({ options: { ...options, timings }, layout: markdown ? undefined : officeLayout(format, options.fontSize) });
  const browser = await acquireBrowser({ logger });
  try {
    const buffer = markdown
      ? await timings.measure('markdown-generation', () => generateMarkdownBuffer({ markdownStyle: options.markdownStyle, browser, html, format, source: { root: consumerRoot ?? process.cwd(), entryFile: templatePath }, fontSize: options.fontSize, embedSize: options.embedSize }))
      : await timings.measure(`${format}-generation`, () => generateOfficeBuffer({ browser, html, format, fontSize: options.fontSize, embedFormat: options.embedFormat, embedSize: options.embedSize, verbose: options.verbose, consumerRoot }));
    const outputDir = resolve(options.outputDir);
    await mkdir(outputDir, { recursive: true });
    const outputPath = join(outputDir, `${outputName}.${renderFormatMetadata(format).extension}`);
    protectTemplate(options.template, outputPath);
    if (markdown && !options.inlineImages) await writeMarkdown(outputPath, buffer);
    else await writeFile(outputPath, buffer);
    logger.success(`${format.toUpperCase()} generated: ${outputPath}`);
  } finally {
    await browser.close();
  }
  timings.log(logger);
}

export function generateDOCX(options: GenerateOptions): Promise<void> { return generateDocument(options, 'docx'); }
export function generatePPTX(options: GenerateOptions): Promise<void> { return generateDocument(options, 'pptx'); }
export function generateGFM(options: GenerateOptions): Promise<void> { return generateDocument(options, 'gfm'); }
export function generateGFMAzureDevOps(options: GenerateOptions): Promise<void> { return generateDocument(options, 'gfm-azure-devops'); }
