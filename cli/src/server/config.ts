import { resolve } from 'node:path';
import { renderCacheMaxBytes } from './render-cache.js';

export interface S3Config {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix?: string;
  presignExpiry: number;
}

export type PDFRenderer = 'node' | 'page-runtime';

export interface ServerConfig {
  pdfRenderer?: PDFRenderer;
  /** Serve only the render API on this Unix socket instead of a TCP port. */
  socket?: string;
  /** Stop after this long with no request in flight (socket mode). */
  idleTimeoutMs?: number;
  theme?: string;
  themesDir?: string;
  port: number;
  templatesDir: string;
  workers: number;
  maxRendersPerWorker: number;
  maxQueueDepth: number;
  maxWorkerAgeMs: number;
  maxWorkerRssMb: number;
  workerAcquireTimeoutMs: number;
  persistentSsr: boolean;
  renderTimeout: number;
  apiKey?: string;
  maxUploadSize: number;
  verbose: boolean;
  cacheMaxSize: number;
  cacheDir?: string;
  s3?: S3Config;
  sandbox?: string | boolean;
  skipModules: boolean;
}

export interface ServerCLIFlags {
  pdfRenderer?: string;
  socket?: string;
  idleTimeout?: string | number;
  theme?: string;
  themesDir?: string;
  port?: string;
  templatesDir?: string;
  workers?: string;
  maxRendersPerWorker?: string | number;
  maxQueueDepth?: string | number;
  maxWorkerAge?: string | number;
  maxWorkerRss?: string | number;
  workerAcquireTimeout?: string | number;
  persistentSsr?: boolean;
  timeout?: string;
  apiKey?: string;
  maxUpload?: string;
  cacheMaxSize?: string;
  cacheDir?: string;
  verbose?: boolean;
  s3Endpoint?: string;
  s3Bucket?: string;
  s3Region?: string;
  s3Prefix?: string;
  sandbox?: string | boolean;
  skipModules?: boolean;
}

export const DEFAULT_RENDER_TIMEOUT_MS = 300_000;

/**
 * Upper bound for any value handed to setTimeout: it stores the delay as a
 * 32-bit signed integer, and anything larger silently fires after 1ms.
 */
export const MAX_TIMEOUT_MS = 2_147_483_647;

function intOption(
  value: string | number | undefined,
  fallback: number,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

export function loadConfig(flags: ServerCLIFlags): ServerConfig {
  const pdfRenderer = flags.pdfRenderer ?? process.env['FACET_PDF_RENDERER'] ?? 'node';
  if (pdfRenderer !== 'node' && pdfRenderer !== 'page-runtime') throw new Error(`Unknown PDF renderer ${pdfRenderer}; choose node or page-runtime`);
  const config: ServerConfig = {
    pdfRenderer,
    theme: flags.theme,
    themesDir: flags.themesDir,
    port: parseInt(flags.port ?? process.env['FACET_PORT'] ?? '3010', 10),
    templatesDir: flags.templatesDir ?? process.env['FACET_TEMPLATES_DIR'] ?? '.',
    workers: parseInt(flags.workers ?? process.env['FACET_WORKERS'] ?? '2', 10),
    maxRendersPerWorker: intOption(flags.maxRendersPerWorker ?? process.env['FACET_MAX_RENDERS_PER_WORKER'], 50, 1),
    maxQueueDepth: intOption(flags.maxQueueDepth ?? process.env['FACET_MAX_QUEUE_DEPTH'], 20, 1),
    maxWorkerAgeMs: intOption(flags.maxWorkerAge ?? process.env['FACET_MAX_WORKER_AGE_MS'], 1_800_000, 1),
    maxWorkerRssMb: intOption(flags.maxWorkerRss ?? process.env['FACET_MAX_WORKER_RSS_MB'], 0, 0),
    workerAcquireTimeoutMs: intOption(flags.workerAcquireTimeout ?? process.env['FACET_WORKER_ACQUIRE_TIMEOUT_MS'], 30_000, 1),
    persistentSsr: flags.persistentSsr ?? process.env['FACET_PERSISTENT_SSR'] !== 'false',
    renderTimeout: intOption(flags.timeout ?? process.env['FACET_RENDER_TIMEOUT'], DEFAULT_RENDER_TIMEOUT_MS, 1, MAX_TIMEOUT_MS),
    apiKey: flags.apiKey ?? process.env['FACET_API_KEY'],
    maxUploadSize: parseInt(flags.maxUpload ?? process.env['FACET_MAX_UPLOAD'] ?? '52428800', 10),
    cacheMaxSize: renderCacheMaxBytes(flags.cacheMaxSize),
    cacheDir: flags.cacheDir,
    verbose: flags.verbose ?? false,
    sandbox: flags.sandbox,
    skipModules: flags.skipModules ?? false,
  };
  if (flags.socket) {
    const s3 = flags.s3Endpoint ?? process.env['FACET_S3_ENDPOINT'] ?? flags.s3Bucket ?? process.env['FACET_S3_BUCKET'];
    const conflicts = [config.apiKey && '--api-key', config.themesDir && '--themes-dir', s3 && 'the S3 options'].filter(Boolean);
    if (conflicts.length) throw new Error(`--socket serves the render API to the local user only; remove ${conflicts.join(', ')}`);
    config.socket = resolve(flags.socket);
    config.idleTimeoutMs = intOption(flags.idleTimeout, 900_000, 0, MAX_TIMEOUT_MS);
  } else if (flags.idleTimeout !== undefined) {
    throw new Error('--idle-timeout applies to --socket servers');
  }

  const s3Endpoint = flags.s3Endpoint ?? process.env['FACET_S3_ENDPOINT'];
  const s3Bucket = flags.s3Bucket ?? process.env['FACET_S3_BUCKET'];
  if (s3Endpoint && s3Bucket) {
    config.s3 = {
      endpoint: s3Endpoint,
      bucket: s3Bucket,
      region: flags.s3Region ?? process.env['FACET_S3_REGION'] ?? 'us-east-1',
      accessKeyId: process.env['AWS_ACCESS_KEY_ID'] ?? '',
      secretAccessKey: process.env['AWS_SECRET_ACCESS_KEY'] ?? '',
      prefix: flags.s3Prefix ?? process.env['FACET_S3_PREFIX'],
      presignExpiry: parseInt(process.env['FACET_S3_PRESIGN_EXPIRY'] ?? '3600', 10),
    };
  }

  return config;
}
