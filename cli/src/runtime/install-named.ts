import { copyFileSync, linkSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { installedRuntime } from './installed.js';
import { clicky, facet, readRuntimeLayers, snapshotTree } from './layers.js';
import { openNamedRuntime, publishNamedRuntime, type NamedRuntime } from './named.js';
import { sharedRuntimeCacheRoot } from './workspace.js';

const localMetadata = ['facet-runtime.json', '.leases', '.npmrc', '.runtime-ready.json'];

export async function installNamedRuntime(options: { source: string; link: boolean }): Promise<NamedRuntime> {
  const { source, link } = options;
  const cache = sharedRuntimeCacheRoot();
  if (source === 'facet' || source === 'clicky-ui') {
    if (link) throw new Error('--link requires a local built runtime folder');
    const shipped = await installedRuntime();
    const layers = readRuntimeLayers(shipped.root);
    const version = layers?.versions[source === 'facet' ? facet : clicky];
    if (!layers?.browserPackages || !version) {
      throw new Error(`The shipped runtime is missing ${source} build metadata; reinstall Facet`);
    }
    return publishNamedRuntime({ cache, name: source, version, prepare: async root => {
      snapshotTree(shipped.root, root, { exclude: localMetadata });
      return layers.browserPackages;
    } });
  }

  const local = await openNamedRuntime({ cache, selector: resolve(source) });
  try {
    return await publishNamedRuntime({ cache, name: local.name, version: local.version, git: local.git, prepare: async root => {
      const location = relative(local.root, root);
      if (!isAbsolute(location) && location.split(sep)[0] !== '..') {
        throw new Error(`The Facet cache must be outside the local runtime folder ${local.root}`);
      }
      snapshotTree(local.root, root, { exclude: localMetadata, copyFile: link ? linkSync : copyFileSync });
      return local.browserPackages;
    } });
  } finally { local.close(); }
}
