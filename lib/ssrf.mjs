// SSRF guard (D-7, D-17). Every URL passes through checkUrl before any connection and on every
// redirect hop. Pure checks plus an injectable resolver. This file also holds the one real
// connection step (createNodeTransport), so the static gate can allow raw http.request here only.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export const MAX_URL_LENGTH = 2048;
export const ALLOWED_PORTS = Object.freeze([80, 443]);

/** Error with a stable machine code. Messages never carry credentials or response bodies. */
export class GuardError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'GuardError';
    this.code = code;
  }
}

// ---------- IP parsing ----------

function parseIPv4(str) {
  if (typeof str !== 'string' || !net.isIPv4(str)) return null;
  return str.split('.').map(Number);
}

/** Returns 8 sixteen-bit words, or null. Accepts an embedded dotted IPv4 tail and no brackets. */
function parseIPv6(input) {
  if (typeof input !== 'string') return null;
  let s = input.replace(/^\[|\]$/g, '');
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  if (!net.isIPv6(s)) return null;
  if (s.includes('.')) {
    const i = s.lastIndexOf(':');
    const v4 = parseIPv4(s.slice(i + 1));
    if (!v4) return null;
    s = `${s.slice(0, i + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const words = [...head, ...Array(Math.max(fill, 0)).fill('0'), ...tail];
  if (words.length !== 8 || !words.every((w) => /^[0-9a-f]{1,4}$/i.test(w))) return null;
  return words.map((w) => parseInt(w, 16));
}

// ---------- blocklists ----------

// guard:loopback (mutation target for scripts/mutations.mjs: this function and isBlockedIPv6)
function isBlockedIPv4([a, b, c]) {
  return (
    a === 0 || // 0.0.0.0/8 (this network, unspecified)
    a === 10 || // 10/8
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 169 && b === 254) || // link-local, includes metadata 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) || // 172.16/12
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24
    (a === 192 && b === 88 && c === 99) || // deprecated 6to4 relay anycast
    (a === 192 && b === 168) || // 192.168/16
    (a === 198 && (b === 18 || b === 19)) || // 198.18/15 benchmarking
    a >= 224 // multicast 224/4, reserved 240/4, broadcast
  );
}

// IPv6: only 2000::/3 can be global unicast, so everything outside it is blocked
// (::, ::1, ::ffff:0:0/96 mapped, 64:ff9b::/96 NAT64, fc00::/7, fe80::/10, ff00::/8, ...).
// Inside 2000::/3 the tunnelling and documentation ranges are blocked explicitly.
function isBlockedIPv6(w) {
  if ((w[0] & 0xe000) !== 0x2000) return true;
  if (w[0] === 0x2002) return true; // 2002::/16 6to4 (embeds an arbitrary IPv4)
  if (w[0] === 0x2001 && w[1] === 0x0000) return true; // 2001::/32 Teredo
  if (w[0] === 0x2001 && w[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (w[0] === 0x3fff && (w[1] & 0xf000) === 0) return true; // 3fff::/20 documentation
  return false;
}

/** True when the address is in any blocked range. Unparseable input counts as blocked. */
export function isBlockedIp(ip) {
  const v4 = parseIPv4(ip);
  if (v4) return isBlockedIPv4(v4);
  const v6 = parseIPv6(ip);
  if (v6) return isBlockedIPv6(v6);
  return true;
}

/** Hostname rules that need no DNS. `host` is the WHATWG-parsed hostname (lowercase). */
export function isBlockedHostname(host) {
  const h = host.replace(/\.+$/, '');
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === 'metadata.google.internal' ||
    h.endsWith('.internal') ||
    !h.includes('.') // single-label names resolve through local search domains
  );
}

// ---------- URL check ----------

/**
 * Validates the shape of a URL and its literal host. Does not resolve DNS.
 * Decimal, hex and octal IPv4 forms are normalized by the WHATWG parser before we look at them.
 * @returns {{url: URL, hostname: string, ipLiteral: string|null}}
 */
export function checkUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0) throw new GuardError('invalid_url', 'URL must be a non-empty string');
  if (raw.length > MAX_URL_LENGTH) throw new GuardError('url_too_long', `URL longer than ${MAX_URL_LENGTH} characters`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new GuardError('invalid_url', 'URL could not be parsed');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new GuardError('unsupported_scheme', 'only http and https are allowed');
  }
  if (url.username || url.password) throw new GuardError('credentials_not_allowed', 'credentials in the URL are not allowed');
  if (url.port !== '' && !ALLOWED_PORTS.includes(Number(url.port))) {
    throw new GuardError('port_not_allowed', 'only ports 80 and 443 are allowed');
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname.startsWith('[')) {
    // IPv6 literal
    if (isBlockedIp(hostname)) throw new GuardError('blocked_address', 'address is not allowed');
    return { url, hostname, ipLiteral: hostname.slice(1, -1) };
  }
  if (net.isIPv4(hostname)) {
    if (isBlockedIp(hostname)) throw new GuardError('blocked_address', 'address is not allowed'); // guard:loopback
    return { url, hostname, ipLiteral: hostname };
  }
  if (isBlockedHostname(hostname)) throw new GuardError('blocked_address', 'host name is not allowed');
  return { url, hostname, ipLiteral: null };
}

// ---------- DNS ----------

/** Default resolver: every A and AAAA record. Injected resolvers return the same shape. */
export async function defaultResolver(hostname) {
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
}

function normalizeAnswers(answers) {
  const list = (Array.isArray(answers) ? answers : [answers]).filter((a) => a != null);
  return list.map((a) => {
    const address = typeof a === 'string' ? a : a.address;
    const family = typeof a === 'object' && a.family ? a.family : net.isIPv6(address) ? 6 : 4;
    return { address, family };
  });
}

/**
 * Resolves once, validates every record, and returns the address to pin the socket to.
 * If any A or AAAA record is blocked the whole host is rejected (D-7).
 * @param {{hostname: string, ipLiteral: string|null}} target  output of checkUrl
 * @param {(hostname: string) => Promise<unknown>} resolver
 */
export async function resolvePinned(target, resolver = defaultResolver) {
  if (target.ipLiteral) {
    return { address: target.ipLiteral, family: net.isIPv6(target.ipLiteral) ? 6 : 4, all: [target.ipLiteral] };
  }
  let answers;
  try {
    answers = normalizeAnswers(await resolver(target.hostname));
  } catch {
    throw new GuardError('dns_failed', 'host name did not resolve');
  }
  if (answers.length === 0) throw new GuardError('dns_failed', 'host name did not resolve');
  for (const a of answers) {
    if (isBlockedIp(a.address)) throw new GuardError('blocked_address', 'host resolves to a blocked address'); // guard:loopback
  }
  return { address: answers[0].address, family: answers[0].family, all: answers.map((a) => a.address) };
}

// ---------- connection step (D-17) ----------

/**
 * The real transport. It receives an address that checkUrl and resolvePinned already validated and
 * pins the socket to it with its own `lookup`, so nothing is resolved a second time (closes
 * DNS rebinding). Host header and TLS SNI keep the original name. An explicit Agent is passed so no
 * proxy configuration from the environment (HTTP_PROXY, NODE_USE_ENV_PROXY) can reroute the socket.
 *
 * `connectMap` is a constructor-level test seam that swaps the address and port the socket really
 * dials, below the guard. Production wiring never passes it.
 *
 * @param {{ca?: string, connectMap?: (t:{ip:string, port:number}) => {ip:string, port:number}}} [opts]
 */
export function createNodeTransport({ ca, connectMap } = {}) {
  return function nodeTransport({ protocol, hostname, port, path, ip, family, headers, signal }) {
    return new Promise((resolve, reject) => {
      const isTls = protocol === 'https:';
      const mod = isTls ? https : http;
      const target = connectMap ? connectMap({ ip, port }) : { ip, port };
      const bareHost = hostname.replace(/^\[|\]$/g, '');
      const defaultPort = isTls ? 443 : 80;
      const hostHeader = port === defaultPort ? hostname : `${hostname}:${port}`;
      const agent = new mod.Agent({ keepAlive: false });
      const pinnedFamily = net.isIPv6(target.ip) ? 6 : family;
      const options = {
        method: 'GET',
        hostname: bareHost,
        port: target.port,
        path,
        agent,
        signal,
        headers: { ...headers, Host: hostHeader },
        lookup(_name, lookupOpts, cb) {
          if (lookupOpts && lookupOpts.all) cb(null, [{ address: target.ip, family: pinnedFamily }]);
          else cb(null, target.ip, pinnedFamily);
        },
      };
      if (isTls) {
        if (!net.isIP(bareHost)) options.servername = bareHost;
        if (ca) options.ca = ca;
      }
      const req = mod.request(options, (res) => {
        res.on('close', () => agent.destroy());
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: res,
          remoteAddress: res.socket?.remoteAddress ?? null,
          destroy: () => res.destroy(),
        });
      });
      req.on('error', (err) => {
        agent.destroy();
        reject(err);
      });
      req.end();
    });
  };
}
