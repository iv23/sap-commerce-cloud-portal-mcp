// Offline MCP stdio check for an already-built image. No SAP credentials are used.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const image = process.argv[2] ?? 'sap-commerce-cloud-portal-mcp:local';
if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(image)) throw new Error('Invalid image reference');
const client = new Client({ name: 'sap-docker-smoke-test', version: '1.0.0' });
try {
  await client.connect(new StdioClientTransport({
    command: 'docker', args: ['run', '-i', '--rm', '--read-only', image],
    env: { HOME: process.env.HOME ?? '', PATH: process.env.PATH ?? '' }, stderr: 'pipe',
  }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 28);
  assert(tools.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));
  const property = tools.find(tool => tool.name === 'getProperty');
  assert.deepEqual(property.inputSchema.properties.propertyCode.enum, ['customer-properties']);
  assert(tools.every(tool => !tool.name.startsWith('propose_') && tool.name !== 'execute_change'));
  for (const name of ['execute_change', 'propose_createBuild', 'propose_createDeployment']) {
    const result = await client.callTool({ name, arguments: {} });
    assert(result.isError);
  }
  const result = await client.callTool({ name: 'getEnvironments', arguments: {} });
  assert(result.isError && result.content[0].text.includes('SAP_CLIENT_SECRET'));
  console.log('Docker MCP stdio check passed. 28 read-only tools, property filter enabled, changes unavailable.');
} finally {
  await client.close();
}
