// Tests the @flanksource/facet-cli npm package assembly: the CLI bundle, the
// runtime assets shipped beside it, and the version-pinned package.json.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const { buildPackage } = require('./pack-npm-cli.cjs');
import { runtimePlatformName } from '../src/runtime/platform.js';

describe('buildPackage', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'facet-pack-')); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it.each([false, true])('assembles runtime assets and version-pinned packages (portable=%s)', (portable) => {
    const repoRoot = join(root, 'repo');
    const templateDir = join(root, 'tmpl');
    const outDir = join(root, 'out');
    mkdirSync(join(repoRoot, 'dist'), { recursive: true });
    mkdirSync(join(repoRoot, 'src/types'), { recursive: true });
    writeFileSync(join(repoRoot, 'src/types/page-sizes.json'), '{}');
    mkdirSync(join(repoRoot, 'node_modules', 'mermaid', 'dist'), { recursive: true });
    mkdirSync(join(repoRoot, 'postcss'), { recursive: true });
    mkdirSync(join(repoRoot, 'remark'), { recursive: true });
    mkdirSync(join(repoRoot, 'cli/assets/plugins'), { recursive: true });
    mkdirSync(join(repoRoot, 'oxlint-plugins'), { recursive: true });
    mkdirSync(templateDir, { recursive: true });
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ name: '@flanksource/facet', version: '1.0.0' }));
    writeFileSync(join(repoRoot, 'dist', 'styles.css'), '.compiled{}');
    writeFileSync(join(repoRoot, 'openapi.yaml'), 'openapi: 3.0.0');
    writeFileSync(join(repoRoot, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'), 'window.mermaid={}');
    writeFileSync(join(repoRoot, 'postcss', 'facet-font-scale.mjs'), 'export default () => ({});');
    writeFileSync(join(repoRoot, 'remark', 'facet-redact.mjs'), 'export default () => (tree) => tree;');
    writeFileSync(join(repoRoot, 'cli/assets/plugins/facet-runtime.mjs'), 'export function facetRuntimePlugin() {}');
    writeFileSync(join(repoRoot, 'cli/assets/playground-assets.tgz'), 'playground payload');
    writeFileSync(join(repoRoot, 'oxlint-plugins', 'facet-diagrams.js'), 'export default { meta: { name: "facet" }, rules: {} };');
    const bundlePath = join(root, 'cli.cjs');
    writeFileSync(bundlePath, '#!/usr/bin/env node\nconsole.log(1)');
    writeFileSync(join(templateDir, 'package.json'), JSON.stringify({ name: '@flanksource/facet-cli', version: '0.0.0', bin: { facet: 'facet.cjs' } }));
    writeFileSync(join(templateDir, 'README.md'), '# cli');
    const runtime = join(repoRoot, 'cli/assets/runtimes', runtimePlatformName());
    mkdirSync(runtime, { recursive: true });
    writeFileSync(join(runtime, 'default-runtime.json'), JSON.stringify({ facetVersion: '9.9.9' }));
    writeFileSync(join(runtime, 'default-runtime.tgz'), 'runtime payload');

    buildPackage({ version: '9.9.9', bundlePath, repoRoot, templateDir, outDir, portable });

    expect(existsSync(join(outDir, 'facet.cjs'))).toBe(true);
    expect(existsSync(join(outDir, 'assets', 'styles.css'))).toBe(true);
    expect(readFileSync(join(outDir, 'assets', 'styles.css'), 'utf8')).toBe('.compiled{}');
    expect(existsSync(join(outDir, 'assets', 'openapi.yaml'))).toBe(true);
    expect(readFileSync(join(outDir, 'assets', 'mermaid.min.js'), 'utf8')).toBe('window.mermaid={}');
    // The generated .facet postcss config imports this by relative path after
    // copying it out of assets; a package missing it fails the CSS build of
    // every consumer document rather than degrading.
    expect(existsSync(join(outDir, 'assets', 'facet-font-scale.mjs'))).toBe(true);
    expect(existsSync(join(outDir, 'assets', 'facet-redact.mjs'))).toBe(true);
    expect(existsSync(join(outDir, 'assets', 'facet-runtime.mjs'))).toBe(true);
    expect(readFileSync(join(outDir, 'assets', 'facet-diagrams.oxlint.mjs'), 'utf8')).toContain('"facet"');
    expect(existsSync(join(outDir, 'assets', 'review-diagram.prompt'))).toBe(true);
    expect(readFileSync(join(outDir, 'assets', 'review-diagram.prompt'), 'utf8')).toContain('arrow-rendering');
    expect(readFileSync(join(outDir, 'assets', 'playground-assets.tgz'), 'utf8')).toBe('playground payload');
    expect(existsSync(join(outDir, 'README.md'))).toBe(true);

    const pkg = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8'));
    expect(pkg.version).toBe('9.9.9');
    expect(existsSync(join(outDir, 'assets/page-sizes.json'))).toBe(true);
    if (portable) {
      expect(Object.keys(pkg.optionalDependencies)).toEqual(['darwin-arm64', 'linux-x64-glibc', 'linux-arm64-glibc', 'linux-x64-musl', 'linux-arm64-musl'].map(platform => `@flanksource/facet-runtime-${platform}`));
      expect(new Set(Object.values(pkg.optionalDependencies))).toEqual(new Set(['9.9.9']));
      expect(existsSync(join(outDir, 'assets/default-runtime.tgz'))).toBe(false);
    } else {
      expect(readFileSync(join(outDir, 'assets/default-runtime.tgz'), 'utf8')).toBe('runtime payload');
      expect(pkg.os).toEqual([process.platform]);
    }
    expect(pkg.bin.facet).toBe('facet.cjs');
    // The shipped manifest is the @flanksource/facet component library.
    expect(JSON.parse(readFileSync(join(outDir, 'assets', 'package.json'), 'utf8')).name).toBe('@flanksource/facet');
  });
});
