// POST /api/review (T6, D-3, D-15, D-16, D-18, D-20).
// createHandler({provider, resolver, transport, clock}) returns a Node (req, res) handler.
// Production wiring is api/review.mjs; tests inject fakes here and nowhere else.
//
// State: the limiter map and the concurrency counter belong to the handler (one instance, shared
// on purpose). Everything about one review (key, marker, counters, deadline, tool log) is created
// inside the request closure below and dies with it (AC72).
//
// Wire format: POST body JSON (see lib/request-schema.mjs); the key travels ONLY in X-Provider-Key.
// Pre-stream failures are one JSON object {"type":"error","code":...} with an HTTP status.
// Once streaming starts the response is application/x-ndjson, one event per line:
//   {"type":"progress","stage":...}   one or more
//   {"type":"result","result":<plan>,"markdown":<md text>,"json":<json text>}   exactly one, or
//   {"type":"error","code":...}       exactly one

import { randomBytes } from 'node:crypto';
import { realClock } from './clock.mjs';
import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';
import { createLimiter, clientBucket } from './limiter.mjs';
import { createSafeClient } from './http.mjs';
import { createToolbox } from './tools/index.mjs';
import { hostFromUserInput } from './tools/hosts.mjs';
import { createWrapper } from './agent/wrap.mjs';
import { runReview, ReviewError, ClientGone } from './agent/loop.mjs';
import { parseReviewBody } from './request-schema.mjs';
import { checkKeyFormat } from './providers/index.mjs';
import { buildMarkdown, buildJsonText } from './report.mjs';

const KEY_QUERY_NAMES = new Set(['key', 'apikey', 'api_key', 'api-key', 'token', 'access_token', 'x-provider-key', 'provider_key']);

/** Reads the request body with a hard byte cap. Returns {ok:true,text} or {ok:false}. */
async function readBody(req, maxBytes) {
  // Platform helpers may already have parsed the body (UNVERIFIED on Vercel); handle both shapes.
  const pre = req.body;
  if (typeof pre === 'string') return Buffer.byteLength(pre) > maxBytes ? { ok: false } : { ok: true, text: pre };
  if (Buffer.isBuffer(pre)) return pre.length > maxBytes ? { ok: false } : { ok: true, text: pre.toString('utf8') };
  if (pre && typeof pre === 'object') {
    const text = JSON.stringify(pre);
    return Buffer.byteLength(text) > maxBytes ? { ok: false } : { ok: true, text };
  }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false };
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) return { ok: false };
    chunks.push(chunk);
  }
  return { ok: true, text: Buffer.concat(chunks).toString('utf8') };
}

function sendJson(res, status, code, extraHeaders = {}) {
  const body = JSON.stringify({ type: 'error', code });
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * @param {object} deps
 * @param {{id: string, complete: Function}} deps.provider   required
 * @param {Function} [deps.resolver]    DNS resolver for the SSRF guard (default: real)
 * @param {Function} [deps.transport]   connection step for the SSRF client (default: real)
 * @param {{now: Function, setTimeout: Function, clearTimeout: Function}} [deps.clock]
 * @param {object} [deps.config]        loadConfig() shape; default is read from lib/config.mjs per request
 * @param {object} [deps.logger]
 */
export function createHandler({ provider, resolver, transport, clock = realClock, config, logger = createLogger() }) {
  if (!provider) throw new Error('createHandler requires a provider');
  let active = 0;
  let limiter = null;
  let limiterKey = '';

  function limiterFor(cfg) {
    const k = `${cfg.rateLimitPerHour}|${cfg.rateWindowMs}|${cfg.limiterMaxEntries}`;
    if (!limiter || limiterKey !== k) {
      limiter = createLimiter({ limit: cfg.rateLimitPerHour, windowMs: cfg.rateWindowMs, maxEntries: cfg.limiterMaxEntries, now: () => clock.now() });
      limiterKey = k;
    }
    return limiter;
  }

  const handler = async function reviewHandler(req, res) {
    const cfg = config ?? loadConfig();
    const requestId = randomBytes(6).toString('hex');
    const t0 = clock.now();
    const reject = (status, code, headers) => {
      logger.info('rejected', { request_id: requestId, status, code });
      sendJson(res, status, code, headers);
    };

    if (cfg.disabled) return reject(503, 'review_disabled', { 'retry-after': '3600' });
    if (req.method !== 'POST') return reject(405, 'method_not_allowed', { allow: 'POST' });

    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return reject(400, 'invalid_request');
    }
    for (const name of url.searchParams.keys()) {
      if (KEY_QUERY_NAMES.has(name.toLowerCase())) return reject(400, 'key_in_url');
    }

    const apiKey = req.headers['x-provider-key'];
    if (typeof apiKey !== 'string' || apiKey.length === 0) return reject(400, 'missing_key');
    const keyCheck = checkKeyFormat('deepseek', apiKey);
    if (!keyCheck.ok) return reject(keyCheck.status, keyCheck.code);

    const body = await readBody(req, cfg.bodyMaxBytes);
    if (!body.ok) return reject(400, 'body_too_large');
    const parsed = parseReviewBody(body.text);
    if (!parsed.ok) return reject(parsed.status, parsed.code);
    const input = parsed.value;

    // Capacity and quota are checked before any provider call (AC26, AC70).
    if (active >= cfg.maxConcurrent) return reject(503, 'busy', { 'retry-after': '10' });
    const taken = limiterFor(cfg).take(clientBucket(req.headers, cfg.clientIpHeader));
    if (!taken.ok) return reject(429, 'rate_limited', { 'retry-after': String(taken.retryAfterS) });

    active += 1; // no await between the capacity check and here
    const ctrl = new AbortController(); // the one controller of this review (D-18)
    let finished = false;
    res.on('close', () => {
      if (!finished) ctrl.abort();
    });

    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    const emit = (event) => {
      if (!ctrl.signal.aborted && !res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };

    try {
      emit({ type: 'progress', stage: 'start' });
      const wrapper = createWrapper();
      const client = createSafeClient({ resolver, transport, clock });
      const toolbox = createToolbox({ client, wrapper, userHost: hostFromUserInput(input.firmware), userHostMaxReads: cfg.userHostMaxReads });
      const { result, stop, stats } = await runReview({ provider, apiKey, input, toolbox, wrapper, config: cfg, clock, signal: ctrl.signal, emit });
      emit({ type: 'result', result, markdown: buildMarkdown(result), json: buildJsonText(result) });
      logger.info('review_done', { request_id: requestId, status: 200, duration_ms: clock.now() - t0, verdict: result.veredicto.replaceAll(' ', '_'), incompleto: result.web.incompleto, code: stop ?? 'complete', ...statFields(stats) });
    } catch (err) {
      if (err instanceof ClientGone || ctrl.signal.aborted) {
        logger.info('review_aborted', { request_id: requestId, duration_ms: clock.now() - t0 });
      } else {
        const code = err instanceof ReviewError ? err.code : 'internal_error';
        logger.warn('review_failed', { request_id: requestId, code });
        emit({ type: 'error', code });
      }
    } finally {
      finished = true;
      active -= 1;
      if (!res.writableEnded) res.end();
    }
  };
  return handler;
}

function statFields(s) {
  return { calls: s.calls, pages: s.pages, tokens_in: s.tokens_in, tokens_out: s.tokens_out };
}
