import type { IncomingMessage, ServerResponse } from 'node:http';
import { createWriteStream } from 'node:fs';
import { isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ControlPlaneInfo } from './control-plane.js';
import { ROUTE_PREFIX, upstreamVersion } from './paths.js';
import type { ConnectionLike } from './connection-trust.js';
import { isRequestTrusted } from './connection-trust.js';
import { handleArchive } from './archive.js';

export interface ProxyDeps {
  getConnection: () => ConnectionLike | undefined;
  waitForControlPlane: (timeoutMs: number) => Promise<ControlPlaneInfo | undefined>;
  getLastError: () => string | undefined;
}

const FORWARD_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'last-event-id',
  'range',
  'user-agent',
];

const RESPONSE_HEADERS = ['content-type', 'cache-control', 'content-disposition', 'last-event-id'];


/**
 * Same-origin facade for the upstream control-plane UI. The browser only
 * knows `/dsh-ssh-manager/api/*`; this handler enforces the DSH trust fence,
 * injects the control-plane token server-side and streams SSE/NDJSON bodies.
 */
export class ControlPlaneProxy {
  private readonly active = new Set<AbortController>();

  constructor(private readonly deps: ProxyDeps) {}

  abortAll(): void {
    for (const controller of this.active) controller.abort();
    this.active.clear();
  }

  readonly handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? '/', 'http://dsh.local');
      if (!url.pathname.startsWith(ROUTE_PREFIX)) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }

      if (!isRequestTrusted(this.deps.getConnection(), req)) {
        sendJson(res, 403, { error: 'forbidden' });
        return;
      }

      const rest = url.pathname.slice(ROUTE_PREFIX.length) || '/';
      // Browser drag-and-drop upload into the "This machine" pane is an
      // extension over upstream's local API (which has no byte-write route).
      // The trust fence above already ran, and the local pane is unrestricted
      // in upstream as well (mkdir/rename/delete accept absolute paths).
      if (rest === '/api/local/upload') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' });
          return;
        }
        await localUpload(req, res, url);
        return;
      }
      // Browser download is served inside the DSH plugin: a single file
      // streams straight to the browser, directories/selections become a ZIP.
      if (rest === '/api/archive') {
        await handleArchive(req, res, this.deps.waitForControlPlane);
        return;
      }
      if (rest === '/' || rest === '') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { error: 'method not allowed' });
          return;
        }
        const info = await this.deps.waitForControlPlane(1_000);
        sendJson(res, 200, {
          plugin: 'dsh-ssh-manager',
          upstreamVersion: upstreamVersion(),
          controlPlane: info ? 'ready' : 'starting-or-unavailable',
          error: info ? undefined : this.deps.getLastError(),
        });
        return;
      }

      if (!rest.startsWith('/api/')) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }

      const info = await this.deps.waitForControlPlane(5_000);
      if (!info) {
        sendJson(res, 503, {
          error: 'SSH Manager control plane is not running',
          code: 'CONTROL_PLANE_UNAVAILABLE',
          detail: this.deps.getLastError(),
        });
        return;
      }

      const target = new URL(rest + url.search, info.url);
      target.searchParams.set('token', info.token);

      const headers = new Headers();
      for (const name of FORWARD_REQUEST_HEADERS) {
        const raw = req.headers[name];
        if (raw === undefined) continue;
        headers.set(name, Array.isArray(raw) ? raw.join(', ') : raw);
      }
      headers.set('accept-encoding', 'identity');

      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const controller = new AbortController();
      this.active.add(controller);
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);

      try {
        const init: RequestInit & { duplex?: 'half' } = {
          method: req.method,
          headers,
          redirect: 'manual',
          signal: controller.signal,
        };
        if (hasBody) {
          init.body = Readable.toWeb(req) as unknown as RequestInit['body'];
          init.duplex = 'half';
        }

        const upstream = await fetch(target, init);
        const outHeaders: Record<string, string> = {};
        for (const name of RESPONSE_HEADERS) {
          const value = upstream.headers.get(name);
          if (value !== null) outHeaders[name] = value;
        }
        if (outHeaders['content-type']?.startsWith('text/event-stream')) {
          outHeaders['cache-control'] = 'no-cache, no-transform';
          outHeaders.connection = 'keep-alive';
        }

        res.writeHead(upstream.status, outHeaders);
        res.flushHeaders?.();

        if (!upstream.body || req.method === 'HEAD' || upstream.status === 204 || upstream.status === 304) {
          res.end();
          return;
        }

        await pipeline(Readable.fromWeb(upstream.body as never), res);
      } finally {
        this.active.delete(controller);
        res.off('close', onClose);
      }
    } catch (error) {
      if (isAbortError(error)) {
        if (!res.headersSent) res.end();
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        sendJson(res, 502, { error: `SSH Manager control plane request failed: ${message}` });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: string }).name;
  const code = (error as { code?: string }).code;
  return name === 'AbortError' || code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ERR_STREAM_DESTROYED';
}


async function localUpload(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const target = url.searchParams.get('path') || '';
  if (!target || !isAbsolute(target)) {
    sendJson(res, 400, { error: 'path must be an absolute file path' });
    return;
  }
  try {
    await pipeline(req, createWriteStream(target));
    sendJson(res, 200, { ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!res.headersSent) sendJson(res, 502, { error: `local upload failed: ${message}` });
    else if (!res.writableEnded) res.end();
  }
}
