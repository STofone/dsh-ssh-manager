import type { IncomingMessage } from 'node:http';

export interface ConnectionLike {
  admit?(request: IncomingMessage): { peer?: unknown; rejection?: unknown };
  requestRejection?(request: IncomingMessage): unknown;
}

interface ConnectionScope {
  effect?(callback: () => () => void, name?: string): () => void;
  get?(name: string, required?: boolean): unknown;
}

interface ContextLike {
  inject?(
    deps: string[],
    callback: (scoped: ConnectionScope) => void,
    ...rest: unknown[]
  ): void;
  effect?(callback: () => () => void, name?: string): () => void;
  get?(name: string, required?: boolean): unknown;
}

function resolveConnection(ctx: ContextLike): ConnectionLike | undefined {
  try {
    const candidate =
      typeof ctx.get === 'function'
        ? (ctx.get('connection', false) ?? ctx.get('connection'))
        : undefined;
    const connection = candidate as ConnectionLike | undefined;
    return connection &&
      (typeof connection.admit === 'function' || typeof connection.requestRejection === 'function')
      ? connection
      : undefined;
  } catch {
    return undefined;
  }
}

/** Mirrors dsh-ssh's capture: admit() resolves the authentication service through the calling fiber. */
export function captureConnection(ctx: ContextLike, effectName: string): () => ConnectionLike | undefined {
  let captured: ConnectionLike | undefined;
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection', 'connection.authentication'], (scoped) => {
      const register = () => {
        captured = resolveConnection(scoped);
        return () => {
          captured = undefined;
        };
      };
      if (typeof scoped.effect === 'function') scoped.effect(register, effectName);
      else register();
    });
  }
  return () => captured ?? resolveConnection(ctx);
}

export function connectionAdmits(connection: ConnectionLike | undefined, request: IncomingMessage): boolean {
  if (!connection) return false;
  try {
    if (typeof connection.admit === 'function') {
      const admission = connection.admit(request);
      return admission.rejection === undefined && 'peer' in admission && admission.peer !== undefined;
    }
    if (typeof connection.requestRejection === 'function') return connection.requestRejection(request) === undefined;
    return false;
  } catch {
    return false;
  }
}

/** IPv4 127/8 predicate (four decimal octets, first == 127). */
function isIPv4Loopback(v4: string): boolean {
  const parts = v4.split('.');
  return (
    parts.length === 4 &&
    parts[0] === '127' &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

/** Whether a socket remote address names the loopback range (127/8, ::1, IPv4-mapped). */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) return false;
  const normalized = address.toLowerCase();
  if (normalized === '::1') return true;
  if (normalized.startsWith('::ffff:')) return isIPv4Loopback(normalized.slice(7));
  return isIPv4Loopback(normalized);
}

/** Whether a normalized URL hostname names the loopback authority (localhost, [::1], 127/8). */
export function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  return isIPv4Loopback(hostname);
}

/**
 * A reverse proxy stood between the client and this host when forwarding
 * headers are present. Never treat X-Forwarded-For as evidence for loopback.
 */
function isProxiedRequest(request: IncomingMessage): boolean {
  return (
    request.headers['cf-connecting-ip'] !== undefined || request.headers['x-forwarded-for'] !== undefined
  );
}

/**
 * Loopback-only fence for direct connections plus browser same-origin markers.
 * Mirrors the fence dsh-ssh uses for command-executing endpoints.
 */
export function isLoopbackRequest(request: IncomingMessage): boolean {
  if (!isLoopbackAddress(request.socket.remoteAddress)) return false;
  if (isProxiedRequest(request)) return false;
  const host = request.headers.host;
  if (typeof host !== 'string') return false;
  let hostUrl: URL;
  try {
    hostUrl = new URL(`http://${host}`);
  } catch {
    return false;
  }
  if (!isLoopbackHostname(hostUrl.hostname)) return false;
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}

export function isRequestTrusted(
  connection: ConnectionLike | undefined,
  request: IncomingMessage,
): boolean {
  return connectionAdmits(connection, request) || isLoopbackRequest(request);
}
