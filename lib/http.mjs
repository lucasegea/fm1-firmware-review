// Safe HTTP client (D-7, D-17). Every request and every redirect hop goes through
// checkUrl -> host policy -> DNS resolve and validate -> pinned transport.
// No connection logic lives here: it is injected as `transport` (default: createNodeTransport).
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { GuardError, checkUrl, createNodeTransport, defaultResolver, resolvePinned } from './ssrf.mjs';

export const MAX_BODY_BYTES = 1024 * 1024; // decoded bytes (AC10, AC51)
export const REQUEST_TIMEOUT_MS = 10_000; // per request (AC10)
export const MAX_REDIRECTS = 5; // AC9
export const USER_AGENT = 'fm1-firmware-review/0.1 (read-only firmware reviewer)'; // AC55
export const ALLOWED_TYPES = Object.freeze(['application/json', 'application/xml']); // plus text/*

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const brotli = promisify(zlib.brotliDecompress);

const realClock = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };

function isAllowedType(contentType) {
  const type = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  return type.startsWith('text/') || ALLOWED_TYPES.includes(type);
}

function hostnameOf(raw) {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Rejects when the signal aborts; the loser promise never becomes an unhandled rejection. */
function raceAbort(promise, signal) {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

async function decode(buffer, encoding, maxBytes) {
  const opts = { maxOutputLength: maxBytes };
  try {
    if (encoding === 'gzip' || encoding === 'x-gzip') return await gunzip(buffer, opts);
    if (encoding === 'deflate') return await inflate(buffer, opts);
    if (encoding === 'br') return await brotli(buffer, opts);
  } catch (err) {
    if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError)) {
      throw new GuardError('too_large', 'decoded body exceeds the size cap');
    }
    throw new GuardError('bad_encoding', 'body could not be decoded');
  }
  throw new GuardError('unsupported_encoding', 'unsupported content-encoding');
}

/**
 * Reads the body, counting decoded bytes.
 * Identity body over the cap: cut at the cap, truncated=true.
 * Encoded body (the server ignored Accept-Encoding: identity): wire or decoded bytes over the cap
 * is a hostile signal, so it fails with too_large instead of truncating.
 */
async function readBody(res, signal, maxBytes) {
  const encoding = String(res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  const encoded = encoding !== 'identity' && encoding !== '';
  const chunks = [];
  let total = 0;
  let truncated = false;
  const it = res.body[Symbol.asyncIterator]();
  try {
    for (;;) {
      const { value, done } = await raceAbort(it.next(), signal);
      if (done) break;
      const chunk = Buffer.from(value);
      if (encoded) {
        total += chunk.length;
        if (total > maxBytes) throw new GuardError('too_large', 'encoded body exceeds the size cap');
        chunks.push(chunk);
      } else if (total + chunk.length > maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - total));
        total = maxBytes;
        truncated = true;
        break;
      } else {
        total += chunk.length;
        chunks.push(chunk);
      }
    }
  } finally {
    res.destroy?.();
    Promise.resolve(it.return?.()).catch(() => {});
  }
  let buffer = Buffer.concat(chunks);
  if (encoded) buffer = await raceAbort(decode(buffer, encoding, maxBytes), signal);
  return { text: new TextDecoder('utf-8').decode(buffer), truncated, bytes: buffer.length };
}

/**
 * @param {object} [deps]
 * @param {(hostname: string) => Promise<unknown>} [deps.resolver]
 * @param {Function} [deps.transport]   (req) => Promise<{status, headers, body, destroy, remoteAddress}>
 * @param {{setTimeout: Function, clearTimeout: Function}} [deps.clock]
 */
export function createSafeClient({
  resolver = defaultResolver,
  transport = createNodeTransport(),
  clock = realClock,
  userAgent = USER_AGENT,
  maxBytes = MAX_BODY_BYTES,
  timeoutMs = REQUEST_TIMEOUT_MS,
  maxRedirects = MAX_REDIRECTS,
} = {}) {
  async function fetchHop(rawUrl, { signal, hostPolicy, beforeRequest, accept }) {
    // Host policy first, so `github.com@evil.test` is reported against the real host.
    if (hostPolicy) {
      const host = hostnameOf(rawUrl);
      if (host !== null && !hostPolicy(host)) throw new GuardError('host_not_allowed', 'host is not on the allowed list');
    }
    const target = checkUrl(rawUrl);

    const ctrl = new AbortController();
    const timer = clock.setTimeout(() => ctrl.abort(new GuardError('timeout', 'request timed out')), timeoutMs);
    const onCallerAbort = () => ctrl.abort(signal.reason ?? new GuardError('aborted', 'request aborted'));
    if (signal?.aborted) onCallerAbort();
    else signal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      const pinned = await raceAbort(resolvePinned(target, resolver), ctrl.signal);
      if (beforeRequest) beforeRequest(target.url);
      const { url } = target;
      let res;
      try {
        res = await raceAbort(
          transport({
            protocol: url.protocol,
            hostname: url.hostname,
            port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
            path: `${url.pathname}${url.search}`,
            ip: pinned.address,
            family: pinned.family,
            headers: { 'User-Agent': userAgent, 'Accept-Encoding': 'identity', Accept: accept ?? 'text/html,text/plain,application/json;q=0.9,*/*;q=0.1' },
            signal: ctrl.signal,
          }),
          ctrl.signal,
        );
      } catch (err) {
        if (err instanceof GuardError) throw err;
        if (ctrl.signal.aborted) throw ctrl.signal.reason;
        throw new GuardError('network_error', `connection failed (${typeof err?.code === 'string' ? err.code : 'error'})`);
      }
      const headers = res.headers ?? {};
      try {
        if (REDIRECT_STATUS.has(res.status) && headers.location) {
          res.destroy?.();
          return { redirect: new URL(String(headers.location), url).href };
        }
        if (res.status < 200 || res.status >= 300) {
          return { status: res.status, headers, url: url.href, text: '', truncated: false, ip: pinned.address };
        }
        if (!isAllowedType(headers['content-type'])) throw new GuardError('unsupported_type', 'content type is not allowed');
        const body = await readBody(res, ctrl.signal, maxBytes);
        return { status: res.status, headers, url: url.href, contentType: String(headers['content-type']), ip: pinned.address, ...body };
      } catch (err) {
        res.destroy?.();
        if (err instanceof GuardError) throw err;
        if (ctrl.signal.aborted) throw ctrl.signal.reason;
        throw new GuardError('network_error', 'connection failed while reading');
      }
    } finally {
      clock.clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /**
   * GET a URL, following up to maxRedirects hops and revalidating each hop.
   * @param {string} rawUrl
   * @param {{signal?: AbortSignal, hostPolicy?: (host: string) => boolean, beforeRequest?: (u: URL) => void, accept?: string}} [opts]
   * @returns {Promise<{status:number, url:string, text:string, truncated:boolean, headers:object, contentType?:string, ip:string, redirects:number}>}
   */
  async function fetchText(rawUrl, opts = {}) {
    let current = rawUrl;
    for (let hop = 0; ; hop++) {
      const out = await fetchHop(current, opts);
      if (!out.redirect) return { ...out, redirects: hop };
      if (hop >= maxRedirects) throw new GuardError('too_many_redirects', `more than ${maxRedirects} redirects`);
      current = out.redirect; // revalidated by fetchHop: guard:redirect-revalidate
    }
  }

  return { fetchText };
}
