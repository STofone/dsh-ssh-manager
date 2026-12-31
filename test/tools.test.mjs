import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MCP_RESULT_SCHEMA,
  buildDshTool,
  normalizeMcpResult,
  renderMcpText,
  sanitizeInputSchema,
} from '../lib/tools.js';

function createBridge(result) {
  const calls = [];
  return {
    calls,
    async callTool(name, args, signal) {
      calls.push({ name, args, signal });
      return typeof result === 'function' ? result(name, args, signal) : result;
    },
  };
}

const executeTool = {
  name: 'ssh_execute',
  description: 'Execute a command over SSH',
  inputSchema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: { command: { type: 'string' } },
    required: ['command'],
    additionalProperties: false,
  },
};

test('sanitizeInputSchema removes the dialect marker and keeps the object shape', () => {
  const schema = sanitizeInputSchema(executeTool.inputSchema);
  assert.equal(schema.$schema, undefined);
  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.properties, { command: { type: 'string' } });
  assert.deepEqual(schema.required, ['command']);
  assert.equal(schema.additionalProperties, false);
});

test('sanitizeInputSchema normalizes missing or non-object schemas', () => {
  assert.deepEqual(sanitizeInputSchema(undefined), { type: 'object', properties: {} });
  assert.deepEqual(sanitizeInputSchema({ type: 'string' }), { type: 'object', properties: {} });
  assert.deepEqual(sanitizeInputSchema({ type: 'object', properties: [1, 2] }), {
    type: 'object',
    properties: {},
  });
});

test('buildDshTool creates a namespaced native definition that forwards calls', async () => {
  const bridge = createBridge({ content: [{ type: 'text', text: 'hello' }] });
  const definition = buildDshTool(executeTool, bridge);

  assert.equal(definition.name, 'ssh_manager_execute');
  assert.equal(definition.description, executeTool.description);
  assert.equal(definition.parameters.$schema, undefined);
  assert.deepEqual(definition.output.schema, MCP_RESULT_SCHEMA);

  const signal = new AbortController().signal;
  const value = await definition.execute({ command: 'echo hi' }, { signal });
  assert.deepEqual(value, { content: [{ type: 'text', text: 'hello' }] });
  assert.deepEqual(bridge.calls, [{ name: 'ssh_execute', args: { command: 'echo hi' }, signal }]);

  assert.deepEqual(definition.output.render({}, value), [{ type: 'text', text: 'hello' }]);
});

test('buildDshTool throws when the upstream tool reports isError', async () => {
  const bridge = createBridge({
    isError: true,
    content: [{ type: 'text', text: 'permission denied' }],
  });
  const definition = buildDshTool(executeTool, bridge);
  await assert.rejects(() => definition.execute({ command: 'id' }, {}), /permission denied/);
});

test('buildDshTool falls back to a description for unnamed tool docs', () => {
  const definition = buildDshTool(
    { name: 'ssh_ping', inputSchema: { type: 'object', properties: {} } },
    createBridge({ content: [] }),
  );
  assert.equal(definition.description, 'mcp-ssh-manager tool ssh_ping');
});

test('normalizeMcpResult preserves structuredContent and content', () => {
  const result = normalizeMcpResult({
    content: [{ type: 'text', text: 'done' }],
    structuredContent: { exitCode: 0, stdout: 'done' },
  });
  assert.deepEqual(result, {
    content: [{ type: 'text', text: 'done' }],
    structuredContent: { exitCode: 0, stdout: 'done' },
  });
});

test('normalizeMcpResult never returns an undefined content array', () => {
  assert.deepEqual(normalizeMcpResult({}), { content: [] });
});

test('renderMcpText renders each supported MCP content kind', () => {
  assert.equal(
    renderMcpText({
      content: [
        { type: 'text', text: 'line one' },
        { type: 'resource', resource: { uri: 'file:///tmp/a', text: 'file body' } },
        { type: 'resource_link', uri: 'ssh://host/path' },
        { type: 'image', mimeType: 'image/png', data: 'abc' },
        { type: 'audio', data: '' },
        'plain string',
        { weird: true },
      ],
    }),
    [
      'line one',
      'file body',
      '[resource: ssh://host/path]',
      '[image: image/png, 3 base64 chars]',
      '[audio: binary, 0 base64 chars]',
      'plain string',
      '{"weird":true}',
    ].join('\n'),
  );
});

test('renderMcpText falls back to structuredContent when content is empty', () => {
  assert.equal(renderMcpText({ content: [], structuredContent: { a: 1 } }), '{\n  "a": 1\n}');
  assert.equal(renderMcpText({ content: [] }), '');
});
