import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { contentDisposition, handleArchive } from '../lib/archive.js';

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

async function startArchiveServer({ info, wait } = {}) {
  const server = http.createServer((req, res) => {
    void handleArchive(req, res, wait ?? (async () => info));
  });
  const port = await listen(server);
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => close(server),
  };
}

function postPayload(base, payload) {
  return fetch(`${base}/dsh-ssh-manager/api/archive`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-archive-'));
}

function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function canUnzip() {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function unzipEntry(zipFile, entry) {
  return execFileSync('unzip', ['-p', zipFile, entry], { encoding: 'utf8' });
}

test('archive: streams a single local file with a download filename', async () => {
  const root = tempDir();
  const file = write(root, '报告.txt', 'hello archive');
  const server = await startArchiveServer();
  try {
    const response = await postPayload(server.base, { side: 'local', paths: [file] });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.match(
      response.headers.get('content-disposition'),
      /^attachment; filename="__\.txt"; filename\*=UTF-8''%E6%8A%A5%E5%91%8A\.txt$/,
    );
    assert.equal(await response.text(), 'hello archive');
  } finally {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('archive: form-encoded payload and a local directory become a ZIP', async () => {
  const root = tempDir();
  const folder = path.join(root, 'folder');
  write(folder, 'a.txt', 'alpha');
  write(folder, 'nested/b.txt', 'beta');
  fs.mkdirSync(path.join(folder, 'empty'), { recursive: true });
  fs.symlinkSync(path.join(folder, 'a.txt'), path.join(folder, 'link.txt'));

  const server = await startArchiveServer();
  try {
    const response = await fetch(`${server.base}/dsh-ssh-manager/api/archive`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        payload: JSON.stringify({ side: 'local', paths: [folder] }),
      }).toString(),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.match(response.headers.get('content-disposition'), /attachment; filename="folder\.zip"/);
    const zip = Buffer.from(await response.arrayBuffer());
    assert.equal(zip.subarray(0, 2).toString(), 'PK');
    assert.ok(zip.includes(Buffer.from('folder/a.txt')));
    assert.ok(zip.includes(Buffer.from('folder/nested/b.txt')));
    assert.ok(zip.includes(Buffer.from('folder/empty/')));
    assert.ok(!zip.includes(Buffer.from('folder/link.txt')));

    if (canUnzip()) {
      const zipFile = path.join(root, 'out.zip');
      fs.writeFileSync(zipFile, zip);
      assert.equal(unzipEntry(zipFile, 'folder/a.txt'), 'alpha');
      assert.equal(unzipEntry(zipFile, 'folder/nested/b.txt'), 'beta');
    }
  } finally {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('archive: rejects symlink roots, missing paths, non-POST and empty selections', async () => {
  const root = tempDir();
  const file = write(root, 'real.txt', 'x');
  const link = path.join(root, 'link.txt');
  fs.symlinkSync(file, link);
  const server = await startArchiveServer();
  try {
    const symlinkResponse = await postPayload(server.base, { side: 'local', paths: [link] });
    assert.equal(symlinkResponse.status, 400);
    assert.match((await symlinkResponse.json()).error, /symbolic links/);

    const missing = await postPayload(server.base, { side: 'local', paths: [path.join(root, 'nope')] });
    assert.equal(missing.status, 404);

    const empty = await postPayload(server.base, { side: 'local', paths: [] });
    assert.equal(empty.status, 400);

    const get = await fetch(`${server.base}/dsh-ssh-manager/api/archive`);
    assert.equal(get.status, 405);
  } finally {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('archive: streams a remote file and zips a remote directory through the control plane', async () => {
  const requests = [];
  const listings = {
    '/srv': [
      { name: 'hello.txt', path: '/srv/hello.txt', isDirectory: false, isSymlink: false },
      { name: 'dir', path: '/srv/dir', isDirectory: true, isSymlink: false },
    ],
    '/srv/dir': [
      { name: 'a.txt', path: '/srv/dir/a.txt', isDirectory: false, isSymlink: false },
      { name: 'sub', path: '/srv/dir/sub', isDirectory: true, isSymlink: false },
    ],
    '/srv/dir/sub': [
      { name: 'b.txt', path: '/srv/dir/sub/b.txt', isDirectory: false, isSymlink: false },
    ],
  };
  const files = {
    '/srv/hello.txt': 'remote hello',
    '/srv/dir/a.txt': 'alpha remote',
    '/srv/dir/sub/b.txt': 'beta remote',
  };
  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://upstream.local');
    requests.push(url);
    const token = url.searchParams.get('token');
    const target = url.searchParams.get('path');
    if (token !== 'upstream-secret') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"forbidden"}');
      return;
    }
    if (url.pathname === '/api/files') {
      const entries = listings[target];
      if (!entries) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"not found"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ path: target, entries }));
      return;
    }
    if (url.pathname === '/api/files/read') {
      if (target in files) {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(files[target]);
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const upstreamPort = await listen(upstream);
  const info = {
    url: `http://127.0.0.1:${upstreamPort}/?token=upstream-secret`,
    token: 'upstream-secret',
    port: upstreamPort,
    socketPath: '/tmp/test-approval.sock',
  };
  const server = await startArchiveServer({ info });
  try {
    const single = await postPayload(server.base, {
      side: 'remote',
      server: 'box',
      paths: ['/srv/hello.txt'],
    });
    assert.equal(single.status, 200);
    assert.equal(await single.text(), 'remote hello');
    assert.match(single.headers.get('content-disposition'), /hello\.txt/);

    const zipResponse = await postPayload(server.base, {
      side: 'remote',
      server: 'box',
      paths: ['/srv/dir'],
    });
    assert.equal(zipResponse.status, 200);
    assert.equal(zipResponse.headers.get('content-type'), 'application/zip');
    const zip = Buffer.from(await zipResponse.arrayBuffer());
    assert.ok(zip.includes(Buffer.from('dir/a.txt')));
    assert.ok(zip.includes(Buffer.from('dir/sub/b.txt')));
    if (canUnzip()) {
      const zipFile = path.join(tempDir(), 'remote.zip');
      fs.writeFileSync(zipFile, zip);
      assert.equal(unzipEntry(zipFile, 'dir/a.txt'), 'alpha remote');
      assert.equal(unzipEntry(zipFile, 'dir/sub/b.txt'), 'beta remote');
      fs.rmSync(path.dirname(zipFile), { recursive: true, force: true });
    }
    assert.ok(requests.some((url) => url.searchParams.get('token') === 'upstream-secret'));
    assert.ok(requests.some((url) => url.pathname === '/api/files' && url.searchParams.get('path') === '/srv/dir'));
  } finally {
    await server.close();
    await close(upstream);
  }
});

test('archive: contentDisposition escapes quotes and keeps UTF-8 filenames', () => {
  assert.equal(
    contentDisposition('hello.txt'),
    `attachment; filename="hello.txt"; filename*=UTF-8''hello.txt`,
  );
  const chinese = contentDisposition('"报告".txt');
  assert.match(chinese, /^attachment; filename="[^"]*\.txt"; filename\*=UTF-8''/);
  assert.ok(chinese.includes('%E6%8A%A5%E5%91%8A'));
  assert.ok(!chinese.includes('"报告"'));
});