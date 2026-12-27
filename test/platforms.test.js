import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'smol-toml';
import { makeServer, options, registration, saveRegistration } from '../scripts/registration.js';
import { keyringBackend, readKeyring, storeKeyring } from '../src/keyring.js';

const site = { subscription: 'demo', tokenUrl: 'https://issuer.example/token', resource: 'urn:test' };
const credentials = { clientId: 'mock-id', secret: 'mock-password-!$<>' };
const input = {
  SAP_SUBSCRIPTION_CODE: site.subscription, SAP_TOKEN_URL: site.tokenUrl, SAP_RESOURCE: site.resource,
  SAP_CHANGE_OPERATIONS: 'deleteBuild', SAP_CLIENT_ID: credentials.clientId, SAP_CLIENT_SECRET: credentials.secret,
};

for (const [platform, label] of [['darwin', 'macOS Keychain'], ['win32', 'Windows Credential Manager']]) {
  test(platform + ' uses the OS store with isolated profile IDs and no credentials in metadata', async () => {
    const records = new Map();
    const backend = keyringBackend(platform, {
      entry: async (service, account) => {
        assert.equal(service, 'sap-commerce-portal-mcp');
        assert.match(account, /^[a-f0-9]{64}$/);
        return {
          getPassword: async () => records.get(account) ?? null,
          setPassword: async value => records.set(account, value),
        };
      },
    });
    assert.equal(backend.label, label);
    await storeKeyring(site, credentials, backend);
    assert.deepEqual(await readKeyring(site, backend), credentials);
    for (const field of Object.keys(site)) {
      await assert.rejects(readKeyring({ ...site, [field]: 'changed' }, backend), /unavailable/);
    }
    await storeKeyring(site, { ...credentials, secret: 'rotated' }, backend);
    assert.equal(records.size, 1);
    assert.equal((await readKeyring(site, backend)).secret, 'rotated');
    const locked = keyringBackend(platform, { entry: async () => { throw new Error(credentials.secret); } });
    await assert.rejects(readKeyring(site, locked), err => !err.message.includes(credentials.secret));
    await assert.rejects(storeKeyring(site, credentials, locked), err => !err.message.includes(credentials.secret));
  });
}

function tempFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-codex-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'config.toml');
}

test('profiles coexist and setup preserves comments, unrelated settings and existing registrations', t => {
  const file = tempFile(t);
  const old = '# local settings\n[mcp_servers.other]\ncommand = "other"\n';
  writeFileSync(file, old);
  const { name } = options([]);
  const desktop = makeServer(input);
  const other = options(['--profile','sandbox','--headless']);
  const headless = makeServer({ ...input, SAP_SUBSCRIPTION_CODE: 'second' }, other);
  assert.equal(saveRegistration(name, desktop, file), true);
  assert.equal(saveRegistration(name, desktop, file), false);
  assert.equal(saveRegistration(other.name, headless, file), true);
  assert.equal(registration(name, file).enabled_tools.length, 28);
  assert.equal(registration(other.name, file).enabled_tools.length, 27);
  assert(!registration(other.name, file).enabled_tools.includes('getProperty'));
  assert.deepEqual(headless.env_vars, ['SAP_CLIENT_ID', 'SAP_CLIENT_SECRET']);
  const contents = readFileSync(file, 'utf8');
  assert(contents.startsWith(old));
  assert.doesNotMatch(contents, /mock-id|mock-password|deleteBuild|SAP_CHANGE/);
  assert.throws(() => saveRegistration(name, headless, file), /different settings/);
  assert.equal(readFileSync(file, 'utf8'), contents);
  writeFileSync(file, contents.replace('getEnvironments','execute_change'));
  assert.throws(() => registration(name, file), /Unexpected/);
});

test('desktop TOML works with Windows and Unix paths, spaces and Linux-only D-Bus variables', t => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const file = tempFile(t);
    const node = platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : '/opt/node/bin/node';
    const script = platform === 'win32' ? 'C:\\SAP Demo\\src\\main.js' : '/opt/SAP Demo/src/main.js';
    const server = makeServer(input, { platform, node, script });
    saveRegistration('sap', server, file);
    const parsed = parse(readFileSync(file, 'utf8')).mcp_servers.sap;
    assert.deepEqual(parsed.args, [script, '--read-only', '--keyring']);
    assert.equal(parsed.command, node);
    assert.deepEqual(parsed.env_vars, platform === 'linux' ? ['DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR'] : []);
  }
});

test('unsafe settings, malformed files and unsupported platforms fail closed', t => {
  assert.throws(() => options(['--profile', '../other']));
  assert.throws(() => options(['--profile', 'a\n[mcp_servers.evil]']));
  assert.throws(() => makeServer({ ...input, SAP_TOKEN_URL: 'http://issuer.example' }));
  assert.throws(() => makeServer({ ...input, SAP_RESOURCE: 'test\nnext' }));
  assert.throws(() => keyringBackend('other'), /Unsupported/);
  const file = tempFile(t);
  writeFileSync(file, 'invalid = [');
  assert.throws(() => saveRegistration('sap', makeServer(input), file), /Cannot parse/);
  assert.equal(readFileSync(file, 'utf8'), 'invalid = [');
});
