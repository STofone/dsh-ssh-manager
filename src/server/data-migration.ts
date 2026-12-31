import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
  rewriteLegacyConfigPaths(targetDir, legacyDir);
  return result(true);
}

/** Recursively point paths inside the old data directory at the new one. */
export function rewriteLegacyConfigPaths(targetDir: string, legacyDir: string): void {
  const configFile = join(targetDir, 'config.json');
  if (!existsSync(configFile)) return;
  try {
    const parsed: unknown = JSON.parse(readFileSync(configFile, 'utf8'));
    const rewritten = rewritePaths(parsed, legacyDir, targetDir);
    if (JSON.stringify(rewritten) !== JSON.stringify(parsed)) {
      writeFileSync(configFile, `${JSON.stringify(rewritten, null, 2)}\n`, { mode: 0o600 });
    }
  } catch {
    // A malformed or unreadable config is left as copied.
  }
}

function rewritePaths(value: unknown, legacyDir: string, targetDir: string): unknown {
  if (typeof value === 'string') {
    if (value === legacyDir) return targetDir;
    if (value.startsWith(`${legacyDir}/`) || value.startsWith(`${legacyDir}\\`)) {
      return join(targetDir, value.slice(legacyDir.length + 1));
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => rewritePaths(item, legacyDir, targetDir));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rewritePaths(item, legacyDir, targetDir)]),
    );
  }
  return value;
}
