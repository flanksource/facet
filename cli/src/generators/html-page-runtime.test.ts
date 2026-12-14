import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readTemplateProject } from '../server/page-runtime-source.js';
import { RenderCache } from '../server/render-cache.js';
import { Logger } from '../utils/logger.js';
import { RenderTimings } from '../utils/performance.js';
import { createPageRuntimeHTMLRenderer } from './html-page-runtime.js';

const render = vi.hoisted(() => vi.fn().mockResolvedValue('<html>Rendered</html>'));
vi.mock('../browser/pool.js', () => ({ acquireBrowser: async () => ({ close: vi.fn() }) }));
vi.mock('../server/page-runtime-worker.js', () => ({
  startPageRuntimeHost: async () => ({
    close: vi.fn(),
    initialize: async () => ({
      acquire: async () => ({
        origin: { mountSources: () => ({ url: 'http://localhost/', dispose: vi.fn() }) },
        session: { prepare: async () => ({ lock: { packageOrigin: 'http://localhost/npm' }, runtimeVersion: '1' }), render },
        release: vi.fn(),
      }),
    }),
  }),
}));

let root: string;
beforeEach(() => {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  root = mkdtempSync(resolve('../.tmp/html-runtime-'));
  vi.stubEnv('FACET_CACHE_DIR', join(root, 'cache'));
  writeFileSync(join(root, 'page.mdx'), '<Icon icon="mdi:home" />');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function project(entryFile: string) {
  return readTemplateProject({
    consumerRoot: root, entryFile, viewport: { width: 800, height: 600 }, markdownArticle: true,
    skipModules: false, referencedOnly: true, maxBytes: 256, signal: new AbortController().signal,
  });
}

it('normalizes entries within the project and rejects escapes', async () => {
  expect((await project('./sub/../page.mdx')).page).toBe('page.mdx');
  await expect(project('../page.mdx')).rejects.toThrow(/outside/);
});

it('supplies Icon alongside the Markdown code block components', async () => {
  const template = await project('page.mdx');
  const layout = template.files.get(template.layout)!.toString();
  expect(layout).toContain("import { Icon } from '@iconify/react'");
  expect(layout).toContain('components: { ...mdxComponents, Icon }');
});

it('limits transitive imports and styles but ignores unrelated files and build output', async () => {
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist/archive.png'), Buffer.alloc(512));
  writeFileSync(join(root, 'unused.json'), Buffer.alloc(512));
  writeFileSync(join(root, 'page.tsx'), 'export { default } from "./card"');
  writeFileSync(join(root, 'card.tsx'), 'import "./card.css"');
  writeFileSync(join(root, 'card.css'), 'div { background: url(image.png) }');
  writeFileSync(join(root, 'image.png'), 'image');
  expect([...(await project('page.tsx')).files.keys()].sort()).toEqual([
    '.facet-render-layout.tsx', '.facet-render.css', 'card.css', 'card.tsx', 'image.png', 'page.tsx',
  ]);
  writeFileSync(join(root, 'image.png'), Buffer.alloc(512));
  await expect(project('page.tsx')).rejects.toThrow(/size limit/);
});

it('keeps all font faces and returns successful HTML when caching fails', async () => {
  const logger = new Logger();
  const warn = vi.spyOn(logger, 'warn');
  vi.spyOn(RenderCache.prototype, 'set').mockImplementation(() => { throw new Error('read-only cache'); });
  const renderer = createPageRuntimeHTMLRenderer({ logger, sandbox: false });
  try {
    await expect(renderer.render({
      consumerRoot: root, templatePath: 'page.mdx', data: {}, trusted: true, postProcessCss: true,
      logger, timings: new RenderTimings(),
    })).resolves.toBe('<html>Rendered</html>');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('read-only cache'));
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ snapshot: { rootId: 'facet-root', pruneUnusedFonts: false } }));
  } finally {
    await renderer.close();
  }
});
