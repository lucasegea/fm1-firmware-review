import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { startServer, postReview, searchCall, readCall, modelAnswer } from './helpers/review-world.mjs';

const KEY_A = 'sk-key-AAAA0000AAAA0000';
const KEY_B = 'sk-key-BBBB1111BBBB1111';

describe('AC72 two concurrent reviews share nothing', () => {
  it('each provider call carries only its own key and counters are independent', async () => {
    // A runs away until its tool cap; B reads one page and answers. Same provider object, same process.
    const provider = createFakeProvider({
      turns: [(rec) => {
        const mine = provider.requests.filter((r) => r.authorization === rec.authorization).length - 1;
        if (rec.authorization.endsWith(KEY_A)) return { toolCalls: [searchCall], delayMs: 5 };
        if (mine === 0) return { toolCalls: [readCall()], delayMs: 5 };
        return { content: modelAnswer(), delayMs: 5 };
      }],
      repeatLast: true,
    });
    const srv = await startServer({ provider });
    try {
      const [a, b] = await Promise.all([postReview(srv, { key: KEY_A }), postReview(srv, { key: KEY_B })]);
      const resA = a.events.at(-1);
      const resB = b.events.at(-1);
      assert.equal(resA.type, 'result');
      assert.equal(resB.type, 'result');
      assert.equal(resA.result.web.incompleto, true, 'A hit its own cap');
      assert.equal(resB.result.web.incompleto, false, 'B did not');
      const byKey = (k) => provider.requests.filter((r) => r.authorization === `Bearer ${k}`);
      assert.equal(byKey(KEY_A).length + byKey(KEY_B).length, provider.requests.length, 'no request carried another key');
      assert.equal(byKey(KEY_B).length, 2);
      assert.ok(byKey(KEY_A).length > 20);
      for (const r of byKey(KEY_A)) assert.ok(!JSON.stringify(r.messages).includes(KEY_B));
      for (const r of byKey(KEY_B)) assert.ok(!JSON.stringify(r.messages).includes(KEY_A));
    } finally {
      await srv.close();
    }
  });
});
