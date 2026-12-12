import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Packs the package in `source` into the tarball `target`, without running its scripts. */
export async function packDirectory(source: string, target: string): Promise<void> {
  await run('pnpm', ['--config.ignoreScripts=true', 'pack', '--out', target], { cwd: source });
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
