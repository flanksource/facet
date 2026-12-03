import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { catalogPackage, catalogPath, catalogVersion, clicky, facet, layersFile, type RuntimeLayers } from '../../src/runtime/layers.js';

const defaultVersion = '1.0.0';
function write(root: string, file: string, content: string): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const sha384 = (code: string) => `sha384-${createHash('sha384').update(code).digest('base64')}`;

export interface PublishedRuntimeOptions {
  /** Libraries this runtime carries; defaults to both, as a combined runtime does. */
  libraries?: readonly string[];
  /** Version per library; defaults to 1.0.0. */
  versions?: Partial<Record<string, string>>;
  /** One catalog export published by this runtime's own layer. */
  catalog?: { specifier: string; package: string; version: string; layer: string; code: string };
  /** The Clicky UI range Facet's package.json declares as a peer. */
  clickyRange?: string;
  /** Extra node_modules packages (name → version), as the runtime's tools. */
  tools?: Record<string, string>;
}

/** Library module source; it names its owner so a test can tell which runtime served it. */
export const libraryCode = (id: string) => `export const component = true; export const owner = ${JSON.stringify(id)}; export default component;`;

export function writePublishedRuntime(root: string, options: PublishedRuntimeOptions = {}): RuntimeLayers['browserPackages'] {
  const { libraries = [facet, clicky], catalog } = options;
  const browserPackages: RuntimeLayers['browserPackages'] = {};
  const versions: Record<string, string> = {};
  for (const [name, directory] of [[facet, 'facet'], [clicky, 'clicky-ui']] as const) {
    if (!libraries.includes(name)) continue;
    const version = options.versions?.[name] ?? defaultVersion;
    const id = `${name}@${version}`;
    const path = `browser-packages/${directory}`;
    const code = libraryCode(id);
    const imports = { [name]: `${id}/entry.mjs`, ...(name === clicky && { react: `${id}/entry.mjs`, 'react-dom/server': `${id}/entry.mjs` }) };
    const fragment = { fragment: 1, name, imports, scopes: {}, remaps: {}, aliases: {}, inherits: name === facet ? ['react'] : [], integrity: { [`${id}/entry.mjs`]: sha384(code) } };
    browserPackages[id] = { name, version, path, direct: true };
    versions[name] = version;
    for (const folder of [path, `node_modules/${name}`]) {
      const peerDependencies = name === facet && options.clickyRange ? { [clicky]: options.clickyRange } : undefined;
      write(root, `${folder}/package.json`, JSON.stringify({ name, version, type: 'module', exports: { '.': './entry.mjs', './cli': './cli/dist/index.mjs' }, ...(peerDependencies && { peerDependencies }) }));
      write(root, `${folder}/dist/runtime/importmap.json`, JSON.stringify(fragment));
      write(root, `${folder}/dist/runtime/barrels.json`, '{"modules":[],"barrels":{}}');
      write(root, `${folder}/entry.mjs`, code);
    }
    write(root, `node_modules/${name}/dist/styles.css`, '.facet {}');
  }
  for (const [name, version] of Object.entries(options.tools ?? {})) write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version }));
  write(root, 'browser-packages/icons/package.json', '{"name":"@example/icons","version":"1.0.0","license":"MIT"}');
  write(root, 'browser-packages/icons/LICENSE', 'bundled library license');
  browserPackages['@example/icons@1.0.0'] = { name: '@example/icons', version: defaultVersion, path: 'browser-packages/icons' };
  const browserCatalog: RuntimeLayers['browserCatalog'] = { versions: {}, imports: {}, scopes: {}, remaps: {}, integrity: {} };
  if (catalog) {
    const target = `${catalogPackage}@${catalogVersion}/${catalog.layer}/${catalog.package}.mjs`;
    write(root, `${catalogPath}/${catalog.layer}/${catalog.package}.mjs`, catalog.code);
    browserPackages[`${catalogPackage}@${catalogVersion}`] = { name: catalogPackage, version: catalogVersion, path: catalogPath };
    browserCatalog.versions[catalog.package] = catalog.version;
    versions[catalog.package] = catalog.version;
    browserCatalog.imports[catalog.specifier] = target;
    browserCatalog.integrity[target] = sha384(catalog.code);
  }
  write(root, layersFile, JSON.stringify({ versions, browserPackages, browserCatalog }));
  return browserPackages;
}
