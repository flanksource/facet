// Renders through a published runtime graph in a plain Node process, as the SSR loader does.
// Usage: node render-chain.mjs <facet-runtime.mjs> <graph.json>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [plugin, graphFile] = process.argv.slice(2);
const graph = JSON.parse(readFileSync(graphFile, 'utf8'));
const { activatePublishedRuntime, importRuntimeModule } = await import(pathToFileURL(plugin).href);
const file = specifier => {
  const path = graph.files[graph.map.imports[specifier]];
  if (!path) throw new Error(`${specifier} is not in the runtime graph`);
  return path;
};

const hooks = activatePublishedRuntime(graph);
try {
  const React = (await importRuntimeModule(file('react'))).default;
  const { renderToString } = await importRuntimeModule(file('react-dom/server'));
  const { Avatar } = await importRuntimeModule(file('@flanksource/facet/Avatar'));
  const Labelled = () => React.createElement('div', { id: React.useId() }, React.createElement(Avatar, { user: { name: 'Ada Lovelace' } }));
  const preset = (await importRuntimeModule(file('@flanksource/facet/tailwind-preset'))).default;
  const clickyPreset = (await importRuntimeModule(file('@flanksource/clicky-ui/tailwind-preset'))).default;
  process.stdout.write(JSON.stringify({
    html: renderToString(React.createElement(Labelled)),
    presetExtendsClicky: (preset.presets ?? []).includes(clickyPreset),
  }));
} finally { hooks.deregister(); }
