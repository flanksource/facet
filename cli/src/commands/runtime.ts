import { join } from 'node:path';
import type { Command } from 'commander';
import { createRuntimeBuildProgress } from '../runtime/build-progress.js';
import type { DefaultRuntimeReport } from '../runtime/default.js';
import { listNamedRuntimes, deleteNamedRuntime } from '../runtime/named.js';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';

/** The usable cache defaults go to `out`; one that cannot be used is an error line naming its fix, on stderr. */
function printDefaults(defaults: DefaultRuntimeReport[], out: (line: string) => void): void {
  const usable = defaults.filter((report): report is Exclude<DefaultRuntimeReport, { error: string }> => !('error' in report));
  const width = Math.max('cache folder'.length, ...usable.map(report => report.selector.length));
  if (usable.length) out('Cache defaults');
  for (const report of usable) {
    out(`${report.library.padEnd(9)}  ${report.selector.padEnd(width)}  ${(report.mode === 'link' ? 'linked' : 'installed').padEnd(9)}  ${report.root}`);
    if (report.cache) out(`${' '.repeat(9)}  ${'cache folder'.padEnd(width)}  ${report.cache}`);
  }
  for (const report of defaults) if ('error' in report) console.error(`Error: ${report.error}`);
}

export function registerRuntimeCommands(program: Command): void {
  const runtime = program.command('runtime').description('Manage prebuilt Facet rendering runtimes');
  runtime.command('list').description('List installed runtimes and their metadata')
    .option('--json', 'Print runtime metadata as JSON')
    .option('--selectors', 'Print only name@version selectors')
    .addHelpText('after', `
Cache defaults (facet runtime default) live outside the shared store, so they are listed after it:
each library's mode (installed or linked), selector and resolved build, plus the checkout store a
linked default follows. --json prints { runtimes, defaults }. --selectors prints only the shared
store's selectors, and reports the defaults on stderr.`)
    .action(async ({ json, selectors }) => {
      const rows = listNamedRuntimes().map(({ name, version, builtAt, git, links, root }) => ({ selector: `${name}@${version}`, name, version, builtAt, path: root, git, links }));
      const { inspectDefaultRuntimes } = await import('../runtime/default.js');
      const defaults = await inspectDefaultRuntimes();
      if (defaults.some(report => 'error' in report)) process.exitCode = 1;
      if (json) console.log(JSON.stringify({ runtimes: rows, defaults }, null, 2));
      else if (rows.length === 0 && defaults.length === 0) {
        console.error('No named Facet runtimes installed.');
        console.error('Install a shipped runtime with `facet runtime install facet` or `facet runtime install clicky-ui`.');
        console.error('Build one from a project directory with `facet runtime build [project-dir]`.');
      } else if (selectors) {
        for (const row of rows) console.log(row.selector);
        printDefaults(defaults, console.error);
      } else {
        if (rows.length) {
          const width = Math.max('Runtime'.length, ...rows.map(row => row.selector.length));
          console.log(`${'Runtime'.padEnd(width)}  ${'Registered (UTC)'.padEnd(24)}  Git`);
          for (const { selector, builtAt, git, links } of rows) {
            const revision = git ? `${git.commit?.slice(0, 12) ?? 'No commits'} (${git.dirty ? 'dirty' : 'clean'})` : 'Unknown';
            console.log(`${selector.padEnd(width)}  ${new Date(builtAt).toISOString()}  ${revision}`);
            for (const { id, library, checkout, build } of links ?? []) console.log(`  link ${id}  ${library}  ${checkout}  ${join(checkout, build)}`);
          }
        }
        printDefaults(defaults, console.log);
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
  runtime.command('build [project-dir]').description('Build a project runtime named and versioned by the project package.json')
    .option('--version <version>', 'Runtime version (defaults to the project version)')
    .addHelpText('after', `
The runtime holds only the project's dependencies that the Facet and Clicky UI runtimes do not provide.
Renders compose it with whichever Facet and Clicky UI runtimes they resolve, so a new library build
needs no rebuild. Select it with --runtime <package-name>[@version|@latest], or let a template whose
package.json depends on the package pick it up.

Examples:
  facet runtime build ./report-project
  facet html Report.tsx --runtime @acme/report-kit`)
    .action(async (project = '.', { version }: { version?: string }) => {
      const { buildProjectRuntime } = await import('../runtime/build-named.js');
      const runtime = await buildProjectRuntime({ project, version, progress: createRuntimeBuildProgress(process.stderr) });
      console.log(runtime.root);
    });
  runtime.command('default').description('Show, set or clear the cache default runtime that facet or clicky-ui renders with')
    .argument('[source]', 'a Facet or Clicky UI checkout whose build published a runtime, or facet[@version] / clicky-ui[@version] from the cache')
    .option('--link', 'Follow every later build of the checkout instead of copying the current one')
    .option('--clear <library>', 'Stop using the cache default for facet or clicky-ui')
    .addHelpText('after', `
A cache default replaces the runtime this CLI ships with for one library, whatever the Facet version,
as long as it was built for the same runtime contract, platform and Node ABI. Without arguments the
command prints the runtimes the next render will use.

Examples:
  facet runtime default
  facet runtime default ~/src/facet --link
  facet runtime default facet@0.1.81
  facet runtime default --clear clicky-ui`)
    .action(async (source: string | undefined, { link = false, clear }: { link?: boolean; clear?: string }) => {
      const { clearDefaultRuntime, runtimeLibraryPackages, setDefaultRuntime } = await import('../runtime/default.js');
      if (clear !== undefined) {
        if (source !== undefined) throw new Error('--clear takes no source');
        if (!Object.hasOwn(runtimeLibraryPackages, clear)) throw new Error(`--clear takes facet or clicky-ui, not ${clear}`);
        console.log(clearDefaultRuntime(clear as keyof typeof runtimeLibraryPackages) ? `Cleared the ${clear} cache default` : `No ${clear} cache default was set`);
        return;
      }
      if (source !== undefined) {
        const pointer = await setDefaultRuntime({ source, link });
        console.log(pointer.mode === 'link' ? `${pointer.name} now follows ${pointer.cache}` : `${pointer.name} now uses ${pointer.name}@${pointer.version} (${pointer.id})`);
        return;
      }
      const { resolveRuntimeChain } = await import('../runtime/chain.js');
      const chain = await resolveRuntimeChain();
      for (const notice of chain.notices) console.error(notice);
      for (const link of chain.links) console.log(`${link.library.padEnd(9)}  ${link.version.padEnd(10)}  ${link.source === 'default' ? `cache default (${link.mode === 'link' ? 'linked' : 'installed'})` : link.source === 'store' ? 'cache' : 'bundled'}  ${link.root}`);
    });
  runtime.command('publish').description("Publish a built Facet or Clicky UI checkout as a runtime in its .tmp/facet-runtime, optionally as the cache default")
    .argument('[checkout]', 'the Facet checkout, or Clicky UI\'s packages/ui', '.')
    .option('--link', 'Make the cache default follow every later publication of this checkout')
    .option('--install', 'Copy this publication into the shared cache and make it the cache default')
    .addHelpText('after', `
Run it after the library's build: it takes the library's own package and exactly the third-party files
its import map lists from the checkout's installed dependencies, so it needs no install of its own.
pnpm run build link and pnpm run build install run it for you.`)
    .action(async (checkout: string, { link = false, install = false }: { link?: boolean; install?: boolean }) => {
      if (link && install) throw new Error('Choose one of --link and --install');
      const { publishLibraryRuntime } = await import('../runtime/library-runtime.js');
      const runtime = await publishLibraryRuntime({ checkout, setDefault: link ? 'link' : install ? 'install' : undefined });
      console.log(runtime.root);
    });
  runtime.command('prune').description('Remove cached runtimes, graphs and dependency environments no render will use again')
    .option('--dry-run', 'List what would be removed without removing it')
    .option('--unused-days <days>', 'Remove dependency environments not used for this many days', '30')
    .addHelpText('after', `
Removes builds a newer publication of the same name@version replaced (unless a render or editor session
still holds them), extracted runtimes of other CLI builds (each CLI re-extracts its own on demand),
composed graphs whose runtimes are gone, dependency environments of an earlier layout or unused for
--unused-days, and directories of removed features. Sizes are apparent sizes: files shared as clones
or hard links may free less.`)
    .action(async ({ dryRun = false, unusedDays }: { dryRun?: boolean; unusedDays: string }) => {
      const days = Number(unusedDays);
      if (!Number.isFinite(days) || days < 0) throw new Error(`--unused-days takes a non-negative number of days, not ${unusedDays}`);
      const { pruneRuntimeCache } = await import('../runtime/prune.js');
      const { installedRuntimePayload } = await import('../runtime/installed.js');
      const pruned = await pruneRuntimeCache({ cache: sharedRuntimeCacheRoot(), currentPayload: installedRuntimePayload().sha256, unusedFor: days * 86_400_000, dryRun });
      for (const { kind, path, bytes } of pruned) console.log(`${(bytes / 1048576).toFixed(1).padStart(9)} MB  ${kind.padEnd(15)}  ${path}`);
      const total = pruned.reduce((sum, entry) => sum + entry.bytes, 0);
      console.error(`${dryRun ? 'Would free' : 'Freed'} ${(total / 1073741824).toFixed(2)} GB (apparent) across ${pruned.length} entries`);
    });
  runtime.command('resolve').description('Print the runtimes the next render will use, base first')
    .option('--json', 'Print the resolved chain as JSON')
    .option('--runtime <selector>', 'Resolve as a render with this --runtime would; repeatable', (value: string, previous: string[] = []) => [...previous, value])
    .action(async ({ json, runtime: selectors = [] }: { json?: boolean; runtime?: string[] }) => {
      const { resolveRuntimeChain, selectRuntimes } = await import('../runtime/chain.js');
      await selectRuntimes(selectors);
      const { id, label, links, projects, roots, tools, notices } = await resolveRuntimeChain();
      const resolved = {
        id, label, links: links.map(({ library, version, source, mode, root }) => ({ library, version, source, mode, root })),
        projects: projects.map(({ name, version, root }) => ({ name, version, root })), roots, tools, notices,
      };
      if (json) console.log(JSON.stringify(resolved, null, 2));
      else {
        for (const notice of notices) console.error(notice);
        console.log(label);
        const role = (directory: string, libraries?: readonly string[]) => libraries?.length ? libraries.join(', ')
          : projects.find(project => project.root === directory) ? 'project' : directory === tools ? 'tools' : 'environment';
        for (const { directory, libraries } of roots) console.log(`  ${directory}  (${role(directory, libraries)})`);
      }
    });
  runtime.command('delete <name[@version]>').description('Delete one installed runtime version').action(async (selector: string) => {
    const deleted = await deleteNamedRuntime(sharedRuntimeCacheRoot(), selector);
    console.log(`Deleted ${selector.split('@')[0]}@${deleted.version}`);
  });
}
