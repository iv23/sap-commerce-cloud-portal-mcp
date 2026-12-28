import { setTimeout as delay } from 'node:timers/promises';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import operationalReads from './operational-reads.json' with { type: 'json' };
import { propertySchema } from './properties.js';
import { Changes } from './changes.js';
import { codePattern, configure, operations, PortalError } from './config.js';
import { Portal, prepare } from './portal.js';

const object = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });

function inputSchema(op) {
  if (op === operations.getProperty) return propertySchema;
  const fields = {};
  for (const [, key] of op.path.matchAll(/\{(\w+)\}/g)) {
    if (key !== 'subscriptionCode') fields[key] = { type: 'string', pattern: codePattern };
  }
  if (op.body) fields.body = op.body;
  const required = Object.keys(fields);
  if (op.query) fields.query = object(op.query, []);
  return object(fields, required);
}

// Forward only connection settings. Keyring mode ignores environment credentials.
export function createReadOnlyTools(env, { keyring, allowProperties = false, ...options } = {}) {
  // New SAP operations stay disabled until explicitly reviewed.
  const enableProperties = Boolean(keyring || allowProperties);
  const names = enableProperties ? operationalReads : operationalReads.filter(name => name !== 'getProperty');
  const fields = ['SAP_SUBSCRIPTION_CODE', 'SAP_TOKEN_URL', 'SAP_RESOURCE'];
  if (!keyring) fields.push('SAP_CLIENT_ID', 'SAP_CLIENT_SECRET');
  const missing = fields.filter(key => !env[key]?.trim());
  if (missing.length) {
    return {
      list: () => names.map(name => ({
        name, description: 'Read SAP Commerce Cloud. GET ' + operations[name].path,
        inputSchema: inputSchema(operations[name]),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      })),
      async call(name) {
        if (!names.includes(name)) throw new PortalError('Unknown or disabled tool.');
        throw new PortalError('Set these environment variables before starting Codex: ' + missing.join(', '));
      },
      close() {},
    };
  }
  const credentials = Object.fromEntries(fields.map(key => [key, env[key]]));
  const config = configure({ ...credentials, SAP_READ_OPERATIONS: names.join(',') }, keyring);
  config.filteredProperties = enableProperties;
  return createTools(config, options);
}

function checkTree(value, depth = 0) {
  if (depth > 30) throw new PortalError('Request is too deeply nested.');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new PortalError('Reserved key.');
    checkTree(child, depth + 1);
  }
}

function checkBody(name, args) {
  const body = args.body;
  if (!body) return;
  if (!Object.keys(body).length) throw new PortalError('Empty change body.');
  if (name === 'putProperty' && args.propertyCode !== body.key) {
    throw new PortalError('The property key must match propertyCode.');
  }
  if (name === 'createStaticFileSet') {
    const bytes = Buffer.from(body.file, 'base64');
    if (bytes.toString('base64') !== body.file || bytes.toString('hex', 0, 4) !== '504b0304') {
      throw new PortalError('Expected a base64-encoded ZIP file.');
    }
  }
}

