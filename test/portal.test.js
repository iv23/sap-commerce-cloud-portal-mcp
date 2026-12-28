import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { configure, operations } from '../src/config.js';
import { createReadOnlyTools, createTools } from '../src/tools.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const env = {
  SAP_SUBSCRIPTION_CODE: 'shop-123',
  SAP_TOKEN_URL: 'https://issuer.test/oauth2/token',
  SAP_RESOURCE: 'urn:sap:test+portal',
  SAP_CLIENT_ID: 'a+b',
  SAP_CLIENT_SECRET: 'private&password',
};
const sensitive = [
  'getBuildLogs', 'getBillingConfiguration', 'getAllRolesForSubscription',
  'getAllUserRoleAssignments', 'getInformationReporting', 'getIlmObject', 'getDataSubjectRole',
];
const expectedReads = Object.keys(operations).filter(name => operations[name].method === 'GET' && !sensitive.includes(name));
const publicReads = expectedReads.filter(name => name !== 'getProperty');
const writes = Object.keys(operations).filter(k => operations[k].method !== 'GET');
const deployment = { body: { buildCode: 'b1', environmentCode: 'd1', databaseUpdateMode: 'NONE', strategy: 'ROLLING_UPDATE' } };
const approval = (proposal, key = privateKey) => ({
  id: proposal.review.id,
  signature: sign(null, Buffer.from('sap-commerce-portal/approve/v1\n' + readFileSync(proposal.file, 'utf8')), key).toString('base64url'),
});

function fixture(t, overrides = {}, respond = () => Response.json({ ok: true })) {
  const dir = mkdtempSync(join(tmpdir(), 'sap-mcp-test-'));
  const settings = {
    ...env, SAP_CHANGE_OPERATIONS: writes.join(','), SAP_ALLOW_SUBSCRIPTION_CHANGES: 'true',
    SAP_APPROVAL_DIR: dir, SAP_CHANGE_ENVIRONMENTS: 'd1,s1',
    SAP_APPROVAL_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    SAP_DPI_TENANT_ID: 'tenant', SAP_ALLOW_BUILD_LOGS: 'true', ...overrides,
  };
  const requests = [], audit = [];
  const tools = createTools(configure(settings), {
    audit: event => audit.push(event),
    fetchFn: async (url, options) => {
      requests.push({ url, ...options });
      assert.equal(options.redirect, 'error');
      if (url === env.SAP_TOKEN_URL) return Response.json({ access_token: 'bearer123', expires_in: 3600 });
      return respond(url, options);
    },
  });
  t.after(() => { tools.close(); rmSync(dir, { recursive: true, force: true }); });
  return { ...tools, requests, dir, settings, audit };
}

test('MCP stdio initializes read-only and blocks direct, proposed and execute calls by default', async t => {
  const client = new Client({ name: 'test', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: ['src/main.js'], env });
  await client.connect(transport);
  assert.equal(client.getServerVersion().version, '1.0.1');
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.equal(tools.length, 31);
  assert(tools.every(tool => tool.annotations.readOnlyHint));
  assert(tools.some(tool => tool.name === 'getBuilds'));
  for (const name of ['createDeployment', 'propose_createDeployment', 'execute_change']) {
    const result = await client.callTool({ name, arguments: { confirmed: true } });
    assert.equal(result.isError, true);
  }
});

test('fail closed on config mistakes, missing approval controls and wildcard scope', t => {
  const { settings } = fixture(t);
  for (const changes of [
    { SAP_CHANGE_OPERATIONS: '*' }, { SAP_CHANGE_ENVIRONMENTS: '*' }, { SAP_APPROVAL_PUBLIC_KEY: '' },
    { SAP_ALLOW_SUBSCRIPTION_CHANGES: 'false' }, { SAP_CHANGE_ENVIRONMENTS: '' },
    { SAP_CHANGE_OPERATIONS: 'getBuild' }, { SAP_APPROVAL_TTL_SECONDS: '36000' },
    { SAP_TOKEN_URL: 'http://example.test/token' }, { SAP_API_BASE: 'https://example.test/other' },
    { SAP_SUBSCRIPTION_CODE: '..' }, { SAP_RESOURCE: '' },
  ]) assert.throws(() => configure({ ...settings, ...changes }));
});

