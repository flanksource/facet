import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const outputTailBytes = 8192;

/**
 * Packs the package in `source` into the tarball `target`, without running its scripts. pnpm lists every
 * packed file, so the output is streamed and only its tail kept for a failure rather than buffered whole.
 */
export function packDirectory(source: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['--config.ignoreScripts=true', 'pack', '--out', target], { cwd: source, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-outputTailBytes); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`pnpm pack failed in ${source} (exit ${code}): ${tail.trim()}`)));
  });
}

/**
 * Unpacks the package in `source` as `node_modules/<name>` of `root`, recorded at `version`. Its dependencies
 * are already installed beside it, so the runtime holds the package a template depends on without installing
 * them a second time.
 */
export async function installProjectPackage(options: { source: string; root: string; name: string; version: string }): Promise<void> {
  const { source, root, name, version } = options;
  const target = join(root, 'node_modules', name);
  if (existsSync(target)) throw new Error(`${target} already exists; ${name} cannot depend on itself`);
  const archive = join(root, 'project-package.tgz');
  try {
    await packDirectory(source, archive);
    mkdirSync(target, { recursive: true });
    await run('tar', ['-xzf', archive, '-C', target, '--strip-components=1']);
  } finally { rmSync(archive, { force: true }); }
  const manifestPath = join(target, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: string };
  if (manifest.version !== version) writeFileSync(manifestPath, JSON.stringify({ ...manifest, version }));
}
