import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { installedRuntimePayload } from '../src/runtime/installed.js';
import { publishNamedRuntime } from '../src/runtime/named.js';
import { materializeRuntime } from '../src/runtime/payload.js';
import { assetPath } from '../src/utils/assets.js';

const { buildPackage } = require('../scripts/pack-npm-cli.cjs');
const run = promisify(execFile);

test('pinned rendering consumes the prepared artifacts without a package manager or dependency compiler', async () => {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const scratch = join(repoRoot, '.tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'pinned-render-'));
  const project = join(root, 'project');
  const install = join(root, 'cli');
  const cache = join(root, 'cache');
  const bin = join(root, 'bin');
  const payload = installedRuntimePayload();
  try {
    const source = await materializeRuntime({ payload, archive: () => assetPath('default-runtime.tgz'), cacheRoot: join(root, 'seed'), facetVersion: payload.facetVersion });
    const checkout = join(realpathSync(root), 'checkout');
    mkdirSync(checkout);
    writeFileSync(join(checkout, 'Age.tsx'), 'export function Age() { return "linked source marker"; }');
    writeFileSync(join(checkout, 'link.json'), JSON.stringify({ link: 2, library: '@flanksource/facet', entries: { '@flanksource/facet/Age': 'Age.tsx' }, defines: {} }));
    const links = [{ id: 'facet', library: '@flanksource/facet', checkout, build: 'link.json' }];
    const prepare = async (destination: string) => {
      cpSync(source.root, destination, { recursive: true, verbatimSymlinks: true });
      rmSync(join(destination, 'page-runtime', 'node'), { recursive: true, force: true });
      rmSync(join(destination, 'node_modules', '@flanksource', 'page-runtime-build'), { recursive: true, force: true });
      const path = join(destination, 'package.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      manifest.dependencies['@flanksource/facet'] = 'file:./package-snapshots/facet.tgz';
      writeFileSync(path, JSON.stringify(manifest));
      return {};
    };
    // A linked runtime references its checkouts and cannot be copied, so it is published straight into the CLI's
    // cache; an unlinked one is copied in with `runtime install` and its source removed to prove the copy stands alone.
    await publishNamedRuntime({ cache, name: 'test-runtime', version: 'demo', links, prepare });
    const copied = await publishNamedRuntime({ cache: join(root, 'seed'), name: 'test-copy', version: 'demo', prepare });
    buildPackage({ version: payload.facetVersion, repoRoot, outDir: install, templateDir: join(repoRoot, 'cli/npm/facet-cli'), bundlePath: join(repoRoot, 'cli/dist-sea/cli.cjs') });
    symlinkSync(join(repoRoot, 'cli/node_modules'), join(install, 'node_modules'), 'dir');
    mkdirSync(project);
    mkdirSync(bin);
    for (const name of ['pnpm', 'npm', 'corepack']) writeFileSync(join(bin, name), '#!/bin/sh\nexit 73\n', { mode: 0o755 });
    writeFileSync(join(project, 'Page.tsx'), 'import React, { useId } from "react"; import { Page } from "@flanksource/facet"; import { Age } from "@flanksource/facet/Age"; import { Aws } from "@flanksource/icons/mi"; import { UiSearch } from "@flanksource/clicky-ui/icons"; import "@flanksource/clicky-ui/styles.css"; export default function Report() { return <Page><span id={useId()}><Aws /><UiSearch /><Age from="2026-01-01" to="2026-01-02" />Runtime exports example</span></Page>; }');
    writeFileSync(join(project, 'Live.tsx'), 'import { Age } from "@flanksource/facet/Age"; export default () => <p>Runtime exports example <Age from="2026-01-01" to="2026-01-02" /></p>;');
    writeFileSync(join(project, 'Missing.tsx'), 'import React from "react"; import { example } from "missing-runtime-example"; export default () => <div>{example}</div>;');
    writeFileSync(join(project, 'package.json'), '{"dependencies":{"missing-runtime-example":"*"}}');
    const env = { ...process.env, FACET_DEV_ROOT: '', FACET_PACKAGE_PATH: join(project, 'absent'), FACET_CACHE_DIR: cache, PATH: `${bin}${delimiter}${process.env.PATH}`, npm_config_registry: 'http://127.0.0.1:9' };
    const cli = (args: string[]) => run(process.execPath, [join(install, 'facet.cjs'), ...args], { cwd: project, env });
    const installed = (await cli(['runtime', 'install', copied.root])).stdout.trim();
    rmSync(copied.root, { recursive: true });
    await expect(cli(['html', 'Missing.tsx', '--runtime', 'test-runtime', '--inline', '-o', join(root, 'missing.html')]))
      .rejects.toThrow('import missing-runtime-example is absent from Facet runtime test-runtime@demo');
    for (const [index, selector] of ['test-runtime@demo', installed].entries()) {
      const output = join(root, `report-${index}.html`);
      await cli(['html', 'Page.tsx', '--runtime', selector, '--clear-cache', '--inline', '--output', output]);
      const html = readFileSync(output, 'utf8');
      expect(html).toContain('Runtime exports example');
      expect(html).toMatch(/id=":R[\w]+:"/);
    }
    await cli(['html', 'Live.tsx', '--runtime', 'test-runtime@demo', '-o', join(root, 'named-live.html')]);
    expect(readFileSync(join(root, 'named-live.html'), 'utf8')).toContain('src="./named-live.js"');
    expect(readFileSync(join(root, 'named-live.js'), 'utf8')).toContain('Runtime exports example');
    expect(readFileSync(join(root, 'named-live.js'), 'utf8')).toContain('linked source marker');
    expect(['environments', 'compiled', 'runtimes'].filter(dir => existsSync(join(cache, dir)))).toEqual([]);
    writeFileSync(join(project, 'package.json'), '{"dependencies":{"@flanksource/icons":"0.0.0"}}');
    const installedCli = (args: string[]) => run(process.execPath, [join(install, 'facet.cjs'), ...args], { cwd: project, env: { ...env, FACET_PACKAGE_PATH: '' } });
    for (const name of ['facet', 'clicky-ui'] as const) {
      const { stdout } = await installedCli(['runtime', 'install', ...(name === 'facet' ? [] : [name])]);
      expect(existsSync(join(stdout.trim(), 'facet-runtime.json'))).toBe(true);
      const version = name === 'facet' ? payload.facetVersion : payload.versions['@flanksource/clicky-ui'];
      const selector = `${name}@${version}`;
      const output = join(root, `${name}.html`);
      await installedCli(['html', 'Page.tsx', '--runtime', selector, '--inline', '--output', output]);
      expect(readFileSync(output, 'utf8')).toContain('Runtime exports example');
    }
    const { stdout: selectors } = await installedCli(['runtime', 'list', '--selectors']);
    expect(selectors.trim().split('\n')).toEqual([
      `clicky-ui@${payload.versions['@flanksource/clicky-ui']}`, `facet@${payload.facetVersion}`, 'test-copy@demo', 'test-runtime@demo',
    ]);
    for (const [index, flags] of [[], ['--skip-modules']].entries()) {
      const output = join(root, `installed-${index}.html`);
      await installedCli(['html', 'Page.tsx', ...flags, '--inline', '--output', output]);
      expect(readFileSync(output, 'utf8')).toContain('Runtime exports example');
    }
    expect(['environments', 'compiled'].filter(dir => existsSync(join(cache, dir)))).toEqual([]);

    const facetSelector = `facet@${payload.facetVersion}`;
    expect((await installedCli(['runtime', 'default', facetSelector])).stdout).toContain(`facet now uses ${facetSelector}`);
    const resolved = JSON.parse((await installedCli(['runtime', 'resolve', '--json'])).stdout) as { links: Array<{ library: string; source: string; mode?: string }> };
    expect(resolved.links.map(({ library, source, mode }) => `${library} ${source}${mode ? `:${mode}` : ''}`)).toEqual(['facet default:install', 'clicky-ui bundled']);
    await installedCli(['html', 'Page.tsx', '--inline', '--output', join(root, 'cache-default.html')]);
    expect(readFileSync(join(root, 'cache-default.html'), 'utf8')).toContain('Runtime exports example');

    const defaultRoot = (JSON.parse((await installedCli(['runtime', 'resolve', '--json'])).stdout) as { links: Array<{ root: string }> }).links[0]!.root;
    const manifest = join(defaultRoot, 'facet-runtime.json');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), contract: 0 }));
    const fallback = await installedCli(['html', 'Page.tsx', '--inline', '--output', join(root, 'contract-fallback.html')]);
    expect(fallback.stderr).toContain('Cache default facet skipped');
    expect(readFileSync(join(root, 'contract-fallback.html'), 'utf8')).toContain('Runtime exports example');
    await installedCli(['runtime', 'default', '--clear', 'facet']);

    if (!payload.npm) {
      await installedCli(['html', 'Live.tsx', '--skip-modules', '-o', join(root, 'default-live.html')]);
      expect(readFileSync(join(root, 'default-live.html'), 'utf8')).toContain('src="./default-live.js"');
      expect(readFileSync(join(root, 'default-live.js'), 'utf8')).toContain('Runtime exports example');
    }
    writeFileSync(join(install, 'assets/default-runtime.json'), JSON.stringify({
      ...payload, npm: true, git: { commit: 'a'.repeat(40), tag: `v${payload.facetVersion}`, dirty: false },
    }));
    await installedCli(['html', 'Live.tsx', '--skip-modules', '-o', join(root, 'npm-live.html')]);
    expect(readFileSync(join(root, 'npm-live.html'), 'utf8')).toContain(`https://unpkg.com/@flanksource/facet@${payload.facetVersion}/dist/page-runtime.js`);
    expect(existsSync(join(root, 'npm-live.js'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 360_000);
