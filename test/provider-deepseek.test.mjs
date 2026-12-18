import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDeepSeekProvider, BASE_URL, CHAT_PATH, MODEL, buildRequestBody } from '../lib/providers/deepseek.mjs';
import { startScriptedServer, rewritingTransport, textChunks, toolChunks } from './helpers/scripted-server.mjs';

const KEY = 'sk-test-deepseek-sentinel-7781';
const TOOLS = [
  { name: 'web_search', description: 'search', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } },
  { name: 'fetch_page', description: 'read', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
];
const MESSAGES = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'SHRUB 1.07' }];

async function setup(script) {
  const server = await startScriptedServer(script);
  const seen = [];
  const provider = createDeepSeekProvider({ transport: rewritingTransport(server.origin, { seen }) });
  return { server, seen, provider };
}

// AC16
test('request matches the fixture written from the DeepSeek docs', async () => {
  const { server, seen, provider } = await setup([{ sse: textChunks('ok') }]);
  try {
    await provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 321 });
    assert.equal(seen.length, 1);
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/deepseek-request.json', import.meta.url), 'utf8'));
    assert.equal(seen[0].url, fixture.url);
    assert.equal(seen[0].url, BASE_URL + CHAT_PATH);
    assert.equal(seen[0].method, fixture.method);
    assert.equal(seen[0].headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(JSON.parse(seen[0].body), fixture.body);
    // and what the server really received over the wire
    const got = server.requests[0];
    assert.equal(got.path, CHAT_PATH);
    assert.equal(got.headers.authorization, `Bearer ${KEY}`);
    const wire = JSON.parse(got.body);
    assert.equal(wire.stream, true);
    assert.equal(wire.model, MODEL);
    assert.equal(wire.tools.length, 2);
    assert.deepEqual(wire.tools.map((t) => t.function.name), ['web_search', 'fetch_page']);
  } finally { await server.close(); }
});

test('no tools means no tools or tool_choice field (final call)', () => {
  const body = buildRequestBody({ messages: MESSAGES, tools: [], maxTokens: 100 });
  assert.equal('tools' in body, false);
  assert.equal('tool_choice' in body, false);
  assert.equal(body.max_tokens, 100);
});

test('max_tokens is required', async () => {
  const { server, provider } = await setup([]);
  try {
    await assert.rejects(provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS }), (e) => e.code === 'provider_error');
    assert.equal(server.requests.length, 0);
  } finally { await server.close(); }
});

test('the base URL is a constant: no option changes it', () => {
  assert.equal(BASE_URL, 'https://api.deepseek.com');
  const src = readFileSync(new URL('../lib/providers/deepseek.mjs', import.meta.url), 'utf8');
  assert.ok(!/process\.env/.test(src));
});

// AC57
test('adapter hands redirect "error" to the transport', async () => {
  const { server, seen, provider } = await setup([{ sse: textChunks('x') }]);
  try {
    await provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 });
    assert.equal(seen[0].redirect, 'error');
  } finally { await server.close(); }
});

test('a 302 to a second server gives provider_error and the second server sees zero requests', async () => {
  const second = await startScriptedServer([{ sse: textChunks('should not be reached') }]);
  const { server, provider } = await setup([{ redirectTo: `${second.origin}/steal` }]);
  try {
    await assert.rejects(
      provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 }),
      (e) => {
        assert.equal(e.code, 'provider_error');
        assert.equal(e.cause, undefined);
        assert.ok(!String(e.stack).includes(KEY));
        return true;
      },
    );
    assert.equal(server.requests.length, 1);
    assert.equal(second.requests.length, 0);
  } finally { await server.close(); await second.close(); }
});