export function createTools(config, { fetchFn, audit = event => console.error(JSON.stringify({
  time: new Date().toISOString(), subscription: config.subscription, ...event,
})) } = {}) {
  const portal = new Portal(config, fetchFn);
  const changes = new Changes(config, portal, audit);
  const ajv = addFormats(new Ajv({ ownProperties: true }));
  const registry = new Map();

  function register(name, description, schema, readOnlyHint, handler) {
    const tool = {
      name, description, inputSchema: schema,
      annotations: { readOnlyHint, destructiveHint: !readOnlyHint, openWorldHint: true },
    };
    registry.set(name, { tool, validate: ajv.compile(schema), handler });
  }

  for (const [name, op] of Object.entries(operations)) {
    const route = op.method + ' ' + op.path.replace('{subscriptionCode}', config.subscription);
    if (op.method === 'GET') {
      if (config.reads && !config.reads.has(name)) continue;
      if (op.path.startsWith('/dpi/') && !config.tenant) continue;
      if (name === 'getBuildLogs' && !config.allowLogs) continue;
      const description = name === 'getProperty'
        ? 'Read approved customer properties for one service. Omitted keys may be absent or filtered. Never returns raw configuration.'
        : `Read SAP Commerce Cloud. ${route}`;
      register(name, description, inputSchema(op), true,
        (args, signal) => portal.send(prepare(config, name, args), { signal }));
    } else if (config.changes.has(name)) {
      register('propose_' + name,
        `Prepare ${route} for separate human review. No change is sent. Never request a private key.`,
        inputSchema(op), false, (args, signal) => {
          checkBody(name, args);
          return changes.propose(name, args, signal);
        });
    }
  }
  if (config.changes.has('createBuild') && registry.has('getBuildProgress')) {
    register('wait_for_build', 'Poll a build until it completes or the time limit expires. This never starts or deploys a build.',
      object({
        buildCode: { type: 'string', pattern: codePattern },
        intervalSeconds: { type: 'integer', minimum: 5, maximum: 60 },
        timeoutSeconds: { type: 'integer', minimum: 5, maximum: 300 },
      }, ['buildCode']), true, async (args, signal) => {
        const deadline = Date.now() + (args.timeoutSeconds ?? 120) * 1000;
        const timeout = AbortSignal.timeout(args.timeoutSeconds * 1000 || 120000);
        const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const interrupted = new Promise((_, reject) => {
          combined.addEventListener('abort', () => reject(combined.reason), { once: true });
        });
        let checks = 0, progress;
        try {
          do {
            combined.throwIfAborted();
            // Race the entire request, including shared OAuth refresh, against the deadline.
            progress = await Promise.race([
              portal.send(prepare(config, 'getBuildProgress', { buildCode: args.buildCode }), { signal: combined }),
              interrupted,
            ]);
            checks++;
            if (progress.data?.buildCode !== args.buildCode ||
                progress.data?.subscriptionCode !== config.subscription) {
              throw new PortalError('SAP returned build progress for an unexpected build or subscription.');
            }
            const status = progress.data?.buildStatus;
            if (['SUCCESS', 'FAIL', 'DELETED'].includes(status)) {
              return { state: 'terminal', checks, progress: progress.data };
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            await delay(Math.min((args.intervalSeconds ?? 10) * 1000, remaining), undefined, { signal: combined });
          } while (Date.now() < deadline);
        } catch (error) {
          if (signal?.aborted) throw new PortalError('Build polling cancelled.');
          if (!timeout.aborted) throw error;
        }
        return { state: 'timed_out', checks, progress: progress?.data ?? null };
      });
  }
  if (config.changes.size) {
    register('execute_change',
      'Send exactly one pending change using the id and signature returned by the human reviewer. Never auto-retry.',
      object({ id: { type: 'string', format: 'uuid' }, signature: { type: 'string', pattern: '^[A-Za-z0-9_-]{86}$' } }),
      false, (args, signal) => changes.execute(args, signal));
  }

  return {
    list: () => [...registry.values()].map(entry => entry.tool),
    async call(name, args = {}, signal) {
      const entry = registry.get(name);
      if (!entry) throw new PortalError('Unknown or disabled tool.');
      checkTree(args);
      const text = JSON.stringify(args);
      const limit = name === 'propose_createStaticFileSet' ? 4 * 1024 * 1024 : 128 * 1024;
      if (Buffer.byteLength(text) > limit) throw new PortalError('Request exceeds tool size limit.');
      const input = JSON.parse(text);
      if (!entry.validate(input)) {
        const issue = entry.validate.errors[0];
        throw new PortalError(`Invalid input at ${issue.instancePath || '/'}: ${issue.message}`);
      }
      return entry.handler(input, signal);
    },
    close: () => changes.close(),
  };
}
