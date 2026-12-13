import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { ServerConfig } from './config.js';
import { readBrowserTemplate, redactMarkdownSource } from './page-runtime-source.js';
import { resolveTemplateSource } from './render-pipeline.js';
import type { ParsedRenderRequest } from './request.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** A template folder `examples/` inside a pnpm workspace whose root pins packages with overrides. */
async function workspaceTemplate(manifest: Record<string, unknown>) {
  const workspace = await mkdtemp(join(tmpdir(), 'facet-browser-source-'));
  roots.push(workspace);
  await writeFile(join(workspace, 'pnpm-workspace.yaml'), "packages: ['examples']\noverrides:\n  react: 19.0.0\n");
  const root = join(workspace, 'examples');
  await mkdir(root);
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
  await writeFile(join(root, 'Report.tsx'), 'export default () => <p>Report</p>;\n');
  const parsed = { source: { kind: 'path', root, entryFile: 'Report.tsx' }, data: {}, format: 'pdf', output: 'direct' } as ParsedRenderRequest;
  const source = await resolveTemplateSource(parsed, [], { templatesDir: workspace } as ServerConfig, { workspace: false });
  return () => readBrowserTemplate({ source, parsed, skipModules: false, maxBytes: 1_048_576, signal: new AbortController().signal });
}

it('reads a template in place, without the overrides of the pnpm workspace around it', async () => {
  const read = await workspaceTemplate({ name: 'examples', dependencies: { '@flanksource/clicky-ui': '^0.3.37' } });
  expect((await read()).dependencies).toEqual({ '@flanksource/clicky-ui': '^0.3.37' });
});

it('leaves out a document that does not parse as MDX, but fails on an entry that does not', async () => {
  const broken = '# Readme\n\nSee <Classified tier="Internal">notes</Classified>.\n\n<picture><img src="logo.png"></picture>\n';
  const read = await workspaceTemplate({ name: 'examples' });
  const root = join(roots.at(-1)!, 'examples');
  await writeFile(join(root, 'README.md'), broken);
  expect([...(await read()).files.keys()].filter(path => !path.startsWith('.facet-render'))).toEqual(['Report.tsx', 'package.json']);

  await writeFile(join(root, 'Report.mdx'), broken);
  const parsed = { source: { kind: 'path', root, entryFile: 'Report.mdx' }, data: {}, format: 'pdf', output: 'direct' } as ParsedRenderRequest;
  const source = await resolveTemplateSource(parsed, [], { templatesDir: root } as ServerConfig, { workspace: false });
  await expect(readBrowserTemplate({ source, parsed, skipModules: false, maxBytes: 1_048_576, signal: new AbortController().signal })).rejects.toThrow('Unexpected closing tag `</picture>`');
});

it.each([
  ['its own package overrides', { pnpm: { overrides: { react: '19.0.0' } } }, 'Browser templates use the pinned runtime and do not accept package overrides'],
  ['a linked dependency', { dependencies: { '@acme/charts': 'file:../charts' } }, 'Unsupported browser dependency @acme/charts@file:../charts'],
])('marks a template with %s as one the browser runtime cannot render', async (_, manifest, message) => {
  const read = await workspaceTemplate({ name: 'examples', ...manifest });
  await expect(read()).rejects.toMatchObject({ code: 'BROWSER_UNSUPPORTED', message });
});

it('removes restricted Markdown before a runtime compiler can see it', async () => {
  const source = '---\ntitle: Example\n---\n\n<Classified tier="Internal">\n\nRestricted passage\n\n</Classified>\n\nPublic passage\n';
  const filtered = await redactMarkdownSource(source, { allow: { tier: ['Public'] } });
  expect(filtered).toBe('---\ntitle: Example\n---\n\nPublic passage\n');
  await expect(redactMarkdownSource(source)).rejects.toThrow('no policy was given for tier');
});
