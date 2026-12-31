import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultApprovalSocketPath } from '../lib/paths.js';

test('Windows approval socket is a dedicated named pipe, not a file path', () => {
  assert.equal(
    defaultApprovalSocketPath({}, 'win32'),
    '\\\\.\\pipe\\mcp-ssh-manager-approval-dsh-ssh-manager',
  );
});

test('POSIX approval socket lives under SSH_MANAGER_HOME or ~/.ssh-manager', () => {
  assert.equal(
    defaultApprovalSocketPath({ SSH_MANAGER_HOME: '/tmp/msm-home' }, 'linux'),
    '/tmp/msm-home/approval-dsh-ssh-manager.sock',
  );
  assert.ok(
    defaultApprovalSocketPath({}, 'linux').endsWith('/.ssh-manager/approval-dsh-ssh-manager.sock'),
  );
});

test('explicit SSH_MANAGER_APPROVAL_SOCKET overrides on every platform', () => {
  assert.equal(
    defaultApprovalSocketPath({ SSH_MANAGER_APPROVAL_SOCKET: '/custom/sock' }, 'win32'),
    '/custom/sock',
  );
  assert.equal(
    defaultApprovalSocketPath({ SSH_MANAGER_APPROVAL_SOCKET: '\\\\.\\pipe\\custom' }, 'linux'),
    '\\\\.\\pipe\\custom',
  );
});
