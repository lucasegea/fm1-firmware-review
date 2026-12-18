// Curated host list matching (AC11, AC53, AC54). Data lives in lib/hosts.json.
import hostsData from '../hosts.json' with { type: 'json' };

export function normalizeHost(host) {
  return String(host).toLowerCase().replace(/\.+$/, '');
}

/** Exact match or dot-boundary subdomain of an entry. `evilgithub.com` never matches `github.com`. */
export function matchesEntry(host, entry) {
  const h = normalizeHost(host);
  const e = normalizeHost(entry);
  return h === e || h.endsWith(`.${e}`);
}

/** @returns {'autor'|'comunidad'|null} the class of a listed host, or null when not listed. */
export function hostClass(host, data = hostsData) {
  for (const [cls, entries] of Object.entries(data.classes)) {
    if (entries.some((e) => matchesEntry(host, e))) return cls;
  }
  return null;
}

export function isListedHost(host, data = hostsData) {
  return hostClass(host, data) !== null;
}

/** Hostname of the user's input when it is an http(s) URL, else null. Exact host only. */
export function hostFromUserInput(text) {
  try {
    const u = new URL(String(text).trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? normalizeHost(u.hostname) : null;
  } catch {
    return null;
  }
}

/** Host policy for the safe client: listed host, or exactly the user's link host. */
export function makeHostPolicy(userHost, data = hostsData) {
  const user = userHost ? normalizeHost(userHost) : null;
  return (host) => isListedHost(host, data) || (user !== null && normalizeHost(host) === user);
}

export { hostsData };
