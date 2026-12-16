import type { Command } from 'commander';

export function registerBrowserCommands(program: Command): void {
  program.command('install <target>').description('Install a rendering dependency; chrome[@version] installs Chrome for Testing')
    .addHelpText('after', `
chrome@latest (or chrome) installs the Stable Chrome for Testing; chrome@beta, @dev and @canary install
that channel's build, and chrome@<x.y.z.w> an exact version. Builds unpack into <cache>/chrome/<version>.
Renders prefer the newest installed build over the system Chrome; PUPPETEER_EXECUTABLE_PATH and
CHROME_PATH still take precedence. Chrome for Testing, unlike Google Chrome on macOS, leaves no
code-sign clones in the temporary folder.

Examples:
  facet install chrome@latest
  facet install chrome@159.0.8154.59`)
    .action(async (target: string) => {
      const [name, version = 'latest', extra] = target.split('@');
      if (name !== 'chrome' || extra !== undefined || !version) throw new Error(`facet install takes chrome[@version|latest|beta|dev|canary], not ${target}`);
      const { installChrome } = await import('../browser/install.js');
      const installed = await installChrome({ version, report: line => console.error(line) });
      console.log(installed.executable);
    });
  const browsers = program.command('browsers').description('Manage the headless Chrome instances that one-shot renders share')
    .addHelpText('after', `
One-shot renders (pdf, png, docx, pptx, gfm, gfm-azure-devops, html --inline, lint --diagrams) connect to a pooled headless
Chrome instead of starting one per command. An instance takes no new renders after an hour and closes
once its last render finishes; the next render starts a fresh one. FACET_BROWSER_POOL=off launches a
private Chrome per command instead.`);
  browsers.command('list').description('List pooled Chrome instances')
    .option('--json', 'Print instances as JSON')
    .action(async ({ json }: { json?: boolean }) => {
      const { listBrowserInstances } = await import('../browser/pool.js');
      const instances = listBrowserInstances().map(({ pid, chromePath, wsEndpoint, startedAt, ageMs, leases, root }) => ({ pid, chromePath, wsEndpoint, startedAt, ageMinutes: Math.floor(ageMs / 60_000), leases, root }));
      if (json) { console.log(JSON.stringify(instances, null, 2)); return; }
      if (!instances.length) { console.error('No pooled Chrome instances are running.'); return; }
      for (const { pid, ageMinutes, leases, wsEndpoint, chromePath } of instances) {
        console.log(`${String(pid).padStart(7)}  ${`${ageMinutes}m`.padStart(5)}  ${leases} renders  ${wsEndpoint}  ${chromePath}`);
      }
    });
  browsers.command('stop').description('Close pooled Chrome instances cleanly')
    .option('--all', 'Also close instances serving renders, once those renders finish')
    .option('--wait <seconds>', 'With --all, how long to wait for renders to finish', '60')
    .action(async ({ all = false, wait }: { all?: boolean; wait: string }) => {
      const seconds = Number(wait);
      if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`--wait takes a non-negative number of seconds, not ${wait}`);
      const { stopBrowserInstances } = await import('../browser/pool.js');
      const stopped = await stopBrowserInstances({ all, waitMs: seconds * 1000 });
      console.error(`Closed ${stopped.length} pooled Chrome instance${stopped.length === 1 ? '' : 's'}`);
    });
}
