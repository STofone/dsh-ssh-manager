import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateLegacyDataDir } from '../lib/data-migration.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-migrate-'));
  const legacyDir = path.join(root, '.ssh-manager');
  const targetDir = path.join(root, '.dsh', 'ssh-manager');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'config.json'), '{"servers":{}}');
  fs.writeFileSync(path.join(legacyDir, 'vault.key'), 'secret-key');
  fs.writeFileSync(path.join(legacyDir, 'approval.sock'), '');
  fs.mkdirSync(path.join(legacyDir, 'transfers'));
  fs.writeFileSync(path.join(legacyDir, 'transfers', 'payload.bin'), 'big');
  return { root, legacyDir, targetDir };
}

test('copies legacy ~/.ssh-manager state into the DSH data directory', () => {
  const { root, legacyDir, targetDir } = fixture();
  const result = migrateLegacyDataDir({ targetDir, legacyDir, env: {}, homeDir: root });
  assert.equal(result.migrated, true);
  assert.equal(fs.readFileSync(path.join(targetDir, 'config.json'), 'utf8'), '{"servers":{}}');
  assert.equal(fs.readFileSync(path.join(targetDir, 'vault.key'), 'utf8'), 'secret-key');
  assert.equal(fs.existsSync(path.join(targetDir, 'approval.sock')), false);
  assert.equal(fs.existsSync(path.join(targetDir, 'transfers')), false);
  assert.equal(fs.existsSync(path.join(legacyDir, 'config.json')), true);
});

test('rewrites absolute paths inside the legacy data directory in config.json', () => {
  const { root, legacyDir, targetDir } = fixture();
  fs.writeFileSync(
    path.join(legacyDir, 'config.json'),
    JSON.stringify({
      history_file: path.join(legacyDir, 'history'),
      nested: { key_path: legacyDir, untouched: '/opt/keep' },
    }),
  );
  const result = migrateLegacyDataDir({ targetDir, legacyDir, env: {}, homeDir: root });
  assert.equal(result.migrated, true);
  const config = JSON.parse(fs.readFileSync(path.join(targetDir, 'config.json'), 'utf8'));
  assert.equal(config.history_file, path.join(targetDir, 'history'));
  assert.equal(config.nested.key_path, targetDir);
  assert.equal(config.nested.untouched, '/opt/keep');
});

test('does not migrate twice and never overwrites an existing target', () => {
  const { root, legacyDir, targetDir } = fixture();
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'config.json'), '{"keep":true}');
  const result = migrateLegacyDataDir({ targetDir, legacyDir, env: {}, homeDir: root });
  assert.equal(result.migrated, false);
  assert.equal(result.reason, 'target-exists');
  assert.equal(fs.readFileSync(path.join(targetDir, 'config.json'), 'utf8'), '{"keep":true}');
  assert.equal(fs.existsSync(path.join(targetDir, 'vault.key')), false);
});

test('an explicit SSH_MANAGER_HOME disables the legacy migration', () => {
  const { root, legacyDir, targetDir } = fixture();
  const result = migrateLegacyDataDir({
    targetDir,
    legacyDir,
    env: { SSH_MANAGER_HOME: '/custom/msm' },
    homeDir: root,
  });
  assert.equal(result.migrated, false);
  assert.equal(result.reason, 'explicit-home');
  assert.equal(fs.existsSync(targetDir), false);
});

test('reports no-legacy when there is nothing to copy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-migrate-'));
  const result = migrateLegacyDataDir({
    targetDir: path.join(root, 'new'),
    legacyDir: path.join(root, 'missing'),
    env: {},
    homeDir: root,
  });
  assert.equal(result.migrated, false);
  assert.equal(result.reason, 'no-legacy');
});
