import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  workspaces: [] as Array<{ templateFile: string; entries: Array<{ name: string; templateFile: string; data: unknown }> }>,
  spawned: [] as string[],
}));

vi.mock('../builders/facet-directory.js', () => ({
  liveEntryFiles: (name?: string) => name === undefined
    ? { entry: 'entry.tsx', client: 'entry.client.tsx', data: 'facet-data.js', html: 'index.html' }
    : { entry: `entry-${name}.tsx`, client: `entry.client-${name}.tsx`, data: `facet-data-${name}.js`, html: `${name}.html` },
  FacetDirectory: class {
    private readonly workspace: (typeof state.workspaces)[number];
    constructor(options: { templateFile: string }) {
      this.workspace = { templateFile: options.templateFile, entries: [] };
      state.workspaces.push(this.workspace);
    }
    create() {} async generatePackageJson() {} symlinkConsumerFiles() {} copyStylesCss() {}
    generateEntryWrapper() {} generateTsConfig() {} generateClientScaffold() {}
    getFacetRoot() { return process.cwd(); }
    addLiveEntry(entry: { name: string; templateFile: string; data: unknown }) {
      this.workspace.entries.push(entry);
      return { entry: `entry-${entry.name}.tsx`, client: `entry.client-${entry.name}.tsx`, data: `facet-data-${entry.name}.js`, html: `${entry.name}.html` };
    }
    generatedConfigDigest({ live }: { live: { html: string } }) { return `${this.workspace.templateFile}:${live.html}`; }
  },
}));
vi.mock('../utils/frontmatter.js', () => ({ readRemarkFrontmatter: () => undefined }));
vi.mock('./vite-builder.js', () => ({ prepareModules: async () => {} }));
vi.mock('../runtime/workspace.js', () => ({ compilationWorkspace: () => '/nonexistent/facet-batch-test' }));
vi.mock('../utils/subprocess-priority.js', () => ({
  spawnLowPriority: ({ args }: { args: string[] }) => {
    const port = 5173 + state.spawned.length;
    state.spawned.push(args.at(-1)!);
    const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), pid: port, exitCode: null as number | null, signalCode: null as string | null, kill: vi.fn() });
    proc.kill.mockImplementation(() => { proc.signalCode = 'SIGTERM'; proc.emit('exit', null, 'SIGTERM'); return true; });
    setImmediate(() => proc.stdout.write(`FACET_DEV_URL=http://127.0.0.1:${port}/\n`));
    return proc;
  },
}));

import { Logger } from '../utils/logger.js';
import { createViteServerBatch, viteBatchKey } from './vite-server.js';

const logger = new Logger(false);
const consumerRoot = '/projects/docs';

beforeEach(() => {
  state.workspaces.length = 0;
  state.spawned.length = 0;
});

describe('viteBatchKey', () => {
  it.each([
    { name: 'templates in one directory', other: { templatePath: 'diagrams/b.tsx' }, shared: true },
    { name: 'templates in different directories', other: { templatePath: 'guides/b.tsx' }, shared: false },
    { name: 'a different theme', other: { templatePath: 'diagrams/b.tsx', theme: 'acme' }, shared: false },
    { name: 'a different redaction policy', other: { templatePath: 'diagrams/b.tsx', redact: { allow: { tier: ['Public'] } } }, shared: false },
    { name: 'another project', other: { templatePath: 'diagrams/b.tsx', consumerRoot: '/projects/site' }, shared: false },
  ])('shares a workspace for $name: $shared', ({ other, shared }) => {
    const first = viteBatchKey({ consumerRoot, templatePath: 'diagrams/a.tsx' });
    expect(viteBatchKey({ consumerRoot, ...other }) === first).toBe(shared);
  });
});

describe('createViteServerBatch', () => {
  it('serves every template of one directory from a single workspace and dev server', async () => {
    const batch = createViteServerBatch();
    const render = (templatePath: string) => batch.withServer({ consumerRoot, templatePath, data: { name: templatePath }, logger },
      async server => ({ url: await server.start(), digest: server.configDigest() }));
    const rendered = [await render('diagrams/a.tsx'), await render('diagrams/b.tsx'), await render('diagrams/c.tsx')];
    await batch.close();

    expect({ rendered, spawned: state.spawned.length, workspaces: state.workspaces }).toEqual({
      rendered: [
        { url: 'http://127.0.0.1:5173/', digest: 'diagrams/a.tsx:index.html' },
        { url: 'http://127.0.0.1:5173/t1.html', digest: 'diagrams/a.tsx:t1.html' },
        { url: 'http://127.0.0.1:5173/t2.html', digest: 'diagrams/a.tsx:t2.html' },
      ],
      spawned: 1,
      workspaces: [{ templateFile: 'diagrams/a.tsx', entries: [
        { name: 't1', templateFile: 'diagrams/b.tsx', data: { name: 'diagrams/b.tsx' } },
        { name: 't2', templateFile: 'diagrams/c.tsx', data: { name: 'diagrams/c.tsx' } },
      ] }],
    });
  });

  it('gives templates in another directory their own workspace and dev server', async () => {
    const batch = createViteServerBatch();
    const urls = [];
    for (const templatePath of ['diagrams/a.tsx', 'guides/b.tsx']) {
      urls.push(await batch.withServer({ consumerRoot, templatePath, data: {}, logger }, server => server.start()));
    }
    await batch.close();
    expect({ urls, spawned: state.spawned.length, workspaces: state.workspaces.map(workspace => workspace.templateFile) }).toEqual({
      urls: ['http://127.0.0.1:5173/', 'http://127.0.0.1:5174/'],
      spawned: 2,
      workspaces: ['diagrams/a.tsx', 'guides/b.tsx'],
    });
  });

  it('starts no dev server for templates whose snapshot is cached', async () => {
    const batch = createViteServerBatch();
    await batch.withServer({ consumerRoot, templatePath: 'diagrams/a.tsx', data: {}, logger }, async server => server.configDigest());
    await batch.close();
    expect(state.spawned).toEqual([]);
  });
});
