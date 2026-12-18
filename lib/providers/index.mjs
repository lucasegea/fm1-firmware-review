// Provider registry (D-14). One interface, one real adapter in v1.
//
//   Provider { id, validateKey(key), complete({apiKey, messages, tools, maxTokens, signal})
//              -> {message, toolCalls, usage, finishReason} }
//
// The adapter for Anthropic is iteration 2. Until then it is a known id that is not available.

import { createDeepSeekProvider } from './deepseek.mjs';
import { validateKeyFormat } from './key-format.mjs';

export { ProviderError, PROVIDER_ERROR_CODES } from './errors.mjs';
export { validateKeyFormat, REJECTED_KEY_PREFIXES } from './key-format.mjs';

export const AVAILABLE_PROVIDERS = Object.freeze(['deepseek']);
export const KNOWN_PROVIDERS = Object.freeze(['deepseek', 'anthropic']);

/**
 * Pick the adapter for a request's `provider` field.
 * @returns {{ok: true, provider: object} | {ok: false, status: 400, code: 'provider_not_available'|'invalid_provider'}}
 */
export function resolveProvider(id, { transport } = {}) {
  if (id === 'deepseek') return { ok: true, provider: createDeepSeekProvider({ transport }) };
  if (id === 'anthropic') return { ok: false, status: 400, code: 'provider_not_available' };
  return { ok: false, status: 400, code: 'invalid_provider' };
}

/** Key shape check by provider id, before any network call (AC17). */
export function checkKeyFormat(_providerId, key) {
  const r = validateKeyFormat(key);
  return r.ok ? r : { ok: false, status: 400, code: r.code };
}
