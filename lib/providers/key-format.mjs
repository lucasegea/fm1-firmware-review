// Shape check for a pasted provider key (D-2, AC17). Runs before any network call.
// It never echoes the key. OAuth-style subscription tokens are refused by prefix;
// the prefix list is data, marked UNVERIFIED in the JSON file.

import { readFileSync } from 'node:fs';

const rejected = JSON.parse(readFileSync(new URL('./rejected-key-prefixes.json', import.meta.url), 'utf8'));
export const REJECTED_KEY_PREFIXES = Object.freeze([...rejected.prefixes]);

/** @returns {{ok: true} | {ok: false, code: 'invalid_key_format', reason: 'shape'|'oauth_token'}} */
export function validateKeyFormat(key) {
  // printable ASCII, no spaces, no line breaks; length bounds keep headers sane
  if (typeof key !== 'string' || !/^[\x21-\x7E]{8,256}$/.test(key)) {
    return { ok: false, code: 'invalid_key_format', reason: 'shape' };
  }
  if (REJECTED_KEY_PREFIXES.some((p) => key.startsWith(p))) {
    return { ok: false, code: 'invalid_key_format', reason: 'oauth_token' };
  }
  return { ok: true };
}
