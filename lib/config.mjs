// Central configuration. Budget env names avoid the substring TOKEN on purpose (gate AC29 bans it).
// The ONLY reads of process.env in api/ and lib/ live in
// envFromProcess(), and only for the names in ALLOWED_ENV_NAMES (D-16).
// No test variables, no base-URL overrides, nothing named KEY or TOKEN.

export const ALLOWED_ENV_NAMES = Object.freeze([
  'REVIEW_DEADLINE_MS',
  'REVIEW_DISABLED',
  'RATE_LIMIT_PER_HOUR',
  'MAX_TOOL_CALLS',
  'MAX_PAGE_READS',
  'MAX_PROMPT_BUDGET',
  'MAX_COMPLETION_BUDGET',
  'MAX_CONCURRENT_REVIEWS',
]);

// Platform facts (fixed in code, not env).
export const MAX_DURATION_S = 300; // Vercel Hobby max. https://vercel.com/docs/functions/configuring-functions/duration (2026-12-16)
export const REGION = 'iad1';
export const DEADLINE_MARGIN_MS = 15000; // AC42: default deadline <= maxDuration*1000 - 15000
export const FINAL_CALL_MS = 25000; // D / AC60: final call gets min(remaining, 25 s)

// S-12: the single client-IP header. Vercel documents x-vercel-forwarded-for as identical to
// x-forwarded-for, which Vercel overwrites to prevent spoofing.
// Source: https://vercel.com/docs/headers/request-headers (page last_updated 2026-11-20, read 2026-12-17).
export const CLIENT_IP_HEADER = 'x-vercel-forwarded-for';

// Fixed limits (not env-tunable).
export const BODY_MAX_BYTES = 4096; // AC66
export const FIELD_MAX_CHARS = 200; // AC24, AC66
export const RATE_WINDOW_MS = 60 * 60 * 1000;
export const LIMITER_MAX_ENTRIES = 10000; // AC69
export const USER_HOST_MAX_READS = 3; // AC55

const DEFAULTS = Object.freeze({
  deadlineMs: 270000, // D-4, S-6
  disabled: false,
  rateLimitPerHour: 5, // S-5
  maxToolCalls: 20, // S-6
  maxPageReads: 12, // S-6
  maxInputTokens: 200000, // S-6
  maxOutputTokens: 16000, // S-6
  maxConcurrent: 3, // S-13
});

function int(raw, fallback, min, max) {
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw.trim())) return fallback;
  const n = Number(raw);
  return n >= min && n <= max ? n : fallback;
}

/** The only process.env reads in the codebase. Names are literal so the gate can audit them. */
export function envFromProcess() {
  return {
    REVIEW_DEADLINE_MS: process.env.REVIEW_DEADLINE_MS,
    REVIEW_DISABLED: process.env.REVIEW_DISABLED,
    RATE_LIMIT_PER_HOUR: process.env.RATE_LIMIT_PER_HOUR,
    MAX_TOOL_CALLS: process.env.MAX_TOOL_CALLS,
    MAX_PAGE_READS: process.env.MAX_PAGE_READS,
    MAX_PROMPT_BUDGET: process.env.MAX_PROMPT_BUDGET,
    MAX_COMPLETION_BUDGET: process.env.MAX_COMPLETION_BUDGET,
    MAX_CONCURRENT_REVIEWS: process.env.MAX_CONCURRENT_REVIEWS,
  };
}

/**
 * @param {Record<string,string|undefined>} env  only ALLOWED_ENV_NAMES are looked at
 */
export function loadConfig(env = envFromProcess()) {
  const maxDeadline = MAX_DURATION_S * 1000 - DEADLINE_MARGIN_MS;
  const disabled = ['1', 'true'].includes(String(env.REVIEW_DISABLED ?? '').trim().toLowerCase());
  return Object.freeze({
    deadlineMs: int(env.REVIEW_DEADLINE_MS, DEFAULTS.deadlineMs, 1000, maxDeadline),
    disabled,
    rateLimitPerHour: int(env.RATE_LIMIT_PER_HOUR, DEFAULTS.rateLimitPerHour, 1, 1000),
    maxToolCalls: int(env.MAX_TOOL_CALLS, DEFAULTS.maxToolCalls, 1, 100),
    maxPageReads: int(env.MAX_PAGE_READS, DEFAULTS.maxPageReads, 1, 100),
    maxInputTokens: int(env.MAX_PROMPT_BUDGET, DEFAULTS.maxInputTokens, 1000, 2000000),
    maxOutputTokens: int(env.MAX_COMPLETION_BUDGET, DEFAULTS.maxOutputTokens, 100, 200000),
    maxConcurrent: int(env.MAX_CONCURRENT_REVIEWS, DEFAULTS.maxConcurrent, 1, 100),
    clientIpHeader: CLIENT_IP_HEADER,
    finalCallMs: FINAL_CALL_MS,
    bodyMaxBytes: BODY_MAX_BYTES,
    fieldMaxChars: FIELD_MAX_CHARS,
    rateWindowMs: RATE_WINDOW_MS,
    limiterMaxEntries: LIMITER_MAX_ENTRIES,
    userHostMaxReads: USER_HOST_MAX_READS,
    maxDurationS: MAX_DURATION_S,
    region: REGION,
  });
}
