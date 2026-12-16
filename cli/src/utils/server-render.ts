import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import type { GenerateOptions, RenderFormat } from '../types.js';
import { writeMarkdown } from '../markdown/files.js';
import { protectTemplate } from './resolve-output.js';
import { renderFormatMetadata } from '../server/render-format.js';
import { DataLoader } from './data-loader.js';
import { DataValidator } from './validator.js';
import { Logger } from './logger.js';
import { scopeHTML } from './css-scoper.js';
import { applyPDFSecurity } from './pdf-security.js';
import { resolveTemplateSource } from './template-source.js';
import { runLowPriority } from './subprocess-priority.js';
import { socketFetch } from './socket-http.js';

const archiveExcludes = [
  '.git', '.facet', '.gavel', '.task', '.tmp', 'node_modules',
  'dist', 'dist-*', 'npm-dist', 'coverage', '.DS_Store',
];

/** A remote Facet server takes the project as an upload; the local socket server reads it in place. */
export type ServerTransport = { url: string } | { socket: string };

export interface ServerRenderOptions {
  server: ServerTransport;
  format: RenderFormat;
  options: GenerateOptions;
}

/** A Facet server's error response, with the code a caller can act on (such as BROWSER_UNSUPPORTED). */
export class FacetServerError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message);
    this.name = 'FacetServerError';
  }
}

export function resolveFacetURL(flag?: string, environment = process.env['FACET_URL']): string | undefined {
  const value = flag?.trim() || environment?.trim();
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Facet URL must use http or https: ${value}`);
  }
  return url.toString().replace(/\/$/, '');
}

function rejectLocalOnlyOptions(options: GenerateOptions): void {
  const unsupported = [
    options.clearCache ? '--clear-cache' : undefined,
    options.skipModules ? '--skip-modules' : undefined,
    options.sandbox ? '--sandbox' : undefined,
  ].filter((option): option is string => option != null);
  if (unsupported.length > 0) {
    throw new Error(`${unsupported.join(', ')} cannot be used with --facet-url; configure these on the Facet server`);
  }
}

async function createProjectArchive(template: string, options: GenerateOptions): Promise<{
  archive: Buffer;
  entryFile: string;
}> {
  const { consumerRoot, entryFile } = await projectSource(template, options);
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'facet-upload-'));
  const archivePath = join(temporaryDirectory, 'project.tar.gz');
  try {
    await runLowPriority({
      command: 'tar',
      args: [
        '-czf', archivePath,
        ...archiveExcludes.map((pattern) => `--exclude=${pattern}`),
        '-C', consumerRoot,
        '.',
      ],
    });
    return { archive: await readFile(archivePath), entryFile };
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

/** The template's project root and its path inside it, as the server resolves a project. */
async function projectSource(template: string, options: GenerateOptions): Promise<{ consumerRoot: string; entryFile: string }> {
  const source = await resolveTemplateSource(template, {
    refresh: options.refresh,
    verbose: Boolean(options.verbose),
  });
  const absoluteTemplate = resolve(source.consumerRoot ?? process.cwd(), source.templatePath);
  const consumerRoot = source.consumerRoot ?? (absoluteTemplate.startsWith(`${resolve(process.cwd())}${sep}`)
    ? resolve(process.cwd())
    : dirname(absoluteTemplate));
  const entryFile = relative(consumerRoot, absoluteTemplate).split(sep).join('/');
  if (!entryFile || entryFile === '..' || entryFile.startsWith('../')) {
    throw new Error(`Template must be inside its project root: ${template}`);
  }
  return { consumerRoot, entryFile };
}

async function serverError(response: Response): Promise<FacetServerError> {
  const text = await response.text();
  let message = text || response.statusText;
  let code: string | undefined;
  try {
    const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
    message = parsed.error?.message || message;
    code = parsed.error?.code;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return new FacetServerError(response.status, code, `Facet server returned ${response.status}: ${message}`);
}

async function serverFetch(server: ServerTransport, path: string, init: { method?: string; headers?: Record<string, string>; body?: string | FormData } = {}): Promise<Response> {
  const label = 'url' in server ? new URL(server.url).origin : `unix:${server.socket}`;
  if (!('url' in server) && init.body instanceof FormData) throw new Error('The local socket server takes JSON render requests');
  let response: Response;
  try {
    response = 'url' in server
      ? await fetch(new URL(path, `${server.url}/`), init)
      : await socketFetch(server.socket, path, { ...init, body: init.body as string | undefined });
  } catch (error) {
    throw new Error(`Failed to reach Facet server at ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw await serverError(response);
  return response;
}

async function readOptionalFile(path?: string): Promise<string | undefined> {
  return path ? readFile(resolve(path), 'utf-8') : undefined;
}

