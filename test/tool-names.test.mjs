import assert from 'node:assert/strict';
import test from 'node:test';
import { TOOL_PREFIX, toNativeToolName } from '../lib/tool-names.js';

test('maps upstream ssh_* tool names into the plugin namespace', () => {
  assert.equal(TOOL_PREFIX, 'ssh_manager_');
  assert.equal(toNativeToolName('ssh_execute'), 'ssh_manager_execute');
  assert.equal(toNativeToolName('ssh_list_servers'), 'ssh_manager_list_servers');
  assert.equal(toNativeToolName('ssh_tunnel_start'), 'ssh_manager_tunnel_start');
});

test('keeps a single prefix for names that do not start with ssh_', () => {
  assert.equal(toNativeToolName('server_list'), 'ssh_manager_server_list');
  assert.equal(toNativeToolName('ssh_manager_list_servers'), 'ssh_manager_manager_list_servers');
});

test('prefixes names without ssh_ consistently', () => {
  assert.equal(toNativeToolName('execute'), 'ssh_manager_execute');
});
