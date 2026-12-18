// Mutation registry (AC40). Each mutation edits a temp copy of the code, runs the suite there,
// and must turn it red. Exit 0 only when all six are KILLED.
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const MUTATIONS = [
  { name: 'remove loopback check', file: 'lib/ssrf.mjs', find: 'a === 127 || // loopback', replace: 'false || // loopback' },
  { name: 'remove redirect revalidation', file: 'lib/http.mjs', find: 'current = out.redirect;', replace: 'current = out.redirect; opts = { ...opts, hostPolicy: undefined };' },
  { name: 'remove tool-call cap', file: 'lib/agent/loop.mjs', find: 'if (toolbox.counters.calls >= config.maxToolCalls) {', replace: 'if (false) {' },
  { name: 'remove token cap', file: 'lib/agent/loop.mjs', find: 'if (state.usedIn >= config.maxInputTokens || state.usedOut >= config.maxOutputTokens) {', replace: 'if (false) {' },
  { name: 'remove key redaction in logs and errors', file: 'lib/logger.mjs', find: "return SAFE_STRING.test(v) ? v : '[redacted]';", replace: 'return v;' },
  { name: 'remove content wrapper', file: 'lib/agent/wrap.mjs', find: 'return `${open}\\nsource: ${oneLine(source)}\\n${neutralize(text)}\\n${close}`;', replace: 'return text;' },
];

function applyOne(m) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'fm1-mut-'));
  try {
    for (const d of ['api', 'lib', 'prompts', 'schema', 'public', 'test', 'scripts', 'docs', '.github']) cpSync(path.join(root, d), path.join(tmp, d), { recursive: true });
    for (const f of ['package.json', 'package-lock.json', 'vercel.json', 'README.md', '.gitignore', '.vercelignore']) cpSync(path.join(root, f), path.join(tmp, f));
    if (m.file) {
      const target = path.join(tmp, m.file);
      const src = readFileSync(target, 'utf8');
      if (!src.includes(m.find)) return { error: `anchor not found in ${m.file}` };
      writeFileSync(target, src.replace(m.find, () => m.replace));
    }
    const r = spawnSync(process.execPath, ['scripts/run-tests.mjs'], { cwd: tmp, encoding: 'utf8', timeout: 540000, maxBuffer: 64 * 1024 * 1024 });
    return { red: r.status !== 0 };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Control: the untouched copy must be green, else every KILLED below would be meaningless.
const control = applyOne({});
if (control.error || control.red) { process.stdout.write('control run (no mutation) is not green: aborting\n'); process.exit(1); }
process.stdout.write('control: green\n');

let survivors = 0;
for (const m of MUTATIONS) {
  const r = applyOne(m);
  if (r.error) { process.stdout.write(`${m.name}: ERROR ${r.error}\n`); survivors++; }
  else if (r.red) process.stdout.write(`${m.name}: KILLED\n`);
  else { process.stdout.write(`${m.name}: SURVIVED\n`); survivors++; }
}
process.stdout.write(survivors === 0 ? 'mutations: all KILLED\n' : `mutations: ${survivors} not killed\n`);
process.exit(survivors === 0 ? 0 : 1);
