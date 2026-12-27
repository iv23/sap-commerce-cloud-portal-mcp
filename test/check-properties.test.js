import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoveredCodes } from '../scripts/check-properties-lib.js';

test('diagnostics use environment and service codes returned by SAP', () => {
  assert.deepEqual(discoveredCodes({ value: [{ code: 'test-east' }, { code: 'prod2' }] }), ['test-east', 'prod2']);
  assert.deepEqual(discoveredCodes([{ code: 'svc_api' }]), ['svc_api']);
  assert.deepEqual(discoveredCodes({ value: [] }), []);
});

test('diagnostics reject malformed, unsafe or duplicate codes', () => {
  for (const value of [null, {}, { value: [null] }, { value: [{ code: '../prod' }] },
    { value: [{ code: 'dev' }, { code: 'dev' }] }]) {
    assert.throws(() => discoveredCodes(value));
  }
});
