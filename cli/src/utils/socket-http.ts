import { request } from 'node:http';

export interface SocketRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
}

/** fetch() over a Unix domain socket; Node's built-in fetch cannot dial one. */
export function socketFetch(socketPath: string, path: string, init: SocketRequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    // agent: false — a pooled keep-alive connection outlives the socket file it was opened on.
    const outgoing = request({ socketPath, path, agent: false, method: init.method ?? 'GET', headers: { host: 'localhost', ...init.headers }, signal: init.signal }, incoming => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('error', reject);
      incoming.on('end', () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, item);
        }
        const status = incoming.statusCode ?? 502;
        resolve(new Response([101, 204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers }));
      });
    });
    outgoing.on('error', reject);
    outgoing.end(init.body);
  });
}
