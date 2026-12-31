import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { sshManagerDataDir, upstreamPath } from './paths.js';

export interface McpToolResult {
  content?: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface McpBridgeOptions {
  socketPath: string;
  dataDir?: string;
  requestTimeoutMs?: number;
  onStderr?: (text: string) => void;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 60_000;

/**
 * Talks to the unmodified mcp-ssh-manager MCP server over stdio. The bridge
 * forwards listTools/callTool; all SSH execution, approval and auditing stay
 * inside the upstream engine.
 */
export class McpBridge {
  private client: Client | undefined;
  private transport: StdioClientTransport | undefined;
  private stderrTail = '';
  private readonly requestTimeoutMs: number;

  constructor(private readonly options: McpBridgeOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  async start(): Promise<void> {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [upstreamPath('src/index.js')],
      env: this.childEnv(),
      stderr: 'pipe',
    });
    this.transport = transport;
    transport.stderr?.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString();
      this.stderrTail = truncateTail(this.stderrTail + text, 8_000);
      this.options.onStderr?.(text);
    });

    const client = new Client({ name: 'dsh-ssh-manager', version: '0.1.0' });
    try {
      await client.connect(transport);
    } catch (error) {
      await closeQuietly(client, transport);
      this.transport = undefined;
      const detail = this.stderrTail.trim() ? `\n${this.stderrTail.trim()}` : '';
      throw new Error(
        `failed to connect to the mcp-ssh-manager MCP server: ${error instanceof Error ? error.message : String(error)}${detail}`,
      );
    }
    this.client = client;
  }

  async listTools(): Promise<Tool[]> {
    const client = this.requireClient();
    const result = await client.listTools();
    return result.tools;
  }

  async callTool(name: string, args: unknown, signal?: AbortSignal): Promise<McpToolResult> {
    const client = this.requireClient();
    const result = await client.callTool(
      { name, arguments: isRecord(args) ? args : {} },
      undefined,
      {
        signal,
        timeout: this.requestTimeoutMs,
        resetTimeoutOnProgress: true,
        maxTotalTimeout: this.requestTimeoutMs,
      },
    );
    return result as McpToolResult;
  }

  get diagnostics(): string {
    return this.stderrTail.trim();
  }

  async close(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = undefined;
    this.transport = undefined;
    await closeQuietly(client, transport);
  }

  private requireClient(): Client {
    if (!this.client) throw new Error('mcp-ssh-manager bridge is not connected');
    return this.client;
  }

  private childEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    env.SSH_MANAGER_HOME = this.options.dataDir ?? sshManagerDataDir(process.env);
    env.SSH_MANAGER_APPROVAL_SOCKET = this.options.socketPath;
    return env;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function closeQuietly(client: Client | undefined, transport: StdioClientTransport | undefined): Promise<void> {
  const close = async (action: (() => Promise<void>) | undefined) => {
    if (!action) return;
    await Promise.race([
      action().catch(() => undefined),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3_000);
        timer.unref();
      }),
    ]);
  };
  await close(client ? () => client.close() : undefined);
  await close(transport ? () => transport.close() : undefined);
}

function truncateTail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max);
}
