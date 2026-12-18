// One conformance suite, run against the fake provider and the DeepSeek adapter (AC15).
// Each harness maps neutral turn descriptions to its own backend:
//   { text, usage:{inputTokens,outputTokens} } | { toolCall:{id,name,arguments}, usage } | { auth: true } | { hang: true }
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { createDeepSeekProvider } from '../lib/providers/deepseek.mjs';
import { startScriptedServer, rewritingTransport, textChunks, toolChunks } from './helpers/scripted-server.mjs';

const KEY = 'sk-test-conformance-0001';
const TOOLS = [{ name: 'web_search', description: 'search', parameters: { type: 'object', properties: { q: { type: 'string' } } } }];
const MESSAGES = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hello' }];

const harnesses = {
  fake: async () => {
    const provider = createFakeProvider();
    return {
      provider,
      script(turn) {
        if (turn.text !== undefined) provider.push({ content: turn.text, usage: turn.usage });
        else if (turn.toolCall) provider.push({ toolCalls: [turn.toolCall], usage: turn.usage });
        else if (turn.auth) provider.push({ error: 'provider_auth', status: 401, leak: KEY });
        else if (turn.hang) provider.push({ hang: true });
      },
      async sawAbort() { return provider.aborted; },
      async close() {},
    };
  },
  deepseek: async () => {
    const server = await startScriptedServer();
    const provider = createDeepSeekProvider({ transport: rewritingTransport(server.origin) });
    const u = (x) => x && { prompt_tokens: x.inputTokens, completion_tokens: x.outputTokens };
    return {
      provider,
      script(turn) {
        if (turn.text !== undefined) server.push({ sse: textChunks(turn.text, u(turn.usage)) });
        else if (turn.toolCall) server.push({ sse: toolChunks(turn.toolCall.id, turn.toolCall.name, turn.toolCall.arguments, u(turn.usage)) });
        else if (turn.auth) server.push({ status: 401, body: JSON.stringify({ error: { message: `bad key ${KEY}` } }) });
        else if (turn.hang) server.push({ hang: true });
      },
      async sawAbort() {
        for (let i = 0; i < 50; i++) {
          if (server.requests.some((r) => r.clientGone)) return true;
          await new Promise((r) => setTimeout(r, 20));
        }
        return false;
      },
      close: () => server.close(),
    };
  },
};

for (const [name, make] of Object.entries(harnesses)) {
  test(`conformance [${name}]: text message and usage`, async () => {
    const h = await make();
    try {
      h.script({ text: 'hola mundo', usage: { inputTokens: 11, outputTokens: 7 } });
      const r = await h.provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 500 });
      assert.equal(r.message.role, 'assistant');
      assert.equal(r.message.content, 'hola mundo');
      assert.deepEqual(r.toolCalls, []);
      assert.equal(r.usage.inputTokens, 11);
      assert.equal(r.usage.outputTokens, 7);
      assert.equal(r.finishReason, 'stop');
    } finally { await h.close(); }
  });

  test(`conformance [${name}]: tool call with parsed arguments`, async () => {
    const h = await make();
    try {
      h.script({ toolCall: { id: 'call_1', name: 'web_search', arguments: { q: 'shrub 1.07' } }, usage: { inputTokens: 30, outputTokens: 9 } });
      const r = await h.provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 500 });
      assert.equal(r.toolCalls.length, 1);
      assert.equal(r.toolCalls[0].id, 'call_1');
      assert.equal(r.toolCalls[0].name, 'web_search');
      assert.deepEqual(r.toolCalls[0].arguments, { q: 'shrub 1.07' });
      assert.equal(r.message.tool_calls[0].function.name, 'web_search');
      assert.equal(r.message.tool_calls[0].id, 'call_1');
      assert.equal(r.usage.inputTokens, 30);
      assert.equal(r.finishReason, 'tool_calls');
    } finally { await h.close(); }
  });

  test(`conformance [${name}]: auth error is an own code and never carries the key`, async () => {
    const h = await make();
    try {
      h.script({ auth: true });
      await assert.rejects(
        h.provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 500 }),
        (e) => {
          assert.equal(e.code, 'provider_auth');
          assert.equal(e.cause, undefined);
          assert.ok(!String(e.message).includes(KEY));
          assert.ok(!String(e.stack).includes(KEY));
          assert.ok(!JSON.stringify(e).includes(KEY));
          return true;
        },
      );
    } finally { await h.close(); }
  });

  test(`conformance [${name}]: AbortSignal cancels a hanging call`, async () => {
    const h = await make();
    try {
      h.script({ hang: true });
      const ac = new AbortController();
      const p = h.provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 500, signal: ac.signal });
      setTimeout(() => ac.abort(), 60);
      await assert.rejects(p, (e) => e.code === 'provider_aborted');
      assert.equal(await h.sawAbort(), true);
    } finally { await h.close(); }
  });

  test(`conformance [${name}]: an already aborted signal never starts the call`, async () => {
    const h = await make();
    try {
      const ac = new AbortController();
      ac.abort();
      await assert.rejects(
        h.provider.complete({ apiKey: KEY, messages: MESSAGES, tools: TOOLS, maxTokens: 500, signal: ac.signal }),
        (e) => e.code === 'provider_aborted',
      );
    } finally { await h.close(); }
  });

  test(`conformance [${name}]: validateKey rejects bad shapes and OAuth tokens`, async () => {
    const h = await make();
    try {
      assert.equal(h.provider.validateKey(KEY).ok, true);
      for (const bad of ['', 'short', 'has space in it 12345', 'line\nbreak-12345678', 'sk-ant-oat01-abcdefghijklmnop', null, 42]) {
        const r = h.provider.validateKey(bad);
        assert.equal(r.ok, false);
        assert.equal(r.code, 'invalid_key_format');
      }
    } finally { await h.close(); }
  });
}
