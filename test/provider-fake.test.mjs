import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';

const args = (extra = {}) => ({ apiKey: 'sk-test-fake-0000', messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'web_search' }], maxTokens: 64, ...extra });

test('fake records requests, max_tokens, tools and authorization', async () => {
  const p = createFakeProvider({ turns: [{ content: 'a' }, { content: 'b' }] });
  await p.complete(args());
  await p.complete(args({ maxTokens: 10 }));
  assert.equal(p.callCount, 2);
  assert.equal(p.requests[0].maxTokens, 64);
  assert.equal(p.requests[1].maxTokens, 10);
  assert.equal(p.requests[0].authorization, 'Bearer sk-test-fake-0000');
  assert.deepEqual(p.requests[0].tools, [{ name: 'web_search' }]);
});

test('fake records a clone of messages, later mutation does not change it', async () => {
  const p = createFakeProvider({ turns: [{ content: 'a' }] });
  const a = args();
  await p.complete(a);
  a.messages[0].content = 'changed';
  assert.equal(p.requests[0].messages[0].content, 'hi');
});

test('fake: scripted usage, tool calls and function turns', async () => {
  const p = createFakeProvider({
    turns: [
      { toolCalls: [{ name: 'fetch_page', arguments: { url: 'https://github.com/x/y' } }], usage: { inputTokens: 100, outputTokens: 5 } },
      (req) => ({ content: `saw ${req.messages.length} messages` }),
    ],
  });
  const r1 = await p.complete(args());
  assert.equal(r1.toolCalls[0].name, 'fetch_page');
  assert.equal(r1.usage.inputTokens, 100);
  assert.equal(r1.message.tool_calls[0].function.name, 'fetch_page');
  const r2 = await p.complete(args());
  assert.equal(r2.message.content, 'saw 1 messages');
});

test('fake: repeatLast repeats forever, exhausted script is provider_error', async () => {
  const rep = createFakeProvider({ turns: [{ toolCalls: [{ name: 'web_search', arguments: {} }] }], repeatLast: true });
  for (let i = 0; i < 5; i++) assert.equal((await rep.complete(args())).toolCalls.length, 1);
  const empty = createFakeProvider({ turns: [{ content: 'once' }] });
  await empty.complete(args());
  await assert.rejects(empty.complete(args()), (e) => e.code === 'provider_error');
});

test('fake: error turn drops the hostile body (leak) and keeps only an own code', async () => {
  const key = 'sk-test-fake-leak-1';
  const p = createFakeProvider({ turns: [{ error: 'provider_auth', status: 401, leak: key }] });
  await assert.rejects(p.complete(args({ apiKey: key })), (e) => {
    assert.equal(e.code, 'provider_auth');
    assert.ok(!(e.message + e.stack + JSON.stringify(e)).includes(key));
    return true;
  });
});

test('fake: hang resolves only on abort and records it', async () => {
  const p = createFakeProvider({ turns: [{ hang: true }] });
  const ac = new AbortController();
  const pr = p.complete(args({ signal: ac.signal }));
  assert.equal(p.aborted, false);
  ac.abort();
  await assert.rejects(pr, (e) => e.code === 'provider_aborted');
  assert.equal(p.aborted, true);
  assert.equal(p.requests[0].aborted, true);
});

test('fake: delayMs is abortable', async () => {
  const p = createFakeProvider({ turns: [{ content: 'late', delayMs: 5000 }] });
  const ac = new AbortController();
  const pr = p.complete(args({ signal: ac.signal }));
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(pr, (e) => e.code === 'provider_aborted');
});

test('fake: abort after a call finished is not recorded as aborted', async () => {
  const p = createFakeProvider({ turns: [{ content: 'done' }] });
  const ac = new AbortController();
  await p.complete(args({ signal: ac.signal }));
  ac.abort();
  assert.equal(p.aborted, false);
});
