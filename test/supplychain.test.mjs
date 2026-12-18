import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const pkg = JSON.parse(rd('package.json'));

test('AC83 dependencies is empty and devDependencies are exact versions', () => {
  assert.deepEqual(pkg.dependencies ?? {}, {});
  for (const [name, v] of Object.entries(pkg.devDependencies ?? {})) assert.match(v, /^\d+\.\d+\.\d+$/, `${name}@${v}`);
});

test('AC83 package-lock.json exists, is valid JSON and matches package.json', () => {
  assert.ok(existsSync(new URL('../package-lock.json', import.meta.url)));
  const lock = JSON.parse(rd('package-lock.json'));
  assert.equal(lock.name, pkg.name);
  assert.deepEqual(lock.packages[''].devDependencies ?? {}, pkg.devDependencies ?? {});
});

test('AC83 README and CI use npm ci, never npm install', () => {
  assert.match(rd('README.md'), /npm ci/);
  const wf = readdirSync(new URL('../.github/workflows/', import.meta.url)).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(wf.length > 0);
  for (const f of wf) {
    const t = rd(`.github/workflows/${f}`);
    assert.match(t, /npm ci/);
    assert.doesNotMatch(t, /npm install/);
  }
});

test('AC82 .gitignore lists .env*, .vercel and node_modules', () => {
  const lines = rd('.gitignore').split(/\r?\n/);
  for (const n of ['.env*', '.vercel', 'node_modules']) assert.ok(lines.includes(n), n);
});
