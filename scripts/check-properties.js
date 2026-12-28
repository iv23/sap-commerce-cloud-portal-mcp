// Check every reported service without printing property names, values or raw responses.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { registration } from './registration.js';
import { discoveredCodes } from './check-properties-lib.js';

const { transport, enabled_tools, headless } = registration();
if (headless) throw new Error('Service property reads require a desktop keyring profile.');
const env = { ...transport.env };
for (const key of transport.env_vars) if (process.env[key]) env[key] = process.env[key];
const client = new Client({ name: 'sap-properties-check', version: '1.0.0' });
async function read(name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text).data;
}
try {
  await client.connect(new StdioClientTransport({ command: transport.command, args: transport.args, env }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...enabled_tools].sort());
  assert(tools.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));
  const schema = tools.find(tool => tool.name === 'getProperty').inputSchema;
  assert.deepEqual(schema.properties.propertyCode.enum, ['customer-properties']);
  const keys = new Set(schema.properties.key?.enum ?? []);
  const environments = discoveredCodes(await read('getEnvironments', {}));
  if (!environments.length) console.log('SAP returned no environments for this subscription.');
  await Promise.all(environments.map(async environmentCode => {
    const results = await read('getServices', { environmentCode });
    const services = discoveredCodes(results);
    let success = 0, populated = 0;
    const missing = [];
    for (const serviceCode of services) {
      try {
        const data = await read('getProperty', { environmentCode, serviceCode });
        assert(data.filtered === true && Object.keys(data).length === 2);
        const pairs = Object.entries(data.properties);
        assert(pairs.every(([key, value]) => keys.has(key) && /^(true|false|all|trace|debug|info|warn|error|fatal|off|\[redacted\])$/i.test(value)));
        if (pairs.some(([, value]) => value !== '[redacted]')) populated++;
        success++;
      } catch (err) {
        if (err.message === 'SAP returned HTTP 404.') {
          missing.push(serviceCode);
          continue;
        }
        console.log(environmentCode, serviceCode, err.message.match(/HTTP \d{3}/)?.[0] ?? 'Blocked or unexpected format');
        process.exitCode = 1;
      }
    }
    console.log(environmentCode, success, 'of', services.length, 'services readable,', populated, 'with approved settings.');
    if (missing.length) console.log(environmentCode, 'no block returned (HTTP 404)', missing.join(', '));
    if (!success) process.exitCode = 1;
  }));
} finally {
  await client.close();
}