test('all 63 operations are classified. No raw mutation, arbitrary request or approval tool', t => {
  const { list } = fixture(t);
  const tools = list();
  assert.equal(tools.length, 65);
  assert.equal(writes.length, 28);
  for (const [name, op] of Object.entries(operations)) {
    const read = op.method === 'GET';
    assert.equal(tools.find(tool => tool.name === (read ? name : 'propose_' + name)).annotations.readOnlyHint, read);
    if (!read) assert(!tools.some(tool => tool.name === name));
  }
});

test('SAP technical user OAuth, token reuse, pagination, tenant and redaction', async t => {
  const { call, requests } = fixture(t, {}, () => Response.json({ value: [
    { code: 'b1', secret: 'hidden', properties: [{ key: 'test', value: 'sensitive' }], echo: 'bearer123' },
  ] }));
  const result = await call('getBuilds', { query: { $top: 2, $count: true, statusNot: ['FAIL', 'DELETED'] } });
  await call('getIlmObject');
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, env.SAP_TOKEN_URL);
  assert.deepEqual(Object.fromEntries(requests[0].body), {
    client_id: env.SAP_CLIENT_ID, client_secret: env.SAP_CLIENT_SECRET,
    resource: env.SAP_RESOURCE, grant_type: 'client_credentials',
  });
  assert.equal(requests[1].headers['x-approuter-authorization'], 'Bearer bearer123');
  assert.equal(requests[1].url, 'https://portalapi.commerce.ondemand.com/v2/subscriptions/shop-123/builds?%24top=2&%24count=true&statusNot=FAIL&statusNot=DELETED');
  assert.equal(requests[2].headers['x-tenant-id'], 'tenant');
  assert.equal(result.data.value[0].code, 'b1');
  assert.doesNotMatch(JSON.stringify(result), /sensitive|hidden|bearer123/);
});

test('rejects path tricks, method overrides, unsupported arguments and disallowed environments', async t => {
  const { call, requests } = fixture(t);
  for (const code of ['..', 'x/y', 'a%2fb', 'foo?x', 'foo#bar', 'bar;baz', 'x\\y', 'x\n']) {
    await assert.rejects(call('getBuild', { buildCode: code }));
  }
  for (const args of [{ method: 'PUT' }, { query: { _method: 'DELETE' } }, { subscriptionCode: 'other' }, { query: { $top: 0 } }]) {
    await assert.rejects(call('getBuilds', args));
  }
  await assert.rejects(call('propose_createDeployment', { ...deployment, confirmed: true }));
  await assert.rejects(call('propose_createDeployment', { body: { ...deployment.body, environmentCode: 'p1' } }));
  await assert.rejects(call('propose_deleteEndpoint', { environmentCode: 'p1', endpointCode: 'test' }));
  await assert.rejects(call('propose_createDeployment', { body: { ...deployment.body, strategy: 'nonsense' } }));
  await assert.rejects(call('propose_updateEndpoint', JSON.parse('{"environmentCode":"d1","endpointCode":"abc","body":{"__proto__":{}}}')));
  assert.equal(requests.length, 0);
});

test('only signed original bytes execute, including with concurrent replay attempts', async t => {
  const { call, requests, dir } = fixture(t);
  const args = structuredClone(deployment);
  const proposal = await call('propose_createDeployment', args);
  args.body.environmentCode = 'p1';
  const approved = approval(proposal);
  assert.equal(proposal.review.environment, 'd1');
  assert.equal(proposal.review.method, 'POST');
  assert.equal(requests.length, 0);
  await assert.rejects(call('execute_change', { ...approved, body: args.body }));
  await assert.rejects(call('execute_change', approval(proposal, generateKeyPairSync('ed25519').privateKey)), /signature/);
  writeFileSync(proposal.file, readFileSync(proposal.file, 'utf8').replaceAll('d1', 's1'));
  await assert.rejects(call('execute_change', approval(proposal)), /signature/);
  assert.equal(requests.length, 0);
  const results = await Promise.allSettled([call('execute_change', approved), call('execute_change', approved)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].method, 'POST');
  assert.deepEqual(JSON.parse(requests[1].body), deployment.body);
  await assert.rejects(call('execute_change', approved), /used/);
});

