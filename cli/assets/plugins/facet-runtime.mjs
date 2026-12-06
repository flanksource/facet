import { existsSync, readFileSync } from 'node:fs';
import { isBuiltin, registerHooks } from 'node:module';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function importTarget(table, source) {
  if (Object.hasOwn(table, source)) return table[source];
  let prefix = '';
  for (const key of Object.keys(table)) {
    if (key.endsWith('/') && key.length > prefix.length && source.startsWith(key)) prefix = key;
  }
  return prefix ? `${table[prefix]}${source.slice(prefix.length)}` : undefined;
}

function graphResolver(graph) {
  const logical = new Map(Object.entries(graph.files).map(([url, path]) => [path, url]));
  const scopes = Object.keys(graph.map.scopes).sort((a, b) => b.length - a.length);
  return {
    logical,
    resolve(source, importer) {
      const referrer = logical.get(importer);
      if (referrer && source.startsWith('.')) {
        source = new URL(source, `https://facet.invalid${referrer}`).pathname;
      }
      for (const scope of scopes) {
        if (!referrer?.startsWith(scope)) continue;
        const resolved = importTarget(graph.map.scopes[scope], source);
        if (resolved) return graph.files[resolved];
      }
      return graph.files[importTarget(graph.map.imports, source) ?? source];
    },
  };
}

/** Node and Vite resolve the browser map against the same packaged files. */
export function activatePublishedRuntime(graph) {
  const { logical, resolve } = graphResolver(graph);
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL?.startsWith('file:') && fileURLToPath(context.parentURL);
      const graphParent = parent && logical.has(parent);
      if (!graphParent) return nextResolve(specifier, context);
      const file = resolve(specifier, parent);
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
      if (isBuiltin(specifier)) return nextResolve(specifier, context);
      throw new Error(`${logical.get(parent)}: ${specifier} is absent from the published runtime graph`);
    },
    load(url, context, nextLoad) {
      if (url.startsWith('file:') && logical.has(fileURLToPath(url)) && /\.m?js$/.test(url)) {
        return { format: 'module', source: readFileSync(new URL(url)), shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

export function importRuntimeModule(file) {
  return import(/* @vite-ignore */ pathToFileURL(file).href);
}

function publishedRuntimePlugin(runtime, target) {
  const { logical, resolve } = graphResolver(runtime.graph);
  const links = runtime.sourceLinks;
  return {
    name: 'facet-published-runtime',
    config() { return links ? { define: links.define } : undefined; },
    resolveId(source, importer) {
      if (links && Object.hasOwn(links.entries, source)) return links.entries[source];
      const file = resolve(source, importer);
      if (file) return { id: file, external: target === 'node' && /\.m?js$/.test(file) };
      if (!runtime.pinned || !importer || source.startsWith('.') || source.startsWith('\0') || isAbsolute(source) || isBuiltin(source) || /^[a-z][a-z0-9+.-]*:/i.test(source)) return null;
      if (links?.checkouts.some(root => normalize(importer).startsWith(`${root}${sep}`))) return null;
      const name = /^(?:@[^/]+\/)?[^/]+/.exec(source)?.[0];
      if (name && /[?#]|\.(css|json)$/.test(source) && existsSync(join(runtime.nodeModules, name, 'package.json'))) return null;
      if (target === 'node' && name && runtime.ssrPackages?.includes(name)) return null;
      const from = logical.get(importer) ?? importer;
      throw new Error(`${from}: import ${source} is absent from Facet runtime ${runtime.pinned}; add the dependency and run facet runtime build`);
    },
  };
}

export async function facetRuntimePlugin(facetRoot, target) {
  const runtime = JSON.parse(readFileSync(join(facetRoot, 'runtime.json'), 'utf8'));
  if (!runtime.graph) throw new Error(`${join(facetRoot, 'runtime.json')} has no published runtime graph; rebuild the runtime (facet runtime install|default)`);
  return publishedRuntimePlugin(runtime, target);
}
