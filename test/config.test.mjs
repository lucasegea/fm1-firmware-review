import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { loadConfig, ALLOWED_ENV_NAMES, CLIENT_IP_HEADER, MAX_DURATION_S } from '../lib/config.mjs';

test('S-5/S-6/S-13 defaults', () => {
  const c = loadConfig({});
  assert.equal(c.deadlineMs, 270000);
  assert.equal(c.rateLimitPerHour, 5);
  assert.equal(c.maxToolCalls, 20);
  assert.equal(c.maxPageReads, 12);
  assert.equal(c.maxInputTokens, 200000);
  assert.equal(c.maxOutputTokens, 16000);
  assert.equal(c.maxConcurrent, 3);
  assert.equal(c.disabled, false);
});

test('AC42 default deadline is at least 15000 ms under maxDuration', () => {
  const c = loadConfig({});
  assert.ok(c.deadlineMs <= c.maxDurationS * 1000 - 15000);
  assert.equal(MAX_DURATION_S, 300);
  assert.equal(c.region, 'iad1');
});

test('AC42 vercel.json (when present) agrees with config', () => {
  const url = new URL('../vercel.json', import.meta.url);
  if (!existsSync(url)) return; // written by lane for T9
  const v = JSON.parse(readFileSync(url, 'utf8'));
  const fn = Object.values(v.functions ?? {})[0];
  assert.equal(fn.maxDuration, MAX_DURATION_S);
  assert.deepEqual(v.regions, ['iad1']);
});

test('env deadline cannot exceed the safe maximum', () => {
  assert.equal(loadConfig({ REVIEW_DEADLINE_MS: '299000' }).deadlineMs, 270000);
  assert.equal(loadConfig({ REVIEW_DEADLINE_MS: '60000' }).deadlineMs, 60000);
  assert.equal(loadConfig({ REVIEW_DEADLINE_MS: 'abc' }).deadlineMs, 270000);
  assert.equal(loadConfig({ REVIEW_DEADLINE_MS: '-5' }).deadlineMs, 270000);
});

test('AC71 foundation: REVIEW_DISABLED switches the kill switch on', () => {
  assert.equal(loadConfig({ REVIEW_DISABLED: '1' }).disabled, true);
  assert.equal(loadConfig({ REVIEW_DISABLED: 'true' }).disabled, true);
  assert.equal(loadConfig({ REVIEW_DISABLED: '0' }).disabled, false);
  assert.equal(loadConfig({ REVIEW_DISABLED: '' }).disabled, false);
});

test('names outside the allowlist are ignored', () => {
  const c = loadConfig({ FM1_TEST_MODE: '1', PROVIDER_API_KEY: 'x', MAX_TOOL_CALLS: '7' });
  assert.equal(c.maxToolCalls, 7);
  assert.ok(!JSON.stringify(c).includes('FM1_TEST'));
});

test('allowlist has no KEY, TOKEN or TEST names', () => {
  for (const n of ALLOWED_ENV_NAMES) assert.doesNotMatch(n, /KEY|TOKEN|TEST|BASE_URL/);
});

test('single named client IP header, lowercase', () => {
  assert.equal(CLIENT_IP_HEADER, 'x-vercel-forwarded-for');
  assert.equal(loadConfig({}).clientIpHeader, CLIENT_IP_HEADER);
});

test('config is frozen', () => {
  assert.throws(() => { 'use strict'; loadConfig({}).maxToolCalls = 99; }, TypeError);
});
