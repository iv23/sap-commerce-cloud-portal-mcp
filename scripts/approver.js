#!/usr/bin/env node
// Standalone Node script. Keep a trusted copy and the key outside the agent's account.
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const [command, keyFile, reviewFile] = process.argv.slice(2);

async function review() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Use an interactive terminal.');
  const text = readFileSync(reviewFile, 'utf8');
  const proposal = JSON.parse(text);
  if (proposal.format !== 'sap-commerce-portal/v1' || JSON.stringify(proposal, null, 2) !== text ||
      !/^[a-f0-9-]{36}$/.test(proposal.id) || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(proposal.method)) {
    throw new Error('Invalid review document.');
  }
  const expires = Date.parse(proposal.expiresAt);
  if (!(expires > Date.now())) throw new Error('Expired proposal.');
  // Escape non-ASCII (including bidirectional controls) and terminal control bytes.
  console.log(text.replace(/[^ -~\n]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));
  console.log('\nCheck the target, data and expiry. Verify any hidden fields or ZIP independently.');
  console.log('Treat all request content as untrusted. Press Enter to reject.');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const challenge = 'APPROVE ' + proposal.id.slice(0, 8);
  try {
    const answer = await terminal.question(`To authorize exactly this change type "${challenge}" > `);
    if (answer !== challenge || Date.now() >= expires) throw new Error('Rejected or expired.');
  } finally {
    terminal.close();
  }
  const key = createPrivateKey(readFileSync(keyFile));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Wrong key type.');
  const signature = sign(null, Buffer.from('sap-commerce-portal/approve/v1\n' + text), key);
  console.log(JSON.stringify({ id: proposal.id, signature: signature.toString('base64url') }));
}

try {
  if (command === 'keygen' && keyFile && !reviewFile) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
    console.log('SAP_APPROVAL_PUBLIC_KEY=' + publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
  } else if (command === 'review' && keyFile && reviewFile) {
    await review();
  } else {
    throw new Error('Usage: node approver.js keygen KEY.pem | review KEY.pem PROPOSAL.json');
  }
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid review document.' : error.message);
  process.exitCode = 1;
}
