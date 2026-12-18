// Local scripted HTTP server standing in for the provider API (127.0.0.1, ephemeral port).
// Providers never reach it by URL: tests inject a transport that rewrites the constant
// provider URL to this server below the adapter (D-15).
//
// Response script (one per request, in order):
//   { sse: [chunkObjects...] }                  200 event-stream, then [DONE]
//   { status: 401, body: '...' }                plain reply with that status
//   { redirectTo: 'http://127.0.0.1:PORT/x' }   302
//   { hang: true }                              200, one chunk, then silence until the client leaves
import http from 'node:http';

export async function startScriptedServer(script = []) {
  const queue = [...script];
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rec = { method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8'), clientGone: false };
      requests.push(rec);
      res.on('close', () => { if (!res.writableEnded) rec.clientGone = true; });
      const step = queue.shift();
      if (!step) { res.writeHead(500); return res.end('no script'); }
      if (step.redirectTo) { res.writeHead(302, { location: step.redirectTo }); return res.end(); }
      if (step.hang) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        return res.write(': start\n\n');
      }
      if (step.sse) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const c of step.sse) res.write(`data: ${JSON.stringify(c)}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(step.status ?? 200, { 'content-type': 'application/json' });
      res.end(step.body ?? '{}');
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    requests,
    push: (...s) => queue.push(...s),
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

/** Transport that sends whatever the adapter asked for to the scripted server, keeping path, headers and body. */
export function rewritingTransport(origin, { seen } = {}) {
  return async ({ url, method, headers, body, signal, redirect }) => {
    seen?.push({ url, method, headers, body, redirect });
    const target = origin + new URL(url).pathname;
    const res = await fetch(target, { method, headers, body, signal, redirect });
    return { status: res.status, body: res.body };
  };
}

/** SSE chunks for a plain text answer. */
export function textChunks(text, usage = { prompt_tokens: 11, completion_tokens: 7 }) {
  const mid = Math.max(1, Math.floor(text.length / 2));
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content: text.slice(0, mid) }, finish_reason: null }], usage: null },
    { choices: [{ index: 0, delta: { content: text.slice(mid) }, finish_reason: null }], usage: null },
    { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }], usage },
  ];
}

/** SSE chunks for a tool call whose arguments arrive in fragments. */
export function toolChunks(id, name, args, usage = { prompt_tokens: 30, completion_tokens: 9 }) {
  const raw = JSON.stringify(args);
  const cut = Math.max(1, Math.floor(raw.length / 2));
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content: '', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: raw.slice(0, cut) } }] }, finish_reason: null }], usage: null },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: raw.slice(cut) } }] }, finish_reason: null }], usage: null },
    { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'tool_calls' }], usage },
  ];
}
