import { createHash, randomUUID } from 'crypto';
import { extname, join } from 'path';
import { mkdirSync, readdirSync, statSync, unlinkSync, readFileSync, writeFileSync, utimesSync, renameSync, rmSync } from 'fs';
import { renderContentTypeMetadata } from './render-format.js';

export interface CachedFile {
  file: string;
  contentType: string;
  size: number;
}

interface CacheEntry extends CachedFile {
  mtimeMs: number;
}

export class RenderCache {
  private dir: string;
  private maxBytes: number;

  constructor(cacheDir: string, maxBytes = renderCacheMaxBytes()) {
    this.dir = join(cacheDir, 'render-cache');
    this.maxBytes = maxBytes;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  lookup(key: string): CachedFile | undefined {
    const meta = this.readMeta(key);
    if (!meta) return undefined;
    try {
      const fileStat = statSync(meta.file);
      const now = new Date();
      utimesSync(meta.file, now, now);
      return { ...meta, size: fileStat.size };
    } catch {
      return undefined;
    }
  }

  get(key: string): { contentType: string; data: Buffer } | undefined {
    const cached = this.lookup(key);
    if (!cached) return undefined;
    try {
      return { contentType: cached.contentType, data: readFileSync(cached.file) };
    } catch {
      return undefined;
    }
  }

  set(key: string, contentType: string, data: Buffer): void {
    const ext = `.${renderContentTypeMetadata(contentType).extension}`;
    const filePath = join(this.dir, key + ext);
    const metaPath = join(this.dir, key + '.meta');
    const staging = join(this.dir, `.tmp-${randomUUID()}`);
    try {
      writeFileSync(staging, data, { mode: 0o600 });
      renameSync(staging, filePath);
      writeFileSync(staging, contentType, { mode: 0o600 });
      renameSync(staging, metaPath);
    } finally {
      rmSync(staging, { force: true });
    }
    this.evictIfNeeded();
  }

  private readMeta(key: string): { file: string; contentType: string } | undefined {
    const metaPath = join(this.dir, key + '.meta');
    try {
      const contentType = readFileSync(metaPath, 'utf-8').trim();
      const ext = `.${renderContentTypeMetadata(contentType).extension}`;
      const filePath = join(this.dir, key + ext);
      statSync(filePath);
      return { file: filePath, contentType };
    } catch {
      return undefined;
    }
  }

  private evictIfNeeded(): void {
    const entries: CacheEntry[] = [];
    let totalSize = 0;

    for (const name of readdirSync(this.dir)) {
      if (name.startsWith('.') || name.endsWith('.meta')) continue;
      const filePath = join(this.dir, name);
      try {
        const st = statSync(filePath);
        entries.push({ file: filePath, contentType: '', size: st.size, mtimeMs: st.mtimeMs });
        totalSize += st.size;
      } catch {}
    }

    if (totalSize <= this.maxBytes) return;

    // Sort oldest first (LRU)
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (totalSize <= this.maxBytes) break;
      try {
        unlinkSync(entry.file);
        // Also remove the .meta file
        const base = entry.file.slice(0, -extname(entry.file).length);
        try { unlinkSync(base + '.meta'); } catch {}
      } catch {}
      totalSize -= entry.size;
    }
  }
}

export function renderCacheMaxBytes(value = process.env['FACET_CACHE_MAX_SIZE'] ?? '104857600'): number {
  const bytes = Number(value);
  if (!value.trim() || !Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`Invalid render cache size ${JSON.stringify(value)}; expected a nonnegative number of bytes`);
  return bytes;
}

export function computeCacheKey(inputs: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16);
}
