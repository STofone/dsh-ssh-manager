import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultApprovalSocketPath, dshHome, sshManagerDataDir } from '../lib/paths.js';

test('Windows approval socket is a dedicated named pipe, not a file path', () => {
  assert.equal(
    defaultApprovalSocketPath({}, 'win32'),
    '\\\\.\\pipe\\mcp-ssh-manager-approval-dsh-ssh-manager',
  );
});

test('default data directory lives under DSH_HOME, falling back to ~/.dsh', () => {
  assert.equal(dshHome({ DSH_HOME: '/tmp/dsh-home' }, '/home/u'), '/tmp/dsh-home');
  assert.equal(dshHome({}, '/home/u'), '/home/u/.dsh');
  assert.equal(sshManagerDataDir({ DSH_HOME: '/tmp/dsh-home' }, '/home/u'), '/tmp/dsh-home/ssh-manager');
  assert.equal(sshManagerDataDir({}, '/home/u'), '/home/u/.dsh/ssh-manager');
});

test('POSIX approval socket follows the data directory', () => {
  assert.equal(
    defaultApprovalSocketPath({ SSH_MANAGER_HOME: '/tmp/msm-home' }, 'linux'),
    '/tmp/msm-home/approval-dsh-ssh-manager.sock',
  );
  assert.equal(
    defaultApprovalSocketPath({ DSH_HOME: '/tmp/dsh-home' }, 'linux'),
    '/tmp/dsh-home/ssh-manager/approval-dsh-ssh-manager.sock',
  );
  assert.ok(
    defaultApprovalSocketPath({}, 'linux').endsWith('/.dsh/ssh-manager/approval-dsh-ssh-manager.sock'),
  );
});

test('explicit SSH_MANAGER_HOME wins over DSH_HOME', () => {
  assert.equal(
    sshManagerDataDir({ DSH_HOME: '/tmp/dsh-home', SSH_MANAGER_HOME: '/tmp/msm-home' }, '/home/u'),
    '/tmp/msm-home',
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
