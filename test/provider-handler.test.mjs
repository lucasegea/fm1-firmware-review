import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { startServer, postReview, goodTurns } from './helpers/review-world.mjs';

describe('AC17 (HTTP) provider and key shape', () => {
  it('anthropic is 400 provider_not_available; unusable key shapes are 400 invalid_key_format; no work is done', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider });
    try {
      const a = await postReview(srv, { body: { provider: 'anthropic', firmware: 'x' } });
      assert.equal(a.status, 400);
      assert.equal(a.json.code, 'provider_not_available');
      for (const key of ['sk-ant-oat01-abcdefghijklmnop', 'has space in it 12345', 'short']) {
        const r = await postReview(srv, { key });
        assert.equal(r.status, 400, key);
        assert.equal(r.json.code, 'invalid_key_format');
        assert.ok(!r.text.includes(key));
      }
      const nl = await postReview(srv, { key: 'sk-abcdefghijkl\nX-Evil: 1' }).catch((e) => ({ error: e }));
      assert.ok(nl.error || nl.status === 400, 'a header with a line break never gets through');
      assert.equal(provider.callCount, 0);
      assert.equal(srv.net.transport.requests.length, 0);
    } finally {
      await srv.close();
    }
  });
});

describe('AC56 (HTTP) strict body', () => {
  it('unknown fields are 400 unknown_field before any network call; known fields pass', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider });
    try {
      for (const extra of [{ baseUrl: 'https://evil.test' }, { host: 'evil.test' }]) {
        const r = await postReview(srv, { body: { firmware: 'shrub', ...extra } });
        assert.equal(r.status, 400);
        assert.equal(r.json.code, 'unknown_field');
      }
      assert.equal(provider.callCount, 0);
      const ok = await postReview(srv, { body: { provider: 'deepseek', firmware: 'shrub', unit: { firmware: 'a', flash: 'b', model: 'c' } } });
      assert.equal(ok.status, 200);
      assert.equal(ok.events.at(-1).type, 'result');
    } finally {
      await srv.close();
    }
  });
});
