import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadOnlyTools } from '../src/tools.js';
import { compileRules, filterProperties } from '../src/properties.js';

const env = {
  SAP_SUBSCRIPTION_CODE: 'shop-1', SAP_TOKEN_URL: 'https://issuer.test/oauth2/token', SAP_RESOURCE: 'urn:test',
  SAP_CLIENT_ID: 'ignored', SAP_CLIENT_SECRET: 'ignored', SAP_CHANGE_OPERATIONS: 'putProperty',
  SAP_ALLOW_SUBSCRIPTION_CHANGES: 'true', SAP_CHANGE_ENVIRONMENTS: 'p1',
};
const target = { environmentCode: 'd1', serviceCode: 'hcs_common' };
const key = 'storefront.wro4j.enabled';
const level = 'log4j2.logger.sync.level';
const record = value => ({ key: 'customer-properties', value });
const policy = { keys: { [key]: 'boolean', [level]: 'logLevel' }, denyNameFragments: [] };

function mockServer(t, response) {
  const requests = [];
  let lookups = 0;
  const tools = createReadOnlyTools(env, {
    keyring: () => {
      lookups++;
      return { clientId: 'test-id', secret: 'test-secret' };
    },
    fetchFn: async (url, { method }) => {
      if (url === env.SAP_TOKEN_URL) return Response.json({ access_token: 'test-token', expires_in: 3600 });
      requests.push([method, url]);
      return response();
    },
  });
  t.after(tools.close);
  return { ...tools, requests, lookups: () => lookups };
}

test('property reads use only the fixed block and return exact allowed typed fields across services', async t => {
  const api = mockServer(t, () => Response.json({
    ...record(['! private', 'some.secret=do-not-return', key + ' = true', level + ': WARN', 'unapproved=false'].join('\r\n')),
    metadata: 'must-not-return', flags: ['example'],
  }));
  for (const environmentCode of ['d1', 's1', 'p1', 'custom-env']) {
    for (const serviceCode of ['hcs_common','hcs_platform_backgroundProcessing','apache_ingress']) {
      const args = { environmentCode, serviceCode };
      const result = await api.call('getProperty', args);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), {
        status: 200, data: { properties: { [key]: 'true', [level]: 'WARN' }, filtered: true },
      });
      assert.deepEqual(api.requests.at(-1), ['GET',
        'https://portalapi.commerce.ondemand.com/v2/subscriptions/shop-1/environments/' +
        environmentCode + '/services/' + serviceCode + '/properties/customer-properties']);
    }
  }
  const one = await api.call('getProperty', { ...target, propertyCode: 'customer-properties', key });
  assert.deepEqual(Object.keys(one.data.properties), [key]);
});

test('rejects sensitive keys, other blocks, writes, extra parameters and other environments before keyring access', async t => {
  const api = mockServer(t, () => { throw new Error('Unexpected network access'); });
  for (const extra of [
    { propertyCode: 'initialpassword' }, { propertyCode: 'InitialPassword' }, { propertyCode: 'customer-properties/../initialpassword' },
    { environmentCode: '../q1' }, { serviceCode: '../hcs_common' }, { serviceCode: 'hcs_common%2fproperties' },
    { key: 'database.password' }, { key: 'unknown' }, { key: '*' }, { raw: true }, { body: {} },
  ]) await assert.rejects(api.call('getProperty', { ...target, ...extra }), /Invalid input/);
  for (const name of ['putProperty', 'propose_putProperty', 'execute_change']) {
    await assert.rejects(api.call(name, target), /disabled/);
  }
  assert.equal(api.lookups(), 0);
  assert.equal(api.requests.length, 0);
});

