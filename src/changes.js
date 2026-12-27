import { createHash, randomUUID, verify } from 'node:crypto';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { PortalError, scopeOf, validCode } from './config.js';
import { prepare } from './portal.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const domain = 'sap-commerce-portal/approve/v1\n';

function preview(request) {
  const body = structuredClone(request.body);
  if (body && request.name === 'createStaticFileSet') {
    const zip = Buffer.from(body.file, 'base64');
    body.file = { bytes: zip.length, sha256: digest(zip) };
  }
  if (body?.certificateKey && request.name === 'createCertificate') body.certificateKey = '[redacted]';
  if (body?.customBuildSecrets && request.name === 'createBuild') {
    body.customBuildSecrets = Object.fromEntries(Object.keys(body.customBuildSecrets).map(k => [k, '[redacted]']));
  }
  if (request.name === 'putProperty') body.value = '[redacted]';
  return body;
}

function warning(request) {
  if (request.body?.databaseUpdateMode === 'INITIALIZE') return 'DATABASE INITIALIZATION can destroy existing data.';
  if (request.name === 'createDatarestore') return 'RESTORE can overwrite data in the target environment.';
  if (request.method === 'DELETE') return 'DELETE may permanently remove a resource or access.';
  if (request.name.includes('RoleAssignment')) return 'This can change access across the subscription.';
  return 'This sends a real change to SAP. Review all fields and any hidden material independently.';
}

export class Changes {
  #pending = new Map();

  constructor(config, portal, audit) {
    this.config = config;
    this.portal = portal;
    this.audit = audit;
  }

  #forget(id) {
    const entry = this.#pending.get(id);
    if (!entry) return;
    this.#pending.delete(id);
    clearTimeout(entry.timer);
    try { unlinkSync(entry.file); } catch { this.audit({ event: 'review_cleanup_failed', id }); }
  }

  close() {
    for (const id of this.#pending.keys()) this.#forget(id);
  }

  async #target(name, args, signal) {
    const scope = scopeOf(name);
    if (scope === 'subscription') {
      if (!this.config.subscriptionChanges) throw new PortalError('Subscription changes are disabled.');
      const targets = args.body?.environments;
      if (targets && (!targets.length || targets.some(code => !this.config.environments.has(code)))) {
        throw new PortalError('Role assignment must specify allowed environments.');
      }
      return null;
    }
    let environment = args.environmentCode ?? args.body?.environmentCode;
    if (name === 'createDatarestore' && args.body.sourceEnvironmentCode !== undefined &&
        !this.config.environments.has(args.body.sourceEnvironmentCode)) {
      throw new PortalError('Restore source environment is not allowed.');
    }
    if (scope === 'deployment') {
      const lookup = prepare(this.config, 'getDeployment', { deploymentCode: args.deploymentCode });
      const { data } = await this.portal.send(lookup, { signal });
      if (!data || data.code !== args.deploymentCode || data.subscriptionCode !== this.config.subscription) {
        throw new PortalError('Could not verify the deployment target.');
      }
      environment = data.environmentCode;
    }
    if (!validCode(environment) || !this.config.environments.has(environment)) {
      throw new PortalError('Environment is not allowed for changes.');
    }
    return environment;
  }

  async propose(name, args, signal) {
    if (!this.config.changes.has(name)) throw new PortalError('Change disabled.');
    const request = prepare(this.config, name, args);
    const environment = await this.#target(name, args, signal);
    if (this.#pending.size >= 16) throw new PortalError('Too many pending changes.');
    const id = randomUUID();
    const expires = Date.now() + this.config.lifetime * 1000;
    const serialized = JSON.stringify(request);
    const review = {
      format: 'sap-commerce-portal/v1', id, expiresAt: new Date(expires).toISOString(),
      subscription: this.config.subscription,
      scope: environment === null ? 'ENTIRE SUBSCRIPTION' : 'ENVIRONMENT',
      environment, operation: name, warning: warning(request),
      method: request.method, url: request.url, contentType: request.media,
      body: preview(request), requestSha256: digest(serialized),
    };
    const document = JSON.stringify(review, null, 2);
    const file = join(this.config.directory, id + '.json');
    writeFileSync(file, document, { flag: 'wx', mode: 0o600 });
    const timer = setTimeout(() => {
      this.#forget(id);
      this.audit({ event: 'expired', id });
    }, this.config.lifetime * 1000).unref();
    this.#pending.set(id, { file, timer, expires, document, serialized, environment, deploymentCode: args.deploymentCode });
    this.audit({ event: 'proposed', id, name, environment });
    return { state: 'awaiting_human_signature', review, file };
  }

  async execute({ id, signature }, signal) {
    const entry = this.#pending.get(id);
    if (!entry || entry.expires <= Date.now()) {
      this.#forget(id);
      throw new PortalError('Unknown, used or expired change.');
    }
    if (!verify(null, Buffer.from(domain + entry.document), this.config.key, Buffer.from(signature, 'base64url'))) {
      this.audit({ event: 'invalid_signature', id });
      throw new PortalError('Human approval signature required.');
    }
    // Consume synchronously before any await, including target resolution and token refresh.
    this.#forget(id);
    const request = JSON.parse(entry.serialized);
    const event = { id, name: request.name, environment: entry.environment };
    this.audit({ event: 'approved', ...event });
    try {
      if (scopeOf(request.name) === 'deployment') {
        const current = await this.#target(request.name, { deploymentCode: entry.deploymentCode }, signal);
        if (current !== entry.environment) throw new PortalError('Deployment target changed. Propose again.');
      }
      const result = await this.portal.send(request, { expires: entry.expires, signal });
      this.audit({ event: 'sent', ...event, status: result.status });
      return result;
    } catch (error) {
      this.audit({ event: 'failed', ...event });
      throw error;
    }
  }
}
