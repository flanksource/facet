import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import type { RuntimeEnvironment } from './environment.js';
import { toolPath } from './tools.js';
import { runtimeCacheRoot } from './workspace.js';
import { readPublishedGraph } from './published-graph.js';

interface CompiledRuntime {
  root: string;
  imports: Record<string, string>;
  styles: string[];
}

export function loadPublishedRuntime(root: string, pinned?: string) {
  const styles = join(root, 'node_modules/@flanksource/facet/dist/styles.css');
  if (!existsSync(styles)) throw new Error(`Facet runtime ${pinned ?? root} is missing ${styles}; rebuild the runtime`);
  const graph = readPublishedGraph([{ directory: root }]);
  const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const ssrPackages = Object.keys(dependencies ?? {}).filter(name => !Object.hasOwn(graph.versions, name));
  return { root, pinned, nodeModules: join(root, 'node_modules'), compiledCache: root, graph, ssrPackages };
}

export async function compileEnvironment(runtime: RuntimeEnvironment): Promise<RuntimeEnvironment & { compiler: string; compiledCache: string; compiled: Record<'node' | 'browser', CompiledRuntime> }> {
  const compiler = await toolPath('@flanksource/page-runtime-build/dependencies');
  const compiledCache = join(runtimeCacheRoot(), 'compiled');
  const api: {
    runtimeEntries(options: { root: string; libraries: string[] }): string[];
    ensureDependencyRuntime(options: { root: string; cacheDir: string; entries: string[]; target: 'node' | 'browser' }): Promise<CompiledRuntime>;
  } = await import(pathToFileURL(compiler).href + (process.env.FACET_DEV_ROOT ? `?build=${createHash('sha256').update(readFileSync(compiler)).digest('hex')}` : ''));
  let entries: string[] | undefined;
  const compiled = {} as Record<'node' | 'browser', CompiledRuntime>;
  for (const target of ['node', 'browser'] as const) {
    const root = join(runtime.root, 'page-runtime', target);
    compiled[target] = !process.env.FACET_DEV_ROOT && existsSync(join(root, 'runtime.json'))
      ? { ...JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8')), root }
      : await api.ensureDependencyRuntime({ root: runtime.root, cacheDir: compiledCache, entries: entries ??= api.runtimeEntries({ root: runtime.root, libraries: ['@flanksource/facet'] }), target });
  }
  return { ...runtime, compiler, compiledCache, compiled };
}
