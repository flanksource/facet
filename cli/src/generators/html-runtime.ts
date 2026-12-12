import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { satisfies, valid } from 'semver';
import { snapshotPackageManifest } from '../builders/consumer-dependencies.js';
import { resolveRuntimeChain, runtimeSelection, type ChainLink } from '../runtime/chain.js';
import { installedRuntimePayload } from '../runtime/installed.js';
import { clicky, facet } from '../runtime/layers.js';
import type { NamedRuntime } from '../runtime/named.js';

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
  // A runtime is tagged with its own version: Facet's for one that provides both libraries.
  if (link.runtime) return releasedRuntime(link.runtime, link.runtime.version);
  const payload = installedRuntimePayload();
  return !!payload.npm && payload.git?.tag === `v${payload.facetVersion}` && !payload.git.dirty;
}

/**
 * The published Facet and Clicky UI versions a live HTML export can load from npm, or undefined when the
 * render needs packages npm cannot serve: an unreleased library build or a project runtime.
 */
export async function resolveHTMLRuntime(options: { consumerRoot?: string; skipModules?: boolean }): Promise<Record<string, string> | undefined> {
  const { links, projects } = await resolveRuntimeChain();
  if (projects.length || !links.every(releasedLink)) return undefined;
  const pins = managedVersions(Object.fromEntries(links.map(link => [link.library === 'facet' ? facet : clicky, link.version])));
  if (options.skipModules || runtimeSelection()) return pins;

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
