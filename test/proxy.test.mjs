import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlaneProxy } from '../lib/proxy.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

async function startHarness({ info, connection } = {}) {
  let upstreamServer;
  const requests = [];
  if (info) {
    upstreamServer = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        requests.push({ method: req.method, url: req.url, headers: req.headers, body });
        const path = new URL(req.url, 'http://upstream.local').pathname;
        if (path === '/api/events') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          res.write('data: first\n\n');
          setTimeout(() => {
            res.write('data: second\n\n');
            res.end();
          }, 20);
          return;
        }
        if (path === '/api/echo') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ method: req.method, url: req.url, body }));
          return;
        }
        if (path === '/api/state') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ pending: [], url: req.url }));
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"missing"}');
      });
    });
    const upstreamPort = await listen(upstreamServer);
    info = {
      url: `http://127.0.0.1:${upstreamPort}/?token=upstream-secret`,
      token: 'upstream-secret',
      port: upstreamPort,
      socketPath: '/tmp/test-approval.sock',
    };
  }

  const proxy = new ControlPlaneProxy({
    getConnection: () => connection,
    waitForControlPlane: async () => info,
    getLastError: () => 'control plane not started',
  });
  const facade = http.createServer((req, res) => {
    void proxy.handle(req, res);
  });
  const facadePort = await listen(facade);
  return {
    base: `http://127.0.0.1:${facadePort}`,
    requests,
    close: async () => {
      proxy.abortAll();
      await close(facade);
      await close(upstreamServer);
    },
  };
}

test('root summary reports plugin, upstream version and control plane state', async () => {
  const harness = await startHarness({ info: true });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.plugin, 'dsh-ssh-manager');
    assert.equal(body.upstreamVersion, '4.9.0');
    assert.equal(body.controlPlane, 'ready');
    assert.equal(harness.requests.length, 0);
  } finally {
    await harness.close();
  }
});

test('forwards /api requests with the server-side control-plane token', async () => {
  const harness = await startHarness({ info: true });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/state?foo=bar`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.pending.length, 0);
    const upstreamUrl = new URL(body.url, 'http://upstream.local');
    assert.equal(upstreamUrl.pathname, '/api/state');
    assert.equal(upstreamUrl.searchParams.get('foo'), 'bar');
    assert.equal(upstreamUrl.searchParams.get('token'), 'upstream-secret');
    assert.equal(harness.requests.length, 1);
    assert.equal(harness.requests[0].headers['accept-encoding'], 'identity');
  } finally {
    await harness.close();
  }
});

test('POST bodies are streamed through to the control plane', async () => {
  const harness = await startHarness({ info: true });
  try {
    const payload = JSON.stringify({ hello: '世界' });
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.method, 'POST');
    assert.equal(body.body, payload);
    assert.equal(new URL(body.url, 'http://upstream.local').searchParams.get('token'), 'upstream-secret');
  } finally {
    await harness.close();
  }
});

test('accepts a request admitted by the DSH connection service', async () => {
  const harness = await startHarness({
    info: true,
    connection: { admit: () => ({ peer: { id: 'browser' } }) },
  });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/state`, {
      headers: { 'x-forwarded-for': '203.0.113.7' },
    });
    assert.equal(response.status, 200);
    assert.equal(harness.requests.length, 1);
  } finally {
    await harness.close();
  }
});

test('SSE responses stay unbuffered and stream both events', async () => {
  const harness = await startHarness({ info: true });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/events`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.equal(response.headers.get('cache-control'), 'no-cache, no-transform');
    const text = await response.text();
    assert.match(text, /data: first/);
    assert.match(text, /data: second/);
  } finally {
    await harness.close();
  }
});

test('refuses forged/proxied requests before forwarding', async () => {
  const harness = await startHarness({ info: true });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/state`, {
      headers: { 'x-forwarded-for': '127.0.0.1' },
    });
    assert.equal(response.status, 403);
    assert.equal(harness.requests.length, 0);
  } finally {
    await harness.close();
  }
});

