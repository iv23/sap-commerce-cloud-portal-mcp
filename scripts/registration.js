import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { parse, stringify } from 'smol-toml';
import operationalReads from '../src/operational-reads.json' with { type: 'json' };
import { configure, PortalError } from '../src/config.js';

const main = fileURLToPath(new URL('../src/main.js', import.meta.url));
export const projectFile = fileURLToPath(new URL('../.codex/config.toml', import.meta.url));
const metadata = ['SAP_SUBSCRIPTION_CODE', 'SAP_TOKEN_URL', 'SAP_RESOURCE'];

export function options(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    profile: { type: 'string', default: 'default' }, headless: { type: 'boolean', default: false },
  } });
  if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(values.profile)) {
    throw new PortalError('Use a profile of 1–24 lowercase letters, numbers or hyphens.');
  }
  const name = 'sap-commerce-portal' + (values.profile === 'default' ? '' : '-' + values.profile);
  return { ...values, name };
}

export function makeServer(input, { headless = false, platform = process.platform, node = process.execPath, script = main } = {}) {
  const env = Object.fromEntries(metadata.map(key => [key, input?.[key]]));
  if (Object.values(env).some(v => typeof v !== 'string' || /[\x00-\x1f\x7f]/.test(v))) {
    throw new PortalError('Missing or invalid subscription, token URL or resource.');
  }
  // Validate before asking for secrets. Only non-secret settings are serialized.
  try { configure(env, () => {}); }
  catch { throw new PortalError('Check the subscription code, HTTPS token URL and resource.'); }
  const desktopVars = platform === 'linux' ? ['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR'] : [];
  return {
    command: node,
    args: [script, '--read-only', ...(headless ? [] : ['--keyring'])],
    enabled_tools: headless ? operationalReads.filter(n => n !== 'getProperty') : operationalReads,
    env_vars: headless ? ['SAP_CLIENT_ID', 'SAP_CLIENT_SECRET'] : desktopVars,
    env,
  };
}

function readText(file) {
  const dir = dirname(file);
  if ((existsSync(dir) && lstatSync(dir).isSymbolicLink()) || (existsSync(file) && !lstatSync(file).isFile())) {
    throw new PortalError('Use a regular project .codex/config.toml file.');
  }
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

function settings(text) {
  try { return structuredClone(parse(text)); }
  catch { throw new PortalError('Cannot parse .codex/config.toml. Check the existing TOML.'); }
}

export function current(name, file = projectFile) {
  return settings(readText(file)).mcp_servers?.[name];
}

export function saveRegistration(name, server, file = projectFile) {
  const before = readText(file);
  const existing = settings(before).mcp_servers?.[name];
  if (existing) {
    if (isDeepStrictEqual(existing, server)) return false;
    throw new PortalError('Profile already exists with different settings. Use --profile NAME or review .codex/config.toml.');
  }
  // Append only. Preserve other projects, settings, whitespace and comments.
  const after = before + (before ? '\n\n' : '') + stringify({ mcp_servers: { [name]: server } });
  if (!isDeepStrictEqual(settings(after).mcp_servers?.[name], server)) {
    throw new PortalError('Cannot safely add this profile to the existing project TOML.');
  }
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, 'sap-' + randomUUID() + '.tmp');
  writeFileSync(temp, after, { flag: 'wx', mode: 0o600 });
  if (readText(file) !== before) throw new PortalError('Config changed during setup. Retry.');
  renameSync(temp, file);
  return true;
}

// Read project TOML directly. No dependency on shell-specific codex.cmd shims.
export function registration(name = options().name, file = projectFile) {
  const server = current(name, file);
  if (!server) throw new PortalError('Missing project MCP registration. Run npm run setup for this profile.');
  const headless = !server.args?.includes('--keyring');
  const expected = makeServer(server.env, { headless });
  if (!isDeepStrictEqual(server, expected)) {
    throw new PortalError('Unexpected project MCP configuration. Verify the Node path, arguments and read-only tool list.');
  }
  return { transport: server, enabled_tools: server.enabled_tools, headless };
}
