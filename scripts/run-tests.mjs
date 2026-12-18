// Test runner. Every top-level test/*.mjs file is a test file (helpers live in subfolders).
// `npm test -- <name> [<name>...]` runs only files whose name contains one of the substrings.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDir = path.join(root, 'test');
const filters = process.argv.slice(2);

const files = readdirSync(testDir, { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.mjs'))
  .map((e) => e.name)
  .filter((n) => filters.length === 0 || filters.some((f) => n.includes(f)))
  .sort();

if (files.length === 0) {
  process.stderr.write(`no test files match: ${filters.join(' ')}\n`);
  process.exit(1);
}

const res = spawnSync(process.execPath, ['--test', ...files.map((f) => path.join('test', f))], {
  cwd: root,
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
