import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ZipArchive } from 'archiver';
import type { ControlPlaneInfo } from './control-plane.js';

/** Request body size cap; paths list for a large multi-selection is still tiny. */
const MAX_BODY_BYTES = 1_000_000;

interface ArchiveRequest {
  side: 'local' | 'remote';
  server: string;
  paths: string[];
}

interface RemoteEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isSymlink: boolean;
}

interface RemoteListing {
  path: string;
  entries: RemoteEntry[];
}

interface RemoteContext {
  info: ControlPlaneInfo;
  server: string;
  signal?: AbortSignal;
}

type ArchiveEntry =
  | { kind: 'dir'; name: string }
  | { kind: 'file'; name: string; localPath: string }
  | { kind: 'file'; name: string; remotePath: string };

type TopTarget =
  | { side: 'local'; kind: 'file'; path: string; name: string }
  | { side: 'local'; kind: 'dir'; path: string; name: string }
  | { side: 'remote'; kind: 'file'; entry: RemoteEntry; name: string }
  | { side: 'remote'; kind: 'dir'; entry: RemoteEntry; name: string };

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * Browser download endpoint: a single file is streamed directly; a directory
 * or multi-selection is zipped on the fly inside the DSH plugin. The ZIP is
 * built from local filesystem reads / the control-plane's streaming file API,
 * so the browser never buffers the archive in memory.
 */
export async function handleArchive(
  req: IncomingMessage,
  res: ServerResponse,
  waitForControlPlane: (timeoutMs: number) => Promise<ControlPlaneInfo | undefined>,
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }

  try {
    const payload = await readPayload(req);
    const request = parseRequest(payload);

    let info: ControlPlaneInfo | undefined;
    if (request.side === 'remote') {
      info = await waitForControlPlane(5_000);
      if (!info) {
        sendJson(res, 503, {
          error: 'SSH Manager control plane is not running',
          code: 'CONTROL_PLANE_UNAVAILABLE',
        });
        return;
      }
    }

    const targets: TopTarget[] = [];
    for (const raw of request.paths) {
      if (request.side === 'local') targets.push(resolveLocalTarget(raw));
      else targets.push(await resolveRemoteTarget({ info: info!, server: request.server }, raw));
    }

    const first = targets[0];
    if (first && targets.length === 1 && first.kind === 'file') {
      await serveSingleFile(res, first, info, request.server);
      return;
    }

    const entries: ArchiveEntry[] = [];
    const used = new Set<string>();
    for (const target of targets) {
      const rootName = uniqueRootName(target.name, used);
      if (target.side === 'local') {
        const base = path.resolve(target.path);
        collectLocal(base, rootName, entries);
      } else {
        await collectRemoteEntry(
          { info: info!, server: request.server },
          target.entry,
          rootName,
          entries,
        );
      }
    }
    if (entries.length === 0) {
      sendJson(res, 400, { error: 'nothing to download' });
      return;
    }

    const archiveName =
      targets.length === 1 && first
        ? `${safeFilename(first.name)}.zip`
        : 'ssh-manager-files.zip';
    await serveZip(res, entries, archiveName, info, request.server);
  } catch (error) {
    if (res.headersSent || res.writableEnded) {
      // A download that failed after headers started cannot be turned into JSON.
      if (!res.writableEnded) res.destroy();
      return;
    }
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    sendJson(res, 502, { error: `browser download failed: ${message}` });
  }
}

async function readPayload(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'request body is too large');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) throw new HttpError(400, 'empty request body');

  const contentType =
    String(req.headers['content-type'] || '')
      .split(';')[0]
      ?.trim()
      .toLowerCase() ?? '';
  if (contentType === 'application/x-www-form-urlencoded') {
    const form = new URLSearchParams(text);
    const raw = form.get('payload');
    if (!raw) throw new HttpError(400, 'missing payload');
    return parseJson(raw);
  }
  return parseJson(text);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'request body must be valid JSON');
  }
}

function parseRequest(payload: unknown): ArchiveRequest {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(400, 'request body must be a JSON object');
  }
  const body = payload as Record<string, unknown>;
  const side = body.side === 'local' || body.side === 'remote' ? body.side : undefined;
  if (!side) throw new HttpError(400, 'side must be "local" or "remote"');
  const server = typeof body.server === 'string' ? body.server.trim() : '';
  if (side === 'remote' && !server) {
    throw new HttpError(400, 'server is required for remote downloads');
  }
  const paths =
    Array.isArray(body.paths) && body.paths.every((item) => typeof item === 'string')
      ? (body.paths as string[]).map((item) => item.trim()).filter(Boolean)
      : [];
  if (paths.length === 0) throw new HttpError(400, 'paths must be a non-empty array of strings');
  return { side, server, paths };
}

