import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { discoverThemes } from '../builders/themes.js';
import { resolveRuntimeChain } from '../runtime/chain.js';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { processAlive, withFileLock } from '../utils/file-lease.js';
import type { Logger } from '../utils/logger.js';
import { selfExecBase } from '../utils/self-exec.js';
import { socketFetch } from '../utils/socket-http.js';
import { BUILD_DATE, GIT_COMMIT, VERSION } from '../version-generated.js';
import { readServerRecord, serverRecordPath, type ServerRecord } from './socket-listener.js';

/** macOS caps a Unix socket path at 104 bytes including the terminator (Linux: 108). */
const MAX_SOCKET_PATH = 103;
export const LOCAL_SERVER_IDLE_TIMEOUT_MS = 900_000;

export interface LocalServer {
  socket: string;
  pid: number;
  started: boolean;
}

export function localServersRoot(cache = sharedRuntimeCacheRoot()): string {
  return join(cache, 'local-servers');
}

/** One local server per Facet build, runtime chain and installed theme set; a rebuilt CLI or changed default gets its own. */
export async function localServerKey(cwd = process.cwd()): Promise<string> {
  const chain = await resolveRuntimeChain();
  const themes = discoverThemes(cwd).map(theme => theme.root).sort();
  return createHash('sha256').update(JSON.stringify({ version: VERSION, build: [BUILD_DATE, GIT_COMMIT], chain: chain.id, themes })).digest('hex').slice(0, 16);
}

export async function socketAnswers(socket: string, timeoutMs = 2_000): Promise<boolean> {
  try { return (await socketFetch(socket, '/healthz', { signal: AbortSignal.timeout(timeoutMs) })).ok; }
  catch { return false; }
}

function logTail(path: string): string {
  if (!existsSync(path)) return '(no output)';
  const text = readFileSync(path, 'utf8').trimEnd();
  return text.slice(-4_000) || '(no output)';
}

/** The records of local servers under `cache`, live or not. */
export function listLocalServers(cache = sharedRuntimeCacheRoot()): ServerRecord[] {
  const root = localServersRoot(cache);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap(key => readServerRecord(join(root, key, 'api.sock')) ?? []);
}

export interface LocalServerHealth {
  record: ServerRecord;
  /** Time since its last render request, from its /healthz. */
  idleMs?: number;
  problems: string[];
}

export async function inspectLocalServers(options: { cache?: string; timeoutMs?: number } = {}): Promise<LocalServerHealth[]> {
  return Promise.all(listLocalServers(options.cache).map(async record => {
    if (!processAlive(record.pid)) return { record, problems: ['process has exited without removing its socket'] };
    try {
      const response = await socketFetch(record.socket, '/healthz', { signal: AbortSignal.timeout(options.timeoutMs ?? 2_000) });
      if (!response.ok) return { record, problems: [`/healthz answered ${response.status}`] };
      const health = await response.json() as { requests?: { idleMs?: number } };
      return { record, idleMs: health.requests?.idleMs, problems: [] };
    } catch (error) {
      const cause = (error as { code?: string }).code ?? (error as Error).message;
      return { record, problems: [`socket is not answering (${cause})`] };
    }
  }));
}

/**
 * Stops local servers with SIGTERM, which shuts each down cleanly, and clears what dead ones left behind.
 * A live pid whose socket does not answer is left alone: it may belong to an unrelated process by now.
 */
export async function stopLocalServers(options: { cache?: string; waitMs?: number } = {}): Promise<{ stopped: number[]; skipped: LocalServerHealth[] }> {
  const stopped: number[] = [];
  const skipped: LocalServerHealth[] = [];
  for (const health of await inspectLocalServers(options)) {
    const { record } = health;
    if (!processAlive(record.pid)) {
      // Under the lock ensureLocalServer starts servers with, and only if no replacement has taken the folder over.
      await withFileLock(join(dirname(record.socket), '.lock'), async () => {
        if (readServerRecord(record.socket)?.pid !== record.pid) return;
        rmSync(record.socket, { force: true });
        rmSync(serverRecordPath(record.socket), { force: true });
      });
    } else if (health.problems.length) {
      skipped.push(health);
    } else {
      process.kill(record.pid, 'SIGTERM');
      const deadline = Date.now() + (options.waitMs ?? 30_000);
      while (processAlive(record.pid) && Date.now() < deadline) await delay(50);
      if (processAlive(record.pid)) throw new Error(`Facet server pid ${record.pid} did not stop within ${options.waitMs ?? 30_000}ms`);
      if (readServerRecord(record.socket)?.pid === record.pid) rmSync(serverRecordPath(record.socket), { force: true });
      stopped.push(record.pid);
    }
  }
  return { stopped, skipped };
}

