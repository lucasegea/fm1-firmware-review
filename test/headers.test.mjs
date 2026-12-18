import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const rule = vercel.headers.find((h) => h.source === '/(.*)');
const header = (name) => rule.headers.find((h) => h.key.toLowerCase() === name.toLowerCase())?.value;

test('AC37 exact CSP, nosniff and no-referrer on /(.*)', () => {
  assert.ok(rule, 'a rule for /(.*) exists');
  assert.equal(header('Content-Security-Policy'), CSP);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(header('Content-Security-Policy')));
  assert.equal(header('X-Content-Type-Options'), 'nosniff');
  assert.equal(header('Referrer-Policy'), 'no-referrer');
});

test('AC81 the /(.*) rule covers /api/review and no rule sets CORS', () => {
  assert.equal(rule.source, '/(.*)');
  for (const h of vercel.headers) {
    for (const { key } of h.headers) assert.ok(!/^access-control-/i.test(key), `CORS header ${key}`);
  }
});

test('AC37 public/index.html is inline-free and same-origin only', () => {
  if (!html) return;
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'inline script');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'event handler attribute');
  assert.ok(!/<style[\s>]/i.test(html), 'inline style element');
  for (const m of html.matchAll(/<(script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    assert.ok(!/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(m[2]), `cross-origin ${m[1]} ${m[2]}`);
  }
  assert.ok(!/google-analytics|googletagmanager|plausible|segment|mixpanel|hotjar|gtag\(/i.test(html), 'analytics');
});
