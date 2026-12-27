import policy from './property-policy.json' with { type: 'json' };
import { PortalError, validCode } from './config.js';

const environments = ['d1', 's1', 'p1'];
const block = 'customer-properties';
const compact = name => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const sensitive = /password|passwd|passphrase|pwd|secret|credential|accesskey|apikey|privatekey|publickey|signingkey|encryptionkey|signaturekey|clientid|clientkey|clientpw|clientus|username|userid|principal|accountname|appid|merchantid|serialnumber|entityid|containerid|containername|auth|token|certificate|keystore|truststore|salt|encrypt|sessionid|cookie|connectionstring|jdbc|bearer|security|signature|email|mailbox|hostname|redirect|endpoint|rootdn|groupmap|usergroup|sendername|senderport|receiverport|contentsecuritypolicy|allowedurl|metadata|filename|csrf|xss|mandt/;
const sensitiveSegment = /(?:^|[._-])(?:pass|pw|user|login|mail|url|uri|host|server|http|https|scopes?|dn|kid|alias|location)(?:$|[._-])/;
const formats = {
  boolean: /^(?:true|false)$/i,
  logLevel: /^(?:all|trace|debug|info|warn|error|fatal|off)$/i,
};

export function compileRules({ keys, denyNameFragments }) {
  const deny = denyNameFragments.map(fragment => {
    const normalized = compact(fragment);
    if (!normalized) throw new Error('Empty property denial pattern.');
    return normalized;
  });
  const rules = new Map();
  for (const [key, type] of Object.entries(keys)) {
    const name = compact(key);
    if (!validCode(key) || !Object.hasOwn(formats, type)) throw new Error('Invalid property policy.');
    if (sensitive.test(name) || sensitiveSegment.test(key.toLowerCase()) || deny.some(part => name.includes(part))) continue;
    rules.set(key, formats[type]);
  }
  return rules;
}

const rules = compileRules(policy);
export const propertySchema = {
  type: 'object', additionalProperties: false, required: ['environmentCode', 'serviceCode'],
  properties: {
    environmentCode: { type: 'string', enum: environments },
    serviceCode: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,255}$' },
    propertyCode: { type: 'string', enum: [block], description: 'Only the customer-properties block is available.' },
    ...(rules.size ? { key: { type: 'string', enum: [...rules.keys()], description: 'Omit to show all permitted settings.' } } : {}),
  },
};

// SAP returns a whole properties file. Never pass the file, comments, flags,
// unknown keys or server-supplied metadata through to an MCP response.
export function filterProperties(record, key, secrets) {
  if (record?.key !== block || typeof record.value !== 'string') {
    throw new PortalError('Unexpected SAP property format. No values returned.');
  }
  if (record.flags != null && (!Array.isArray(record.flags) || record.flags.some(flag =>
    typeof flag !== 'string' || /sensitive|secret|private|secure|encrypt|confidential|protected|masked/i.test(flag)))) {
    throw new PortalError('Protected SAP property block. No values returned.');
  }
  const properties = Object.create(null);
  let continued = false;
  for (const line of record.value.split(/\r\n?|\n/)) {
    if (!continued && /^[ \t\f]*[#!]/.test(line)) continue;
    const skip = continued;
    let i = line.length;
    while (i && line[i - 1] === '\\') i--;
    continued = (line.length - i) % 2 === 1;
    if (skip) continue;
    const match = /^[ \t\f]*([A-Za-z0-9_.~-]+)[ \t\f]*[=:](.*)$/s.exec(line);
    if (!match) continue;
    const name = match[1];
    if ((key && key !== name) || !rules.has(name)) continue;
    const value = match[2].trim();
    const masked = continued || Object.hasOwn(properties, name) || !rules.get(name).test(value)
      || secrets.some(secret => value.includes(secret));
    properties[name] = masked ? '[redacted]' : value;
  }
  return { properties, filtered: true };
}