function resolveLocalTarget(target: string): TopTarget {
  // Local paths on a POSIX DSH host are absolute. On Windows, node:path follows
  // the host's own semantics, which is exactly what the local pane shows.
  if (!path.isAbsolute(target)) {
    throw new HttpError(400, `path must be absolute: ${target}`);
  }
  const resolved = path.resolve(target);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(404, `local path not found: ${message}`);
  }
  if (stat.isSymbolicLink()) {
    throw new HttpError(400, `symbolic links are not downloadable: ${resolved}`);
  }
  const name = path.basename(resolved) || 'root';
  if (stat.isDirectory()) return { side: 'local', kind: 'dir', path: resolved, name };
  if (stat.isFile()) return { side: 'local', kind: 'file', path: resolved, name };
  throw new HttpError(400, `not a regular file or directory: ${resolved}`);
}

function collectLocal(target: string, zipName: string, entries: ArchiveEntry[]): void {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    entries.push({ kind: 'dir', name: zipName });
    const children = fs
      .readdirSync(target, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (child.isSymbolicLink()) continue;
      collectLocal(path.join(target, child.name), `${zipName}/${zipSegment(child.name)}`, entries);
    }
    return;
  }
  if (stat.isFile()) entries.push({ kind: 'file', name: zipName, localPath: target });
}

async function resolveRemoteTarget(ctx: RemoteContext, raw: string): Promise<TopTarget> {
  const normalized = normalizeRemotePath(raw);
  assertRemoteAbsolute(normalized);
  if (isRemoteRoot(normalized)) {
    const rootName = normalized === '/' ? 'root' : `${normalized.charAt(0).toUpperCase()}:`;
    return {
      side: 'remote',
      kind: 'dir',
      entry: { name: rootName, path: normalized, isDirectory: true, isSymlink: false },
      name: rootName,
    };
  }
  const split = remoteParentAndName(normalized);
  const listing = await listRemote(ctx, split.parent);
  let entry = listing.entries.find((item) => item.name === split.name);
  if (!entry) {
    entry = listing.entries.find((item) => item.name.toLowerCase() === split.name.toLowerCase());
  }
  if (!entry) throw new HttpError(404, `remote path not found: ${normalized}`);
  if (entry.isSymlink) {
    throw new HttpError(400, `symbolic links are not downloadable: ${normalized}`);
  }
  if (entry.isDirectory) return { side: 'remote', kind: 'dir', entry, name: entry.name };
  return { side: 'remote', kind: 'file', entry, name: entry.name };
}

async function collectRemoteEntry(
  ctx: RemoteContext,
  entry: RemoteEntry,
  zipName: string,
  entries: ArchiveEntry[],
): Promise<void> {
  if (entry.isSymlink) return;
  if (entry.isDirectory) {
    entries.push({ kind: 'dir', name: zipName });
    const listing = await listRemote(ctx, entry.path);
    const children = [...listing.entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (child.isSymlink) continue;
      await collectRemoteEntry(
        ctx,
        child,
        `${zipName}/${zipSegment(child.name)}`,
        entries,
      );
    }
    return;
  }
  entries.push({ kind: 'file', name: zipName, remotePath: entry.path });
}

async function listRemote(ctx: RemoteContext, dir: string): Promise<RemoteListing> {
  const url = controlUrl(ctx.info, '/api/files', { server: ctx.server, path: dir });
  const response = await fetch(url, { signal: ctx.signal });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
    const status = response.status === 404 ? 404 : 502;
    throw new HttpError(status, `could not list remote directory ${dir}: ${detail?.error ?? response.status}`);
  }
  const listing = (await response.json()) as RemoteListing;
  const entries = Array.isArray(listing.entries)
    ? listing.entries.filter(
        (entry): entry is RemoteEntry =>
          Boolean(entry) &&
          typeof entry.name === 'string' &&
          typeof entry.path === 'string' &&
          typeof entry.isDirectory === 'boolean',
      )
    : [];
  return { path: typeof listing.path === 'string' ? listing.path : dir, entries };
}

function normalizeRemotePath(target: string): string {
  const normalized = target.trim().replace(/\\/g, '/');
  if (normalized.length === 0) throw new HttpError(400, 'empty remote path');
  return normalized;
}

function isRemoteRoot(target: string): boolean {
  return target === '/' || /^[A-Za-z]:\/$/.test(target);
}

