import { join } from 'node:path';
import type { Command } from 'commander';
import { createRuntimeBuildProgress } from '../runtime/build-progress.js';
import { listNamedRuntimes, deleteNamedRuntime } from '../runtime/named.js';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';

export function registerRuntimeCommands(program: Command): void {
  const runtime = program.command('runtime').description('Manage prebuilt Facet rendering runtimes');
  runtime.command('list').description('List installed runtimes and their metadata')
    .option('--json', 'Print runtime metadata as JSON')
    .option('--selectors', 'Print only name@version selectors')
    .action(({ json, selectors }) => {
      const rows = listNamedRuntimes().map(({ name, version, builtAt, git, links, root }) => ({ selector: `${name}@${version}`, name, version, builtAt, path: root, git, links }));
      if (json) console.log(JSON.stringify(rows, null, 2));
      else if (rows.length === 0) {
        console.error('No named Facet runtimes installed.');
        console.error('Install a shipped runtime with `facet runtime install facet` or `facet runtime install clicky-ui`.');
        console.error('Build one from a project directory with `facet runtime build my-runtime`.');
      } else if (selectors) {
        for (const row of rows) console.log(row.selector);
      } else {
        const width = Math.max('Runtime'.length, ...rows.map(row => row.selector.length));
        console.log(`${'Runtime'.padEnd(width)}  ${'Registered (UTC)'.padEnd(24)}  Git`);
        for (const { selector, builtAt, git, links } of rows) {
          const revision = git ? `${git.commit?.slice(0, 12) ?? 'No commits'} (${git.dirty ? 'dirty' : 'clean'})` : 'Unknown';
          console.log(`${selector.padEnd(width)}  ${new Date(builtAt).toISOString()}  ${revision}`);
          for (const { id, library, checkout, build } of links ?? []) console.log(`  link ${id}  ${library}  ${checkout}  ${join(checkout, build)}`);
        }
      }
    });
  runtime.command('install').description('Register a shipped runtime, a Facet or Clicky UI release from npm, a prebuilt local runtime folder, or a linked Facet checkout')
    .argument('[source]', 'facet, clicky-ui, an npm spec such as clicky-ui@0.3.83 or @flanksource/facet@^0.1.80, a local runtime folder, or with --link a Facet checkout', 'facet')
    .option('--link', 'Register the Facet checkout and its linked Clicky UI checkout as a runtime that loads their source directly, so edits need no rebuild')
    .addHelpText('after', `
--link builds source links for the checkout's linked Clicky UI and for Facet, then registers
<package>-link@<version> (for example facet-link) with a "links" entry per checkout.
Build both libraries first with \`pnpm --dir <checkout> run build:artifacts\` and generate the Clicky UI
icons with \`pnpm --filter @flanksource/clicky-ui build:icons\`. After editing source, rerun the
command only when imports, exports, or dependencies change.

An npm spec builds a runtime for that release and registers it as clicky-ui@<version> or
facet@<version>. Clicky UI pairs with this CLI's Facet; Facet takes the Clicky UI its peer range selects.

Examples:
  facet runtime install facet
  facet runtime install clicky-ui
  facet runtime install clicky-ui@0.3.83
  facet runtime install @flanksource/facet@^0.1.80
  facet runtime install ./report-runtime
  facet runtime install ~/src/facet --link`)
    .action(async (source: string, { link = false }: { link?: boolean }) => {
      const { installNamedRuntime } = await import('../runtime/install-named.js');
      const installed = await installNamedRuntime({ source, link, report: line => console.error(line), progress: createRuntimeBuildProgress(process.stderr) });
      console.log(installed.root);
    });
  runtime.command('build <name> [project-dir]').description('Build a runtime from a project package.json')
    .option('--version <version>', 'Runtime version (defaults to the project version)')
    .action(async (name: string, project = '.', { version }: { version?: string }) => {
      const { buildNamedRuntime } = await import('../runtime/build-named.js');
      const runtime = await buildNamedRuntime({ name, project, version, progress: createRuntimeBuildProgress(process.stderr) });
      console.log(runtime.root);
    });
  runtime.command('delete <name[@version]>').description('Delete one installed runtime version').action(async (selector: string) => {
    const deleted = await deleteNamedRuntime(sharedRuntimeCacheRoot(), selector);
    console.log(`Deleted ${selector.split('@')[0]}@${deleted.version}`);
  });
}
