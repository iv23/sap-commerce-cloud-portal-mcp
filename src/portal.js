import { filterProperties } from './properties.js';
import { createHash } from 'node:crypto';
import { PortalError, operations, validCode } from './config.js';

const MAX_RESPONSE = 2 * 1024 * 1024;

async function readBytes(response, limit) {
  const parts = [];
  let total = 0;
  if (response.body) {
    for await (const part of response.body) {
      total += part.length;
      if (total > limit) throw new PortalError('Response too large. Use narrower filters or pagination.');
      parts.push(part);
    }
  }
  return Buffer.concat(parts);
}

function parse(bytes) {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new PortalError('Expected JSON from SAP.'); }
}

function scrub(data, secrets) {
  return JSON.parse(JSON.stringify(data, function (key, value) {
    if (/secret|password|token|authorization|private[_-]?key|certificate[_-]?key|credential|^log(link|url|s)?$|^value$/i.test(key)
        && !(this === data && key === 'value' && Array.isArray(value))) return '[redacted]';
    if (typeof value === 'string') {
      for (const secret of secrets) value = value.replaceAll(secret, '[redacted]');
    }
    return value;
  }));
}

function encodeBody(media, body) {
  if (!media) return undefined;
  if (media !== 'multipart/form-data') return JSON.stringify(body);
  const form = new FormData();
  for (const [key, value] of Object.entries(body)) {
    if (key === 'file') {
      form.append(key, new Blob([Buffer.from(value, 'base64')], { type: 'application/zip' }), 'static.zip');
    } else form.append(key, value);
  }
  return form;
}

// Called only on schema-validated arguments. No tool can supply a URL, header or verb.
export function prepare(config, name, args) {
  const { method, path, media } = operations[name];
  const route = path.replace(/\{(\w+)\}/g, (_, key) => {
    if (name === 'getProperty' && key === 'propertyCode') return 'customer-properties';
    const code = key === 'subscriptionCode' ? config.subscription : args[key];
    if (!validCode(code)) throw new PortalError('Invalid path parameter.');
    return code;
  });
  const url = new URL(config.base + route);
  for (const [key, value] of Object.entries(args.query ?? {})) {
    for (const item of [value].flat()) url.searchParams.append(key, item);
  }
  return { name, method, url: url.href, media, body: args.body,
    ...(name === 'getProperty' ? { propertyKey: args.key } : {}) };
}

export class Portal {
  #token;
  #refresh;
  constructor(config, fetchFn = fetch) {
    this.config = config;
    this.fetch = fetchFn;
  }

  async #login(signal, clientId, secret, fingerprint) {
    const { tokenUrl, resource } = this.config;
    const response = await this.fetch(tokenUrl, {
      method: 'POST', redirect: 'error', signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId, client_secret: secret, resource, grant_type: 'client_credentials',
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new PortalError(`SAP token endpoint returned HTTP ${response.status}.`);
    }
    const data = parse(await readBytes(response, 65536));
    if (typeof data?.access_token !== 'string' || !/^[\x21-\x7e]+$/.test(data.access_token)) {
      throw new PortalError('Invalid SAP access token response.');
    }
    const ttl = Math.min(3600, Number(data.expires_in ?? 0));
    this.#token = { value: data.access_token, until: Date.now() + (ttl - 60) * 1000, fingerprint };
    return this.#token;
  }

  async send(request, { expires, signal } = {}) {
    const { method, url, media, body, name } = request;
    let dispatched = false;
    try {
      const { clientId, secret } = await this.config.credentials();
      signal?.throwIfAborted();
      const fingerprint = createHash('sha256').update(JSON.stringify([clientId, secret])).digest('hex');
      // Recheck the keyring even on cache hits. A rotated credential must not
      // reuse a token from a different account or in-flight login.
      let session = this.#token;
      if (!(session?.until > Date.now()) || session.fingerprint !== fingerprint) {
        if (this.#refresh?.fingerprint !== fingerprint) {
          const login = this.#login(AbortSignal.timeout(15000), clientId, secret, fingerprint)
            .finally(() => { if (this.#refresh?.login === login) this.#refresh = null; });
          this.#refresh = { login, fingerprint };
        }
        session = await this.#refresh.login;
      }
      const token = session.value;
      const headers = { 'x-approuter-authorization': 'Bearer ' + token, Accept: 'application/json' };
      if (name === 'getBuildLogs') headers.Accept = 'application/octet-stream';
      if (operations[name].path.startsWith('/dpi/')) headers['x-tenant-id'] = this.config.tenant;
      if (media && media !== 'multipart/form-data') headers['Content-Type'] = media;
      const payload = encodeBody(media, body);
      signal?.throwIfAborted();
      if (method !== 'GET' && !(expires > Date.now())) throw new PortalError('Missing or expired approval.');
      dispatched = true;
      const timeout = AbortSignal.timeout(30000);
      const response = await this.fetch(url, {
        method, headers, body: payload, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.status === 401) this.#token = undefined;
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortalError(`SAP returned HTTP ${response.status}.`);
      }
      const bytes = await readBytes(response, MAX_RESPONSE);
      if (name === 'getBuildLogs') return { encoding: 'base64', data: bytes.toString('base64') };
      const result = bytes.length ? parse(bytes) : null;
      if (name === 'getProperty') {
        if (!this.config.filteredProperties) {
          return { status: response.status, data: { key: 'customer-properties', value: '[redacted]' } };
        }
        return { status: response.status, data: filterProperties(result, request.propertyKey, [token, secret, clientId]) };
      }
      return { status: response.status, data: scrub(result, [token, secret, clientId]) };
    } catch (error) {
      const message = error instanceof PortalError ? error.message : 'SAP request failed or was cancelled.';
      const warning = dispatched && method !== 'GET' ? ' Verify the outcome in SAP before proposing another change.' : '';
      throw new PortalError(message + warning);
    }
  }
}
