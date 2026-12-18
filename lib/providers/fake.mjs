// Scriptable fake provider for tests and the bundle harness (D-14, D-15).
// It speaks the same interface as the real adapter and never touches the network.
//
// Turn script, one entry per complete() call (or a function (request, index) => turn):
//   { content?, toolCalls?: [{name, arguments, id?}], usage?: {inputTokens, outputTokens}, finishReason?, delayMs? }
//   { error: 'provider_auth' | 'provider_billing' | 'provider_rate_limit' | 'provider_error', status?, leak? }
//   { hang: true }            waits until the signal aborts, then records it and throws provider_aborted
//   { throws: Error }         throws as is (for malformed-response style cases)
// `leak` stands for a hostile upstream body that echoes the credential. The fake drops it,
// exactly as the real adapter does, so tests can prove it never surfaces.
// With repeatLast: true the last turn repeats forever (runaway-agent tests).

import { ProviderError, PROVIDER_ERROR_CODES } from './errors.mjs';
import { validateKeyFormat } from './key-format.mjs';

function defaultUsage(messages) {
  return { inputTokens: Math.ceil(JSON.stringify(messages).length / 4), outputTokens: 20 };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProviderError('provider_aborted'));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new ProviderError('provider_aborted')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * @param {{ turns?: Array<object|Function>, repeatLast?: boolean }} [opts]
 */
export function createFakeProvider({ turns = [], repeatLast = false } = {}) {
  const script = [...turns];
  /** every complete() call, in order. `aborted` flips when the signal fires during the call. */
  const requests = [];
  let calls = 0;

  const provider = {
    id: 'fake',
    requests,
    get aborted() { return requests.some((r) => r.aborted); },
    get callCount() { return calls; },
    push(...more) { script.push(...more); },

    validateKey(key) { return validateKeyFormat(key); },

    async complete({ apiKey, messages, tools = [], maxTokens, signal }) {
      const index = calls++;
      const rec = {
        messages: structuredClone(messages),
        tools: structuredClone(tools),
        maxTokens,
        authorization: `Bearer ${apiKey}`,
        aborted: false,
        done: false,
      };
      requests.push(rec);
      signal?.addEventListener('abort', () => { if (!rec.done) rec.aborted = true; }, { once: true });

      let turn = index < script.length ? script[index] : (repeatLast ? script[script.length - 1] : undefined);
      if (typeof turn === 'function') turn = turn(rec, index);
      try {
        if (signal?.aborted) throw new ProviderError('provider_aborted');
        if (!turn) throw new ProviderError('provider_error');
        if (turn.throws) throw turn.throws;
        if (turn.hang) {
          await new Promise((_, reject) => {
            if (signal?.aborted) return reject(new ProviderError('provider_aborted'));
            signal?.addEventListener('abort', () => reject(new ProviderError('provider_aborted')), { once: true });
          });
        }
        if (turn.delayMs) await sleep(turn.delayMs, signal);
        if (signal?.aborted) throw new ProviderError('provider_aborted');
        if (turn.error) {
          const code = PROVIDER_ERROR_CODES.includes(turn.error) ? turn.error : 'provider_error';
          throw new ProviderError(code, { status: turn.status });
        }
        const toolCalls = (turn.toolCalls ?? []).map((c, n) => ({
          id: c.id ?? `fake_call_${index}_${n}`,
          name: c.name,
          arguments: c.arguments ?? {},
          argumentsError: false,
          rawArguments: JSON.stringify(c.arguments ?? {}),
        }));
        const message = { role: 'assistant', content: turn.content ?? '' };
        if (toolCalls.length) {
          message.tool_calls = toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.rawArguments } }));
        }
        const u = turn.usage ?? defaultUsage(messages);
        return {
          message,
          toolCalls,
          usage: { inputTokens: u.inputTokens, outputTokens: u.outputTokens, estimated: false },
          finishReason: turn.finishReason ?? (toolCalls.length ? 'tool_calls' : 'stop'),
        };
      } finally {
        rec.done = true;
      }
    },
  };
  return provider;
}
