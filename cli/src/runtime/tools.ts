import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { RuntimeTool } from './contract.js';
import { installedRuntime } from './installed.js';
import { selectedRuntime } from './named.js';

export async function toolPath(specifier: RuntimeTool, root = selectedRuntime()?.root): Promise<string> {
  if (root) return createRequire(join(root, 'package.json')).resolve(specifier);
  const runtime = await installedRuntime();
  return createRequire(join(runtime.root, 'package.json')).resolve(specifier);
}
