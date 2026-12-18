import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReviewBody, validateReviewBody } from '../lib/request-schema.mjs';

const ok = (o) => parseReviewBody(JSON.stringify(o));

// AC56
test('known fields only pass and are normalized', () => {
  const r = ok({ provider: 'deepseek', firmware: ' SHRUB 1.07 ', unit: { firmware: 'v15', flash: 'XT25', model: 'FM-1' } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { provider: 'deepseek', firmware: 'SHRUB 1.07', unit: { firmware: 'v15', flash: 'XT25', model: 'FM-1' } });
});

test('provider defaults to deepseek and unit to empty strings', () => {
  const r = ok({ firmware: 'https://github.com/a/b' });
  assert.deepEqual(r.value, { provider: 'deepseek', firmware: 'https://github.com/a/b', unit: { firmware: '', flash: '', model: '' } });
});

test('unknown fields are 400 unknown_field', () => {
  for (const extra of [{ baseUrl: 'http://evil.test' }, { host: 'evil.test' }, { key: 'sk-x' }, { apiKey: 'sk-x' }, { __proto__x: 1 }]) {
    const r = ok({ firmware: 'x', ...extra });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.equal(r.code, 'unknown_field');
  }
  const nested = ok({ firmware: 'x', unit: { baseUrl: 'e' } });
  assert.equal(nested.code, 'unknown_field');
  assert.equal(nested.field, 'unit.baseUrl');
});

test('a JSON __proto__ key is an unknown field, not a prototype write', () => {
  const r = parseReviewBody('{"firmware":"x","__proto__":{"polluted":true}}');
  assert.equal(r.code, 'unknown_field');
  assert.equal({}.polluted, undefined);
});

test('the echoed field name is sanitized and short', () => {
  const r = ok({ firmware: 'x', ['<script>' + 'a'.repeat(200)]: 1 });
  assert.equal(r.code, 'unknown_field');
  assert.ok(r.field.length <= 40 && !/[<>]/.test(r.field));
});

test('provider anthropic is 400 provider_not_available, other ids invalid_provider', () => {
  assert.equal(ok({ provider: 'anthropic', firmware: 'x' }).code, 'provider_not_available');
  assert.equal(ok({ provider: 'openai', firmware: 'x' }).code, 'invalid_provider');
  assert.equal(ok({ provider: 7, firmware: 'x' }).code, 'invalid_field');
});

// AC66
test('firmware over 200 chars is 400 field_too_long, exactly 200 passes', () => {
  assert.equal(ok({ firmware: 'a'.repeat(201) }).code, 'field_too_long');
  assert.equal(ok({ firmware: 'a'.repeat(200) }).ok, true);
});

test('body over 4 KB is 400 body_too_large before JSON parsing', () => {
  const big = JSON.stringify({ firmware: 'x', unit: { flash: 'a'.repeat(190) }, pad: 'b'.repeat(4200) });
  const r = parseReviewBody(big);
  assert.equal(r.code, 'body_too_large');
  assert.equal(parseReviewBody('{' + ' '.repeat(5000)).code, 'body_too_large');
  // multi-byte chars count as bytes, not characters
  const wide = JSON.stringify({ firmware: 'x', unit: { flash: 'ñ'.repeat(200), model: 'ñ'.repeat(200), firmware: 'ñ'.repeat(200) }, z: 'é'.repeat(2000) });
  assert.equal(parseReviewBody(wide).code, 'body_too_large');
});

test('unit fields are truncated to 200, control chars become spaces', () => {
  const r = validateReviewBody({ firmware: 'x', unit: { firmware: 'z'.repeat(5000), flash: 'a\r\nb', model: null } });
  assert.equal(r.ok, true);
  assert.equal([...r.value.unit.firmware].length, 200);
  assert.equal(r.value.unit.flash, 'a  b');
  assert.equal(r.value.unit.model, '');
});

test('shape errors', () => {
  assert.equal(parseReviewBody('not json').code, 'invalid_json');
  assert.equal(parseReviewBody('').code, 'invalid_json');
  for (const v of ['[]', 'null', '"s"', '5']) assert.equal(parseReviewBody(v).code, 'invalid_body');
  assert.equal(ok({}).code, 'missing_field');
  assert.equal(ok({ firmware: '   ' }).code, 'missing_field');
  assert.equal(ok({ firmware: 5 }).code, 'invalid_field');
  assert.equal(ok({ firmware: 'a\nb' }).code, 'invalid_field');
  assert.equal(ok({ firmware: 'x', unit: 'nope' }).code, 'invalid_field');
  assert.equal(ok({ firmware: 'x', unit: { flash: 3 } }).field, 'unit.flash');
});

test('accepts raw bytes', () => {
  const r = parseReviewBody(Buffer.from(JSON.stringify({ firmware: 'x' })));
  assert.equal(r.ok, true);
});

test('errors never echo values from the body', () => {
  const secret = 'SENTINEL-VALUE-123';
  const outs = [ok({ firmware: 'a'.repeat(201) + secret }), ok({ firmware: 5, unit: secret }), ok({ firmware: secret + '\nx' }), ok({ provider: secret, firmware: 'x' })];
  for (const o of outs) assert.ok(!JSON.stringify(o).includes(secret));
});
