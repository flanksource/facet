import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { RuntimeTool } from './contract.js';
import { installedRuntime } from './installed.js';

/** Tools belong to the CLI, not to a library version: they always come from the runtime it ships. */
export async function toolPath(specifier: RuntimeTool): Promise<string> {
  const runtime = await installedRuntime();
  return createRequire(join(runtime.root, 'package.json')).resolve(specifier);
}
