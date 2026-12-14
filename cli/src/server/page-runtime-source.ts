import { createHash } from 'node:crypto';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { posix, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unified, type Plugin } from 'unified';
import remarkParse from 'remark-parse';
import remarkMdx from 'remark-mdx';
import remarkFrontmatter from 'remark-frontmatter';
import remarkStringify from 'remark-stringify';
import type { OpenMessage } from '@flanksource/page-runtime/schema';
import { assetPath } from '../utils/assets.js';
import { fontScaleCss } from '../utils/font-size.js';
import { pdfSnapshotLayout } from '../utils/page-size-layout.js';
import type { BrowserLayout } from '../utils/render-layout.js';
import type { RedactPolicy } from '../builders/remark-config.js';
import { discoverThemes } from '../builders/themes.js';
import type { BrowserOrigin } from '../runtime/browser-origin.js';
import { browserTemplateLayout } from '../runtime/browser-template-layout.js';
import { isFile, localSourceReferences } from '../generators/html-source.js';
import type { ParsedRenderRequest } from './request.js';
import type { ResolvedSource } from './render-pipeline.js';
import { RenderError } from './errors.js';

export async function redactMarkdownSource(source: string, policy: RedactPolicy = { allow: {} }): Promise<string> {
  if (!/<\/?Classified(?:\s|>)/.test(source)) return source;
  const { default: redact } = await import(pathToFileURL(assetPath('facet-redact.mjs')).href) as { default: Plugin<[RedactPolicy]> };
  return String(await unified().use(remarkParse).use(remarkMdx).use(remarkFrontmatter).use(redact, policy).use(remarkStringify).process(source));
}

export interface BrowserTemplate {
  fingerprint: string;
  page: string;
  layout: string;
  dependencies: Record<string, string>;
  files: Map<string, Buffer>;
  viewport: BrowserLayout['viewport'];
}

const SOURCE_EXTENSIONS = /\.(?:tsx?|jsx?|mjs|mdx?|css|json|txt|svg|png|jpe?g|gif|apng|webp|avif|ico|woff2?|ttf|otf)$/i;

function projectPath(root: string, file: string): string {
  const path = relative(root, file).split(sep).join('/');
  if (path === '..' || path.startsWith('../') || posix.isAbsolute(path)) {
    throw new RenderError('BROWSER_UNSUPPORTED', `Browser template file outside project root: ${file}`, 400);
  }
  return path;
}

async function referencedFiles(options: BrowserTemplateRequest, page: string): Promise<Map<string, Buffer>> {
  const root = await realpath(options.consumerRoot);
  const files = new Map<string, Buffer>();
  let remaining = options.maxBytes;
  async function collect(file: string): Promise<void> {
    options.signal.throwIfAborted();
    const path = projectPath(root, file);
    if (files.has(path)) return;
    if (path.startsWith('dist/') || path.split('/').includes('node_modules') || !SOURCE_EXTENSIONS.test(path)) {
      throw new RenderError('BROWSER_UNSUPPORTED', `Unsupported browser template file ${path}`, 400);
    }
    projectPath(root, await realpath(file));
    const tooLarge = () => new RenderError('BROWSER_UNSUPPORTED', 'Browser template exceeds the configured source size limit', 400);
    if ((await stat(file)).size > remaining) throw tooLarge();
    let bytes = await readFile(file, { signal: options.signal });
    remaining -= bytes.length;
    if (remaining < 0) throw tooLarge();
    if (/\.mdx?$/i.test(path)) bytes = Buffer.from(await redactMarkdownSource(bytes.toString('utf8'), options.redact));
    files.set(path, bytes);
    if (/\.(?:tsx?|jsx?|mjs|mdx?|css)$/i.test(path)) {
      for (const child of await localSourceReferences(file, bytes.toString('utf8'))) await collect(child);
    }
  }
  await collect(join(root, page));
  if (!options.skipModules) {
    for (let dir = posix.dirname(page); ; dir = posix.dirname(dir)) {
      const manifest = join(root, dir, 'package.json');
      if (await isFile(manifest)) await collect(manifest);
      if (dir === '.') break;
    }
  }
  return files;
}

