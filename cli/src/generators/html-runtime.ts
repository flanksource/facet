import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { satisfies, valid } from 'semver';
import { snapshotPackageManifest } from '../builders/consumer-dependencies.js';
import { resolveRuntimeChain, type ChainLink } from '../runtime/chain.js';
import { installedRuntimePayload } from '../runtime/installed.js';
import { clicky, facet, readRuntimeLayers } from '../runtime/layers.js';
import { selectedRuntime, type NamedRuntime } from '../runtime/named.js';

function managedVersions(versions?: Record<string, string>): Record<string, string> {
  const facetVersion = versions?.[facet];
  const clickyVersion = versions?.[clicky];
  if (!facetVersion || !clickyVersion || !valid(facetVersion) || !valid(clickyVersion)) {
    throw new Error('The npm runtime is missing exact Facet and Clicky UI versions; reinstall the runtime');
  }
  return { [facet]: facetVersion, [clicky]: clickyVersion };
}

/** A registered runtime is a published release when npm built it from a clean tag, or it ships the published document runtime. */
function releasedRuntime(runtime: Pick<NamedRuntime, 'root' | 'npm' | 'git' | 'links'>, version: string): boolean {
  if (!runtime.npm || runtime.git?.dirty || runtime.links) return false;
  return runtime.git ? runtime.git.tag === `v${version}` : existsSync(join(runtime.root, 'node_modules', facet, 'dist/page-runtime.js'));
}

function releasedLink(link: ChainLink): boolean {
  if (link.runtime) return releasedRuntime(link.runtime, link.version);
  const payload = installedRuntimePayload();
  return !!payload.npm && payload.git?.tag === `v${payload.facetVersion}` && !payload.git.dirty;
}

export async function resolveHTMLRuntime(options: { consumerRoot?: string; skipModules?: boolean }): Promise<Record<string, string> | undefined> {
  if (process.env.FACET_DEV_ROOT) return undefined;
  const selected = selectedRuntime();
  if (selected) {
    const pins = managedVersions(readRuntimeLayers(selected.root)?.versions);
    return releasedRuntime(selected, pins[facet]!) ? pins : undefined;
  }
  if (!options.skipModules && process.env.FACET_PACKAGE_PATH?.trim()) return undefined;

  const { links } = await resolveRuntimeChain();
  if (!links.every(releasedLink)) return undefined;
  const pins = managedVersions(Object.fromEntries(links.map(link => [link.library === 'facet' ? facet : clicky, link.version])));
  if (options.skipModules) return pins;

  const source = await snapshotPackageManifest(options.consumerRoot ?? process.cwd());
  if (!source) return pins;
  const manifest = JSON.parse(source) as {
    dependencies?: Record<string, string>; devDependencies?: Record<string, string>;
    pnpm?: object; overrides?: object; resolutions?: object;
  };
  if (manifest.pnpm || manifest.overrides || manifest.resolutions) return undefined;
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  if (Object.entries(dependencies).some(([name, range]) => /[:/]/.test(range) || (pins[name] && !satisfies(pins[name], range)))) return undefined;
  return pins;
}
