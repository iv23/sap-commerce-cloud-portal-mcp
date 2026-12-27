import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { configure, PortalError } from '../src/config.js';
import { keyringBackend, readKeyring, storeKeyring } from '../src/keyring.js';
import { current, makeServer, options, registration, saveRegistration } from './registration.js';

async function setup(rotate) {
  const { name, headless } = options();
  const existing = current(name);
  if (rotate && !existing) throw new PortalError('Run npm run setup before rotating credentials.');
  if (existing && registration(name).headless !== headless) {
    throw new PortalError('Profile uses a different credential source. Use another --profile NAME.');
  }
  if (rotate && headless) throw new PortalError('Rotate headless secrets in your environment provider.');
  if (existing && !rotate) {
    console.log('Keeping the existing profile and credentials for', name);
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new PortalError('Run setup in an interactive terminal.');
  const backend = headless ? null : keyringBackend();
  console.log('Configuring', name, 'with', backend?.label ?? 'explicit environment credentials');
  // Discard redraws during secret prompts. No input history or secret arguments.
  let hidden = false;
  const output = new Writable({ write(chunk, encoding, done) {
    if (!hidden) process.stdout.write(chunk, encoding);
    done();
  } });
  const terminal = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  terminal.on('SIGINT', () => { terminal.close(); process.exit(130); });
  async function ask(label, mask = false) {
    hidden = mask;
    process.stdout.write(label + (mask ? ' (hidden) > ' : ' > '));
    const answer = await terminal.question('');
    if (mask) process.stdout.write('\n');
    hidden = false;
    return mask ? answer : answer.trim();
  }
  try {
    const server = existing ?? makeServer({
      SAP_SUBSCRIPTION_CODE: await ask('SAP subscription code'),
      SAP_TOKEN_URL: await ask('SAP HTTPS token endpoint'),
      SAP_RESOURCE: await ask('SAP OAuth resource'),
    }, { headless });
    const config = configure(server.env, readKeyring);
    console.log('Review the SAP token endpoint', config.tokenUrl);
    console.log('Subscription', config.subscription);
    if (headless) {
      if (await ask('Type YES to register this read-only profile') !== 'YES') throw new PortalError('Setup cancelled.');
    } else {
      if (await ask('Type YES to save or replace the credentials for this SAP connection') !== 'YES') {
        throw new PortalError('Setup cancelled.');
      }
      const clientId = await ask('SAP client ID', true);
      const secret = await ask('SAP client secret', true);
      await storeKeyring(config, { clientId, secret }, backend);
      console.log('Credentials saved in', backend.label);
    }
    saveRegistration(name, server);
    console.log('Registered', name, 'in .codex/config.toml');
  } finally {
    terminal.close();
  }
}

export async function runSetup(rotate = false) {
  try {
    await setup(rotate);
    await import('./check-read-only.js');
  } catch (error) {
    console.error(error instanceof PortalError ? error.message : 'Setup failed. Check your profile, project file permissions and installed dependencies.');
    process.exitCode = 1;
  }
}
