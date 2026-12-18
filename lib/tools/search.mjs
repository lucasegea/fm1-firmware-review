// SearchBackend seam (D-10). Default in v1: GitHub search API, read-only, no key.
// Interface: { id: string, search({query, type, signal}) -> Promise<{results: {title, url, snippet}[]}> }
// Alternatives (native provider search, user-supplied search key) plug in here without touching the loop.
import { GuardError } from '../ssrf.mjs';

export const SEARCH_TYPES = Object.freeze(['repositories', 'issues']);
export const MAX_QUERY_CHARS = 200;
const PER_PAGE = 5;
const SNIPPET_CHARS = 300;

export function cleanQuery(q) {
  // eslint-disable-next-line no-control-regex
  return String(q ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_CHARS);
}

const clip = (s, n = SNIPPET_CHARS) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * @param {{client: {fetchText: Function}, hostPolicy?: Function, beforeRequest?: Function, baseUrl?: string}} deps
 *   baseUrl is a code constant; tests do not change it (the transport is what gets swapped).
 */
export function createGithubSearchBackend({ client, hostPolicy, beforeRequest, baseUrl = 'https://api.github.com' }) {
  return {
    id: 'github',
    async search({ query, type = 'repositories', signal }) {
      const q = cleanQuery(query);
      if (!q) throw new GuardError('bad_arguments', 'query is empty');
      if (!SEARCH_TYPES.includes(type)) throw new GuardError('bad_arguments', 'unknown search type');
      // UNVERIFIED: GitHub may want an is:issue qualifier on the issues endpoint; adding it is harmless.
      const finalQ = type === 'issues' && !/\bis:/.test(q) ? `${q} is:issue` : q;
      const url = `${baseUrl}/search/${type}?q=${encodeURIComponent(finalQ)}&per_page=${PER_PAGE}`;
      const res = await client.fetchText(url, { signal, hostPolicy, beforeRequest, accept: 'application/vnd.github+json' });
      if (res.status === 403 || res.status === 429) throw new GuardError('rate_limited', 'GitHub rate limit reached');
      if (res.status < 200 || res.status >= 300) throw new GuardError(`http_${res.status}`, `GitHub answered ${res.status}`);
      let data;
      try {
        data = JSON.parse(res.text);
      } catch {
        throw new GuardError('bad_response', 'GitHub answer was not JSON');
      }
      const items = Array.isArray(data?.items) ? data.items.slice(0, PER_PAGE) : [];
      const results = items
        .map((it) =>
          type === 'repositories'
            ? { title: clip(it.full_name, 120), url: String(it.html_url ?? ''), snippet: clip(`${it.description ?? ''} (pushed ${it.pushed_at ?? '?'}, stars ${it.stargazers_count ?? '?'})`) }
            : { title: clip(it.title, 160), url: String(it.html_url ?? ''), snippet: clip(`${it.state ?? ''} ${it.body ?? ''}`) },
        )
        .filter((r) => /^https?:\/\//.test(r.url));
      return { results };
    },
  };
}
