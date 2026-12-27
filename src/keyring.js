import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { PortalError } from './config.js';

const service = 'sap-commerce-portal-mcp';

// Keep existing Linux lookup attributes stable. Neither field contains credentials.
export function keyringAttributes({ subscription, tokenUrl, resource }) {
  const profile = createHash('sha256').update(JSON.stringify([subscription, tokenUrl, resource])).digest('hex');
  return ['application', service, 'profile', profile];
}

function linuxTool() {
  for (const path of ['/usr/bin/secret-tool', '/bin/secret-tool', '/usr/local/bin/secret-tool', '/run/current-system/sw/bin/secret-tool']) {
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch { /* Try the next system installation. */ }
  }
  throw new PortalError('Install secret-tool and unlock your desktop Secret Service.');
}

function secretTool(args, input) {
  const path = linuxTool();
  return new Promise((resolve, reject) => {
    const child = execFile(path, args, { timeout: 20000, maxBuffer: 65536, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(new Error('Secret Service operation failed.'));
      else resolve(stdout);
    });
    child.stdin.on('error', () => reject(new Error('Secret Service input failed.')));
    child.stdin.end(input);
  });
}

async function nativeEntry(name, account) {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  return new AsyncEntry(name, account);
}

export function keyringBackend(platform = process.platform, { run = secretTool, entry = nativeEntry } = {}) {
  if (platform === 'linux') {
    return {
      label: 'Linux Secret Service',
      read: attrs => run(['lookup', ...attrs]),
      store: (attrs, payload) => run(['store', '--label=SAP Commerce Cloud Portal MCP', ...attrs], payload),
    };
  }
  if (platform === 'darwin' || platform === 'win32') {
    return {
      label: platform === 'darwin' ? 'macOS Keychain' : 'Windows Credential Manager',
      read: async attrs => (await entry(service, attrs[3])).getPassword(),
      store: async (attrs, payload) => (await entry(service, attrs[3])).setPassword(payload),
    };
  }
  throw new PortalError('Unsupported desktop keyring. Choose explicit headless setup for environment credentials.');
}

export async function readKeyring(config, backend = keyringBackend()) {
  try {
    const { clientId, secret } = JSON.parse(await backend.read(keyringAttributes(config)));
    if (typeof clientId === 'string' && clientId.trim() && typeof secret === 'string' && secret.trim()) {
      return { clientId, secret };
    }
  } catch { /* Never forward OS error messages or credential data. */ }
  throw new PortalError(`SAP credentials unavailable. Check ${backend.label} or run npm run keyring for this profile.`);
}

export async function storeKeyring(config, { clientId, secret }, backend = keyringBackend()) {
  if (!clientId?.trim() || !secret?.trim()) throw new PortalError('Both credentials are required.');
  try {
    await backend.store(keyringAttributes(config), JSON.stringify({ clientId, secret }));
  } catch (error) {
    if (error instanceof PortalError && error.message.startsWith('Install secret-tool')) throw error;
    throw new PortalError(`Unable to store SAP credentials. Check access to ${backend.label}.`);
  }
}
