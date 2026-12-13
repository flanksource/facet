import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { VERSION } from '../version-generated.js';

/** What a socket server writes beside its socket so clients, `facet server` and `facet doctor` can find and judge it. */
export interface ServerRecord {
  schema: 1;
  pid: number;
  version: string;
  socket: string;
  startedAt: number;
  cwd: string;
}

/** Routes a socket server answers: the render API and nothing a browser would visit. */
export function isSocketApiRoute(method: string, pathname: string): boolean {
  if (method === 'GET') return pathname === '/healthz' || /^\/results\/[a-f0-9]{16}$/.test(pathname);
  return method === 'POST' && (pathname === '/render' || pathname === '/render/stream');
}

export function serverRecordPath(socket: string): string {
  return join(dirname(socket), 'server.json');
}

export function readServerRecord(socket: string): ServerRecord | undefined {
  const path = serverRecordPath(socket);
  if (!existsSync(path)) return undefined;
  try { return JSON.parse(readFileSync(path, 'utf8')) as ServerRecord; }
  catch (error) { throw new Error(`Invalid Facet server record ${path}: ${(error as Error).message}`); }
}

function answers(socket: string): Promise<boolean> {
  return new Promise(resolve => {
    const probe = connect(socket);
    probe.once('connect', () => { probe.destroy(); resolve(true); });
    probe.once('error', () => resolve(false));
  });
}

/** Make the socket's directory owner-only and clear a socket left by a server that is gone; refuse one still answering. */
export async function prepareSocket(socket: string): Promise<void> {
  mkdirSync(dirname(socket), { recursive: true, mode: 0o700 });
  if (!existsSync(socket)) return;
  if (await answers(socket)) throw new Error(`Another Facet server is listening on ${socket}`);
  rmSync(socket, { force: true });
}

export function publishSocket(socket: string): ServerRecord {
  chmodSync(socket, 0o600);
  const record: ServerRecord = { schema: 1, pid: process.pid, version: VERSION, socket, startedAt: Date.now(), cwd: process.cwd() };
  const path = serverRecordPath(socket);
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(record, null, 2), { mode: 0o600 });
  renameSync(`${path}.${process.pid}`, path);
  return record;
}

/** Remove the socket and its record, unless a newer server has since taken them over. */
export function unpublishSocket(socket: string): void {
  if (readServerRecord(socket)?.pid !== process.pid) return;
  rmSync(serverRecordPath(socket), { force: true });
  rmSync(socket, { force: true });
}

/** Calls `onIdle` once no request has been in flight for `timeoutMs`; 0 disables it. */
export function idleTracker(timeoutMs: number, onIdle: () => void) {
  let inFlight = 0;
  let lastActivity = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    if (timeoutMs > 0 && inFlight === 0) timer = setTimeout(onIdle, timeoutMs);
  };
  arm();
  return {
    begin() { inFlight++; clearTimeout(timer); },
    end() { inFlight--; lastActivity = Date.now(); arm(); },
    stats: () => ({ inFlight, idleMs: inFlight ? 0 : Date.now() - lastActivity, idleTimeoutMs: timeoutMs }),
    stop() { clearTimeout(timer); },
  };
}
