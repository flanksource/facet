import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { idleTracker, listenOnSocket, prepareSocket } from './socket-listener.js';

let directory: string | undefined;
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(done => server.close(done))));
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

/** A folder other users may enter, as /tmp is: only the socket's own mode keeps them out. */
function sharedDirectory(): string {
  directory = mkdtempSync(join(tmpdir(), 'facet-sock-'));
  chmodSync(directory, 0o755);
  return directory;
}

describe('listenOnSocket', () => {
  it('creates the socket with no group or other access even in a folder other users can enter', async () => {
    const socket = join(sharedDirectory(), 'api.sock');
    const server = createServer();
    servers.push(server);
    await listenOnSocket(server, socket);
    expect(lstatSync(socket).mode & 0o077).toBe(0);
  });
});

describe('idleTracker', () => {
  it('stops only after start(), so a short timeout cannot fire while the socket is still being bound', () => {
    vi.useFakeTimers();
    try {
      const timeoutMs = 50;
      const onIdle = vi.fn();
      const idle = idleTracker(timeoutMs, onIdle);
      vi.advanceTimersByTime(timeoutMs * 2);
      expect(onIdle).not.toHaveBeenCalled();
      idle.start();
      vi.advanceTimersByTime(timeoutMs);
      expect(onIdle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('prepareSocket', () => {
  it('refuses a path that is not a socket and leaves the file in place', async () => {
    const path = join(sharedDirectory(), 'notes.txt');
    writeFileSync(path, 'keep me');
    await expect(prepareSocket(path)).rejects.toThrow(`${path} exists and is not a socket`);
    expect(readFileSync(path, 'utf8')).toBe('keep me');
  });
});
