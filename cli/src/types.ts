import type { RedactPolicy } from './builders/remark-config.js';

export type RemoteRefType = 'github' | 'https' | 'git+ssh' | 'npm';

export interface RemoteRef {
  type: RemoteRefType;
  repoUrl: string;
  subPath: string;
  ref: string;
}

export interface ResolvedTemplate {
  consumerRoot: string;
  templateFile: string;
  resolvedSha?: string;
}

export type RenderFormat = 'html' | 'pdf' | 'png' | 'docx' | 'pptx' | 'gfm' | 'gfm-azure-devops';
export type HTMLExportMode = 'linked' | 'inline' | 'bundle';

export interface PNGViewport {
  width: number;
  height: number;
}

export interface PNGOptions {
  /** Output width in pixels; scales the capture, never resizes the DOM. */
  width?: number;
  /** Output height in pixels; scales the capture, never resizes the DOM. */
  height?: number;
  selector?: string;
  /** Browser viewport the page is laid out against before capture. */
  viewport?: PNGViewport;
  /** Trim the uniform background border off the capture before scaling. */
  autocrop?: boolean;
  /** Background margin left around autocropped content, in capture pixels. */
  autocropPadding?: number;
}

export interface GenerateOptions {
  template: string;
  theme?: string;
  loadedData?: LoadedData;
  data?: string;
  dataLoader?: string;
  dataLoaderArgs?: string[];
  outputDir: string;
  outputName?: string;
  outputNameField: string;
  cssScope?: string;
  htmlMode?: HTMLExportMode;
  /** Embed Markdown images as data URIs instead of writing a sibling asset directory. */
  inlineImages?: boolean;
  markdownStyle?: import('./markdown/policy.js').MarkdownStyle;
  htmlRuntimeOrigin?: string;
  schema?: string;
  srcDir?: string;
  validate: boolean;
  /** Verbosity: false/0 quiet, 1 (-v) Vite progress, 2 (-vv) Vite debug, 3 (-vvv) plugin debug + profile. */
  verbose: boolean | number;
  refresh?: boolean;
  clearCache?: boolean;
  /** Use the shared Facet-only module install and ignore consumer package metadata. */
  skipModules?: boolean;
  /**
   * Which classified regions this render may carry, per attribute. A region
   * declaring a value outside the permitted set is removed before compilation;
   * a region declaring an attribute with no policy fails the render.
   */
  redact?: RedactPolicy;
  /**
   * Render in a live browser (Vite dev server + Puppeteer) instead of SSR.
   * Required for templates using DOM-measuring components (diagrams/react-xarrows).
   */
  live?: boolean;
  /** Renderer for a live inline HTML snapshot; the default picks one from the other options (see selectLiveRenderer). */
  liveRenderer?: import('./generators/live-renderer-select.js').LiveRenderer;
  /** Live renderers shared by the templates of one command, which owns and closes them; omitted, the render starts its own. */
  liveRenderers?: import('./generators/live-renderers.js').LiveRenderers;
  /** Rebuild CSS after rendering so data-dependent class names are included. */
  postProcessCss?: boolean;
  /** Run the SSR loader inside a sandbox-runtime jail (path to settings, or true for the default). */
  sandbox?: string | boolean;
  debug?: boolean;
  pageSize?: string;
  pageSizeOverride?: string;
  landscape?: boolean;
  margins?: { top?: number; bottom?: number; left?: number; right?: number };
  header?: string;
  footer?: string;
  debugTypography?: boolean;
  fontSize?: number;
  /** Final HTML output only: reveal <SlideNotes> as speaker-notes panels. PDF/PNG reuse generateHTML and must not set it. */
  showSlideNotes?: boolean;
  embedFormat?: import('./utils/embed.js').EmbedFormat;
  embedSize?: import('./utils/embed.js').EmbedSize;
  encryption?: import('./utils/pdf-security.js').PDFEncryptionOptions;
  signature?: import('./utils/pdf-security.js').PDFSignatureOptions;
  pngOptions?: PNGOptions;
  timings?: import('./utils/performance.js').RenderTimings;
}

export interface LoadedData {
  data: Record<string, unknown>;
  outputName: string;
}

export interface RenderedTemplate {
  html: string;
  css: string;
}