export async function renderWithServer({ server, format, options }: ServerRenderOptions): Promise<void> {
  if ('url' in server) rejectLocalOnlyOptions(options);
  const logger = new Logger(options.verbose);
  const dataLoader = new DataLoader(logger);
  const { data, outputName } = await dataLoader.load(options);
  if (options.validate && options.schema) {
    await new DataValidator(logger).validate(data, options.schema);
  }

  const renderOptions = {
    format,
    htmlMode: options.htmlMode,
    htmlRuntimeOrigin: options.htmlRuntimeOrigin,
    htmlCssScope: options.htmlMode === 'linked' || options.htmlMode === 'bundle' ? options.cssScope : undefined,
    theme: options.theme,
    filename: `${outputName}.${renderFormatMetadata(format).extension}`,
    live: options.live,
    postProcessCss: options.postProcessCss,
    // Must travel with the request: a redaction policy applied locally but not
    // sent renders correctly here and publishes classified content over there.
    redact: options.redact,
    // Top level so it reaches html and png too; also left in pdfOptions below
    // so an older server still honours it for PDFs.
    fontSize: options.fontSize,
    embedFormat: options.embedFormat,
    embedSize: options.embedSize,
    markdownStyle: options.markdownStyle,
    pageSizeOverride: options.pageSizeOverride,
    headerCode: await readOptionalFile(options.header),
    footerCode: await readOptionalFile(options.footer),
    pdfOptions: format === 'pdf' ? {
      defaultPageSize: options.pageSize,
      landscape: options.landscape,
      margins: options.margins,
      debug: options.debug,
      debugTypography: options.debugTypography,
      fontSize: options.fontSize,
    } : undefined,
    pngOptions: format === 'png' ? options.pngOptions : undefined,
  };
  let body: string | FormData;
  if ('url' in server) {
    const { archive, entryFile } = await createProjectArchive(options.template, options);
    body = new FormData();
    body.set('archive', new Blob([new Uint8Array(archive)], { type: 'application/gzip' }), 'project.tar.gz');
    body.set('data', JSON.stringify(data));
    body.set('options', JSON.stringify({ ...renderOptions, entryFile }));
  } else {
    const { consumerRoot, entryFile } = await projectSource(options.template, options);
    body = JSON.stringify({ ...renderOptions, data, path: { root: consumerRoot, entryFile } });
  }

  logger.info(`Submitting ${basename(options.template)} to ${'url' in server ? new URL(server.url).origin : 'the local render server'}`);
  const response = await serverFetch(server, '/render', { method: 'POST', body, ...(typeof body === 'string' ? { headers: { 'content-type': 'application/json' } } : {}) });
  let output: Buffer | string;
  let script: string | undefined;
  if (format === 'html' && options.htmlMode === 'bundle') {
    const artifact = await response.json() as { html?: unknown; script?: unknown };
    if (typeof artifact.html !== 'string' || typeof artifact.script !== 'string') throw new Error('Facet server did not return a bundled HTML document');
    output = artifact.html;
    script = artifact.script;
  } else if (format === 'html') {
    const html = await response.text();
    output = options.cssScope && (!options.htmlMode || options.htmlMode === 'inline') ? scopeHTML(html, { scopeClass: options.cssScope }) : html;
  } else {
    const result = await response.json() as { url?: unknown };
    if (typeof result.url !== 'string' || !result.url) {
      throw new Error(`Facet server ${format.toUpperCase()} response did not include a result URL`);
    }
    const pdfResponse = await serverFetch(server, 'url' in server ? new URL(result.url, `${server.url}/`).href : new URL(result.url, 'http://localhost').pathname);
    output = Buffer.from(await pdfResponse.arrayBuffer());
    if (format === 'pdf' && (options.encryption || options.signature)) {
      output = await applyPDFSecurity(output, {
        encryption: options.encryption,
        signature: options.signature,
      });
    }
  }

  const outputDirectory = resolve(process.cwd(), options.outputDir);
  const finalOutputName = options.outputName ?? outputName;
  const outputPath = join(outputDirectory, `${finalOutputName}.${renderFormatMetadata(format).extension}`);
  await mkdir(outputDirectory, { recursive: true });
  if (script !== undefined) await writeFile(join(outputDirectory, `${finalOutputName}.js`), script, 'utf-8');
  protectTemplate(options.template, outputPath);
  if ((format === 'gfm' || format === 'gfm-azure-devops') && !options.inlineImages) await writeMarkdown(outputPath, output);
  else await writeFile(outputPath, output);
  logger.success(`${format.toUpperCase()} generated by Facet server: ${outputPath}`);
}
