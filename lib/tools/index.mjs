// The two tools of the agent (D-6): web_search and fetch_page. Nothing else exists.
// createToolbox() is per review: counters, the tool log and the user-host budget live in its closure.
import { GuardError } from '../ssrf.mjs';
import { createGithubSearchBackend, cleanQuery, SEARCH_TYPES } from './search.mjs';
import { extractText } from './extract.mjs';
import { createToolLog } from './log.mjs';
import { hostClass, isListedHost, makeHostPolicy, normalizeHost } from './hosts.mjs';

export const TOOL_NAMES = Object.freeze(['web_search', 'fetch_page']);

/** Provider-neutral definitions. Lane C adapters translate this shape to each provider format. */
export const TOOL_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: 'web_search',
    description: 'Search GitHub (repositories or issues) for firmware sources. Returns up to 5 results with title, url and a short snippet.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search terms, max 200 characters.' },
        type: { type: 'string', enum: [...SEARCH_TYPES], description: 'What to search. Default repositories.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'fetch_page',
    description: 'Read one web page as text. Only a curated list of official hosts and the host of the link the user gave can be read.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Absolute http or https URL, max 2048 characters.' } },
      required: ['url'],
      additionalProperties: false,
    },
  }),
]);

const safeName = (n) => String(n ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40);

function parseArgs(args) {
  if (typeof args === 'string') {
    try {
      return JSON.parse(args);
    } catch {
      return null;
    }
  }
  return args && typeof args === 'object' ? args : null;
}

/**
 * @param {object} deps
 * @param {{fetchText: Function}} deps.client      safe client from lib/http.mjs
 * @param {{marker: string, wrap: (source: string, text: string) => string}} deps.wrapper  lib/agent/wrap.mjs
 * @param {string|null} [deps.userHost]            host of the link the user typed (the only dynamic allowlist entry)
 * @param {object} [deps.searchBackend]            SearchBackend; default GitHub
 * @param {number} [deps.userHostMaxReads]         AC55, default 3
 */
export function createToolbox({ client, wrapper, userHost = null, searchBackend, userHostMaxReads = 3 }) {
  const log = createToolLog();
  const counters = { calls: 0, pageReads: 0, userHostRequests: 0 };
  const user = userHost ? normalizeHost(userHost) : null;
  const hostPolicy = makeHostPolicy(user);

  // Counts every outbound request to the user's host (redirect hops included). Listed hosts are free.
  function beforeRequest(url) {
    const host = normalizeHost(url.hostname);
    if (isListedHost(host) || host !== user) return;
    if (counters.userHostRequests >= userHostMaxReads) throw new GuardError('user_host_limit', 'too many reads of the user host in this review');
    counters.userHostRequests += 1;
  }

  const backend = searchBackend ?? createGithubSearchBackend({ client, hostPolicy, beforeRequest });

  const fail = (tool, code, extra = {}) => {
    log.record({ tool, ok: false, code, ...extra });
    return { ok: false, code, content: `tool_error: ${code}` };
  };

  async function webSearch(args, signal) {
    const query = cleanQuery(args.query);
    if (!query) return fail('web_search', 'bad_arguments');
    try {
      const { results } = await backend.search({ query, type: args.type ?? 'repositories', signal });
      const lines = results.length
        ? results.map((r) => `- ${r.title} | ${r.url} | ${r.snippet}`).join('\n')
        : '(no results)';
      const content = wrapper.wrap(`web_search ${backend.id}: ${query}`, lines);
      log.addSeen(lines);
      log.record({ tool: 'web_search', ok: true, resolvedUrls: results.map((r) => r.url) });
      return { ok: true, content };
    } catch (err) {
      return fail('web_search', err instanceof GuardError ? err.code : 'search_failed');
    }
  }

  async function fetchPage(args, signal) {
    if (typeof args.url !== 'string' || args.url.length === 0) return fail('fetch_page', 'bad_arguments');
    counters.pageReads += 1;
    let res;
    try {
      res = await client.fetchText(args.url, { signal, hostPolicy, beforeRequest });
    } catch (err) {
      return fail('fetch_page', err instanceof GuardError ? err.code : 'fetch_failed', { url: args.url.slice(0, 2048) });
    }
    const finalHost = normalizeHost(new URL(res.url).hostname);
    const base = { tool: 'fetch_page', url: args.url, finalUrl: res.url, host: finalHost, hostClass: hostClass(finalHost) };
    if (res.status < 200 || res.status >= 300) {
      const limited = res.status === 429 || (res.status === 403 && res.headers['x-ratelimit-remaining'] === '0');
      return fail('fetch_page', limited ? 'rate_limited' : `http_${res.status}`, base);
    }
    const { text, cut } = extractText(res.text, res.contentType, res.url);
    const body = cut || res.truncated ? `${text}\n[page cut]` : text;
    log.addSeen(text);
    log.record({ ...base, ok: true });
    return { ok: true, content: wrapper.wrap(`fetch_page ${res.url}`, body) };
  }

  /**
   * Runs one model-requested tool call. Always counts against the call budget, known tool or not (AC14).
   * @returns {Promise<{ok: boolean, code?: string, content: string}>}  content is safe to hand to the model
   */
  async function dispatch(name, rawArgs, { signal } = {}) {
    counters.calls += 1;
    if (!TOOL_NAMES.includes(name)) return fail(safeName(name) || 'unnamed', 'unknown_tool');
    const args = parseArgs(rawArgs);
    if (!args) return fail(name, 'bad_arguments');
    return name === 'web_search' ? webSearch(args, signal) : fetchPage(args, signal);
  }

  return { definitions: TOOL_DEFINITIONS, dispatch, counters, log, hostPolicy };
}
