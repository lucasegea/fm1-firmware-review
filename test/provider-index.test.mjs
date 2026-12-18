import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveProvider, checkKeyFormat, AVAILABLE_PROVIDERS, REJECTED_KEY_PREFIXES } from '../lib/providers/index.mjs';

// AC17
test('anthropic is a known id but not available in v1', () => {
  assert.deepEqual(resolveProvider('anthropic'), { ok: false, status: 400, code: 'provider_not_available' });
  assert.deepEqual(AVAILABLE_PROVIDERS, ['deepseek']);
});

test('unknown provider ids are invalid_provider', () => {
  for (const id of ['openai', '', undefined, null, 'DeepSeek', '../deepseek']) {
    assert.equal(resolveProvider(id).code, 'invalid_provider');
  }
});

test('deepseek resolves to an adapter with the provider interface', () => {
  const r = resolveProvider('deepseek');
  assert.equal(r.ok, true);
  assert.equal(r.provider.id, 'deepseek');
  assert.equal(typeof r.provider.complete, 'function');
  assert.equal(typeof r.provider.validateKey, 'function');
});

test('OAuth-shaped, spaced and multi-line keys are invalid_key_format with no network', () => {
  let netCalls = 0;
  const transport = async () => { netCalls++; return { status: 200, body: null }; };
  const { provider } = resolveProvider('deepseek', { transport });
  for (const bad of ['sk-ant-oat01-aaaaaaaaaaaaaaaa', 'sk-with space-1234567', 'sk-line\nbreak-1234567', 'sk-tab\t-12345678', ' sk-leading-12345678', '']) {
    const r = checkKeyFormat('deepseek', bad);
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.equal(r.code, 'invalid_key_format');
    assert.equal(provider.validateKey(bad).ok, false);
  }
  assert.equal(netCalls, 0);
  assert.equal(checkKeyFormat('deepseek', 'sk-0123456789abcdef').ok, true);
});

test('the error result never echoes the key', () => {
  const k = 'sk-ant-oat01-SECRETSECRETSECRET';
  assert.ok(!JSON.stringify(checkKeyFormat('deepseek', k)).includes('SECRET'));
});

test('the rejected prefix list is data in the repo and marked UNVERIFIED', () => {
  const j = JSON.parse(readFileSync(new URL('../lib/providers/rejected-key-prefixes.json', import.meta.url), 'utf8'));
  assert.equal(j.unverified, true);
  assert.match(j.note, /UNVERIFIED/);
  assert.deepEqual([...REJECTED_KEY_PREFIXES], j.prefixes);
  assert.ok(j.prefixes.includes('sk-ant-oat'));
});
