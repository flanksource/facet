import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { loadConfig } from './config.js';
import { serverCacheDirectory } from '../runtime/workspace.js';

const limitEnvNames = [
  'FACET_MAX_RENDERS_PER_WORKER',
  'FACET_MAX_QUEUE_DEPTH',
  'FACET_MAX_WORKER_AGE_MS',
  'FACET_MAX_WORKER_RSS_MB',
  'FACET_WORKER_ACQUIRE_TIMEOUT_MS',
  'FACET_RENDER_TIMEOUT',
] as const;
const savedEnv = new Map(limitEnvNames.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('loadConfig worker limits', () => {
  it('propagates the global skip-modules flag without an environment fallback', () => {
    expect(loadConfig({ skipModules: true }).skipModules).toBe(true);
    expect(loadConfig({}).skipModules).toBe(false);
  });

  it('falls back to defaults for invalid environment values', () => {
    process.env.FACET_MAX_RENDERS_PER_WORKER = 'NaN';
    process.env.FACET_MAX_QUEUE_DEPTH = '0';
    process.env.FACET_MAX_WORKER_AGE_MS = '1.5';
    process.env.FACET_MAX_WORKER_RSS_MB = '-1';
    process.env.FACET_WORKER_ACQUIRE_TIMEOUT_MS = 'Infinity';

    const config = loadConfig({});
    expect(config.maxRendersPerWorker).toBe(50);
    expect(config.maxQueueDepth).toBe(20);
    expect(config.maxWorkerAgeMs).toBe(1_800_000);
    expect(config.maxWorkerRssMb).toBe(0);
    expect(config.workerAcquireTimeoutMs).toBe(30_000);
  });

  it('accepts safe integers at or above each minimum', () => {
    const config = loadConfig({
      maxRendersPerWorker: 2,
      maxQueueDepth: 3,
      maxWorkerAge: 4,
      maxWorkerRss: 0,
      workerAcquireTimeout: 5,
    });
    expect(config.maxRendersPerWorker).toBe(2);
    expect(config.maxQueueDepth).toBe(3);
    expect(config.maxWorkerAgeMs).toBe(4);
    expect(config.maxWorkerRssMb).toBe(0);
    expect(config.workerAcquireTimeoutMs).toBe(5);
  });
});

describe('loadConfig cache directory', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('places server caches under the shared FACET_CACHE_DIR root instead of the root itself', () => {
    const root = resolve('.tmp/server-cache-root');
    const templatesDir = resolve('.tmp/server-templates');
    vi.stubEnv('FACET_CACHE_DIR', root);
    const config = loadConfig({ templatesDir });
    expect(config.cacheDir).toBeUndefined();
    expect(serverCacheDirectory(config)).toBe(join(root, 'servers', createHash('sha256').update(templatesDir).digest('hex')));
  });

  it('uses --cache-dir verbatim', () => {
    const cacheDir = resolve('.tmp/explicit-server-cache');
    expect(serverCacheDirectory(loadConfig({ cacheDir }))).toBe(cacheDir);
  });
});

describe('loadConfig render timeout', () => {
  it('defaults to 5 minutes', () => {
    expect(loadConfig({}).renderTimeout).toBe(300_000);
  });

  it('reads FACET_RENDER_TIMEOUT', () => {
    process.env.FACET_RENDER_TIMEOUT = '120000';
    expect(loadConfig({}).renderTimeout).toBe(120_000);
  });

  it('prefers the flag over the environment', () => {
    process.env.FACET_RENDER_TIMEOUT = '120000';
    expect(loadConfig({ timeout: '90000' }).renderTimeout).toBe(90_000);
  });

  it('falls back to the default for unusable values', () => {
    process.env.FACET_RENDER_TIMEOUT = '5m';
    expect(loadConfig({}).renderTimeout).toBe(300_000);
    expect(loadConfig({ timeout: '0' }).renderTimeout).toBe(300_000);
    expect(loadConfig({ timeout: '-1' }).renderTimeout).toBe(300_000);
    expect(loadConfig({ timeout: '1.5' }).renderTimeout).toBe(300_000);
  });

  it('rejects values setTimeout cannot represent', () => {
    // A 32-bit overflow makes setTimeout fire after 1ms, timing out every render.
    expect(loadConfig({ timeout: '2147483648' }).renderTimeout).toBe(300_000);
    expect(loadConfig({ timeout: '2147483647' }).renderTimeout).toBe(2_147_483_647);
  });
});

describe('loadConfig socket servers', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([
    ['flags', { s3Endpoint: 'https://s3.example.com', s3Bucket: 'reports' }, {}],
    ['FACET_S3_ENDPOINT and FACET_S3_BUCKET', {}, { FACET_S3_ENDPOINT: 'https://s3.example.com', FACET_S3_BUCKET: 'reports' }],
  ])('rejects S3 storage set through %s', (_source, flags, environment) => {
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    expect(() => loadConfig({ socket: '.tmp/api.sock', ...flags })).toThrow('--socket serves the render API to the local user only; remove the S3 options');
  });
});
