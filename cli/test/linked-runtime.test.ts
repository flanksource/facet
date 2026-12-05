import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

const run = promisify(execFile);

const repo = resolve(import.meta.dirname, '../..');
// A linked runtime loads the Facet checkout and its linked Clicky UI checkout; installed packages (as in CI) are rejected by design.
const linked = !realpathSync(join(repo, 'node_modules/@flanksource/clicky-ui')).includes('/node_modules/');

test.skipIf(!linked)('renders an independent consumer through a linked runtime of the local checkouts', async () => {
  await mkdir(join(repo, '.tmp'), { recursive: true });
  const scratch = await mkdtemp(join(repo, '.tmp/linked-consumer-'));
  try {
    const project = join(scratch, 'consumer');
    await mkdir(project);
    await writeFile(join(project, 'package.json'), JSON.stringify({ private: true }));
    await writeFile(join(project, 'Report.tsx'), 'import React, {useState} from "react"; import {cn} from "@flanksource/clicky-ui/utils"; export default function Report() { const [text] = useState("linked checkout"); return <p className={cn("local", "ui")}>{text}</p>; }');
    const env = { ...process.env, FACET_CACHE_DIR: join(scratch, 'cache'), FACET_URL: '' };
    const cli = (args: string[]) => run(process.execPath, [join(repo, 'cli/src/loaders/source.mjs'), join(repo, 'cli/src/cli.ts'), ...args], { cwd: project, env, maxBuffer: 4 * 1024 * 1024 });
    await cli(['runtime', 'install', repo, '--link']);
    const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { version: string };
    await cli(['html', 'Report.tsx', '--runtime', `facet-link@${version}`, '--inline', '--output', 'report.html']);
    expect(await readFile(join(project, 'report.html'), 'utf8')).toContain('<p class="local ui">linked checkout</p>');
    // A live export bundles through the html-export loader, whose Vite config loads the layer's postcss and
    // Clicky UI tailwind preset through the published graph.
    await mkdir(join(project, 'live'));
    await cli(['html', 'Report.tsx', '--runtime', `facet-link@${version}`, '--output', 'live']);
    expect(await readFile(join(project, 'live/Report.js'), 'utf8')).toContain('linked checkout');
  } finally { await rm(scratch, { recursive: true, force: true }); }
}, 240_000);
