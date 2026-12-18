import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { startServer, postReview, goodTurns } from './helpers/review-world.mjs';

const SENTINEL = 'sk-sentinel-AAAA1111BBBB2222';

describe('AC27 the key travels only in X-Provider-Key', () => {
  it('GET with the key in the query is 405', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider });
    try {
      const r = await postReview(srv, { method: 'GET', key: null, path: `?key=${SENTINEL}` });
      assert.equal(r.status, 405);
      assert.equal(r.headers.get('allow'), 'POST');
      assert.equal(provider.callCount, 0);
    } finally {
      await srv.close();
    }
  });

  it('POST with the key in the query is 400 key_in_url, whatever the header says', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider });
    try {
      for (const q of [`?key=${SENTINEL}`, `?apiKey=${SENTINEL}`, `?token=${SENTINEL}`]) {
        const r = await postReview(srv, { key: null, path: q });
        assert.equal(r.status, 400, q);
        assert.equal(r.json.code, 'key_in_url');
        assert.ok(!r.text.includes(SENTINEL));
      }
      assert.equal(provider.callCount, 0);
    } finally {
      await srv.close();
    }
  });

  it('POST with the key in the header reaches the provider as Authorization', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider });
    try {
      const r = await postReview(srv, { key: SENTINEL });
      assert.equal(r.status, 200);
      assert.ok(provider.requests.length > 0);
      for (const req of provider.requests) assert.equal(req.authorization, `Bearer ${SENTINEL}`);
    } finally {
      await srv.close();
    }
  });

  it('a missing key is 400 missing_key; a key in the body is an unknown field', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider });
    try {
      assert.equal((await postReview(srv, { key: null })).json.code, 'missing_key');
      const r = await postReview(srv, { body: { firmware: 'x', key: SENTINEL } });
      assert.equal(r.status, 400);
      assert.equal(r.json.code, 'unknown_field');
      assert.ok(!r.text.includes(SENTINEL));
      assert.equal(provider.callCount, 0);
    } finally {
      await srv.close();
    }
  });
});
