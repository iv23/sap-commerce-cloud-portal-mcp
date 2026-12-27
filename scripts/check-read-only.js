// Test the project's Codex registration without printing secrets or SAP response data.
import { registration } from './registration.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';

const server = registration();
const names = server.enabled_tools;
const env = { ...server.transport.env };
for (const key of server.transport.env_vars) {
  if (process.env[key]) env[key] = process.env[key];
}
const client = new Client({ name: 'sap-read-check', version: '1.0.0' });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: server.transport.args, env }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), [...names].sort());
  assert(tools.every(t => t.annotations.readOnlyHint && !t.annotations.destructiveHint));
  console.log('MCP connected. Read-only tools:', names.join(', '));
  const result = await client.callTool({ name: 'getEnvironments', arguments: {} });
  if (result.isError) {
    console.error(result.content[0].text);
    process.exitCode = 1;
  } else {
    const { status, data } = JSON.parse(result.content[0].text);
    const rows = Array.isArray(data) ? data : data?.value;
    console.log('SAP getEnvironments HTTP', status, Array.isArray(rows) ? 'count ' + rows.length : '');
  }
} finally {
  await client.close();
}
