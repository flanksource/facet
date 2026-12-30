import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'fs/promises';
import { existsSync, symlinkSync, lstatSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';
import { Logger } from '../utils/logger.js';
import { VERSION } from '../version-generated.js';
import {
  FacetDirectory,
  serializeInjectedData,
  wrapFacetStylesInLayer,
} from './facet-directory.js';

let consumerRoot: string;
let facetRoot: string;
let logger: Logger;

beforeEach(async () => {
  consumerRoot = await mkdtemp(join(tmpdir(), 'facet-fd-test-'));
  vi.stubEnv('FACET_CACHE_DIR', join(consumerRoot, '.cache'));
  facetRoot = join(consumerRoot, '.facet');
  await mkdir(facetRoot, { recursive: true });
  const library = join(facetRoot, 'node_modules/@flanksource/clicky-ui');
  await mkdir(library, { recursive: true });
  await writeFile(join(library, 'styles.css'), ':root{--border:var(--clicky-border-subtle)}');
  await writeFile(join(library, 'page-styles.js'), "exports.pageStyles = {name:'@flanksource/clicky-ui', layer:'components', base:['@flanksource/clicky-ui/styles.css']};");
  // Quiet logger — verbose=false suppresses debug, but warn/info still
  // print. Tests assert on return values, not on logger output.
  logger = new Logger(false);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(consumerRoot, { recursive: true, force: true });
});

function newFacetDir(): FacetDirectory {
  return new FacetDirectory({
    consumerRoot,
    templateFile: 'template.tsx',
    logger,
  });
}

describe('wrapFacetStylesInLayer', () => {
  it('keeps leading comments and imports outside the facet layer', () => {
    const css = `${'/* / */\n'.repeat(1_000)}@import url("https://fonts.example/font.css");\nh1 { font-size: 22pt; }\n`;

    const wrapped = wrapFacetStylesInLayer(css);

    expect(wrapped).toContain('@import url("https://fonts.example/font.css");\n@layer facet');
    expect(wrapped).toContain('@layer facet {\nh1 { font-size: 22pt; }\n}');
  });
});



describe('FacetDirectory.symlinkConsumerFiles', () => {
  it('skips cache/tool entries, prunes stale links, and keeps .facet-fragments', async () => {
    for (const dir of ['.pnpm-store', '.wrangler', '.tmp', 'npm-dist', '.facet-fragments', 'src']) {
      await mkdir(join(consumerRoot, dir), { recursive: true });
    }
    const facetSrc = join(facetRoot, 'src');
    await mkdir(facetSrc, { recursive: true });
    // Stale link from a facet version that mirrored everything.
    symlinkSync(join(consumerRoot, '.pnpm-store'), join(facetSrc, '.pnpm-store'), 'junction');

    const dir = newFacetDir();
    dir.create();
    dir.symlinkConsumerFiles();

    expect(existsSync(join(facetSrc, '.pnpm-store'))).toBe(false);
    expect(existsSync(join(facetSrc, '.wrangler'))).toBe(false);
    expect(existsSync(join(facetSrc, '.tmp'))).toBe(false);
    expect(existsSync(join(facetSrc, 'npm-dist'))).toBe(false);
    expect(lstatSync(join(facetSrc, '.facet-fragments')).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(facetSrc, 'src')).isSymbolicLink()).toBe(true);
  });
});


