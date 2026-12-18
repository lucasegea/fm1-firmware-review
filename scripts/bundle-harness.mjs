// Runs INSIDE the extracted deploy bundle, under `env -i` with only PATH (AC38, D-16).
// It ships in the test extract, never in the deploy. It imports the extracted handler and injects
// the fake provider, a resolver and a transport. The real SSRF guard runs in full: the resolver maps
// every name to a public documentation IP, and the transport replaces only the connection step.
import http from 'node:http';
import { createHandler } from './lib/handler.mjs';
import { createFakeProvider } from './lib/providers/fake.mjs';
import { validatePlan } from './lib/schema.mjs';

const REPO = 'https://github.com/o/r';
const DOC_IP = '192.0.2.10';
const KEY = 'sk-bundle-0123456789abcdef';

const routes = {
  'api.github.com/search/repositories?q=shrub&per_page=5': {
    type: 'application/json',
    body: JSON.stringify({ items: [{ full_name: 'o/r', html_url: REPO, description: 'shrub firmware', pushed_at: '2026-01-01', stargazers_count: 3 }] }),
  },
  'github.com/o/r': { type: 'text/html', body: '<html><body><h1>shrub</h1><p>Release notes for 1.07.</p></body></html>' },
};

async function* once(text) { yield Buffer.from(text); }

const transportRequests = [];
const transport = async (req) => {
  transportRequests.push(`${req.hostname}${req.path}@${req.ip}`);
  const r = routes[`${req.hostname}${req.path}`];
  return {
    status: r ? 200 : 404,
    headers: { 'content-type': r?.type ?? 'text/plain' },
    body: once(r?.body ?? 'not found'),
    remoteAddress: req.ip,
    destroy() {},
  };
};
const resolver = async () => [{ address: DOC_IP, family: 4 }];

const answer = JSON.stringify({
  firmware: 'SHRUB 1.07', veredicto: 'INSTALAR', nota: 'El autor publica notas.',
  instalador: 'Usa el instalador oficial.', rescate: 'Repeti el proceso en modo recuperacion.',
  antes: [{ texto: 'Lee las notas.', url: REPO }], durante: ['No desenchufes nada.'],
  despues: ['Verifica la version.'], si_falla: ['Pedi ayuda en el repo del autor.'],
  fuentes: [{ titulo: 'Repositorio', url: REPO }],
});
const provider = createFakeProvider({
  turns: [
    { toolCalls: [{ name: 'web_search', arguments: { query: 'shrub' } }] },
    { toolCalls: [{ name: 'fetch_page', arguments: { url: REPO } }] },
    { content: answer },
  ],
});

function fail(msg) {
  process.stderr.write(`bundle-harness: ${msg}\n`);
  process.exit(1);
}

const envNames = Object.keys(process.env).map((n) => n.toUpperCase());
// Git Bash on Windows adds MSYSTEM and similar names itself, so check for names that matter, not for an exact list.
const extra = envNames.filter((n) => /KEY|TOKEN|SECRET|FM1|REVIEW|DEEPSEEK|PROVIDER|BUDGET|MAX_/.test(n));
if (extra.length) fail(`test or secret looking environment names: ${extra.join(',')}`);

const silent = { write() {} };
const { createLogger } = await import('./lib/logger.mjs');
const handler = createHandler({ provider, resolver, transport, logger: createLogger({ stdout: silent, stderr: silent }) });
const sockets = new Set();
const server = http.createServer((req, res) => { handler(req, res).catch(() => res.destroy()); });
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));

let outcome;
try {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-provider-key': KEY },
    body: JSON.stringify({ firmware: 'shrub' }),
  });
  const text = await res.text();
  if (res.status !== 200) fail(`status ${res.status}: ${text.slice(0, 120)}`);
  const events = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const results = events.filter((e) => e.type === 'result');
  if (events.at(-1)?.type !== 'result' || results.length !== 1) fail(`expected exactly one final result, got ${events.map((e) => e.type).join(',')}`);
  if (!validatePlan(results[0].result).ok) fail('result does not validate against the plan schema');
  if (text.includes(KEY)) fail('key sentinel found in the response');
  if (!transportRequests.some((r) => r.endsWith(`@${DOC_IP}`))) fail('transport did not receive a pinned IP');
  outcome = `BUNDLE_OK verdict=${results[0].result.veredicto} events=${events.length} reads=${transportRequests.length}`;
} finally {
  for (const s of sockets) s.destroy();
  await new Promise((r) => server.close(r));
}
process.stdout.write(`${outcome}\n`);
process.exit(0);
