// Shared world for lane E tests: fixture network, model answers, direct loop runner, HTTP server.
import http from 'node:http';
import { createSafeClient } from '../../lib/http.mjs';
import { createToolbox } from '../../lib/tools/index.mjs';
import { hostFromUserInput } from '../../lib/tools/hosts.mjs';
import { createWrapper } from '../../lib/agent/wrap.mjs';
import { runReview } from '../../lib/agent/loop.mjs';
import { createHandler } from '../../lib/handler.mjs';
import { loadConfig } from '../../lib/config.mjs';
import { createLogger } from '../../lib/logger.mjs';
import { createFakeProvider } from '../../lib/providers/fake.mjs';
import { createResolver, createTransport } from './net-fixtures.mjs';
import { createFakeClock } from './fake-clock.mjs';

export const KEY = 'sk-test-0123456789abcdef';
export const REPO_URL = 'https://github.com/o/r';

export const SEARCH_JSON = JSON.stringify({
  items: [{ full_name: 'o/r', html_url: REPO_URL, description: 'shrub firmware', pushed_at: '2026-01-01', stargazers_count: 3 }],
});

export function defaultRoutes() {
  return {
    'api.github.com/search/repositories?q=shrub&per_page=5': { headers: { 'content-type': 'application/json' }, body: SEARCH_JSON },
    'github.com/o/r': { body: '<html><body><h1>shrub</h1><p>Release notes for 1.07. Install with the official tool.</p></body></html>' },
  };
}

/** What a well-behaved model answers at the end. */
export function modelAnswer(over = {}) {
  return JSON.stringify({
    firmware: 'SHRUB 1.07',
    veredicto: 'INSTALAR',
    nota: 'El autor publica notas de la version.',
    instalador: 'Usa el instalador oficial del autor.',
    rescate: 'Repeti el proceso en modo recuperacion.',
    antes: [{ texto: 'Lee las notas de la version.', url: REPO_URL }],
    durante: ['No desenchufes nada.'],
    despues: ['Verifica la version nueva.'],
    si_falla: ['Pedi ayuda en el repo del autor.'],
    fuentes: [{ titulo: 'Repositorio del autor', url: REPO_URL }],
    ...over,
  });
}

export const searchCall = { name: 'web_search', arguments: { query: 'shrub' } };
export const readCall = (url = REPO_URL) => ({ name: 'fetch_page', arguments: { url } });

/** search, read, answer */
export const goodTurns = (answer = modelAnswer()) => [{ toolCalls: [searchCall] }, { toolCalls: [readCall()] }, { content: answer }];

export function makeNet(routes = defaultRoutes(), resolverMap = {}) {
  const resolver = createResolver(resolverMap);
  const transport = createTransport(routes);
  return { resolver, transport };
}

/** Run the real loop directly (no HTTP). */
export async function runDirect({ provider, config = {}, clock = createFakeClock(), routes, firmware = 'shrub', unit = {}, signal, emit, net } = {}) {
  const wrapper = createWrapper();
  const { resolver, transport } = net ?? makeNet(routes);
  const client = createSafeClient({ resolver, transport, clock });
  const toolbox = createToolbox({ client, wrapper, userHost: hostFromUserInput(firmware) });
  const cfg = { ...loadConfig({}), ...config };
  const ctrl = new AbortController();
  const out = await runReview({ provider, apiKey: KEY, input: { firmware, unit }, toolbox, wrapper, config: cfg, clock, signal: signal ?? ctrl.signal, emit });
  return { ...out, transport, toolbox, wrapper, clock };
}

export async function waitFor(fn, { tries = 400 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('waitFor timed out');
}

const silentSink = { write() {} };
export const silentLogger = () => createLogger({ stdout: silentSink, stderr: silentSink });

/** Start the real handler on an ephemeral loopback port. Always close() in finally. */
export async function startServer({ provider = createFakeProvider({ turns: goodTurns() }), net = makeNet(), clock, config, logger = silentLogger() } = {}) {
  const handler = createHandler({ provider, resolver: net.resolver, transport: net.transport, clock, config, logger });
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    handler(req, res).catch(() => res.destroy());
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    url: `${base}/api/review`,
    provider,
    net,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function ndjson(text) {
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** POST a review and read everything. */
export async function postReview(srv, { body = { firmware: 'shrub' }, key = KEY, headers = {}, path = '', method = 'POST', raw } = {}) {
  const h = { 'content-type': 'application/json', ...(key ? { 'x-provider-key': key } : {}), ...headers };
  const res = await fetch(`${srv.url}${path}`, { method, headers: h, body: method === 'GET' ? undefined : raw ?? JSON.stringify(body) });
  const text = await res.text();
  let events = [];
  let json = null;
  if ((res.headers.get('content-type') ?? '').includes('ndjson')) events = ndjson(text);
  else {
    try { json = JSON.parse(text); } catch { /* not json */ }
  }
  return { status: res.status, headers: res.headers, text, events, json };
}