test('masked values do not leak duplicate entries, continuations, comments, substitutions or credentials', () => {
  for (const value of ['Bearer abc', 'https://example.test', 'true # hidden', '${password}', 'true\n' + key + '=false',
                       'true\\\nmore', 'true', 'encoded-string', 'TRUE:password']) {
    const result = filterProperties(record(key + '=' + value), key, ['true']);
    assert.equal(result.properties[key], '[redacted]');
  }
  const input = 'private=\\\n' + key + '=true\n# ' + level + '=INFO\nunknown=secret';
  assert.equal(Object.keys(filterProperties(record(input), undefined, []).properties).length, 0);
  assert.equal(filterProperties(record(key + '=true\n' + key + '=false'), key, []).properties[key], '[redacted]');
});

test('invalid or sensitive SAP payloads fail closed and errors never include the block', async t => {
  for (const data of [null, ['private'], { key: 'initialpassword', value: 'private' }, record({ a: 'private' }),
                      { ...record(key + '=true'), flags: ['CONFIDENTIAL'] }]) {
    assert.throws(() => filterProperties(data, undefined, []), /No values returned/);
  }
  const api = mockServer(t, () => new Response('raw-block-secret', { status: 403 }));
  await assert.rejects(api.call('getProperty', target), error => error.message === 'SAP returned HTTP 403.');
});

test('sensitive names and operator denial fragments take priority over allowlisting', () => {
  const keys = { ...policy.keys, 'customer.api-Key': 'boolean', 'my.PASS_word': 'boolean', 'db.secret': 'boolean' };
  const rules = compileRules({ keys, denyNameFragments: ['StoreFront-Wro4j'] });
  assert.deepEqual([...rules.keys()], [level]);
  assert.throws(() => compileRules({ keys: { demo: 'raw' }, denyNameFragments: [] }));
  assert.throws(() => compileRules({ keys, denyNameFragments: ['*'] }));
});

test('umbrella patterns block secrets, accounts, emails, URLs and internal identifiers', () => {
  const blocked = [
    // A. Secrets & keys
    'store.pass', 'service.client.pw', 'token.encryption-key', 'token.signature-key',
    // B. Client IDs, usernames & accounts
    'service.username', 'service.user', 'app.default.login', 'dir.principals',
    'storage.account.name', 'vendor.appId', 'pay.merchantID', 'pay.serialNumber',
    // C. Emails & mailboxes
    'notify.email', 'support.mailbox', 'mail.from',
    // D. URLs, hosts & endpoints
    'backend.url', 'auth.uri', 'api.hostname', 'smtp.server', 'oauth.scopes', 'site.https',
    // E. Internal identifiers & mappings
    'dir.root.dn', 'cert.alias', 'store.location', 'store.fileName',
    'oauth.kid', 'sso.metadata.location', 'id.group.map', 'erp.mandt', 'erp.senderport',
    'filter.Content-Security-Policy', 'csrf.allowed.url.patterns',
  ];
  const keys = Object.fromEntries([...blocked.map(name => [name, 'boolean']), [level, 'logLevel']]);
  assert.deepEqual([...compileRules({ keys, denyNameFragments: [] }).keys()], [level]);
});

test('allowProperties enables filtered getProperty in env-var mode while blocking sensitive data', async t => {
  const tools = createReadOnlyTools({ ...env, SAP_CLIENT_ID: 'env-id', SAP_CLIENT_SECRET: 'env-secret' }, {
    allowProperties: true,
    fetchFn: async url => Response.json(url === env.SAP_TOKEN_URL
      ? { access_token: 'test-token', expires_in: 3600 }
      : record(['some.secret=nope', key + '=true', 'unknown.key=hidden'].join('\n'))),
  });
  t.after(tools.close);
  assert.equal(tools.list().length, 28);
  assert(tools.list().some(tool => tool.name === 'getProperty' && tool.annotations.readOnlyHint));
  const res = await tools.call('getProperty', target);
  assert.deepEqual(JSON.parse(JSON.stringify(res)), {
    status: 200, data: { properties: { [key]: 'true' }, filtered: true },
  });
  await assert.rejects(tools.call('getProperty', { ...target, propertyCode: 'initialpassword' }), /Invalid input/);
  await assert.rejects(tools.call('putProperty', target), /disabled/);
});
