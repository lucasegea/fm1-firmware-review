// Static gate over api/ and lib/ (AC29, AC30). Exits 0 only when the real tree is clean AND
// a planted violation of each rule, in a temp copy, makes the gate fail.
//   node scripts/gate.mjs            scan the real tree, then run the plants
//   node scripts/gate.mjs --root DIR scan DIR only (used by the plants)
import { readdirSync, readFileSync, mkdtempSync, cpSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const realRoot = path.resolve(here, '..');

// D-16 / AC30: the explicit list of environment names code in api/ and lib/ may read.
export const ALLOWED_ENV = Object.freeze([
  'REVIEW_DEADLINE_MS', 'REVIEW_DISABLED', 'RATE_LIMIT_PER_HOUR', 'MAX_TOOL_CALLS',
  'MAX_PAGE_READS', 'MAX_PROMPT_BUDGET', 'MAX_COMPLETION_BUDGET', 'MAX_CONCURRENT_REVIEWS',
]);
const LOGGER = 'lib/logger.mjs';
const NET_ALLOWED = (rel) => rel === 'lib/ssrf.mjs' || rel === 'lib/providers/deepseek.mjs' || rel === 'lib/providers/transport.mjs';

/** Remove comments, keeping strings and newlines (so line numbers stay right). */
export function stripComments(src) {
  let out = '';
  let i = 0;
  let state = null; // ', ", `
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (state) {
      out += c;
      if (c === '\\') { out += src[i + 1] ?? ''; i += 2; continue; }
      if (c === state) state = null;
      i++;
      continue;
    }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; }
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') state = c;
    out += c;
    i++;
  }
  return out;
}

function walk(dir, base, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, acc);
    else if (/\.(mjs|js|cjs)$/.test(e.name)) acc.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return acc;
}

const FS_WRITE = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|mkdtemp|mkdtempSync|unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync|copyFile|copyFileSync|truncate|truncateSync|cpSync)\b/;
const NET_USE = /(?<![\w.])fetch\s*\(|\b(?:http|https|net|tls)\.(?:request|get|connect)\s*\(|\bglobalThis\.fetch\b/;

export function scan(root) {
  const violations = [];
  const add = (file, line, rule, msg) => violations.push({ file, line, rule, msg });
  const files = [...walk(path.join(root, 'api'), root), ...walk(path.join(root, 'lib'), root)];
  for (const rel of files) {
    const raw = readFileSync(path.join(root, rel), 'utf8');
    const code = stripComments(raw);
    raw.split('\n').forEach((l, i) => {
      if (/FM1_TEST|FM1_PROVIDER_BASE_URL/.test(l)) add(rel, i + 1, 'test-env', 'forbidden test/override name');
    });
    code.split('\n').forEach((l, i) => {
      const ln = i + 1;
      if (rel !== LOGGER && /\bconsole\s*\./.test(l)) add(rel, ln, 'console', 'console.* outside the logger');
      if (FS_WRITE.test(l)) add(rel, ln, 'fs-write', 'file system write');
      if (!NET_ALLOWED(rel) && NET_USE.test(l)) add(rel, ln, 'net', 'raw network call outside ssrf.mjs and the provider adapter');
      if (!NET_ALLOWED(rel) && /from\s+['"]node:(http|https|net|tls|http2|dgram)['"]/.test(l)) add(rel, ln, 'net', 'network module import outside ssrf.mjs and the provider adapter');
      for (const m of l.matchAll(/process\.env(\.([A-Za-z0-9_]+)|\[[^\]]*\]|(?![\w.\[]))/g)) {
        const name = m[2];
        if (!name) add(rel, ln, 'env', 'process.env used other than as process.env.NAME');
        else {
          if (/KEY|TOKEN/i.test(name)) add(rel, ln, 'env-secret', `process.env.${name} reads a KEY/TOKEN name`);
          if (!ALLOWED_ENV.includes(name)) add(rel, ln, 'env', `process.env.${name} is not on the D-16 list`);
        }
      }
    });
  }
  return violations;
}

const PLANTS = [
  { rule: 'console', file: 'lib/clock.mjs', text: "\nconsole.log('x');\n" },
  { rule: 'fs-write', file: 'lib/clock.mjs', text: "\nimport { writeFileSync } from 'node:fs';\nwriteFileSync('x', 'y');\n" },
  { rule: 'env-secret', file: 'lib/clock.mjs', text: '\nconst k = process.env.PROVIDER_API_KEY;\n' },
  { rule: 'net', file: 'lib/clock.mjs', text: "\nawait fetch('https://example.com');\n" },
  { rule: 'env', file: 'lib/clock.mjs', text: '\nconst m = process.env.SOME_OTHER_NAME;\n' },
  { rule: 'test-env', file: 'lib/clock.mjs', text: "\nconst t = 'FM1_TEST_MODE';\n" },
];

function runPlants() {
  let ok = true;
  for (const p of PLANTS) {
    const tmp = mkdtempSync(path.join(tmpdir(), 'fm1-gate-'));
    try {
      cpSync(path.join(realRoot, 'api'), path.join(tmp, 'api'), { recursive: true });
      cpSync(path.join(realRoot, 'lib'), path.join(tmp, 'lib'), { recursive: true });
      appendFileSync(path.join(tmp, p.file), p.text);
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--root', tmp], { encoding: 'utf8' });
      const caught = r.status !== 0 && r.stdout.includes(`[${p.rule}]`);
      process.stdout.write(`plant ${p.rule}: ${caught ? 'caught' : 'NOT CAUGHT'}\n`);
      if (!caught) ok = false;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return ok;
}

function main() {
  const i = process.argv.indexOf('--root');
  const root = i > 0 ? path.resolve(process.argv[i + 1]) : realRoot;
  const v = scan(root);
  for (const x of v) process.stdout.write(`violation [${x.rule}] ${x.file}:${x.line} ${x.msg}\n`);
  if (v.length) process.exit(1);
  if (i > 0) process.exit(0);
  process.stdout.write('gate: tree is clean\n');
  if (!runPlants()) process.exit(1);
  process.stdout.write('gate: OK\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
