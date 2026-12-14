import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RenderCache } from '../server/render-cache.js';
import { generateHTML } from './html.js';

const state = vi.hoisted(() => ({ runtime: 'first-runtime', snapshot: vi.fn() }));
vi.mock('../bundler/live-snapshot.js', () => ({ snapshotHTML: state.snapshot }));
vi.mock('../bundler/vite-server.js', () => ({
  createViteServerBatch: () => ({
    withServer: async (options: { data: Record<string, unknown> }, render: (server: {
      start: () => Promise<string>; configDigest: () => string;
    }) => Promise<unknown>) => render({ start: async () => 'http://localhost', configDigest: () => JSON.stringify([state.runtime, options.data]) }),
    close: async () => {},
  }),
}));

let scratch: string;
let project: string;

beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  scratch = mkdtempSync(resolve('../.tmp/html-cache-'));
  project = join(scratch, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), '{"name":"diagram-test"}');
  writeFileSync(join(project, 'diagram.tsx'), 'export { default } from "./shared";');
  writeFileSync(join(project, 'shared.tsx'), 'export default () => <div>Original</div>;');
  writeFileSync(join(scratch, 'asset.svg'), '<svg/>');
  symlinkSync(join(scratch, 'asset.svg'), join(project, 'asset.svg'));
  vi.stubEnv('FACET_CACHE_DIR', join(scratch, 'cache'));
  state.runtime = 'first-runtime';
  state.snapshot.mockReset().mockResolvedValue('<html>Original</html>');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

async function render(name: string, options: { clearCache?: boolean; data?: string } = {}): Promise<string> {
  const outputDir = join(scratch, name);
  const output = await generateHTML({
    template: join(project, 'diagram.tsx'), outputDir, outputName: name, outputNameField: 'name',
    htmlMode: 'inline', live: true, liveRenderer: 'vite', verbose: false, validate: false, ...options,
  });
  return readFileSync(join(outputDir, `${output}.html`), 'utf8');
}

describe('inline live HTML caching', () => {
  it('restores the snapshot to a different output path without rendering again', async () => {
    expect(await render('first')).toBe('<html>Original</html>');
    rmSync(join(scratch, 'first'), { recursive: true });
    expect(await render('restored')).toBe('<html>Original</html>');
    expect(state.snapshot).toHaveBeenCalledTimes(1);
    expect(readdirSync(join(scratch, 'cache', 'render-cache')).sort()).toEqual([
      expect.stringMatching(/^cli-html-[a-f0-9]{16}\.html$/),
      expect.stringMatching(/^cli-html-[a-f0-9]{16}\.meta$/),
    ]);
  });

  it.each([
    { change: 'runtime', update: () => { state.runtime = 'updated-runtime'; } },
    { change: 'imported source', update: () => writeFileSync(join(project, 'shared.tsx'), 'export default () => <div>Updated</div>;') },
    { change: 'linked asset', update: () => writeFileSync(join(scratch, 'asset.svg'), '<svg><circle/></svg>') },
  ])('renders again after changing the $change', async ({ update }) => {
    await render('first');
    update();
    state.snapshot.mockResolvedValue('<html>Updated</html>');
    expect(await render('updated')).toBe('<html>Updated</html>');
    expect(state.snapshot).toHaveBeenCalledTimes(2);
  });

  it('keys snapshots by loaded data and refreshes the entry with --clear-cache', async () => {
    const data = join(scratch, 'data.json');
    writeFileSync(data, '{"label":"Original"}');
    await render('first', { data });
    writeFileSync(data, '{"label":"Updated"}');
    state.snapshot.mockResolvedValue('<html>Updated</html>');
    expect(await render('updated', { data })).toBe('<html>Updated</html>');
    state.snapshot.mockResolvedValue('<html>Refreshed</html>');
    expect(await render('fresh', { data, clearCache: true })).toBe('<html>Refreshed</html>');
    expect(await render('restored', { data })).toBe('<html>Refreshed</html>');
    expect(state.snapshot).toHaveBeenCalledTimes(3);
  });

  it.each([
    { file: 'lib/.message.ts', description: 'dot-named module' },
    { file: 'lib/snippet.html', description: 'raw HTML fragment' },
    { file: 'components/dist/shared.tsx', description: 'module in a nested dist directory' },
  ])('renders again after changing a $description', async ({ file }) => {
    const path = join(project, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'original');
    await render('first');
    writeFileSync(path, 'updated');
    state.snapshot.mockResolvedValue('<html>Updated</html>');
    expect(await render('updated')).toBe('<html>Updated</html>');
    expect(state.snapshot).toHaveBeenCalledTimes(2);
  });

  it('reuses the snapshot when the output directory lives inside the project', async () => {
    const outputName = 'inside';
    const output = join(project, 'generated');
    const generate = () => generateHTML({
      template: join(project, 'diagram.tsx'), outputDir: output, outputName, outputNameField: 'name',
      htmlMode: 'inline', live: true, liveRenderer: 'vite', verbose: false, validate: false,
    });
    await generate();
    await generate();
    expect(state.snapshot).toHaveBeenCalledTimes(1);
  });

  it('renders again when a source file inside the output directory changes', async () => {
    const output = join(project, 'src');
    mkdirSync(output);
    writeFileSync(join(output, 'helper.tsx'), 'export const label = "original";');
    const generate = () => generateHTML({
      template: join(project, 'diagram.tsx'), outputDir: output, outputName: 'inside', outputNameField: 'name',
      htmlMode: 'inline', live: true, liveRenderer: 'vite', verbose: false, validate: false,
    });
    await generate();
    writeFileSync(join(output, 'helper.tsx'), 'export const label = "updated";');
    state.snapshot.mockResolvedValue('<html>Updated</html>');
    await generate();
    expect(state.snapshot).toHaveBeenCalledTimes(2);
  });

  it('renders without caching when the source tree cannot be read', async () => {
    const unreadable = join(project, '.private');
    writeFileSync(unreadable, 'secret');
    chmodSync(unreadable, 0o000);
    try {
      expect(await render('first')).toBe('<html>Original</html>');
      expect(state.snapshot).toHaveBeenCalledTimes(1);
    } finally {
      chmodSync(unreadable, 0o600);
    }
  });

  it('returns the rendered HTML when the snapshot cannot be stored', async () => {
    const set = vi.spyOn(RenderCache.prototype, 'set').mockImplementation(() => { throw new Error('ENOSPC'); });
    try {
      expect(await render('first')).toBe('<html>Original</html>');
    } finally {
      set.mockRestore();
    }
  });

  it('discards the cache entry when a source is changed and restored during the render', async () => {
    const original = 'export default () => <div>Original</div>;';
    state.snapshot.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
      writeFileSync(join(project, 'shared.tsx'), 'export default () => <div>Updated</div>;');
      writeFileSync(join(project, 'shared.tsx'), original);
      return '<html>Captured mid-edit</html>';
    });
    await render('first');
    state.snapshot.mockResolvedValue('<html>Rendered again</html>');
    expect(await render('second')).toBe('<html>Rendered again</html>');
  });

  it('discards the cache entry when a source changes during the render', async () => {
    state.snapshot.mockImplementationOnce(async () => {
      writeFileSync(join(project, 'shared.tsx'), 'export default () => <div>Updated</div>;');
      return '<html>Original</html>';
    });
    await render('first');
    writeFileSync(join(project, 'shared.tsx'), 'export default () => <div>Original</div>;');
    state.snapshot.mockResolvedValue('<html>Rendered again</html>');
    expect(await render('restored')).toBe('<html>Rendered again</html>');
  });
});
