// Field-allowlist logger. The only path to stdout/stderr in api/ and lib/ (D-3, AC29).
// Only allowlisted field names are written. String values must look like a short code
// (so a stray error message or credential cannot ride along); anything else is dropped to "[redacted]".

export const ALLOWED_FIELDS = Object.freeze([
  'request_id', 'status', 'code', 'duration_ms', 'provider', 'tool',
  'calls', 'pages', 'tokens_in', 'tokens_out', 'verdict', 'incompleto',
]);

const LEVELS = ['debug', 'info', 'warn', 'error'];
const SAFE_STRING = /^[A-Za-z0-9_.:-]{1,64}$/;

function safeValue(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return SAFE_STRING.test(v) ? v : '[redacted]';
  return '[redacted]';
}

/**
 * @param {{stdout?:{write(s:string):unknown}, stderr?:{write(s:string):unknown}, now?:()=>number}} sinks
 */
export function createLogger({ stdout = process.stdout, stderr = process.stderr, now = Date.now } = {}) {
  function log(level, event, fields = {}) {
    if (!LEVELS.includes(level)) level = 'info';
    const line = { ts: new Date(now()).toISOString(), level, event: safeValue(String(event)) };
    for (const name of ALLOWED_FIELDS) {
      if (Object.hasOwn(fields, name)) line[name] = safeValue(fields[name]);
    }
    const sink = level === 'warn' || level === 'error' ? stderr : stdout;
    sink.write(JSON.stringify(line) + '\n');
  }
  return {
    debug: (e, f) => log('debug', e, f),
    info: (e, f) => log('info', e, f),
    warn: (e, f) => log('warn', e, f),
    error: (e, f) => log('error', e, f),
  };
}