async function workspaceFiles(options: { root: string; entry: string; maxBytes: number; redact?: RedactPolicy; signal: AbortSignal }): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  let size = 0;
  async function collect(directory: string): Promise<void> {
    options.signal.throwIfAborted();
    const entries = await readdir(join(options.root, directory), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = posix.join(directory, entry.name);
      if (entry.isDirectory()) await collect(path);
      else if (entry.isFile() && SOURCE_EXTENSIONS.test(path)) {
        let bytes = await readFile(join(options.root, path), { signal: options.signal });
        size += bytes.length;
        if (size > options.maxBytes) throw new RenderError('BROWSER_UNSUPPORTED', 'Browser template exceeds the configured source size limit', 400);
        if (/\.mdx?$/i.test(path)) {
          try { bytes = Buffer.from(await redactMarkdownSource(bytes.toString('utf8'), options.redact)); }
          catch (error) {
            // A document that does not parse cannot be imported as MDX either: leave it out, never send it
            // unredacted. A template importing it fails to link, and the local renderer reports why.
            if (path === options.entry) throw error;
            continue;
          }
        }
        files.set(path, bytes);
      }
    }
  }
  await collect('');
  return files;
}

function templateDependencies(files: Map<string, Buffer>, entry: string): Record<string, string> {
  const dependencies: Record<string, string> = Object.create(null);
  const lineage = posix.dirname(entry).split('/').filter(part => part !== '.');
  for (let depth = 0; depth <= lineage.length; depth++) {
    const manifest = files.get(posix.join(...lineage.slice(0, depth), 'package.json'));
    if (!manifest) continue;
    const { dependencies: declared, optionalDependencies, overrides, resolutions, pnpm } = JSON.parse(manifest.toString('utf8'));
    if (overrides || resolutions || pnpm?.overrides) throw new RenderError('BROWSER_UNSUPPORTED', 'Browser templates use the pinned runtime and do not accept package overrides', 400);
    Object.assign(dependencies, declared, optionalDependencies);
  }
  return dependencies;
}

export interface BrowserTemplateRequest {
  consumerRoot: string;
  entryFile: string;
  /** Frame viewport the template is laid out against. */
  viewport: BrowserLayout['viewport'];
  /** Page sizing applied in the frame; omitted, the template keeps its natural size. */
  pageLayout?: BrowserLayout;
  redact?: RedactPolicy;
  dependencies?: Record<string, string>;
  theme?: string;
  workspaceTheme?: ParsedRenderRequest['workspaceTheme'];
  headerCode?: string;
  footerCode?: string;
  postProcessCss?: boolean;
  fontSize?: number;
  css?: string;
  /** Markdown renders as an article in the default page, matching the Vite renderer's HTML. */
  markdownArticle?: boolean;
  referencedOnly?: boolean;
  skipModules: boolean;
  maxBytes: number;
  signal: AbortSignal;
}

