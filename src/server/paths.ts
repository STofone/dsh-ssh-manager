import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export const PLUGIN_ID = 'dsh-ssh-manager';
export const ROUTE_PREFIX = '/dsh-ssh-manager';

const require = createRequire(import.meta.url);

/** Absolute path of a file inside the installed mcp-ssh-manager package. */
export function upstreamPath(relative: string): string {
  const packageRoot = dirname(require.resolve('mcp-ssh-manager/package.json'));
  return join(packageRoot, relative);
}

export function upstreamVersion(): string {
  const manifest = require('mcp-ssh-manager/package.json') as { version?: string };
  return manifest.version ?? 'unknown';
}

/**
 * Dedicated approval socket for this plugin's control plane and MCP bridge.
 * The upstream default (`approval.sock`) is deliberately not used so a
 * standalone `ssh-manager control` or desktop app can keep running beside us.
 */
export function defaultApprovalSocketPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.SSH_MANAGER_APPROVAL_SOCKET) return env.SSH_MANAGER_APPROVAL_SOCKET;
  // Upstream uses a named pipe on Windows; a filesystem path is POSIX-only.
  // Keep our own pipe name so a standalone `ssh-manager control` can coexist.
  if (platform === 'win32') return '\\\\.\\pipe\\mcp-ssh-manager-approval-dsh-ssh-manager';
  const home = env.SSH_MANAGER_HOME || join(homedir(), '.ssh-manager');
  return join(home, 'approval-dsh-ssh-manager.sock');
}