// status mapping and key hygiene (AC28 provider side)
for (const [status, code] of [[401, 'provider_auth'], [403, 'provider_auth'], [402, 'provider_billing'], [429, 'provider_rate_limit'], [400, 'provider_error'], [422, 'provider_error'], [500, 'provider_error'], [503, 'provider_error']]) {
  test(`HTTP ${status} maps to ${code} and the echoed key never surfaces`, async () => {
    const { server, provider } = await setup([{ status, body: JSON.stringify({ error: { message: `invalid key ${KEY}` } }) }]);
    try {
      await assert.rejects(
        provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 }),
        (e) => {
          assert.equal(e.code, code);
          assert.equal(e.status, status);
          const all = [e.message, e.stack, JSON.stringify(e), String(e.cause)].join('|');
          assert.ok(!all.includes(KEY));
          assert.ok(!all.includes('invalid key'));
          return true;
        },
      );
    } finally { await server.close(); }
  });
}

test('a transport that throws with the key in its message becomes a clean provider_error', async () => {
  const provider = createDeepSeekProvider({
    transport: async ({ headers }) => { throw new Error(`boom ${headers.authorization}`, { cause: new Error(headers.authorization) }); },
  });
  await assert.rejects(
    provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 }),
    (e) => {
      assert.equal(e.code, 'provider_error');
      assert.equal(e.cause, undefined);
      assert.ok(!(e.message + e.stack).includes(KEY));
      return true;
    },
  );
});

test('a transport that ignores the signal is still abortable', async () => {
  const provider = createDeepSeekProvider({ transport: () => new Promise(() => {}) });
  const ac = new AbortController();
  const p = provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50, signal: ac.signal });
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(p, (e) => e.code === 'provider_aborted');
});

test('malformed stream, truncated stream and bad JSON become provider_error', async () => {
  const bodies = [
    ['data: {not json}\n\n'],
    ['data: ' + JSON.stringify({ choices: [{ delta: { content: 'half' }, finish_reason: null }] }) + '\n\n'], // no finish_reason, no DONE
    ['data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'insufficient_system_resource' }] }) + '\n\ndata: [DONE]\n\n'],
  ];
  for (const parts of bodies) {
    const provider = createDeepSeekProvider({ transport: async () => ({ status: 200, body: (async function* () { yield* parts; })() }) });
    await assert.rejects(provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 }), (e) => e.code === 'provider_error');
  }
});

test('chunks split mid-line and CRLF are reassembled', async () => {
  const sse = textChunks('hello there').map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n';
  const bytes = new TextEncoder().encode(sse);
  const provider = createDeepSeekProvider({
    transport: async () => ({
      status: 200,
      body: (async function* () { for (let i = 0; i < bytes.length; i += 7) yield bytes.slice(i, i + 7); })(),
    }),
  });
  const r = await provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 });
  assert.equal(r.message.content, 'hello there');
});

test('invalid tool-call arguments are flagged, not thrown', async () => {
  const bad = toolChunks('c1', 'web_search', { q: 'x' });
  bad[1].choices[0].delta.tool_calls[0].function.arguments = 'not-json{';
  const { server, provider } = await setup([{ sse: bad }]);
  try {
    const r = await provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 });
    assert.equal(r.toolCalls[0].argumentsError, true);
    assert.equal(r.toolCalls[0].arguments, null);
  } finally { await server.close(); }
});

test('missing usage is estimated so budgets still bind', async () => {
  const chunks = textChunks('abcdef', undefined);
  chunks[2].usage = null;
  const { server, provider } = await setup([{ sse: chunks }]);
  try {
    const r = await provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 });
    assert.equal(r.usage.estimated, true);
    assert.ok(r.usage.inputTokens > 0 && r.usage.outputTokens > 0);
  } finally { await server.close(); }
});

test('an oversized stream is cut with provider_error', async () => {
  const big = 'x'.repeat(1024 * 1024);
  const provider = createDeepSeekProvider({
    transport: async () => ({ status: 200, body: (async function* () { for (let i = 0; i < 6; i++) yield `: ${big}\n`; })() }),
  });
  await assert.rejects(provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 50 }), (e) => e.code === 'provider_error');
});
