// Pure validation of the POST /api/review body (AC56, AC66, AC17). Lane E calls this
// before any rate-limit-consuming work or provider call. No I/O, no globals.
//
// Body shape (strict, unknown fields rejected):
//   { provider?: "deepseek" (default) | "anthropic",
//     firmware: string (required, <= 200 chars),
//     unit?: { firmware?: string, flash?: string, model?: string } }  // each cut to 200 chars (D-13)
//
// The API key is NOT a body field: it travels in the X-Provider-Key header (D-3, AC27).
// A `key`-like field in the body is simply an unknown field.

import { BODY_MAX_BYTES, FIELD_MAX_CHARS } from './config.mjs';
import { KNOWN_PROVIDERS, AVAILABLE_PROVIDERS } from './providers/index.mjs';

export const TOP_FIELDS = Object.freeze(['provider', 'firmware', 'unit']);
export const UNIT_FIELDS = Object.freeze(['firmware', 'flash', 'model']);

const fail = (code, field) => ({ ok: false, status: 400, code, ...(field ? { field } : {}) });
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const CONTROL_ANY = /[\u0000-\u001f\u007f]/;
const CONTROL_ALL = /[\u0000-\u001f\u007f]/g;

/**
 * @param {string|Uint8Array} raw  the raw request body
 * @returns {{ok:true, value:{provider:string, firmware:string, unit:{firmware:string, flash:string, model:string}}}
 *         | {ok:false, status:400, code:string, field?:string}}
 */
export function parseReviewBody(raw) {
  const text = typeof raw === 'string' ? raw : Buffer.from(raw ?? '').toString('utf8');
  if (Buffer.byteLength(text, 'utf8') > BODY_MAX_BYTES) return fail('body_too_large');
  let obj;
  try { obj = JSON.parse(text); } catch { return fail('invalid_json'); }
  return validateReviewBody(obj);
}

/** Same checks on an already parsed value. */
export function validateReviewBody(obj) {
  if (!isPlainObject(obj)) return fail('invalid_body');
  for (const k of Object.keys(obj)) if (!TOP_FIELDS.includes(k)) return fail('unknown_field', safeName(k));

  const provider = obj.provider ?? 'deepseek';
  if (typeof provider !== 'string') return fail('invalid_field', 'provider');
  if (!KNOWN_PROVIDERS.includes(provider)) return fail('invalid_provider', 'provider');
  if (!AVAILABLE_PROVIDERS.includes(provider)) return fail('provider_not_available', 'provider');

  if (typeof obj.firmware !== 'string') return fail(obj.firmware === undefined ? 'missing_field' : 'invalid_field', 'firmware');
  const firmware = obj.firmware.trim();
  if (!firmware) return fail('missing_field', 'firmware');
  if ([...firmware].length > FIELD_MAX_CHARS) return fail('field_too_long', 'firmware');
  if (CONTROL_ANY.test(firmware)) return fail('invalid_field', 'firmware');

  const unit = { firmware: '', flash: '', model: '' };
  if (obj.unit !== undefined) {
    if (!isPlainObject(obj.unit)) return fail('invalid_field', 'unit');
    for (const k of Object.keys(obj.unit)) if (!UNIT_FIELDS.includes(k)) return fail('unknown_field', `unit.${safeName(k)}`);
    for (const k of UNIT_FIELDS) {
      const v = obj.unit[k];
      if (v === undefined || v === null) continue;
      if (typeof v !== 'string') return fail('invalid_field', `unit.${k}`);
      // Optional context: control characters become spaces and the value is cut, not rejected.
      unit[k] = [...v.replace(CONTROL_ALL, ' ').trim()].slice(0, FIELD_MAX_CHARS).join('');
    }
  }
  return { ok: true, value: { provider, firmware, unit } };
}

// Field names come from the visitor: keep the echoed name short and boring.
function safeName(k) {
  return String(k).replace(/[^A-Za-z0-9_.-]/g, '?').slice(0, 40);
}
