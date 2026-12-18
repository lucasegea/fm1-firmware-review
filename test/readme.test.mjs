import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('AC43 README is under 400 lines and has the named sections', () => {
  assert.ok(readme.split('\n').length < 400);
  for (const s of ['What it does', 'Bring your own key', 'What is never stored', 'Limits', 'Disclaimer', 'Running the tests', 'Deploying (operator steps)', 'Security notes']) {
    assert.ok(new RegExp(`^## ${s.replace(/[()]/g, '\\$&')}$`, 'm').test(readme), `section ${s}`);
  }
});

test('AC43 README is English (no Spanish stop words in prose lines)', () => {
  const prose = readme.split('\n').filter((l) => /^[A-Za-z]/.test(l) && !l.includes('Rioplatense'));
  const spanish = prose.filter((l) => /\b(el|los|las|una|para|que|con)\b .*\b(de|del|por|se)\b/.test(l) && !/[a-z]{3,} (of|the|is|to)\b/.test(l));
  assert.deepEqual(spanish, []);
});

test('AC43 README cites the 300 s duration with source URL and date', () => {
  assert.match(readme, /300 s/);
  assert.match(readme, /https:\/\/vercel\.com\/docs\/functions\/configuring-functions\/duration/);
  assert.match(readme, /2026-12-1\d/);
});

test('AC43 Security notes and Deploying carry the required statements', () => {
  const security = readme.split(/^## Security notes$/m)[1];
  assert.match(security, /plain text/);
  assert.match(security, /localStorage/);
  assert.match(readme, /REVIEW_DISABLED=1/);
  const deploy = readme.split(/^## Deploying \(operator steps\)$/m)[1].split(/^## /m)[0];
  assert.match(deploy, /git init/);
  assert.match(deploy, /npm ci/);
  assert.match(deploy, /Vercel Authentication ON for preview/);
});

test('README has the non-commercial note and the DeepSeek notes', () => {
  assert.match(readme, /non-commercial/i);
  assert.match(readme, /https:\/\/vercel\.com\/legal\/terms/);
  assert.match(readme, /api-docs\.deepseek\.com/);
});