describe('FacetDirectory.generateViteConfig remark plugins', () => {
  it('resolves public Facet subpaths through the compiled runtimes in both renderers', async () => {
    const dir = newFacetDir();
    dir.generateViteConfig();
    dir.generateClientScaffold({});

    for (const name of ['vite.config.ts', 'vite.client.config.ts']) {
      const config = await readFile(join(facetRoot, name), 'utf-8');
      expect(config).toContain("await facetRuntimePlugin(__dirname,");
      expect(config).not.toContain("'@flanksource/facet': resolve(__dirname, 'node_modules/@flanksource/facet')");
    }
  });

  // Vite's 'runner' config loader closes its module runner before it calls the exported config
  // function, so the plugin's dynamic import of the dependency compiler fails there with
  // "Vite module runner has been closed". It has to run while the config module is evaluated.
  it('resolves the runtime plugin at module scope, before Vite closes the config runner', async () => {
    const dir = newFacetDir();
    dir.generateViteConfig();
    dir.generateClientScaffold({});

    for (const [name, target] of [['vite.config.ts', 'node'], ['vite.client.config.ts', 'browser']] as const) {
      const [moduleScope, configFunction] = (await readFile(join(facetRoot, name), 'utf-8')).split('export default defineConfig(');
      expect(moduleScope).toContain(`const facetRuntime = await facetRuntimePlugin(__dirname, '${target}');`);
      expect(configFunction).toContain("{ ...facetRuntime, enforce: 'pre' }");
      expect(configFunction).not.toContain('facetRuntimePlugin(');
    }
  });

  // The runtime <Classified> (and <SlideNotes>) apply the same policy to TSX content, so
  // both renderers must compile it into the bundle — the empty policy when none is given.
  it.each([
    [undefined, '{"allow":{}}'],
    [{ allow: { audience: ['presenter'] } }, '{"allow":{"audience":["presenter"]}}'],
  ])('defines the redaction policy %j as __FACET_REDACT__ in both renderers', async (redact, policy) => {
    const dir = new FacetDirectory({ consumerRoot, templateFile: 'deck.tsx', logger, redact });
    dir.generateViteConfig();
    dir.generateClientScaffold({});

    for (const name of ['vite.config.ts', 'vite.client.config.ts']) {
      expect(await readFile(join(facetRoot, name), 'utf-8')).toContain(`__FACET_REDACT__: ${JSON.stringify(policy)}`);
    }
  });

  // A package's browser build may touch the DOM while loading, as react-markdown's
  // decode-named-character-reference does, and the SSR bundle runs in Node.
  it('never resolves browser builds into the SSR bundle', async () => {
    const dir = new FacetDirectory({ consumerRoot, templateFile: 'deck.tsx', logger });
    dir.generateViteConfig();

    const ssr = (await readFile(join(facetRoot, 'vite.config.ts'), 'utf-8')).split('ssr: {')[1];
    expect(ssr).toContain("conditions: ['node', 'import', 'module', 'default']");
  });

  it('keeps Markdown extension defaults and appends frontmatter plugins', async () => {
    const dir = new FacetDirectory({
      consumerRoot,
      templateFile: 'doc.mdx',
      logger,
      remarkConfig: { remarkPlugins: ['./remark-financial-table.ts'], rehypePlugins: ['rehype-slug'] },
    });
    dir.generateViteConfig();
    const config = await readFile(join(facetRoot, 'vite.config.ts'), 'utf-8');
    expect(config).toContain("import remarkFrontmatter from 'remark-frontmatter';");
    expect(config).toContain(`import _remarkPlugin0 from "${join(consumerRoot, 'remark-financial-table.ts')}";`);
    expect(config).toContain("remarkPlugins: [remarkFrontmatter, remarkGfm, [remarkAlert, { tagName: 'blockquote' }], [facetRedact, {\"allow\":{}}], _remarkPlugin0]");
    expect(config).toContain(
      "rehypePlugins: [[rehypeRaw, { passThrough: ['mdxFlowExpression', 'mdxJsxFlowElement', 'mdxJsxTextElement', 'mdxTextExpression', 'mdxjsEsm'] }], _rehypePlugin0]",
    );
  });

  it('emits only the always-on defaults when no frontmatter plugins are declared', async () => {
    newFacetDir().generateViteConfig();
    const config = await readFile(join(facetRoot, 'vite.config.ts'), 'utf-8');
    // Redaction is always installed, even with no policy: a build that skipped
    // it would publish classified regions instead of failing on them.
    expect(config).toContain("remarkPlugins: [remarkFrontmatter, remarkGfm, [remarkAlert, { tagName: 'blockquote' }], [facetRedact, {\"allow\":{}}]]");
    expect(config).toContain("import facetRedact from './facet-redact.mjs';");
      expect(config).toContain(
        "rehypePlugins: [[rehypeRaw, { passThrough: ['mdxFlowExpression', 'mdxJsxFlowElement', 'mdxJsxTextElement', 'mdxTextExpression', 'mdxjsEsm'] }]]",
      );
  });

  it('feeds the point type scale to the Tailwind v4 theme', async () => {
    // Without this the `text-*` utilities resolve from Tailwind's rem defaults
    // against an unset root, and outrank anything the stylesheet declares — so
    // text-xs printed 9pt where the scale says 7pt.
    await writeFile(join(consumerRoot, 'template.tsx'), 'export default function Template() { return null; }\n');
    const dir = newFacetDir();
    dir.create();
    dir.symlinkConsumerFiles();
    dir.copyStylesCss();
    dir.generateEntryWrapper();

    const v4 = await readFile(join(facetRoot, 'post-process-v4.css'), 'utf-8');
    expect(v4).toContain('--text-xs: 7pt;');
    expect(v4).toContain('--text-2xl: 24pt;');
    // Leading travels with the size. Emitting size alone left text-2xl drawing
    // 24pt glyphs on whatever leading the element had.
    expect(v4).toContain('--text-xs--line-height: 9pt;');
    expect(v4).toContain('--text-2xl--line-height: 28pt;');
  });

  it('loads compiled dependency modules with ESM default interop', async () => {
    newFacetDir().generateViteConfig();
    const config = await readFile(join(facetRoot, 'vite.config.ts'), 'utf-8');

    expect(config).toContain("formats: ['es']");
    expect(config).toContain("await facetRuntimePlugin(__dirname, 'node')");
  });

  it('keeps lazy imports inside the one SSR bundle', async () => {
    newFacetDir().generateViteConfig();
    const config = await readFile(join(facetRoot, 'vite.config.ts'), 'utf-8');

    expect(config).toMatch(/output:\s*\{[^}]*codeSplitting:\s*false/);
  });

  it('transforms consumer Markdown while leaving raw imports to Vite', async () => {
    const dir = newFacetDir();
    dir.generateViteConfig();
    dir.generateClientScaffold({});

    for (const config of await Promise.all([
      readFile(join(facetRoot, 'vite.config.ts'), 'utf-8'),
      readFile(join(facetRoot, 'vite.client.config.ts'), 'utf-8'),
    ])) {
      expect(config).toContain("enforce: 'pre'");
      expect(config).toContain('include: [/\\.(md|mdx)$/]');
      expect(config).toContain('exclude: [/\\?raw(?:&|$)/]');
      expect(config).toContain('if (/(?:\\?|&)raw(?:&|$)/.test(id)) return null;');
    }
  });
});

