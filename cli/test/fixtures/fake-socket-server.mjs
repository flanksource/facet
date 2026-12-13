// Stands in for `facet serve --socket` in local-server tests: `node fake-socket-server.mjs <socket> ok|fail`.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

const [socket, mode] = process.argv.slice(2);
if (mode === 'fail') {
  console.error('No usable sandbox: Chromium needs a user namespace');
  process.exit(3);
}
const server = createServer((request, response) => {
  response.writeHead(request.url === '/healthz' ? 200 : 404, { 'content-type': 'application/json' });
  response.end('{"status":"ok"}');
});
server.listen(socket, () => {
  writeFileSync(join(dirname(socket), 'server.json'), JSON.stringify({ schema: 1, pid: process.pid, version: 'test', socket, startedAt: Date.now(), cwd: process.cwd() }));
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
