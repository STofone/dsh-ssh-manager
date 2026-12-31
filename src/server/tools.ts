import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpBridge, McpToolResult } from './mcp-bridge.js';
import { toNativeToolName } from './tool-names.js';

export interface DshToolContentBlock {
  type: string;
  [key: string]: unknown;
}

export interface DshToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: unknown, value: unknown) => DshToolContentBlock[];
  };
  execute: (args: unknown, exec: { signal?: AbortSignal }) => Promise<Record<string, unknown>>;
}

export const MCP_RESULT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    content: { type: 'array', items: {} },
    structuredContent: {},
  },
  required: ['content'],
  additionalProperties: false,
};

/** Strips the JSON-Schema dialect marker; DSH's provider-facing schemas are plain JSON Schema. */
export function sanitizeInputSchema(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) return { type: 'object', properties: {} };
  const { $schema: _schema, ...rest } = input;
  const properties = isRecord(rest.properties) ? rest.properties : {};
  if (rest.type !== 'object') return { ...rest, type: 'object', properties };
  return { ...rest, properties };
}

export function normalizeMcpResult(result: McpToolResult): Record<string, unknown> {
  if (result.isError) {
    throw new Error(renderMcpText(result) || 'mcp-ssh-manager tool failed');
  }
  const normalized: Record<string, unknown> = { content: Array.isArray(result.content) ? result.content : [] };
  if (result.structuredContent !== undefined) normalized.structuredContent = result.structuredContent;
  return normalized;
}

export function renderMcpText(result: McpToolResult): string {
  const parts: string[] = [];
  for (const item of Array.isArray(result.content) ? result.content : []) {
    parts.push(renderContentItem(item));
  }
  if (parts.length === 0 && result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent, null, 2));
  }
  return parts.join('\n');
}

function renderContentItem(item: unknown): string {
  if (typeof item === 'string') return item;
  if (!isRecord(item)) return JSON.stringify(item);
  const type = item.type;
  if (type === 'text' && typeof item.text === 'string') return item.text;
  if (type === 'resource' && isRecord(item.resource)) {
    if (typeof item.resource.text === 'string') return item.resource.text;
    if (typeof item.resource.uri === 'string') return `[resource: ${item.resource.uri}]`;
  }
  if (type === 'resource_link' && typeof item.uri === 'string') return `[resource: ${item.uri}]`;
  if (type === 'image' || type === 'audio') {
    const mime = typeof item.mimeType === 'string' ? item.mimeType : 'binary';
    const size = typeof item.data === 'string' ? item.data.length : 0;
    return `[${type}: ${mime}, ${size} base64 chars]`;
  }
  return JSON.stringify(item);
}

export function buildDshTool(tool: Tool, bridge: McpBridge): DshToolDefinition {
  return {
    name: toNativeToolName(tool.name),
    description: tool.description || `mcp-ssh-manager tool ${tool.name}`,
    parameters: sanitizeInputSchema(tool.inputSchema),
    output: {
      schema: MCP_RESULT_SCHEMA,
      render: (_args, value) => [
        {
          type: 'text',
          text: renderMcpText(value as McpToolResult) || '(no output)',
        },
      ],
    },
    execute: async (args, exec) => {
      const result = await bridge.callTool(tool.name, args, exec?.signal);
      return normalizeMcpResult(result);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
