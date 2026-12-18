import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { loadConfig } from '../lib/config.mjs';
import { startServer, postReview, goodTurns } from './helpers/review-world.mjs';

describe('AC71 REVIEW_DISABLED kill switch', () => {
  it('every request gets 503 at once and the provider is never called', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider, config: loadConfig({ REVIEW_DISABLED: '1' }) });
    try {
      for (const opts of [{}, { method: 'GET', key: null }, { body: { firmware: 'x'.repeat(500) } }]) {
        const r = await postReview(srv, opts);
        assert.equal(r.status, 503);
        assert.equal(r.json.code, 'review_disabled');
        assert.ok(r.headers.get('retry-after'));
      }
      assert.equal(provider.callCount, 0);
      assert.equal(srv.net.transport.requests.length, 0);
    } finally {
      await srv.close();
    }
  });

  it('not set: requests are served', async () => {
    const srv = await startServer({ config: loadConfig({}) });
    try {
      assert.equal((await postReview(srv)).status, 200);
    } finally {
      await srv.close();
    }
  });
});
