import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { sshManagerDataDir } from './paths.js';

export interface MigrationOptions {
  targetDir?: string;
  legacyDir?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export interface MigrationResult {
  migrated: boolean;
  targetDir: string;
  legacyDir: string;
  reason?: 'explicit-home' | 'target-exists' | 'no-legacy' | 'same-dir';
}

/**
 * One-time, non-destructive copy of the old `~/.ssh-manager` state into the
 * DSH-home data directory. Existing files in the target are never overwritten,
 * and an explicit SSH_MANAGER_HOME disables the copy entirely.
 */
export function migrateLegacyDataDir(options: MigrationOptions = {}): MigrationResult {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  const targetDir = resolve(options.targetDir ?? sshManagerDataDir(env, homeDir));
  const legacyDir = resolve(options.legacyDir ?? join(homeDir, '.ssh-manager'));
  const result = (migrated: boolean, reason?: MigrationResult['reason']): MigrationResult => ({
    migrated,
    targetDir,
    legacyDir,
    ...(reason ? { reason } : {}),
  });

  if (env.SSH_MANAGER_HOME?.trim()) return result(false, 'explicit-home');
  if (targetDir === legacyDir) return result(false, 'same-dir');
  if (existsSync(targetDir)) return result(false, 'target-exists');
  if (!existsSync(legacyDir)) return result(false, 'no-legacy');

  // Copy into a staging directory first so a failed copy never leaves a
  // half-populated target that would suppress the next attempt.
  const parent = dirname(targetDir);
  const staging = join(parent, `.ssh-manager-migrating-${process.pid}-${Date.now()}`);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    const staged = join(staging, 'data');
    cpSync(legacyDir, staged, {
      recursive: true,
      force: false,
      errorOnExist: false,
      filter: (source) => {
        const name = basename(source);
        if (name.endsWith('.sock') || name.endsWith('.sock.stream')) return false;
        // File payloads can be large and are not needed to keep the setup.
        if (name === 'transfers') return false;
        return true;
      },
    });
    if (existsSync(targetDir)) {
      rmSync(staging, { recursive: true, force: true });
      return result(false, 'target-exists');
    }
    renameSync(staged, targetDir);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  rmSync(staging, { recursive: true, force: true });
  return result(true);
}
