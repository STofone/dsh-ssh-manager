import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../lib/index.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('plugin starts the upstream engine, registers native tools and serves the facade', { timeout: 60_000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-home-'));
  const socketPath = path.join(home, 'approval.sock');
  const previousHome = process.env.SSH_MANAGER_HOME;
  const previousSocket = process.env.SSH_MANAGER_APPROVAL_SOCKET;
  process.env.SSH_MANAGER_HOME = home;
  process.env.SSH_MANAGER_APPROVAL_SOCKET = socketPath;

  const tools = [];
  const routes = [];
  const sections = [];
  const logs = [];
  const disposers = [];

  const fakeCtx = {
    logger: {
      info: (message) => logs.push(`info: ${message}`),
      warn: (message) => logs.push(`warn: ${message}`),
      error: (message) => logs.push(`error: ${message}`),
      debug: (message) => logs.push(`debug: ${message}`),
    },
    effect(callback) {
      const dispose = callback();
      disposers.push(dispose);
      return dispose;
    },
    get() {
      return undefined;
    },
    tools: {
      register(definition) {
        tools.push(definition);
        return () => {
          const index = tools.indexOf(definition);
          if (index >= 0) tools.splice(index, 1);
        };
      },
    },
    webServer: {
      register(route) {
        routes.push(route);
        return () => {
          const index = routes.indexOf(route);
          if (index >= 0) routes.splice(index, 1);
        };
      },
    },
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {
          const index = sections.indexOf(section);
          if (index >= 0) sections.splice(index, 1);
        };
      },
    },
  };

  let facade;
  try {
    apply(fakeCtx);

    const deadline = Date.now() + 30_000;
    while (tools.length < 37 && Date.now() < deadline) {
      await wait(100);
    }
    assert.equal(tools.length, 37, `expected 37 native tools; logs:\n${logs.join('\n')}`);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].kind, 'prefix');
    assert.equal(routes[0].path, '/dsh-ssh-manager');
    assert.equal(sections.length, 1);
    assert.equal(sections[0].name, 'plugin:dsh-ssh-manager');

    const names = tools.map((tool) => tool.name);
    assert.equal(new Set(names).size, names.length);
    for (const name of names) assert.match(name, /^ssh_manager_/);
    assert.ok(names.includes('ssh_manager_execute'));
    assert.ok(names.includes('ssh_manager_list_servers'));
    assert.ok(names.includes('ssh_manager_tunnel_create'));
    assert.ok(names.includes('ssh_manager_process_manager'));

    for (const tool of tools) {
      assert.equal(tool.parameters.$schema, undefined);
      assert.equal(tool.parameters.type, 'object');
      assert.equal(typeof tool.description, 'string');
      assert.equal(tool.output.schema.type, 'object');
      assert.equal(typeof tool.output.render, 'function');
      assert.equal(typeof tool.execute, 'function');
    }

    const listServers = tools.find((tool) => tool.name === 'ssh_manager_list_servers');
    assert.ok(listServers);
    const result = await listServers.execute({}, { signal: new AbortController().signal });
    assert.ok(Array.isArray(result.content));
    assert.equal(result.content[0].type, 'text');
    assert.match(result.content[0].text, /^\[\]$/);

    facade = http.createServer((req, res) => {
      void routes[0].handler(req, res);
    });
    const port = await listen(facade);

    const summary = await fetch(`http://127.0.0.1:${port}/dsh-ssh-manager/`);
    assert.equal(summary.status, 200);
    const summaryBody = await summary.json();
    assert.equal(summaryBody.plugin, 'dsh-ssh-manager');
    assert.equal(summaryBody.controlPlane, 'ready');
    assert.equal(summaryBody.upstreamVersion, '4.9.0');

    const state = await fetch(`http://127.0.0.1:${port}/dsh-ssh-manager/api/state`);
    assert.equal(state.status, 200);
    const stateBody = await state.json();
    assert.ok(Array.isArray(stateBody.pending));
    assert.ok(Array.isArray(stateBody.timeline));
  } finally {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // best effort teardown
      }
    }
    if (facade) {
      await new Promise((resolve) => facade.close(() => resolve()));
      facade.closeAllConnections?.();
    }
    await wait(1_500);
    if (previousHome === undefined) delete process.env.SSH_MANAGER_HOME;
    else process.env.SSH_MANAGER_HOME = previousHome;
    if (previousSocket === undefined) delete process.env.SSH_MANAGER_APPROVAL_SOCKET;
    else process.env.SSH_MANAGER_APPROVAL_SOCKET = previousSocket;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
