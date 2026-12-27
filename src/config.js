import { createPublicKey } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import catalog from './catalog.json' with { type: 'json' };

export const operations = catalog.operations;
export const codePattern = '^[A-Za-z0-9_-][A-Za-z0-9_.~-]{0,254}$';
export const validCode = value => typeof value === 'string' && new RegExp(codePattern).test(value);
export class PortalError extends Error {}

function required(env, key) {
  if (!env[key]?.trim()) throw new Error(`Missing ${key}`);
  return env[key];
}

function flag(env, key) {
  if (!['true', 'false', undefined].includes(env[key])) throw new Error(`Invalid ${key}`);
  return env[key] === 'true';
}

function list(value) {
  return new Set((value || '').split(',').map(item => item.trim()).filter(Boolean));
}

function httpsUrl(value, key) {
  let url;
  try { url = new URL(value); } catch { /* Reject below without logging secrets. */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error(`${key} must be an HTTPS URL without credentials, query or fragment`);
  }
  return url;
}

// New write operations must be explicitly classified before they can be enabled.
const subscriptionChanges = new Set([
  'createBuild', 'deleteBuild', 'createCertificate', 'deleteCertificate',
  'createStaticFileSet', 'deleteStaticFileSet', 'createUserRoleAssignment',
  'updateUserRoleAssignment', 'deleteUserRoleAssignment',
]);

export function scopeOf(name) {
  if (subscriptionChanges.has(name)) return 'subscription';
  if (operations[name].path.includes('{environmentCode}') || name === 'createDeployment') return 'environment';
  if (operations[name].path.includes('{deploymentCode}')) return 'deployment';
  throw new Error(`Unclassified change operation ${name}`);
}

export function configure(env, credentialProvider) {
  const subscription = required(env, 'SAP_SUBSCRIPTION_CODE');
  if (!validCode(subscription)) throw new Error('Invalid SAP_SUBSCRIPTION_CODE');
  const base = httpsUrl(env.SAP_API_BASE || 'https://portalapi.commerce.ondemand.com/v2', 'SAP_API_BASE');
  if (!/^\/v2\/?$/.test(base.pathname)) throw new Error('SAP_API_BASE must end in /v2');
  const config = {
    subscription, base: base.origin + '/v2',
    tokenUrl: httpsUrl(required(env, 'SAP_TOKEN_URL'), 'SAP_TOKEN_URL').href,
    resource: required(env, 'SAP_RESOURCE'),
    tenant: env.SAP_DPI_TENANT_ID,
    allowLogs: flag(env, 'SAP_ALLOW_BUILD_LOGS'),
    reads: env.SAP_READ_OPERATIONS === undefined ? null : list(env.SAP_READ_OPERATIONS),
    changes: list(env.SAP_CHANGE_OPERATIONS),
    environments: list(env.SAP_CHANGE_ENVIRONMENTS),
    subscriptionChanges: flag(env, 'SAP_ALLOW_SUBSCRIPTION_CHANGES'),
    lifetime: Number(env.SAP_APPROVAL_TTL_SECONDS || 300),
  };
  if (credentialProvider) {
    config.credentials = () => credentialProvider(config);
  } else {
    const clientId = required(env, 'SAP_CLIENT_ID');
    const secret = required(env, 'SAP_CLIENT_SECRET');
    config.credentials = () => ({ clientId, secret });
  }
  if (config.tenant && !validCode(config.tenant)) throw new Error('Invalid SAP_DPI_TENANT_ID');
  if (!Number.isInteger(config.lifetime) || config.lifetime < 30 || config.lifetime > 900) {
    throw new Error('SAP_APPROVAL_TTL_SECONDS must be 30–900');
  }
  if (![...config.environments].every(validCode)) throw new Error('Invalid SAP_CHANGE_ENVIRONMENTS');
  for (const name of config.reads ?? []) {
    if (!Object.hasOwn(operations, name) || operations[name].method !== 'GET') {
      throw new Error('Unknown read in SAP_READ_OPERATIONS');
    }
  }
  for (const name of config.changes) {
    if (!Object.hasOwn(operations, name) || operations[name].method === 'GET') {
      throw new Error('Unknown change in SAP_CHANGE_OPERATIONS');
    }
    if (scopeOf(name) === 'subscription' ? !config.subscriptionChanges : !config.environments.size) {
      throw new Error(`Missing explicit ${scopeOf(name) === 'subscription' ? 'subscription permission' : 'environment list'} for ${name}`);
    }
    if (operations[name].body?.properties?.environments && !config.environments.size) {
      throw new Error('Role assignments require SAP_CHANGE_ENVIRONMENTS');
    }
  }
  if (config.changes.size) {
    config.directory = required(env, 'SAP_APPROVAL_DIR');
    if (!isAbsolute(config.directory) || !statSync(config.directory).isDirectory()) {
      throw new Error('SAP_APPROVAL_DIR must be an existing absolute directory');
    }
    const der = Buffer.from(required(env, 'SAP_APPROVAL_PUBLIC_KEY'), 'base64');
    config.key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (config.key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 approval key');
  }
  return config;
}
