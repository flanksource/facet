import type { Command } from 'commander';

export function registerServerCommands(program: Command): void {
  const server = program.command('server').description('Manage the background page-runtime servers that `facet pdf` renders through')
    .addHelpText('after', `
\`facet pdf\` renders through a background \`facet serve --socket\` that keeps Facet loaded in a warm browser
frame, one per Facet version, runtime chain and installed theme set. It listens on an owner-only Unix
socket under <cache>/local-servers and stops after 15 minutes without a render.
\`--renderer local\` (or FACET_RENDERER=local) renders in the CLI process instead.`);
  server.command('list').description('List local render servers')
    .option('--json', 'Print servers as JSON')
    .action(async ({ json }: { json?: boolean }) => {
      const { inspectLocalServers } = await import('../server/local-server.js');
      const servers = (await inspectLocalServers()).map(({ record, idleMs, problems }) => ({
        pid: record.pid, version: record.version, socket: record.socket, startedAt: record.startedAt,
        ageMinutes: Math.floor((Date.now() - record.startedAt) / 60_000),
        idleMinutes: idleMs === undefined ? undefined : Math.floor(idleMs / 60_000), problems,
      }));
      if (json) { console.log(JSON.stringify(servers, null, 2)); return; }
      if (!servers.length) { console.error('No local render servers are running.'); return; }
      for (const { pid, version, ageMinutes, idleMinutes, problems, socket } of servers) {
        const state = problems.length ? `✗ ${problems.join('; ')}` : `up ${ageMinutes}m, idle ${idleMinutes}m`;
        console.log(`${String(pid).padStart(7)}  ${version}  ${state}  ${socket}`);
      }
    });
  server.command('stop').description('Stop local render servers cleanly')
    .option('--wait <seconds>', 'How long to wait for each server to stop', '30')
    .action(async ({ wait }: { wait: string }) => {
      const seconds = Number(wait);
      if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`--wait takes a non-negative number of seconds, not ${wait}`);
      const { stopLocalServers } = await import('../server/local-server.js');
      const { stopped, skipped } = await stopLocalServers({ waitMs: seconds * 1000 });
      console.error(`Stopped ${stopped.length} local render server${stopped.length === 1 ? '' : 's'}`);
      for (const { record, problems } of skipped) console.error(`Left pid ${record.pid} running: ${problems.join('; ')}; stop it yourself if it is a Facet server`);
      if (skipped.length) process.exitCode = 1;
    });
}
