import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  pageRuntimes: 0, pageRuntimeRenders: [] as Array<{ templatePath: string; trusted: boolean; postProcessCss: boolean }>, pageRuntimeClosed: 0,
  viteBatches: 0, viteRenders: [] as string[], viteClosed: 0,
}));

vi.mock('./html-page-runtime.js', () => ({
  createPageRuntimeHTMLRenderer: () => {
    state.pageRuntimes++;
    return {
      render: async (options: { templatePath: string; trusted: boolean; postProcessCss: boolean }) => {
        state.pageRuntimeRenders.push({ templatePath: options.templatePath, trusted: options.trusted, postProcessCss: options.postProcessCss });
        return `<!doctype html><html><head></head><body><div id="facet-root">${options.templatePath}</div></body></html>`;
      },
      close: async () => { state.pageRuntimeClosed++; },
    };
  },
}));
vi.mock('../bundler/vite-server.js', () => ({
  createViteServerBatch: () => {
    state.viteBatches++;
    return {
      withServer: async (options: { templatePath: string }, render: (server: { start: () => Promise<string>; configDigest: () => string }) => Promise<unknown>) => {
        state.viteRenders.push(options.templatePath);
        return render({ start: async () => 'http://localhost', configDigest: () => options.templatePath });
      },
      close: async () => { state.viteClosed++; },
    };
  },
}));
vi.mock('../bundler/live-snapshot.js', () => ({ snapshotHTML: async (url: string) => `<html><body><div id="facet-root">${url}</div></body></html>` }));

import type { GenerateOptions } from '../types.js';
import { generateHTMLBatch } from './html.js';

let scratch: string;
let project: string;

beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = mkdtempSync(resolve('../.tmp/html-batch-'));
  project = join(scratch, 'diagrams');
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), '{"name":"diagram-batch-test"}');
  for (const name of ['architecture', 'pipeline', 'storage']) {
    writeFileSync(join(project, `${name}.tsx`), `// @live\nexport default () => <div>${name}</div>;`);
  }
  vi.stubEnv('FACET_CACHE_DIR', join(scratch, 'cache'));
  Object.assign(state, { pageRuntimes: 0, pageRuntimeRenders: [], pageRuntimeClosed: 0, viteBatches: 0, viteRenders: [], viteClosed: 0 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

const batch = (options: Partial<GenerateOptions> = {}): GenerateOptions[] => ['architecture', 'pipeline', 'storage'].map(name => ({
  template: join(project, `${name}.tsx`), outputDir: join(scratch, 'out'), outputNameField: 'name',
  htmlMode: 'inline', verbose: false, validate: false, fontSize: 12, ...options,
}));

describe('generateHTMLBatch', () => {
  it('renders every live template of an inline batch in one page runtime', async () => {
    const outputs = await generateHTMLBatch(batch());
    const html = readFileSync(join(scratch, 'out', `${outputs[1]}.html`), 'utf8');
    expect({
      outputs, pageRuntimes: state.pageRuntimes, renders: state.pageRuntimeRenders, closed: state.pageRuntimeClosed, vite: state.viteRenders,
      root: html.includes('<div id="facet-root">pipeline.tsx</div>'), fontScale: html.includes('--facet-font-scale'),
    }).toEqual({
      outputs: ['architecture', 'pipeline', 'storage'],
      pageRuntimes: 1,
      renders: ['architecture.tsx', 'pipeline.tsx', 'storage.tsx'].map(templatePath => ({ templatePath, trusted: true, postProcessCss: true })),
      closed: 1,
      vite: [],
      root: true, fontScale: true,
    });
  });

  it('renders --sandbox templates in untrusted page-runtime sessions', async () => {
    await generateHTMLBatch(batch({ sandbox: true }));
    expect(state.pageRuntimeRenders.map(render => render.trusted)).toEqual([false, false, false]);
  });

  it('shares one Vite batch across the templates when the Vite renderer is chosen', async () => {
    await generateHTMLBatch(batch({ liveRenderer: 'vite' }));
    expect({ batches: state.viteBatches, renders: state.viteRenders, closed: state.viteClosed, pageRuntime: state.pageRuntimeRenders })
      .toEqual({ batches: 1, renders: ['architecture.tsx', 'pipeline.tsx', 'storage.tsx'], closed: 1, pageRuntime: [] });
  });

  it('refuses a batch whose templates disagree on --sandbox', async () => {
    const [first, ...rest] = batch();
    await expect(generateHTMLBatch([{ ...first!, sandbox: true }, ...rest])).rejects.toThrow('share the --sandbox setting');
  });
});