test('signatures cannot cross requests, sessions or expiry', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const { call, requests, dir } = fixture(t);
  const a = approval(await call('propose_createDeployment', deployment));
  const b = approval(await call('propose_createDeployment', deployment));
  await assert.rejects(call('execute_change', { ...a, id: b.id }), /signature/);
  await assert.rejects(fixture(t).call('execute_change', a), /Unknown/);
  t.mock.timers.tick(301000);
  await assert.rejects(call('execute_change', a), /expired/);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(requests.length, 0);
});

test('indirect deployment target is verified twice, fails if moved or forbidden', async t => {
  let environmentCode = 'p1';
  const { call, requests } = fixture(t, {}, () => Response.json({ code: 'dep', subscriptionCode: 'shop-123', environmentCode }));
  const args = { deploymentCode: 'dep', body: { decision: 'ACCEPT' } };
  await assert.rejects(call('propose_createDeploymentDecision', args), /not allowed/);
  environmentCode = 'd1';
  const proposal = await call('propose_createDeploymentDecision', args);
  assert.equal(proposal.review.environment, 'd1');
  environmentCode = 's1';
  const signed = approval(proposal);
  await assert.rejects(call('execute_change', signed), /target changed/);
  await assert.rejects(call('execute_change', signed), /used/);
  assert.equal(requests.length, 4);
  assert(requests.slice(1).every(r => r.method === 'GET' && r.url.endsWith('/deployments/dep')));
});

test('sensitive values stay out of review and audit. Failed SAP write consumes signature', async t => {
  const { call, requests, audit } = fixture(t, {}, () => new Response('echo private&password', { status: 503 }));
  const proposal = await call('propose_createBuild', { body: { branch: 'main', name: 'build', customBuildSecrets: { key: 'hide-this' } } });
  assert.equal(proposal.review.scope, 'ENTIRE SUBSCRIPTION');
  assert.doesNotMatch(JSON.stringify(proposal) + readFileSync(proposal.file), /hide-this/);
  const signed = approval(proposal);
  await assert.rejects(call('execute_change', signed), /HTTP 503\. Verify/);
  await assert.rejects(call('execute_change', signed), /used/);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(audit), /hide-this|password|signature/);
});

test('merge patch, DELETE body and multipart upload all require signatures', async t => {
  const { call, requests } = fixture(t, {}, () => new Response(null, { status: 204 }));
  for (const [name, args] of [
    ['updateEndpoint', { environmentCode: 'd1', endpointCode: 'abc', body: { maintenanceMode: true } }],
    ['deleteUserRoleAssignment', { body: { username: 'abc', role: 'test' } }],
    ['createStaticFileSet', { body: { name: 'site', file: 'UEsDBA==' } }],
  ]) {
    const proposal = await call('propose_' + name, args);
    assert.equal((await call('execute_change', approval(proposal))).status, 204);
  }
  assert.equal(requests[1].headers['Content-Type'], 'application/merge-patch+json');
  assert.equal(requests[2].method, 'DELETE');
  assert.equal(JSON.parse(requests[2].body).role, 'test');
  assert.equal(requests[3].body.get('file').size, 4);
});

test('read allowlist and extra write scope checks cannot be bypassed', async t => {
  const { call, requests, list } = fixture(t, { SAP_READ_OPERATIONS: 'getBuilds', SAP_CHANGE_OPERATIONS: 'createUserRoleAssignment,createDatarestore' });
  assert.deepEqual(list().map(tool => tool.name).sort(),
    ['execute_change', 'getBuilds', 'propose_createDatarestore', 'propose_createUserRoleAssignment']);
  await assert.rejects(call('getBuildLogs', { buildCode: 'b1' }));
  await assert.rejects(call('propose_createBuild', { body: { name: 'test', branch: 'main' } }));
  for (const environments of [[], ['d1', 'p1'], ['*']]) {
    await assert.rejects(call('propose_createUserRoleAssignment', {
      body: { role: 'observer', email: 'a@example.org', username: 'example', environments },
    }), /allowed environments/);
  }
  await assert.rejects(call('propose_createDatarestore', {
    environmentCode: 'd1', body: { sourceEnvironmentCode: 'p1', databackupCode: 'x' },
  }), /source environment/);
  assert.equal(requests.length, 0);
});

