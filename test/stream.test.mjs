import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { assertPlan } from '../lib/schema.mjs';
import { startServer, postReview, goodTurns, modelAnswer, searchCall, readCall, KEY } from './helpers/review-world.mjs';

describe('AC25 NDJSON stream', () => {
  it('arrives in several chunks, first chunk before the provider finishes, progress then one result', async () => {
    const turns = goodTurns().map((t) => ({ ...t, delayMs: 60 }));
    const provider = createFakeProvider({ turns });
    const srv = await startServer({ provider });
    try {
      const res = await fetch(srv.url, { method: 'POST', headers: { 'x-provider-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ firmware: 'shrub' }) });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /^application\/x-ndjson/);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('access-control-allow-origin'), null);
      const reader = res.body.getReader();
      const chunks = [];
      let firstAt = null;
      let providerDoneAtFirst = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (firstAt === null) {
          firstAt = Date.now();
          providerDoneAtFirst = provider.requests.filter((r) => r.done).length;
        }
        chunks.push(Buffer.from(value).toString('utf8'));
      }
      assert.ok(chunks.length >= 3, `chunks: ${chunks.length}`);
      assert.ok(providerDoneAtFirst < 3, 'first chunk came before the last provider turn');
      const events = chunks.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const kinds = events.map((e) => e.type);
      assert.ok(kinds.slice(0, -1).every((k) => k === 'progress') && kinds.filter((k) => k === 'progress').length >= 1);
      assert.equal(kinds.at(-1), 'result');
      assert.equal(kinds.filter((k) => k === 'result' || k === 'error').length, 1);
      const result = events.at(-1);
      assertPlan(result.result);
      assert.ok(result.markdown.startsWith('## Veredicto:'));
      assert.deepEqual(JSON.parse(result.json), result.result);
    } finally {
      await srv.close();
    }
  });

  it('a bad key mid-review ends with a single error event and no result', async () => {
    const provider = createFakeProvider({ turns: [{ toolCalls: [searchCall] }, { error: 'provider_auth', status: 401 }] });
    const srv = await startServer({ provider });
    try {
      const r = await postReview(srv);
      assert.equal(r.status, 200);
      assert.equal(r.events.at(-1).type, 'error');
      assert.equal(r.events.at(-1).code, 'provider_auth');
      assert.equal(r.events.filter((e) => e.type !== 'progress').length, 1);
    } finally {
      await srv.close();
    }
  });

  it('a provider 500 mid-review gives a NO INSTALAR result, not a crash', async () => {
    const provider = createFakeProvider({ turns: [{ toolCalls: [readCall()] }, { error: 'provider_error', status: 500 }], repeatLast: true });
    const srv = await startServer({ provider });
    try {
      const r = await postReview(srv);
      const res = r.events.at(-1);
      assert.equal(res.type, 'result');
      assert.equal(res.result.veredicto, 'NO INSTALAR');
      assert.equal(res.result.nota, 'sin evidencia suficiente, no instales por este informe');
    } finally {
      await srv.close();
    }
  });
});