test('returns 503 with a stable code while the control plane is unavailable', async () => {
  const harness = await startHarness({ info: false });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/state`);
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'CONTROL_PLANE_UNAVAILABLE');
    assert.match(body.detail, /control plane not started/);
    const root = await fetch(`${harness.base}/dsh-ssh-manager/`);
    assert.equal((await root.json()).controlPlane, 'starting-or-unavailable');
  } finally {
    await harness.close();
  }
});

test('rejects non-API subpaths and non-GET root requests', async () => {
  const harness = await startHarness({ info: true });
  try {
    const notFound = await fetch(`${harness.base}/dsh-ssh-manager/not-api`);
    assert.equal(notFound.status, 404);
    const postRoot = await fetch(`${harness.base}/dsh-ssh-manager/`, { method: 'POST' });
    assert.equal(postRoot.status, 405);
    assert.equal(harness.requests.length, 0);
  } finally {
    await harness.close();
  }
});

test('writes browser-dropped files to the local machine through the extension route', async () => {
  const harness = await startHarness({ info: true });
  const target = join(tmpdir(), `dsh-ssh-manager-upload-${process.pid}-${Date.now()}.txt`);
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/local/upload?path=${encodeURIComponent(target)}`, {
      method: 'POST',
      body: 'hello from browser',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(readFileSync(target, 'utf8'), 'hello from browser');
    // Extension route is served locally; it must not leak the token to upstream.
    assert.equal(harness.requests.length, 0);
  } finally {
    await harness.close();
    rmSync(target, { force: true });
  }
});

test('rejects relative or missing paths on the local upload route', async () => {
  const harness = await startHarness({ info: true });
  try {
    const relative = await fetch(`${harness.base}/dsh-ssh-manager/api/local/upload?path=relative.txt`, {
      method: 'POST',
      body: 'x',
    });
    assert.equal(relative.status, 400);
    const missing = await fetch(`${harness.base}/dsh-ssh-manager/api/local/upload`, { method: 'POST', body: 'x' });
    assert.equal(missing.status, 400);
    const wrongMethod = await fetch(`${harness.base}/dsh-ssh-manager/api/local/upload?path=/tmp/nope`, { method: 'GET' });
    assert.equal(wrongMethod.status, 405);
  } finally {
    await harness.close();
  }
});
test('SSE responses stay unbuffered and stream both events', async () => {
  const harness = await startHarness({ info: true });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/events`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.equal(response.headers.get('cache-control'), 'no-cache, no-transform');
    const text = await response.text();
    assert.match(text, /data: first/);
    assert.match(text, /data: second/);
  } finally {
    await harness.close();
  }
});

test('refuses forged/proxied requests before forwarding', async () => {
  const harness = await startHarness({ info: true });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/state`, {
      headers: { 'x-forwarded-for': '127.0.0.1' },
    });
    assert.equal(response.status, 403);
    assert.equal(harness.requests.length, 0);
  } finally {
    await harness.close();
  }
});

test('accepts a request admitted by the DSH connection service', async () => {
  const harness = await startHarness({
    info: true,
    connection: { admit: () => ({ peer: { id: 'browser' } }) },
  });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/state`, {
      headers: { 'x-forwarded-for': '203.0.113.7' },
    });
    assert.equal(response.status, 200);
    assert.equal(harness.requests.length, 1);
  } finally {
    await harness.close();
  }
});

test('returns 503 with a stable code while the control plane is unavailable', async () => {
  const harness = await startHarness({ info: false });
  try {
    const response = await fetch(`${harness.base}/dsh-ssh-manager/api/state`);
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'CONTROL_PLANE_UNAVAILABLE');
    assert.match(body.detail, /control plane not started/);
    const root = await fetch(`${harness.base}/dsh-ssh-manager/`);
    assert.equal((await root.json()).controlPlane, 'starting-or-unavailable');
  } finally {
    await harness.close();
  }
});

test('rejects non-API subpaths and non-GET root requests', async () => {
  const harness = await startHarness({ info: true });
  try {
    const notFound = await fetch(`${harness.base}/dsh-ssh-manager/not-api`);
    assert.equal(notFound.status, 404);
    const postRoot = await fetch(`${harness.base}/dsh-ssh-manager/`, { method: 'POST' });
    assert.equal(postRoot.status, 405);
    assert.equal(harness.requests.length, 0);
  } finally {
    await harness.close();
  }
});
