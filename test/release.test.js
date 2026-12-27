import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('registry metadata matches the application version and image ownership label', () => {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
  const pkg = read('../package.json');
  const lock = read('../package-lock.json');
  const registry = read('../server.json');
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.equal(pkg.version, lock.version);
  assert.equal(pkg.version, lock.packages[''].version);
  assert.equal(pkg.version, registry.version);
  assert.equal(registry.packages[0].identifier, 'ghcr.io/iv23/sap-commerce-cloud-portal:' + pkg.version);
  assert(dockerfile.includes('LABEL io.modelcontextprotocol.server.name="' + registry.name + '"'));
  const secrets = registry.packages[0].environmentVariables.filter(v => v.isSecret).map(v => v.name).sort();
  assert.deepEqual(secrets, ['SAP_CLIENT_ID', 'SAP_CLIENT_SECRET']);
});