/**
 * The page-runtime render server for this CLI, started in the background on first use and reused until it
 * has been idle for its timeout. Callers in other processes share it: the lock serialises starting one.
 */
export async function ensureLocalServer(options: {
  logger: Logger;
  cache?: string;
  key?: string;
  /** The command to start a server listening on `socket`; defaults to this CLI's `serve`. */
  command?: (socket: string) => string[];
  startTimeoutMs?: number;
}): Promise<LocalServer> {
  const directory = join(localServersRoot(options.cache), options.key ?? await localServerKey());
  const socket = join(directory, 'api.sock');
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH) {
    throw new Error(`The local Facet server socket ${socket} is longer than ${MAX_SOCKET_PATH} bytes; set FACET_CACHE_DIR to a shorter directory`);
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const startTimeoutMs = options.startTimeoutMs ?? 60_000;
  return withFileLock(join(directory, '.lock'), async () => {
    const record = readServerRecord(socket);
    if (record && processAlive(record.pid)) {
      if (await socketAnswers(socket)) return { socket, pid: record.pid, started: false };
      throw new Error(`Facet server pid ${record.pid} on ${socket} is not answering; if it is a Facet server, end it with \`kill ${record.pid}\``);
    }
    // A server that died without cleaning up; the lock keeps a new one from starting meanwhile.
    rmSync(socket, { force: true });
    rmSync(serverRecordPath(socket), { force: true });
    return startServer({ socket, logger: options.logger, startTimeoutMs, command: options.command?.(socket) ?? serveCommand(socket) });
  }, { timeoutMs: startTimeoutMs + 10_000 });
}

/**
 * The CLI's environment without what a socket server refuses: an API key or S3 storage set for a remote
 * `facet serve` would otherwise stop every local server from starting. FACET_LOADER is the CLI's own.
 */
export function localServerEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => name !== 'FACET_LOADER' && name !== 'FACET_API_KEY' && !name.startsWith('FACET_S3_')));
}

function serveCommand(socket: string): string[] {
  // Its own directory as the templates dir: renders name a project path, and the render cache stays with the server.
  return [...selfExecBase(), 'serve', '--socket', socket, '--templates-dir', dirname(socket), '--pdf-renderer', 'page-runtime', '--workers', '1', '--idle-timeout', String(LOCAL_SERVER_IDLE_TIMEOUT_MS)];
}

async function startServer(options: { socket: string; logger: Logger; startTimeoutMs: number; command: string[] }): Promise<LocalServer> {
  const log = join(options.socket, '..', 'server.log');
  const output = openSync(log, 'w', 0o600);
  const [executable, ...args] = options.command;
  const child = spawn(executable, args, { detached: true, stdio: ['ignore', output, output], env: localServerEnvironment(process.env) });
  closeSync(output);
  let exit: string | undefined;
  child.once('exit', (code, signal) => { exit = signal ? `signal ${signal}` : `exit ${code}`; });
  child.once('error', error => { exit = error.message; });
  child.unref();
  options.logger.info(`Starting the local Facet render server (pid ${child.pid}, ${options.socket})`);
  const deadline = Date.now() + options.startTimeoutMs;
  while (Date.now() < deadline) {
    if (exit) throw new Error(`The local Facet render server stopped while starting (${exit}). ${log}:\n${logTail(log)}`);
    if (readServerRecord(options.socket)?.pid === child.pid && await socketAnswers(options.socket)) {
      return { socket: options.socket, pid: child.pid!, started: true };
    }
    await delay(100);
  }
  child.kill('SIGTERM');
  throw new Error(`The local Facet render server did not answer within ${options.startTimeoutMs}ms. ${log}:\n${logTail(log)}`);
}
