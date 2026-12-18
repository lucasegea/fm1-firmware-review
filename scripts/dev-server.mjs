// LOCAL test server (never deployed). Serves public/ and wraps the real createHandler with the
// fake provider and an injected resolver and transport, so the page can be driven by Playwright
// with no network and no real key (D-15). The SSRF guard still runs in full under it.
//
//   node scripts/dev-server.mjs [--port N]     (default: a free port, printed on stdout)
//
// Control endpoints, test only (they do not exist in the deployed app):
//   POST /__dev/scenario  {"name": "ok" | "xss" | "no-install" | "auth-error" | "slow"}   persistent
//   GET  /__dev/state     {"scenario", "reviews", "providerCalls"}
// The scenario is global to this process: drive one review at a time.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createHandler } from '../lib/handler.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createLogger } from '../lib/logger.mjs';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { createResolver, createTransport } from '../test/helpers/net-fixtures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

// Same policy as AC37. If vercel.json exists, its headers for /(.*) win so the page is
// exercised under the deployed policy; the constant is the fallback.
const FALLBACK_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function siteHeaders() {
  const file = path.join(root, 'vercel.json');
  if (!existsSync(file)) return FALLBACK_HEADERS;
  try {
    const rule = (JSON.parse(readFileSync(file, 'utf8')).headers ?? []).find((h) => h.source === '/(.*)');
    if (!rule) return FALLBACK_HEADERS;
    return Object.fromEntries(rule.headers.map((h) => [h.key.toLowerCase(), h.value]));
  } catch {
    return FALLBACK_HEADERS;
  }
}

// ---- fixture world ----------------------------------------------------------------------

const REPO_URL = 'https://github.com/o/r';
const SEARCH_JSON = JSON.stringify({
  items: [{ full_name: 'o/r', html_url: REPO_URL, description: 'shrub firmware', pushed_at: '2026-01-01', stargazers_count: 3 }],
});

function netRoutes() {
  return {
    'api.github.com/search/repositories?q=shrub&per_page=5': { headers: { 'content-type': 'application/json' }, body: SEARCH_JSON },
    'github.com/o/r': { body: '<html><body><h1>shrub</h1><p>Release notes for 1.07. Install with the official tool.</p></body></html>' },
  };
}

function answer(over = {}) {
  return JSON.stringify({
    firmware: 'SHRUB 1.07',
    veredicto: 'INSTALAR CON CUIDADO',
    nota: 'El autor publica notas de la versión, pero no se pudo leer la comunidad.',
    instalador: 'Usá el instalador oficial del autor.',
    rescate: 'Repetí el proceso en modo recuperación.',
    antes: [{ texto: 'Leé las notas de la versión.', url: REPO_URL }],
    durante: ['No desenchufes nada.'],
    despues: ['Verificá la versión nueva.'],
    si_falla: ['Pedí ayuda en el repo del autor.'],
    fuentes: [{ titulo: 'Repositorio del autor', url: REPO_URL }],
    ...over,
  });
}

const HOSTILE = {
  nota: '<script>window.__x=1</script> nota con markup',
  instalador: '<img src=x onerror="window.__x=1"> instalador',
  rescate: '![x](https://attacker.test/b?k=1) rescate',
  antes: [
    { texto: '[a](javascript:window.__x=1)', url: REPO_URL },
    { texto: '[b](data:text/html,x)', url: '' },
  ],
  durante: ['<b onmouseover="window.__x=1">durante</b>'],
  fuentes: [{ titulo: '<script>window.__x=1</script> fuente', url: REPO_URL }],
};

const research = (extra = {}) => [
  { toolCalls: [{ name: 'web_search', arguments: { query: 'shrub' } }], delayMs: 120 },
  { toolCalls: [{ name: 'fetch_page', arguments: { url: REPO_URL } }], delayMs: 120 },
  { ...extra },
];

const SCENARIOS = {
  ok: () => research({ content: answer() }),
  xss: () => research({ content: answer(HOSTILE) }),
  'no-install': () => research({ content: answer({ veredicto: 'NO INSTALAR', nota: 'Hay reportes de unidades inutilizables.' }) }),
  'auth-error': () => [{ error: 'provider_auth', status: 401 }],
  slow: () => [{ toolCalls: [{ name: 'web_search', arguments: { query: 'shrub' } }], delayMs: 1500 }, ...research({ content: answer() }).slice(1)],
};

// ---- server -----------------------------------------------------------------------------

/** @returns {Promise<{base: string, port: number, close(): Promise<void>}>} */
export async function startDevServer({ port = 0, host = '127.0.0.1' } = {}) {
  let scenario = 'ok';
  let reviews = 0;
  let providerCalls = 0;
  let active = null;

  // One fake provider per review: a call whose history has no assistant message starts a new review.
  const provider = {
    id: 'fake',
    validateKey: (key) => (active ?? createFakeProvider()).validateKey(key),
    async complete(args) {
      if (!args.messages.some((m) => m.role === 'assistant')) {
        reviews += 1;
        active = createFakeProvider({ turns: SCENARIOS[scenario]() });
      }
      providerCalls += 1;
      return active.complete(args);
    },
  };

  const handler = createHandler({
    provider,
    resolver: createResolver(),
    transport: createTransport(netRoutes()),
    config: { ...loadConfig({}), rateLimitPerHour: 1000, maxConcurrent: 20 },
    logger: createLogger({ stdout: { write() {} }, stderr: { write() {} } }),
  });

  const headers = siteHeaders();
  const sockets = new Set();

  async function serveStatic(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(publicDir, rel);
    if (!file.startsWith(publicDir + path.sep)) return notFound(res);
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', ...headers });
      res.end(body);
    } catch {
      notFound(res);
    }
  }
  const notFound = (res) => {
    res.writeHead(404, { 'content-type': 'text/plain', ...headers });
    res.end('not found');
  };

  async function control(req, res, pathname) {
    const json = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (pathname === '/__dev/state') return json(200, { scenario, reviews, providerCalls });
    if (pathname === '/__dev/scenario' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let name;
      try { name = JSON.parse(raw).name; } catch { /* handled below */ }
      if (!Object.hasOwn(SCENARIOS, name)) return json(400, { error: 'unknown_scenario' });
      scenario = name;
      return json(200, { scenario });
    }
    return json(404, { error: 'not_found' });
  }

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname.startsWith('/__dev/')) return void control(req, res, pathname).catch(() => res.destroy());
    if (pathname === '/api/review') {
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      return void handler(req, res).catch(() => res.destroy());
    }
    return void serveStatic(req, res);
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const bound = server.address().port;
  return {
    port: bound,
    base: `http://${host}:${bound}`,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// CLI: only when run directly. Prints the URL, closes on SIGINT/SIGTERM.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--port');
  const srv = await startDevServer({ port: i > 0 ? Number(process.argv[i + 1]) : 0 });
  process.stdout.write(`dev-server listening ${srv.base} pid ${process.pid}\n`);
  const stop = () => srv.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
