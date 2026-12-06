import { maxSatisfying, prerelease, rcompare, satisfies, validRange } from 'semver';
import { upstreamRegistry } from './browser-packages.js';

const managed = { facet: '@flanksource/facet', 'clicky-ui': '@flanksource/clicky-ui' } as const;

export interface RuntimeSpec { name: keyof typeof managed; package: string; range: string }
export interface RuntimeSpecVersion { version: string; peerDependencies?: Record<string, string> }
type Packument = { 'dist-tags'?: Record<string, string>; versions?: Record<string, RuntimeSpecVersion> };

/**
 * A Facet or Clicky UI npm spec such as `clicky-ui@0.3.83` or
 * `@flanksource/facet@^0.1.80`. The bare names `facet` and `clicky-ui` (the
 * shipped runtime) and folder paths return undefined; any other package spec fails.
 */
export function parseRuntimeSpec(source: string): RuntimeSpec | undefined {
  if (/^[./~]/.test(source) || Object.hasOwn(managed, source)) return undefined;
  const match = /^(@[^/@\s]+\/[^@\s]+|[^@/\s]+)(?:@(.+))?$/.exec(source);
  if (!match) return undefined;
  const pkg = match[1]!;
  const range = match[2];
  const entry = Object.entries(managed).find(([short, full]) => pkg === short || pkg === full);
  if (!entry) {
    if (pkg.startsWith('@') || range) throw new Error(`Unsupported runtime package ${pkg}; install a @flanksource/facet or @flanksource/clicky-ui spec, or a built runtime folder`);
    return undefined;
  }
  return { name: entry[0] as RuntimeSpec['name'], package: entry[1], range: range ?? 'latest' };
}

async function fetchRegistryJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`npm registry ${url}: HTTP ${response.status}`);
  return response.json();
}

const packumentUrl = (name: string) => `${upstreamRegistry}/${name.replaceAll('/', '%2F')}`;

/**
 * The Facet version to build a Clicky UI release with: this CLI's Facet
 * (`current`) when published and its peer range accepts the release, otherwise the highest
 * stable published Facet whose peer range does.
 */
export async function facetForClicky(options: { clickyVersion: string; current: RuntimeSpecVersion; fetchJson?: (url: string) => Promise<unknown> }): Promise<string> {
  const { clickyVersion, current, fetchJson = fetchRegistryJson } = options;
  const accepts = (manifest: RuntimeSpecVersion) => {
    const range = manifest.peerDependencies?.[managed['clicky-ui']];
    return range !== undefined && satisfies(clickyVersion, range);
  };
  const versions = ((await fetchJson(packumentUrl(managed.facet))) as Packument).versions ?? {};
  const currentRelease = versions[current.version];
  if (currentRelease && accepts(currentRelease)) return current.version;
  const published = Object.values(versions)
    .filter(manifest => !prerelease(manifest.version) && manifest.peerDependencies?.[managed['clicky-ui']] !== undefined)
    .sort((a, b) => rcompare(a.version, b.version));
  const match = published.find(accepts);
  if (match) return match.version;
  const peers = published.map(manifest => `${manifest.version} → ${manifest.peerDependencies![managed['clicky-ui']]}`).join(', ') || 'none';
  throw new Error(`No Facet accepts ${managed['clicky-ui']}@${clickyVersion}: this CLI's Facet ${current.version} requires ${current.peerDependencies?.[managed['clicky-ui']] ?? 'no Clicky UI peer'}, and published Facet peers are ${peers}`);
}

/** The published version of `spec` its range or dist-tag selects, with that version's peer dependencies. */
export async function resolveRuntimeSpec(spec: RuntimeSpec, fetchJson: (url: string) => Promise<unknown> = fetchRegistryJson): Promise<RuntimeSpecVersion> {
  const packument = await fetchJson(packumentUrl(spec.package)) as Packument;
  const versions = packument.versions ?? {};
  const tagged = packument['dist-tags']?.[spec.range];
  const version = tagged ?? (validRange(spec.range) ? maxSatisfying(Object.keys(versions), spec.range) : null);
  const manifest = version ? versions[version] : undefined;
  if (!manifest) throw new Error(`${spec.package}@${spec.range} matches no published version (latest ${packument['dist-tags']?.latest ?? 'unknown'})`);
  return { version: manifest.version, ...(manifest.peerDependencies ? { peerDependencies: manifest.peerDependencies } : {}) };
}
