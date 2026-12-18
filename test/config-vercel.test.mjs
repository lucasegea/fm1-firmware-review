import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { loadConfig, ALLOWED_ENV_NAMES } from '../lib/config.mjs';
import { ALLOWED_ENV } from '../scripts/gate.mjs';

const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

test('AC42 vercel.json fixes maxDuration 300 and region iad1', () => {
  const fn = vercel.functions['api/review.mjs'];
  assert.equal(fn.maxDuration, 300);
  assert.deepEqual(vercel.regions, ['iad1']);
  assert.ok(loadConfig({}).deadlineMs <= fn.maxDuration * 1000 - 15000);
});

test('the function bundle includes the files read at import time', () => {
  const inc = vercel.functions['api/review.mjs'].includeFiles;
  for (const p of ['prompts/', 'schema/', 'lib/hosts.json', 'lib/providers/rejected-key-prefixes.json']) assert.ok(inc.includes(p), p);
});

test('gate allowlist equals the config allowlist (D-16)', () => {
  assert.deepEqual([...ALLOWED_ENV].sort(), [...ALLOWED_ENV_NAMES].sort());
});

test('the deploy bundle excludes tests, scripts and docs', () => {
  const ignore = readFileSync(new URL('../.vercelignore', import.meta.url), 'utf8').split(/\r?\n/);
  for (const p of ['test', 'scripts', 'docs']) assert.ok(ignore.includes(p), p);
  assert.ok(readdirSync(new URL('../', import.meta.url)).includes('prompts'));
});