/** The page runtime's view of a template project: its source files, layout and declared dependencies. */
export async function readTemplateProject(options: BrowserTemplateRequest): Promise<BrowserTemplate> {
  const page = projectPath(options.consumerRoot, resolve(options.consumerRoot, options.entryFile.split('\\').join('/')));
  const files = options.referencedOnly
    ? await referencedFiles(options, page)
    : await workspaceFiles({ root: options.consumerRoot, entry: page, maxBytes: options.maxBytes, redact: options.redact, signal: options.signal });
  if (!files.has(page) || !/\.(?:tsx?|jsx?|mjs|mdx?)$/i.test(page)) throw new RenderError('BROWSER_UNSUPPORTED', `Unsupported browser template entry ${page}`, 400);
  const dependencies = options.skipModules ? {} : { ...templateDependencies(files, page), ...options.dependencies };
  for (const [name, range] of Object.entries(dependencies)) {
    if (typeof range !== 'string' || !range || /[:/]/.test(range)) throw new RenderError('BROWSER_UNSUPPORTED', `Unsupported browser dependency ${name}@${String(range)}`, 400);
  }
  const theme = options.workspaceTheme ?? (options.theme && options.theme !== 'facet' ? discoverThemes(process.cwd()).find(theme => theme.id === options.theme) : undefined);
  if (options.theme && options.theme !== 'facet' && !theme) throw new RenderError('INVALID_REQUEST', `Unknown theme ${options.theme}`, 400);
  if (options.workspaceTheme) dependencies[options.workspaceTheme.package] = options.workspaceTheme.version;
  const layout = '.facet-render-layout.tsx';
  const { pageLayout } = options;
  files.set(layout, Buffer.from(browserTemplateLayout({
    page, themeModule: theme?.module ?? '@flanksource/facet/Theme', redact: options.redact,
    header: !!options.headerCode, footer: !!options.footerCode, stylesheet: './.facet-render.css', dynamicStyles: options.postProcessCss !== false,
    ...(pageLayout ? { pageLayout: { ...pageLayout, css: '' } } : {}),
    ...(options.markdownArticle ? { prose: true, defaultMarkdownPage: true } : {}),
  })));
  files.set('.facet-render.css', Buffer.from([pageLayout?.css, options.fontSize == null ? undefined : fontScaleCss(options.fontSize), options.css].filter(Boolean).join('\n')));
  if (options.headerCode) files.set('.facet-render-header.tsx', Buffer.from(options.headerCode));
  if (options.footerCode) files.set('.facet-render-footer.tsx', Buffer.from(options.footerCode));
  const hash = createHash('sha256').update(JSON.stringify({ page, dependencies, themeBuild: options.workspaceTheme?.build, viewport: options.viewport }));
  for (const path of [...files.keys()].sort()) hash.update(JSON.stringify([path, files.get(path)!.length])).update(files.get(path)!);
  return { fingerprint: hash.digest('hex'), page, layout, dependencies, files, viewport: options.viewport };
}

export async function readBrowserTemplate(options: { source: ResolvedSource; parsed: ParsedRenderRequest; skipModules: boolean; maxBytes: number; signal: AbortSignal }): Promise<BrowserTemplate> {
  const { source, parsed } = options;
  const pageLayout = pdfSnapshotLayout({ override: parsed.pageSizeOverride, defaultSize: parsed.pdfOptions?.defaultPageSize, landscape: parsed.pdfOptions?.landscape });
  return readTemplateProject({
    consumerRoot: source.consumerRoot, entryFile: source.entryFile, viewport: pageLayout.viewport, pageLayout,
    redact: parsed.redact, dependencies: parsed.dependencies, theme: parsed.theme, workspaceTheme: parsed.workspaceTheme,
    headerCode: parsed.headerCode, footerCode: parsed.footerCode, postProcessCss: parsed.postProcessCss,
    fontSize: parsed.fontSize, css: parsed.css,
    skipModules: options.skipModules, maxBytes: options.maxBytes, signal: options.signal,
  });
}

export function publishRenderSource(origin: BrowserOrigin, source: BrowserTemplate): { open: OpenMessage; dispose: () => void } {
  const resource = origin.mountSources(source.files);
  const prefix = `${source.fingerprint}/`;
  const page = prefix + source.page;
  const layout = prefix + source.layout;
  const files = {
    [page]: source.files.get(source.page)!.toString('utf8'),
    [layout]: source.files.get(source.layout)!.toString('utf8'),
  };
  return {
    open: { page, layout, manifest: { dependencies: source.dependencies }, files, sourceProvider: { url: resource.url, paths: [...source.files.keys()] } },
    dispose: resource.dispose,
  };
}