test('approval expiry during token retrieval prevents dispatch', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { settings } = fixture(t);
  const calls = [];
  const tools = createTools(configure(settings), {
    audit: () => {},
    fetchFn: async url => {
      calls.push(url);
      t.mock.timers.tick(301000);
      return Response.json({ access_token: 'abc' });
    },
  });
  const signed = approval(await tools.call('propose_createDeployment', deployment));
  await assert.rejects(tools.call('execute_change', signed), /expired/);
  assert.deepEqual(calls, [env.SAP_TOKEN_URL]);
});

test('read-only launcher takes credentials only from its environment and ignores change settings', async () => {
  const unconfigured = createReadOnlyTools({ SAP_CLIENT_ID: 'hidden' });
  assert.deepEqual(unconfigured.list().map(tool => tool.name).sort(), [...publicReads].sort());
  await assert.rejects(unconfigured.call('getEnvironments'), /SAP_CLIENT_SECRET/);
  await assert.rejects(unconfigured.call('execute_change'), /disabled/);
  const requests = [];
  const tools = createReadOnlyTools({
    ...env, SAP_CHANGE_OPERATIONS: 'createBuild', SAP_ALLOW_SUBSCRIPTION_CHANGES: 'true',
    SAP_API_BASE: 'https://other.test/v2', SAP_READ_OPERATIONS: 'getProperty',
  }, { fetchFn: async (url, options) => {
    requests.push([url, options.method]);
    return Response.json(url === env.SAP_TOKEN_URL ? { access_token: 'test', expires_in: 3600 } : { value: [] });
  } });
  assert.deepEqual(tools.list().map(tool => tool.name).sort(), [...publicReads].sort());
  assert(tools.list().every(tool => tool.annotations.readOnlyHint));
  await assert.rejects(tools.call('execute_change'), /disabled/);
  await assert.rejects(tools.call('propose_createBuild'), /disabled/);
  await assert.rejects(tools.call('getProperty'), /disabled/);
  assert.equal((await tools.call('getEnvironments')).status, 200);
  assert.deepEqual(requests, [[env.SAP_TOKEN_URL, 'POST'],
    ['https://portalapi.commerce.ondemand.com/v2/subscriptions/shop-123/environments', 'GET']]);
  tools.close();
});

test('keyring mode fails closed without a secret even with inherited credentials and a cached token', async () => {
  let current = { clientId: 'keyring-id', secret: 'keyring-secret' };
  const requests = [];
  let lookups = 0;
  const tools = createReadOnlyTools({ ...env, SAP_CHANGE_OPERATIONS: 'createBuild' }, {
    keyring: () => {
      lookups++;
      if (!current) throw new Error('locked - private message');
      return current;
    },
    fetchFn: async (url, { body }) => {
      requests.push(url === env.SAP_TOKEN_URL ? Object.fromEntries(body) : 'read');
      return Response.json(url === env.SAP_TOKEN_URL
        ? { access_token: 'example-token', expires_in: 3600 }
        : { value: [{ text: 'keyring-id keyring-secret example-token' }] });
    },
  });
  assert.equal(tools.list().length, 28);
  await assert.rejects(tools.call('execute_change'), /disabled/);
  assert.equal(lookups, 0);
  const result = await tools.call('getEnvironments');
  assert.doesNotMatch(JSON.stringify(result), /keyring-id|keyring-secret|example-token/);
  await tools.call('getBuilds');
  assert.equal(requests[0].client_id, 'keyring-id');
  assert.equal(requests[0].client_secret, 'keyring-secret');
  assert.equal(requests.length, 3);
  current = null;
  await assert.rejects(tools.call('getEnvironments'), /SAP request failed or was cancelled/);
  assert.equal(requests.length, 3);
  current = { clientId: 'rotated', secret: 'rotated-secret' };
  await tools.call('getDeployments');
  assert.equal(requests[3].client_id, 'rotated');
  assert.equal(requests.length, 5);
});

