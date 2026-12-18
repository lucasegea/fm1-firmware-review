import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, ALLOWED_FIELDS } from '../lib/logger.mjs';

function sinks() {
  const out = [], err = [];
  return { out, err, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, now: () => 0 };
}

test('writes only allowlisted fields', () => {
  const s = sinks();
  createLogger(s).info('review_done', { request_id: 'r1', status: 200, tokens_in: 10, apiKey: 'sk-SENTINEL', body: 'x' });
  const line = JSON.parse(s.out[0]);
  assert.deepEqual(Object.keys(line).sort(), ['event', 'level', 'request_id', 'status', 'tokens_in', 'ts']);
  assert.ok(!s.out[0].includes('SENTINEL'));
});

test('string values that are not short codes are redacted', () => {
  const s = sinks();
  createLogger(s).error('provider_error', { code: 'Bearer sk-SENTINEL-1234567890 failed', request_id: 'ok_1' });
  assert.ok(!s.err[0].includes('SENTINEL'));
  assert.equal(JSON.parse(s.err[0]).code, '[redacted]');
  assert.equal(JSON.parse(s.err[0]).request_id, 'ok_1');
});

test('objects and errors are redacted, never serialized', () => {
  const s = sinks();
  createLogger(s).warn('x', { code: new Error('sk-SENTINEL'), provider: { a: 'sk-SENTINEL' } });
  assert.ok(!s.err[0].includes('SENTINEL'));
});

test('warn and error go to stderr, info and debug to stdout', () => {
  const s = sinks();
  const l = createLogger(s);
  l.info('a'); l.debug('b'); l.warn('c'); l.error('d');
  assert.equal(s.out.length, 2);
  assert.equal(s.err.length, 2);
});

test('allowlist contains no free-text field', () => {
  for (const f of ALLOWED_FIELDS) assert.doesNotMatch(f, /message|error|body|key|token$|url|header/);
});
