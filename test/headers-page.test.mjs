// AC37, index.html half: the page has no inline script, no event attributes, nothing third-party.
// (The vercel.json half of `npm test -- headers` lives in lane G's test.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('index.html has no inline script and exactly one same-origin module script', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  assert.match(scripts[0][1], /\btype="module"/);
  assert.match(scripts[0][1], /\bsrc="\/app\.mjs"/);
  assert.equal(scripts[0][2].trim(), '');
});

test('index.html has no event attributes and no inline style', () => {
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /<style\b/i);
});

test('index.html loads nothing from another origin', () => {
  const refs = [...html.matchAll(/\b(?:src|href|action|data)\s*=\s*"([^"]*)"/gi)].map((m) => m[1]);
  for (const ref of refs) assert.match(ref, /^\//, `non-local reference: ${ref}`);
  assert.doesNotMatch(html, /\.\.\//);
});

test('no analytics or third-party strings anywhere in public/', () => {
  for (const f of readdirSync(new URL('../public/', import.meta.url))) {
    const text = readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(text, /google-analytics|googletagmanager|gtag\(|plausible|segment\.io|mixpanel|vercel\/analytics|_vercel\/insights/i, f);
    assert.doesNotMatch(text, /\binnerHTML\b|\binsertAdjacentHTML\b|\bdocument\.write\b|\beval\(|new Function\(/, `${f}: unsafe sink`);
  }
});

test('the key field is a password field with autocomplete off (AC80, static half)', () => {
  const tag = html.match(/<input[^>]*id="key"[^>]*>/)[0];
  assert.match(tag, /type="password"/);
  assert.match(tag, /autocomplete="off"/);
});
