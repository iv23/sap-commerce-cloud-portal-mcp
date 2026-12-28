import { validCode } from '../src/config.js';

// Reject malformed discovery responses instead of silently skipping environments.
export function discoveredCodes(data) {
  const rows = Array.isArray(data) ? data : data?.value;
  if (!Array.isArray(rows) || !rows.every(row => validCode(row?.code))) {
    throw new Error('SAP returned an invalid environment or service list.');
  }
  const codes = rows.map(row => row.code);
  if (new Set(codes).size !== codes.length) {
    throw new Error('SAP returned duplicate environment or service codes.');
  }
  return codes;
}