function remoteParentAndName(target: string): { parent: string; name: string } {
  const trimmed = target.replace(/\/+$/, '') || '/';
  const index = trimmed.lastIndexOf('/');
  if (index < 0) return { parent: '.', name: trimmed };
  let parent = index === 0 ? '/' : trimmed.slice(0, index);
  if (/^[A-Za-z]:$/.test(parent)) parent += '/';
  return { parent, name: trimmed.slice(index + 1) };
}

function assertRemoteAbsolute(target: string): void {
  if (
    !target.startsWith('/') &&
    !/^[A-Za-z]:\//.test(target) &&
    !target.startsWith('//')
  ) {
    throw new HttpError(400, `remote path must be absolute: ${target}`);
  }
}

function controlUrl(info: ControlPlaneInfo, pathname: string, params: Record<string, string>): URL {
  const url = new URL(pathname, info.url);
  url.search = '';
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  url.searchParams.set('token', info.token);
  return url;
}

async function openRemoteFile(
  ctx: RemoteContext,
  remotePath: string,
): Promise<{ body: ReadableStream<Uint8Array>; response: Response }> {
  const url = controlUrl(ctx.info, '/api/files/read', { server: ctx.server, path: remotePath });
  const response = await fetch(url, { signal: ctx.signal });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new HttpError(
      response.status === 404 ? 404 : 502,
      `could not read remote file ${remotePath}: ${detail?.error ?? response.status}`,
    );
  }
  if (!response.body) throw new HttpError(502, `empty response reading ${remotePath}`);
  return { body: response.body, response };
}

async function serveSingleFile(
  res: ServerResponse,
  target: Extract<TopTarget, { kind: 'file' }>,
  info: ControlPlaneInfo | undefined,
  server: string,
): Promise<void> {
  const filename = target.name;
  if (target.side === 'local') {
    const stream = fs.createReadStream(target.path);
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-disposition': contentDisposition(filename),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    await pipeline(stream, res);
    return;
  }

  const remote = await openRemoteFile({ info: info!, server }, target.entry.path);
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-disposition': contentDisposition(filename),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  await pipeline(Readable.fromWeb(remote.body as never), res);
}

async function serveZip(
  res: ServerResponse,
  entries: ArchiveEntry[],
  archiveName: string,
  info: ControlPlaneInfo | undefined,
  server: string,
): Promise<void> {
  res.writeHead(200, {
    'content-type': 'application/zip',
    'content-disposition': contentDisposition(archiveName),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.flushHeaders?.();

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const abort = new AbortController();
  let settled = false;
  const fail = (error: unknown) => {
    if (settled) return;
    settled = true;
    abort.abort();
    try {
      archive.abort();
    } catch {
      // Already aborted/closed.
    }
    if (!res.writableEnded) res.destroy(error instanceof Error ? error : undefined);
  };

  archive.on('warning', (error) => {
    // Archiver warns for a missing file but continues; a vanished source should
    // not silently produce an archive missing a file the operator selected.
    fail(error);
  });
  archive.on('error', fail);
  res.once('close', () => {
    settled = true;
    abort.abort();
    try {
      archive.abort();
    } catch {
      // Already closed.
    }
  });
  archive.pipe(res);

  for (const entry of entries) {
    if (entry.kind === 'dir') {
      archive.append(Buffer.alloc(0), { name: `${entry.name}/` });
      continue;
    }
    const source =
      'localPath' in entry
        ? lazyLocalStream(entry.localPath)
        : lazyRemoteStream({ info: info!, server, signal: abort.signal }, entry.remotePath);
    archive.append(source, { name: entry.name });
  }

  void archive
    .finalize()
    .catch(fail)
    .then(() => {
      if (!settled) {
        settled = true;
        if (!res.writableEnded) res.end();
      }
    });
}

function lazyLocalStream(filePath: string): Readable {
  return Readable.from(
    (async function* () {
      const stream = fs.createReadStream(filePath);
      try {
        for await (const chunk of stream) yield chunk;
      } finally {
        stream.destroy();
      }
    })(),
  );
}

function lazyRemoteStream(ctx: RemoteContext, remotePath: string): Readable {
  return Readable.from(
    (async function* () {
      const { body } = await openRemoteFile(ctx, remotePath);
      const stream = Readable.fromWeb(body as never);
      try {
        for await (const chunk of stream) yield chunk;
      } finally {
        stream.destroy();
      }
    })(),
  );
}

function uniqueRootName(name: string, used: Set<string>): string {
  const base = safeFilename(name);
  let candidate = base;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base} (${counter})`;
    counter += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function safeFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '_')
    .trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'file';
}

function zipSegment(name: string): string {
  const cleaned = name
    .replace(/[\\/]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '_');
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : '_';
}

/** RFC 6266 / RFC 5987 attachment header: ASCII fallback plus the real UTF-8 name. */
export function contentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download';
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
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