describe('FacetDirectory Tailwind integration', () => {
  it('inherits the active Clicky stylesheet and invalidates cached renders when its tokens change', async () => {
    await writeFile(join(consumerRoot, 'template.tsx'), 'export default () => null;');
    const dir = newFacetDir();
    dir.create();
    dir.copyStylesCss();
    const digest = dir.generatedConfigDigest({ pinned: true });
    const css = await readFile(join(facetRoot, 'facet.css'), 'utf8');
    expect(css).toContain('--border:var(--clicky-border-subtle)');
    expect(css.indexOf('--border:')).toBeLessThan(css.indexOf('@layer facet {'));
    await writeFile(join(facetRoot, 'node_modules/@flanksource/clicky-ui/styles.css'), ':root{--border:red}');
    dir.copyStylesCss();
    expect(dir.generatedConfigDigest({ pinned: true })).not.toBe(digest);
  });
  it('loads Facet defaults before template-owned consumer CSS', async () => {
    await mkdir(join(consumerRoot, 'src/styles'), { recursive: true });
    await writeFile(join(consumerRoot, 'template.tsx'), "import './src/styles/report.css';\nexport default function Template() { return null; }\n");
    await writeFile(join(consumerRoot, 'src/styles/report.css'), '@import "tailwindcss";\n');
    const dir = newFacetDir();
    dir.create();
    dir.symlinkConsumerFiles();
    dir.copyStylesCss();
    dir.generateEntryWrapper();

    const entry = await readFile(join(facetRoot, 'entry.tsx'), 'utf-8');
    const facetImport = entry.indexOf("import './facet.css';");
    const templateImport = entry.indexOf("import Template from './src/template.tsx';");
    expect(facetImport).toBeGreaterThanOrEqual(0);
    expect(templateImport).toBeGreaterThan(facetImport);

    const facetCss = await readFile(join(facetRoot, 'facet.css'), 'utf-8');
    expect(facetCss).toMatch(/@import ['"]https:\/\/fonts\.googleapis\.com\//);
    expect(facetCss.indexOf('@import')).toBeLessThan(facetCss.indexOf('@layer facet {'));
    // facet sits between base and utilities: above Tailwind preflight, so the
    // stylesheet's element defaults survive, and below utilities, so a
    // `text-lg` on the element still wins.
    expect(facetCss).toContain('@layer theme, base, components, facet, utilities;');
    expect(facetCss).toContain('@layer facet {');
    expect(facetCss).not.toContain('layer(facet)');

    expect(readdirSync(facetRoot).filter((name) => name.startsWith('tailwind.') || /^post-process(\.css|\.entry\.ts)$/.test(name))).toEqual([]);

    const postProcessV4Css = await readFile(join(facetRoot, 'post-process-v4.css'), 'utf-8');
    expect(postProcessV4Css).toContain('@import "tailwindcss/theme.css" layer(theme);');
    expect(postProcessV4Css).toContain('@import "tailwindcss/utilities.css" layer(utilities) source(none);');
    expect(postProcessV4Css).not.toContain('preflight.css');
    // The recipe entry carries only compiler inputs, so the facet stylesheet and
    // consumer CSS are imported ahead of it and the preset comes from the entry.
    expect(postProcessV4Css.indexOf("@import './facet.css';"))
      .toBeLessThan(postProcessV4Css.indexOf("@import './src/src/styles/report.css';"));
    expect(postProcessV4Css.indexOf("@import './src/src/styles/report.css';"))
      .toBeLessThan(postProcessV4Css.indexOf('@import "tailwindcss/theme.css" layer(theme);'));
    expect(postProcessV4Css).toContain('@config "@flanksource/facet/tailwind-preset";');
    // facet.css already carries .prose; a second plugin copy in the utilities layer would outrank its overrides.
    expect(postProcessV4Css).not.toContain('@tailwindcss/typography');
    expect(postProcessV4Css).toContain('@source "./src/template.tsx";');
    expect(postProcessV4Css).toContain('@source "./rendered-content.html";');
  });

  it('serves template utilities to the live client entry', async () => {
    await writeFile(join(consumerRoot, 'template.tsx'), 'export default function Template() { return null; }\n');
    const dir = newFacetDir();
    dir.create();
    dir.copyStylesCss();
    dir.generateClientScaffold({});

    // Theme-dependent utilities (p-8) need the theme, but only by reference: facet.css owns the scaled variables.
    const live = await readFile(join(facetRoot, 'live-tailwind.css'), 'utf-8');
    expect(live).toContain('@import "tailwindcss/theme.css" theme(reference);');
    expect(live).toContain('@theme reference {');
    expect(live).not.toContain('layer(theme)');
    expect(live).toContain('@import "tailwindcss/utilities.css"');
    // A top-level template sources its directory, so classes of modules it imports (a vendored kit) get CSS.
    expect(live).toContain('@source "./src";');
    const clientEntry = await readFile(join(facetRoot, 'entry.client.tsx'), 'utf-8');
    expect(clientEntry).toContain("import './live-tailwind.css';");
  });

  it('sources the first directory of a nested template for the live client entry', async () => {
    await mkdir(join(consumerRoot, 'reports/print'), { recursive: true });
    await writeFile(join(consumerRoot, 'reports/print/Report.tsx'), 'export default function Report() { return null; }\n');
    const dir = new FacetDirectory({ consumerRoot, templateFile: 'reports/print/Report.tsx', logger });
    dir.create();
    dir.copyStylesCss();
    expect(await readFile(join(facetRoot, 'live-tailwind.css'), 'utf-8')).toContain('@source "./src/reports";');
  });

  it('generates Vite configs that require Tailwind v4 and drops the v3 PostCSS plugin', async () => {
    const dir = newFacetDir();
    dir.generateViteConfig();
    dir.generateClientScaffold({});
    dir.generatePostCSSConfig();

    for (const name of ['vite.config.ts', 'vite.client.config.ts']) {
      const config = await readFile(join(facetRoot, name), 'utf-8');
      expect(config).toContain("import tailwind from '@tailwindcss/vite'");
      expect(config).toContain('facet requires Tailwind CSS v4 (with @tailwindcss/vite)');
      expect(config).not.toContain('tailwindMajor');
    }
    const postcss = await readFile(join(facetRoot, 'postcss.config.js'), 'utf-8');
    expect(postcss).not.toMatch(/tailwindMajor|tailwind\.postprocess|tailwind\.config|import\('tailwindcss'\)/);
    expect(postcss).toContain('plugins: [autoprefixer(), facetFontScale()]');
  });

  it('scans the template top-level source directory', async () => {
    await mkdir(join(consumerRoot, 'src'), { recursive: true });
    await writeFile(join(consumerRoot, 'src/template.tsx'), 'export default null;\n');
    const dir = new FacetDirectory({ consumerRoot, templateFile: 'src/template.tsx', logger });
    dir.create();
    dir.copyStylesCss();

    expect(await readFile(join(facetRoot, 'post-process-v4.css'), 'utf-8'))
      .toContain('@source "./src/src";');
  });

  it('loads the selected package stylesheet in the SSR CSS pass before template overrides', async () => {
    const name = 'example-facet-theme';
    const packageDir = join(facetRoot, 'node_modules', name);
    const directory = new FacetDirectory({ consumerRoot, templateFile: 'template.tsx', logger, theme: 'example' });
    directory.create();
    await mkdir(packageDir, { recursive: true });
    await writeFile(join(facetRoot, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' } }));
    await writeFile(join(packageDir, 'package.json'), JSON.stringify({
      version: '1.0.0', exports: { './theme': './dist/theme.js', './styles.css': './dist/styles.css' },
      facet: { themes: { example: './theme' } },
    }));
    await writeFile(join(consumerRoot, 'template.tsx'), "import './overrides.css';\nexport default null;");
    directory.copyStylesCss();
    const css = await readFile(join(facetRoot, 'post-process-v4.css'), 'utf8');
    expect(css.split('\n').slice(0, 3)).toEqual([
      "@import './facet.css';", `@import '${name}/styles.css';`, "@import './src/overrides.css';",
    ]);
  });
});

describe('FacetDirectory.generatePackageJson .npmrc', () => {
  it('disables modules-purge confirmation so non-interactive pnpm runs do not abort', async () => {
    await writeFile(join(consumerRoot, 'package.json'), JSON.stringify({ name: 'consumer', version: '0.0.0' }));
    await newFacetDir().generatePackageJson();
    const npmrc = await readFile(join(facetRoot, '.npmrc'), 'utf-8');
    expect(npmrc).toContain('confirm-modules-purge=false');
  });

  it('uses only the pinned default manifest in skip-modules mode', async () => {
    await writeFile(join(consumerRoot, 'package.json'), JSON.stringify({
      name: 'consumer',
      dependencies: { 'custom-module': '2.0.0' },
      packageManager: 'npm@11.0.0',
    }));
    const directory = new FacetDirectory({
      consumerRoot,
      templateFile: 'template.tsx',
      logger,
      skipModules: true,
    });

    await directory.generatePackageJson();

    const generated = JSON.parse(await readFile(join(facetRoot, 'package.json'), 'utf-8'));
    expect(generated.name).toBe('.facet-default-modules');
    expect(generated.dependencies['@flanksource/facet']).toBe(VERSION);
    expect(generated.dependencies['custom-module']).toBeUndefined();
    expect(await readFile(join(facetRoot, '.npmrc'), 'utf-8')).not.toContain('Inherited from consumer');
  });

  it('preserves source symlink paths so skip mode resolves from shared modules', async () => {
    const directory = new FacetDirectory({
      consumerRoot,
      templateFile: 'template.tsx',
      logger,
      skipModules: true,
    });
    directory.generateViteConfig();
    directory.generateClientScaffold({});

    expect(await readFile(join(facetRoot, 'vite.config.ts'), 'utf-8')).toContain('preserveSymlinks: true');
    expect(await readFile(join(facetRoot, 'vite.client.config.ts'), 'utf-8')).toContain('preserveSymlinks: true');
  });
});

describe('serializeInjectedData', () => {
  it('escapes </script> so injected data cannot break out of the script tag', () => {
    const script = serializeInjectedData({ note: '</script><script>alert(1)</script>' });
    expect(script).not.toContain('</script>');
    expect(script).toContain('\\u003c/script>');
  });

  it('escapes U+2028 and U+2029 line separators', () => {
    const script = serializeInjectedData({ note: 'a\u2028b\u2029c' });
    expect(script).not.toContain('\u2028');
    expect(script).not.toContain('\u2029');
    expect(script).toContain('\\u2028');
    expect(script).toContain('\\u2029');
  });

  it('round-trips back to the original data', () => {
    const data = { a: 1, b: '</script>', c: ['x y'] };
    const script = serializeInjectedData(data);
    const json = script.replace(/^window\.__FACET_DATA__ = /, '').replace(/;\n$/, '');
    expect(JSON.parse(json)).toEqual(data);
  });
});
