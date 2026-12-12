import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { extractVerifiedArchive } from '../runtime/payload.js';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { assetPath } from '../utils/assets.js';

// The Fill-PDF playground island (an ES module entry plus lazily loaded chunks and
// workers) and the page-runtime static files travel as one `playground-assets.tgz`
// asset. It is unpacked once into the shared cache, keyed by the archive hash, and
// served straight from disk.

export interface PlaygroundAssets {
  root: string;
  formDir: string;
  runtimeDir: string;
}

export interface StaticFile {
  bytes: Buffer;
  contentType: string;
}

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

export async function materializePlaygroundAssets(options: { archive: string | (() => string); cacheRoot: string; sha256: string }): Promise<PlaygroundAssets> {
  const root = join(options.cacheRoot, 'playground-assets', options.sha256);
  await extractVerifiedArchive({ ...options, root, label: 'Playground assets', verify: verifyPlaygroundAssets });
  return { root, formDir: join(root, 'playground-form'), runtimeDir: join(root, 'page-runtime') };
}

function verifyPlaygroundAssets(directory: string): void {
  for (const required of ['playground-form/playground-form.js', 'playground-form/playground-form.css']) {
    if (!existsSync(join(directory, required))) throw new Error(`Playground assets are missing ${required}; rebuild with: pnpm run build:playground`);
  }
}

let current: Promise<PlaygroundAssets> | undefined;

/** The shared, hash-keyed unpacking of the bundled playground assets (once per process). */
export function playgroundAssets(): Promise<PlaygroundAssets> {
  if (!current) {
    const archive = assetPath('playground-assets.tgz');
    const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
    current = materializePlaygroundAssets({ archive, cacheRoot: sharedRuntimeCacheRoot(), sha256 });
    current.catch(() => { current = undefined; });
  }
  return current;
}

function safeRelativePath(path: string): boolean {
  return path !== '' && !path.includes('\0') && !path.includes('\\') && !path.startsWith('/') && path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * Reads `relativePath` from `dir`, or undefined when it is not a regular file
 * inside `dir`. Traversal, absolute paths and symlinks that leave `dir` all
 * resolve to undefined, so callers answer them like any other missing file.
 */
export async function readStaticFile(dir: string, relativePath: string): Promise<StaticFile | undefined> {
  if (!safeRelativePath(relativePath)) return undefined;
  let file: string;
  try {
    const base = await realpath(dir);
    file = await realpath(join(base, relativePath));
    if (!file.startsWith(base + sep)) return undefined;
    if (!(await stat(file)).isFile()) return undefined;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw error;
  }
  return { bytes: await readFile(file), contentType: CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' };
}
