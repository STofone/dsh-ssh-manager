/** Native DSH tool names are namespaced so this plugin can coexist with dsh-ssh. */
export const TOOL_PREFIX = 'ssh_manager_';

/**
 * `ssh_execute` -> `ssh_manager_execute`, `ssh_list_servers` -> `ssh_manager_list_servers`.
 * Upstream names without the `ssh_` prefix still receive the namespace.
 */
export function toNativeToolName(upstreamName: string): string {
  const base = upstreamName.startsWith('ssh_') ? upstreamName.slice(4) : upstreamName;
  return `${TOOL_PREFIX}${base}`;
}
