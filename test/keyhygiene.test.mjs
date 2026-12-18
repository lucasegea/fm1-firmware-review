import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { createLogger } from '../lib/logger.mjs';
import { startServer, postReview, goodTurns, readCall, modelAnswer } from './helpers/review-world.mjs';

const SENTINEL = 'sk-sentinel-ZZZZ9999YYYY8888';

function captureStreams() {
  const seen = [];
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = (c, ...a) => { seen.push(String(c)); return out(c, ...a); };
  process.stderr.write = (c, ...a) => { seen.push(String(c)); return err(c, ...a); };
  return { seen, restore() { process.stdout.write = out; process.stderr.write = err; } };
}

describe('AC28 the key never leaves memory', () => {
  const cases = {
    success: goodTurns(),
    'provider 401 echoing the key': [{ error: 'provider_auth', status: 401, leak: SENTINEL }],
    'provider 500 echoing the key': [{ toolCalls: [readCall()] }, { error: 'provider_error', status: 500, leak: SENTINEL }],
    'malformed response': [{ throws: new TypeError('unexpected token in provider response') }],
  };

  it('the sentinel is in no stdout, stderr, response body, stream event or thrown error', async () => {
    const lines = [];
    const sink = { write: (s) => lines.push(String(s)) };
    const logger = createLogger({ stdout: sink, stderr: sink });
    const cap = captureStreams();
    const bodies = [];
    const errors = [];
    try {
      for (const [name, turns] of Object.entries(cases)) {
        const provider = createFakeProvider({ turns, repeatLast: name !== 'success' });
        const srv = await startServer({ provider, logger });
        try {
          const r = await postReview(srv, { key: SENTINEL });
          bodies.push(r.text);
          for (const e of r.events) bodies.push(JSON.stringify(e));
        } finally {
          await srv.close();
        }
        // errors thrown by the provider seam, as the loop would see them
        const probe = createFakeProvider({ turns, repeatLast: true });
        try {
          await probe.complete({ apiKey: SENTINEL, messages: [{ role: 'user', content: 'x' }], tools: [], maxTokens: 100 });
        } catch (e) {
          errors.push(`${e.message}\n${e.stack}\n${String(e.cause ?? '')}`);
        }
      }
    } finally {
      cap.restore();
    }
    for (const where of [lines.join(''), cap.seen.join(''), bodies.join('\n'), errors.join('\n')]) {
      assert.ok(!where.includes(SENTINEL), 'sentinel found');
    }
    assert.ok(bodies.length >= 4 && lines.length > 0, 'the cases did run and the logger did write');
  });
});

describe('AC28 a hostile throw that carries the key is swallowed by the loop', () => {
  it('nothing of it reaches the stream, the log or the result', async () => {
    const lines = [];
    const sink = { write: (s) => lines.push(String(s)) };
    const provider = createFakeProvider({ turns: [{ toolCalls: [readCall()] }, { throws: Object.assign(new Error(`upstream echoed ${SENTINEL}`), { cause: new Error(SENTINEL) }) }], repeatLast: true });
    const srv = await startServer({ provider, logger: createLogger({ stdout: sink, stderr: sink }) });
    try {
      const r = await postReview(srv, { key: SENTINEL });
      assert.ok(!r.text.includes(SENTINEL));
      assert.ok(!lines.join('').includes(SENTINEL));
      assert.equal(r.events.at(-1).type, 'result');
    } finally {
      await srv.close();
    }
  });
});

describe('AC67 the key is not in anything the model receives', () => {
  it('absent from messages and tool arguments; present only in the provider Authorization', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const srv = await startServer({ provider });
    try {
      await postReview(srv, { key: SENTINEL });
      for (const r of provider.requests) {
        assert.equal(r.authorization, `Bearer ${SENTINEL}`);
        assert.ok(!JSON.stringify(r.messages).includes(SENTINEL));
        assert.ok(!JSON.stringify(r.tools).includes(SENTINEL));
      }
    } finally {
      await srv.close();
    }
  });

  it('the downloadable outputs of a review do not contain it either', async () => {
    const provider = createFakeProvider({ turns: goodTurns(modelAnswer()) });
    const srv = await startServer({ provider });
    try {
      const r = await postReview(srv, { key: SENTINEL });
      const result = r.events.at(-1);
      assert.ok(!result.markdown.includes(SENTINEL) && !result.json.includes(SENTINEL));
    } finally {
      await srv.close();
    }
  });
});
