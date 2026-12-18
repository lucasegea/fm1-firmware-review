// Per-instance rate limiter and client-IP bucketing (S-5, S-12, D-20, AC26, AC68, AC69).
// Best effort: the map lives in one function instance and is not global. It is bounded by
// size and swept by TTL, so anonymous traffic cannot grow it without limit.

export const SHARED_BUCKET = 'shared:unknown';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIPv4(s) {
  const m = IPV4.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** Expand an IPv6 literal to 8 numeric groups, or null when it is not valid. */
function parseIPv6(input) {
  let s = input.split('%')[0].toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(s) || !s.includes(':')) return null;
  const tail = s.lastIndexOf(':');
  const v4 = parseIPv4(s.slice(tail + 1));
  if (s.slice(tail + 1).includes('.')) {
    if (!v4) return null;
    s = `${s.slice(0, tail + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = halves.length === 1 ? head : [...head, ...Array(missing).fill('0'), ...rest];
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

/**
 * Bucket key for a client address. IPv4 as is, IPv4-mapped IPv6 as IPv4, other IPv6 by /64.
 * Anything unparseable shares one bucket.
 */
export function bucketForIp(raw) {
  const s = String(raw ?? '').trim();
  const v4 = parseIPv4(s);
  if (v4) return `v4:${v4.join('.')}`;
  const v6 = parseIPv6(s);
  if (!v6) return SHARED_BUCKET;
  if (v6.slice(0, 5).every((n) => n === 0) && v6[5] === 0xffff) {
    return `v4:${v6[6] >> 8}.${v6[6] & 255}.${v6[7] >> 8}.${v6[7] & 255}`;
  }
  return `v6:${v6.slice(0, 4).map((n) => n.toString(16)).join(':')}`;
}

/**
 * The client IP comes from ONE named platform header. If the value is a comma list, the LAST
 * element is used (the one the platform appended), never the first (which a client can write).
 * Header absent or unparseable: one shared bucket (fails closed).
 * @param {Record<string, string|string[]|undefined>} headers  lower-cased Node headers
 */
export function clientBucket(headers, headerName) {
  let v = headers?.[headerName];
  if (Array.isArray(v)) v = v[v.length - 1];
  if (typeof v !== 'string' || !v.trim()) return SHARED_BUCKET;
  const parts = v.split(',');
  return bucketForIp(parts[parts.length - 1]);
}

/**
 * Fixed-window counter per key.
 * @param {{limit: number, windowMs: number, maxEntries: number, now: () => number}} o
 */
export function createLimiter({ limit, windowMs, maxEntries, now }) {
  /** @type {Map<string, {count: number, resetAt: number}>} */
  const map = new Map();
  let lastSweep = now();

  function sweep() {
    const t = now();
    lastSweep = t;
    for (const [k, v] of map) if (v.resetAt <= t) map.delete(k);
  }

  return {
    /** @returns {{ok: true} | {ok: false, retryAfterS: number}} */
    take(key) {
      const t = now();
      if (t - lastSweep >= windowMs / 4) sweep();
      let e = map.get(key);
      if (e && e.resetAt <= t) {
        map.delete(key);
        e = undefined;
      }
      if (!e) {
        if (map.size >= maxEntries) {
          sweep();
          // Still full: drop the oldest entries (insertion order) to stay under the cap.
          while (map.size >= maxEntries) map.delete(map.keys().next().value);
        }
        e = { count: 0, resetAt: t + windowMs };
        map.set(key, e);
      }
      if (e.count >= limit) return { ok: false, retryAfterS: Math.max(1, Math.ceil((e.resetAt - t) / 1000)) };
      e.count += 1;
      return { ok: true };
    },
    sweep,
    size: () => map.size,
  };
}
