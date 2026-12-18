// Network fixtures for lane B tests: an injected resolver and an injected transport.
// The transport replaces only the connection step, below the real SSRF guard (D-15).

export const DOC_IP = '192.0.2.10'; // TEST-NET-1: public-looking, never blocked, never routable

/** Resolver that maps names to given answers and counts calls. Unknown names get DOC_IP. */
export function createResolver(map = {}) {
  const calls = [];
  const resolver = async (hostname) => {
    calls.push(hostname);
    const v = Object.hasOwn(map, hostname) ? map[hostname] : DOC_IP;
    const list = typeof v === 'function' ? v(calls.filter((c) => c === hostname).length) : v;
    return (Array.isArray(list) ? list : [list]).map((a) => (typeof a === 'string' ? { address: a, family: a.includes(':') ? 6 : 4 } : a));
  };
  resolver.calls = calls;
  return resolver;
}

async function* chunked(body, size = 16 * 1024) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
}

/**
 * Route table keyed by "<host><path>" (path includes the query). A route is
 * { status?, headers?, body? } or a function (req) => route. Records every request.
 */
export function createTransport(routes = {}) {
  const requests = [];
  const transport = async (req) => {
    requests.push({ host: req.hostname, path: req.path, ip: req.ip, headers: req.headers, protocol: req.protocol });
    let route = routes[`${req.hostname}${req.path}`];
    if (typeof route === 'function') route = route(req);
    if (!route) route = { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
    const res = {
      status: route.status ?? 200,
      headers: { 'content-type': 'text/html; charset=utf-8', ...(route.headers ?? {}) },
      body: route.stream ?? chunked(route.body ?? ''),
      remoteAddress: req.ip,
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    };
    return res;
  };
  transport.requests = requests;
  transport.hostsSeen = () => requests.map((r) => r.host);
  return transport;
}

export const redirectTo = (location, status = 302) => ({ status, headers: { location }, body: '' });