test('keyring metadata excludes credentials, binds the OAuth destination and masks lookup failures', async () => {
  const { keyringAttributes, keyringBackend, readKeyring, storeKeyring } = await import('../src/keyring.js');
  const profile = configure(env, readKeyring);
  const credentials = { clientId: env.SAP_CLIENT_ID, secret: env.SAP_CLIENT_SECRET };
  let stored;
  const linux = run => keyringBackend('linux', { run });
  await storeKeyring(profile, credentials, linux(async (args, input) => {
    assert(!args.join(' ').includes(credentials.clientId));
    assert(!args.join(' ').includes(credentials.secret));
    stored = input;
  }));
  const attrs = keyringAttributes(profile);
  for (const key of ['subscription', 'resource', 'tokenUrl']) {
    assert.notDeepEqual(attrs, keyringAttributes({ ...profile, [key]: 'changed' }));
  }
  assert.deepEqual(await readKeyring(profile, linux(async () => stored)), credentials);
  for (const payload of ['', 'bad secret', '{"clientId":"only"}', 'null']) {
    await assert.rejects(readKeyring(profile, linux(async () => payload)), /credentials unavailable/);
  }
  await assert.rejects(readKeyring(profile, linux(async () => { throw Error('bad secret'); })),
    error => !error.message.includes('bad secret') && error.message.includes('Linux Secret Service'));
});

test('operational profile blocks every sensitive API, proposal and write before keyring access', async () => {
  let lookups = 0;
  const tools = createReadOnlyTools({
    ...env, SAP_READ_OPERATIONS: sensitive.join(','), SAP_CHANGE_OPERATIONS: writes.join(','),
    SAP_DPI_TENANT_ID: 'tenant', SAP_ALLOW_BUILD_LOGS: 'true', SAP_ALLOW_SUBSCRIPTION_CHANGES: 'true',
  }, {
    keyring: () => { lookups++; throw new Error('unexpected keyring access'); },
    fetchFn: () => { throw new Error('unexpected network access'); },
  });
  assert.deepEqual(tools.list().map(t => t.name).sort(), [...expectedReads].sort());
  assert.equal(tools.list().length, 28);
  assert(tools.list().every(t => t.annotations.readOnlyHint && !t.annotations.destructiveHint));
  for (const name of [...sensitive, ...writes, ...writes.map(n => 'propose_' + n), 'execute_change']) {
    await assert.rejects(tools.call(name, {}), /disabled/);
  }
  assert.equal(lookups, 0);
  tools.close();
});

test('all operational tools route to GET and mask nested log links and property values', async () => {
  const requests = [];
  const tools = createReadOnlyTools(env, {
    keyring: () => ({ clientId: 'keyring-user', secret: 'keyring-secret' }),
    fetchFn: async (url, { method }) => {
      if (url === env.SAP_TOKEN_URL) return Response.json({ access_token: 'access-token', expires_in: 3600 });
      requests.push({ method, url });
      return Response.json({ stages: [{ logLink: 'hidden-link', status: 'DONE' }],
        properties: [{ key: 'example', value: 'hidden-value' }], certificate_key: 'hidden-key' });
    },
  });
  for (const name of publicReads.filter(n => n !== 'wait_for_build')) {
    const path = operations[name].path;
    const args = Object.fromEntries([...path.matchAll(/\{(\w+)\}/g)]
      .filter(([, key]) => key !== 'subscriptionCode').map(([, key]) => [key, 'example']));
    const result = await tools.call(name, args);
    assert.doesNotMatch(JSON.stringify(result), /hidden-/);
    assert.equal(result.data.stages[0].status, 'DONE');
    const route = path.replace('{subscriptionCode}', env.SAP_SUBSCRIPTION_CODE).replace(/\{\w+\}/g, 'example');
    assert.deepEqual(requests.at(-1), { method: 'GET', url: 'https://portalapi.commerce.ondemand.com/v2' + route });
  }
  assert.equal(requests.length, 27);
  tools.close();
});

test('build polling reports success and does not dispatch changes', async t => {
  let count = 0;
  const { call, requests } = fixture(t, {}, () => Response.json({
    subscriptionCode: 'shop-123', buildCode: 'build-1', buildStatus: ++count === 1 ? 'SUCCESS' : 'FAIL', percentage: 100,
  }));
  const result = await call('wait_for_build', { buildCode: 'build-1', timeoutSeconds: 5, intervalSeconds: 5 });
  assert.equal(result.state, 'terminal');
  assert.equal(result.progress.buildStatus, 'SUCCESS');
  assert.equal(result.checks, 1);
  assert.equal(requests[1].method, 'GET');
  assert.match(requests[1].url, /builds\/build-1\/progress$/);
  await assert.rejects(call('wait_for_build', { buildCode: 'build-1', intervalSeconds: 1 }), /Invalid input/);
});

