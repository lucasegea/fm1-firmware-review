// Provider errors carry only an own code and an optional numeric HTTP status.
// The message is fixed text per code. There is never a `cause`, a body, or a header here,
// so the key cannot ride along in a message, a stack or a cause chain (D-3, AC28).

const MESSAGES = Object.freeze({
  provider_auth: 'The provider rejected the API key.',
  provider_billing: 'The provider reports an account balance problem.',
  provider_rate_limit: 'The provider is rate limiting this key.',
  provider_aborted: 'The provider call was aborted.',
  provider_error: 'The provider call failed.',
});

export const PROVIDER_ERROR_CODES = Object.freeze(Object.keys(MESSAGES));

export class ProviderError extends Error {
  /**
   * @param {keyof typeof MESSAGES} code
   * @param {{status?: number}} [opts]
   */
  constructor(code, opts = {}) {
    super(MESSAGES[code] ?? MESSAGES.provider_error);
    this.name = 'ProviderError';
    this.code = MESSAGES[code] ? code : 'provider_error';
    this.status = Number.isInteger(opts.status) ? opts.status : undefined;
  }
}

/** Reduce an HTTP status from the provider to an own code. The body is never looked at. */
export function codeForStatus(status) {
  if (status === 401 || status === 403) return 'provider_auth';
  if (status === 402) return 'provider_billing';
  if (status === 429) return 'provider_rate_limit';
  return 'provider_error';
}