test('build polling cancellation aborts an outstanding OAuth request', async t => {
  const { settings } = fixture(t);
  const tools = createTools(configure(settings), {
    audit: () => {},
    fetchFn: async () => new Promise(() => {}),
  });
  t.after(() => tools.close());
  const controller = new AbortController();
  const pending = tools.call('wait_for_build', { buildCode: 'build-1' }, controller.signal);
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});

test('build and deployment require independent approvals across the full workflow', async t => {
  const { call, requests } = fixture(t, {
    SAP_CHANGE_OPERATIONS: 'createBuild,createDeployment',
  }, (url, options) => {
    if (url.endsWith('/builds') && options.method === 'POST') {
      return Response.json({ code: 'release-1', status: 'SCHEDULED' }, { status: 201 });
    }
    if (url.endsWith('/builds/release-1/progress') && options.method === 'GET') {
      return Response.json({ subscriptionCode: 'shop-123', buildCode: 'release-1', buildStatus: 'SUCCESS', percentage: 100 });
    }
    if (url.endsWith('/deployments') && options.method === 'POST') {
      return Response.json({ code: 'deployment-1', status: 'SCHEDULED' }, { status: 201 });
    }
    return new Response(null, { status: 404 });
  });
  const build = await call('propose_createBuild', { body: { name: 'release', branch: 'main' } });
  assert.equal(requests.length, 0);
  const buildSignature = approval(build);
  const created = await call('execute_change', buildSignature);
  assert.equal(created.data.code, 'release-1');
  const polled = await call('wait_for_build', { buildCode: created.data.code });
  assert.equal(polled.progress.buildStatus, 'SUCCESS');
  const deploy = await call('propose_createDeployment', {
    body: { ...deployment.body, buildCode: created.data.code },
  });
  assert.equal(requests.filter(r => r.method === 'POST' && r.url.includes('/deployments')).length, 0);
  await assert.rejects(call('execute_change', { id: deploy.review.id, signature: buildSignature.signature }), /signature/);
  assert.equal((await call('execute_change', approval(deploy))).data.code, 'deployment-1');
  await assert.rejects(call('execute_change', buildSignature), /used/);
  assert.deepEqual(requests.map(r => r.method), ['POST', 'POST', 'GET', 'POST']);
});

test('build polling refuses progress for a different build or subscription', async t => {
  let response = { subscriptionCode: 'shop-123', buildCode: 'other', buildStatus: 'SUCCESS' };
  const { call } = fixture(t, {}, () => Response.json(response));
  await assert.rejects(call('wait_for_build', { buildCode: 'build-1' }), /unexpected build or subscription/);
  response = { subscriptionCode: 'other', buildCode: 'build-1', buildStatus: 'SUCCESS' };
  await assert.rejects(call('wait_for_build', { buildCode: 'build-1' }), /unexpected build or subscription/);
});

test('build polling reports failed and deleted builds as terminal without deploying', async t => {
  let status = 'FAIL';
  const { call, requests } = fixture(t, {}, () => Response.json({
    subscriptionCode: 'shop-123', buildCode: 'build-1', buildStatus: status, percentage: 40,
  }));
  for (status of ['FAIL', 'DELETED']) {
    const result = await call('wait_for_build', { buildCode: 'build-1' });
    assert.equal(result.state, 'terminal');
    assert.equal(result.progress.buildStatus, status);
  }
  assert.equal(requests.filter(r => r.url.includes('/deployments')).length, 0);
});

test('build polling times out while an OAuth request is stalled', async t => {
  const { settings } = fixture(t);
  const tools = createTools(configure(settings), {
    audit: () => {},
    fetchFn: async () => new Promise(() => {}),
  });
  t.after(() => tools.close());
  // Keep the event loop alive while AbortSignal.timeout's unref'ed timer fires.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const result = await tools.call('wait_for_build', {
      buildCode: 'build-1', timeoutSeconds: 5, intervalSeconds: 5,
    });
    assert.equal(result.state, 'timed_out');
    assert.equal(result.checks, 0);
    assert.equal(result.progress, null);
  } finally {
    clearInterval(keepAlive);
  }
});
